import * as http from "node:http";
import * as https from "node:https";
import { URL } from "node:url";
import type { AgentGuardConfig } from "./config.js";
import type { Store } from "./store.js";
import { evaluateRequest, handleInspectionRequest, writeDecision, PayloadTooLargeError, isMcpRoute } from "./guard.js";
import { canonicalizePath, normalizePathForForwarding, InvalidPathError, classifyIdentity, computeAgentId } from "./detectors.js";

const MAX_BODY_BYTES = 10 * 1024 * 1024;
const MAX_BUFFERED_BODY_BYTES = 64 * 1024 * 1024;
const MAX_CONCURRENT_BODY_READS = 32;
interface BodyCapacity { activeBodyReads: number; bufferedBodyBytes: number; }
const PRUNE_INTERVAL_MS = 60_000;
const PRUNE_AGE_MS = 24 * 60 * 60 * 1000;
const SHUTDOWN_GRACE_PERIOD_MS = 30_000;
type WriteOutcome = "committed" | "released" | "uncertain";

const HOP_BY_HOP = new Set([
  "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
  "te", "trailer", "transfer-encoding", "upgrade", "proxy-connection"
]);

export interface ProxyHandle {
  server: http.Server;
  listen: () => Promise<{ port: number; host: string }>;
  close: () => Promise<void>;
}

function joinPaths(a: string, b: string): string {
  const left = a === "/" ? "" : a.replace(/\/+$/, "");
  const right = b.startsWith("/") ? b : `/${b}`;
  const joined = `${left}${right}`;
  return joined.length === 0 ? "/" : joined;
}

function connectionTokens(headers: http.IncomingHttpHeaders): Set<string> {
  return new Set((headers.connection ?? "").split(",").map(v => v.trim().toLowerCase()).filter(Boolean));
}

function filterRequestHeaders(headers: http.IncomingHttpHeaders): Record<string, string | string[]> {
  const nominated = connectionTokens(headers);
  const out: Record<string, string | string[]> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    if (HOP_BY_HOP.has(lower) || nominated.has(lower) || lower === "host" || lower === "content-length" || lower === "x-agentguard-token") continue;
    out[key] = value as string | string[];
  }
  return out;
}

function filterResponseHeaders(headers: http.IncomingHttpHeaders): Record<string, string | string[]> {
  const nominated = connectionTokens(headers);
  const out: Record<string, string | string[]> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    if (HOP_BY_HOP.has(key.toLowerCase()) || nominated.has(key.toLowerCase())) continue;
    out[key] = value as string | string[];
  }
  return out;
}

class BodyCapacityError extends Error { constructor(){ super("AgentGuard is at its concurrent request-body buffer limit."); this.name="BodyCapacityError"; } }
class BodyTimeoutError extends Error { constructor(message: string){ super(message); this.name="BodyTimeoutError"; } }

function readBody(req: http.IncomingMessage, idleTimeoutMs: number, totalTimeoutMs: number, capacity: BodyCapacity): Promise<{ body: Buffer; release: () => void }> {
  return new Promise((resolve, reject) => {
    const hasBody = req.headers["transfer-encoding"] !== undefined || Number(req.headers["content-length"] ?? 0) > 0;
    if (!hasBody) { resolve({ body: Buffer.alloc(0), release: () => undefined }); return; }
    if (capacity.activeBodyReads >= MAX_CONCURRENT_BODY_READS) { req.resume(); reject(new BodyCapacityError()); return; }
    capacity.activeBodyReads++;
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    let released = false;
    let readSlotReleased = false;
    let idleTimer: ReturnType<typeof setTimeout>;
    const totalTimer = setTimeout(() => fail(new BodyTimeoutError("Request body exceeded the maximum receive time.")), totalTimeoutMs);
    const resetIdleTimer = (): void => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => fail(new BodyTimeoutError("Request body was idle for too long.")), idleTimeoutMs);
    };
    const cleanupTimers = (): void => { clearTimeout(idleTimer); clearTimeout(totalTimer); };
    const releaseReadSlot = (): void => {
      if (readSlotReleased) return;
      readSlotReleased = true;
      capacity.activeBodyReads = Math.max(0, capacity.activeBodyReads - 1);
    };
    const release = (): void => {
      if (released) return;
      released = true;
      releaseReadSlot();
      capacity.bufferedBodyBytes = Math.max(0, capacity.bufferedBodyBytes - total);
    };
    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      cleanupTimers();
      release();
      reject(error);
      req.resume();
    };
    resetIdleTimer();
    req.on("data", (chunk: Buffer) => {
      if (settled) return;
      resetIdleTimer();
      if (total + chunk.length > MAX_BODY_BYTES) { fail(new PayloadTooLargeError()); return; }
      if (capacity.bufferedBodyBytes + chunk.length > MAX_BUFFERED_BODY_BYTES) { fail(new BodyCapacityError()); return; }
      chunks.push(chunk);
      total += chunk.length;
      capacity.bufferedBodyBytes += chunk.length;
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      cleanupTimers();
      releaseReadSlot();
      const body = Buffer.concat(chunks, total);
      chunks.length = 0;
      resolve({ body, release });
    });
    req.on("error", (error) => fail(error));
    req.on("aborted", () => fail(new Error("Client aborted request body.")));
  });
}

function forward(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  target: URL,
  body: Buffer,
  config: AgentGuardConfig,
  canonicalPath: string,
  forwardingPath: string,
  query: string,
  releaseWriteOn4xx: boolean,
  routeTimeoutMs: number | undefined,
  activeUpstreams: Set<http.ClientRequest>,
  releaseBodyBuffer: () => void
): Promise<WriteOutcome> {
  return new Promise((resolve) => {
    let settled = false;
    let upstreamResponse: http.IncomingMessage | undefined;
    let upstreamRequest: http.ClientRequest | undefined;
    const finish = (outcome: WriteOutcome): void => {
      if (settled) return;
      releaseBodyBuffer();
      settled = true;
      if (upstreamRequest) activeUpstreams.delete(upstreamRequest);
      resolve(outcome);
    };
    const isHttps = target.protocol === "https:";
    const mod = isHttps ? https : http;
    const path = joinPaths(target.pathname, forwardingPath) + query;
    const headers = filterRequestHeaders(req.headers);
    headers["host"] = target.host;
    if (body && body.length > 0) headers["content-length"] = String(body.length);

    const options: https.RequestOptions = {
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || (isHttps ? 443 : 80),
      method: req.method,
      path,
      headers,
      timeout: routeTimeoutMs ?? config.upstreamTimeoutMs ?? 30000
    };

    const upstream = mod.request(options, (upRes) => {
      upstreamResponse = upRes;
      const status = upRes.statusCode ?? 502;
      const outcome: WriteOutcome = status >= 200 && status < 300
        ? "committed"
        : releaseWriteOn4xx && status >= 400 && status < 500 ? "released" : "uncertain";
      try {
        res.writeHead(status, filterResponseHeaders(upRes.headers));
      } catch {
        upRes.resume();
        finish(outcome);
        return;
      }
      upRes.on("error", () => { if (!res.destroyed) res.destroy(); finish("uncertain"); });
      upRes.on("aborted", () => { if (!res.destroyed) res.destroy(); finish("uncertain"); });
      upRes.on("close", () => { if (!upRes.complete) { if (!res.destroyed) res.destroy(); finish("uncertain"); } });
      upRes.on("end", () => finish(outcome));
      upRes.pipe(res);
    });
    upstreamRequest = upstream;
    activeUpstreams.add(upstream);
    upstream.once("finish", releaseBodyBuffer);
    res.once("close", () => {
      if (!res.writableFinished) {
        upstreamResponse?.destroy(new Error("downstream client disconnected"));
        upstream.destroy(new Error("downstream client disconnected"));
      }
    });

    upstream.on("timeout", () => upstream.destroy(new Error("upstream timeout")));
    upstream.on("error", (err: NodeJS.ErrnoException) => {
      releaseBodyBuffer();
      // A refused fresh TCP connection with zero bytes written proves the request never reached upstream.
      const definitelyNotForwarded = err.code === "ECONNREFUSED"
        && upstream.reusedSocket !== true;
      if (!res.headersSent && !res.destroyed) {
        res.statusCode = 502;
        res.setHeader("content-type", "application/json; charset=utf-8");
        if (definitelyNotForwarded) res.setHeader("x-agentguard-not-forwarded", "true");
        res.end(JSON.stringify({ error: "upstream_error", message: err.message, ...(definitelyNotForwarded ? { not_forwarded: true } : {}) }));
      } else if (!res.destroyed) {
        // Headers are already committed: ending cleanly would make a truncated SSE/MCP
        // response look successful. Destroy the downstream socket so clients detect failure.
        res.destroy();
      }
      finish(definitelyNotForwarded ? "released" : "uncertain");
    });

    if (body && body.length > 0) upstream.write(body);
    upstream.end();
  });
}

export function createProxyServer(config: AgentGuardConfig, store: Store): ProxyHandle {
  const target = new URL(config.targetUrl);
  const activeUpstreams = new Set<http.ClientRequest>();
  const bodyCapacity: BodyCapacity = { activeBodyReads: 0, bufferedBodyBytes: 0 };
  let activeHandlers = 0;
  let serverClosed = false;
  let shuttingDown = false;
  let closePromise: Promise<void> | undefined;
  let resolveClose: (() => void) | undefined;
  const server = http.createServer((req, res) => {
    activeHandlers++;
    void handleRequest(req, res).catch((err: unknown) => {
      if (!res.headersSent) {
        if (err instanceof BodyTimeoutError) {
          res.statusCode = 408;
          res.setHeader("connection", "close");
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ error: "request_body_timeout", message: err.message }));
          return;
        }
        if (err instanceof BodyCapacityError) {
          res.statusCode = 503;
          res.setHeader("retry-after", "1");
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ error: "too_many_in_flight_bodies", message: err.message }));
          return;
        }
        if (err instanceof PayloadTooLargeError) {
          res.statusCode = 413;
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ error: "payload_too_large", message: "Request body exceeds 10 MB limit." }));
          return;
        }
        if (err instanceof InvalidPathError) {
          res.statusCode = 400;
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ error: "invalid_path", message: err.message }));
          return;
        }
        res.statusCode = 502;
        res.setHeader("content-type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ error: "agentguard_proxy_error", message: (err as Error).message }));
      } else if (!res.destroyed) {
        res.end();
      }
    }).finally(() => {
      activeHandlers = Math.max(0, activeHandlers - 1);
      if (serverClosed && activeHandlers === 0) resolveClose?.();
    });
  });

  async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (await handleInspectionRequest(req, res, config, store)) return;
    let rawTarget = String(req.url ?? "/");
    let rawPath: string;
    let query: string;
    if (/^https?:\/\//i.test(rawTarget)) {
      let absolute: URL;
      try { absolute = new URL(rawTarget); }
      catch { throw new InvalidPathError("Absolute-form request target is not a valid HTTP URL."); }
      if (absolute.origin !== target.origin || absolute.username || absolute.password || absolute.hash) {
        throw new InvalidPathError("Absolute-form request target must use the configured upstream origin without credentials or a fragment.");
      }
      const match = /^https?:\/\/[^/?#]+([^?#]*)(\?[^#]*)?$/i.exec(rawTarget);
      if (!match) throw new InvalidPathError("Absolute-form request target is malformed.");
      rawPath = match[1] || "/";
      query = match[2] || "";
    } else {
      const queryIndex = rawTarget.indexOf("?");
      rawPath = queryIndex >= 0 ? rawTarget.slice(0, queryIndex) : rawTarget;
      query = queryIndex >= 0 ? rawTarget.slice(queryIndex) : "";
    }
    const canonicalPath = canonicalizePath(rawPath);
    const forwardingPath = normalizePathForForwarding(rawPath);
    const isMcpPath = isMcpRoute(canonicalPath, config);
    // Reject unverified clients from headers alone, before they can occupy a body-read slot.
    const requestIdentity = config.requireVerifiedKeys === true ? classifyIdentity(req.headers, config) : undefined;
    if (requestIdentity !== undefined && requestIdentity !== "verified_agent") {
      const identity = requestIdentity;
      const agentId = computeAgentId(req.headers, identity, req.socket.remoteAddress, config);
      store.recordEvent({ ts: Date.now(), agentId, identity, method: req.method ?? "GET", path: canonicalPath, routeKey: (req.method ?? "GET").toUpperCase() + ":" + canonicalPath, verdict: "blocked", reason: "verified_identity_required", spendUsd: 0, detail: "A configured verified API key is required." });
      res.statusCode = 401;
      res.setHeader("connection", "close");
      res.setHeader("x-agentguard-verdict", "blocked");
      res.setHeader("x-agentguard-reason", "verified_identity_required");
      res.setHeader("content-type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ error: "verified_identity_required", message: "verified_identity_required", instruction_for_agent: "Request blocked by AgentGuard.", detail: "A configured verified API key is required." }));
      return;
    }
    const contentEncoding = String(req.headers["content-encoding"] ?? "identity").trim().toLowerCase() || "identity";
    if (isMcpPath && contentEncoding !== "identity") {
      req.resume();
      res.statusCode = 415;
      res.setHeader("content-type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ error: "unsupported_content_encoding", message: "MCP requests must use identity content encoding." }));
      return;
    }
    const bodyResult = await readBody(
      req,
      config.requestBodyIdleTimeoutMs ?? 15000,
      config.requestBodyTimeoutMs ?? 120000,
      bodyCapacity
    );
    try {
      const body = bodyResult.body;
      const decision = await evaluateRequest(
        {
          method: req.method ?? "GET",
          path: canonicalPath,
          fingerprintPath: forwardingPath,
          query,
          headers: req.headers,
          body,
          remoteAddress: req.socket.remoteAddress
        },
        config,
        store
      );

      if (shuttingDown || req.aborted || res.destroyed) {
        // This request has not reached the upstream. Release any write reservation
        // rather than leaving a pending record that would block a safe retry.
        if (decision.writeReservationId !== undefined) store.reconcileWrite(decision.writeReservationId, "released");
        store.recordEvent({ ts: Date.now(), agentId: decision.agentId, identity: decision.identity, method: req.method ?? "GET", path: canonicalPath, routeKey: decision.routeKey, verdict: "blocked", reason: "agentguard_shutting_down", spendUsd: 0 });
        if (!res.destroyed && !req.aborted && !res.headersSent) {
          res.statusCode = 503;
          res.setHeader("retry-after", "1");
          res.setHeader("x-agentguard-verdict", "blocked");
          res.setHeader("x-agentguard-reason", "agentguard_shutting_down");
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ error: "agentguard_shutting_down", message: "Request was not forwarded because AgentGuard shutdown began during validation.", not_forwarded: true }));
        }
        return;
      }

      if (decision.verdict === "blocked") {
        writeDecision(res, decision);
        return;
      }

      res.setHeader("x-agentguard-verdict", decision.verdict);
      res.setHeader("x-agentguard-reason", decision.reason);
      const outcome = await forward(req, res, target, body, config, canonicalPath, forwardingPath, query, decision.releaseWriteOn4xx === true, decision.upstreamTimeoutMs, activeUpstreams, bodyResult.release);
      if (decision.writeReservationId !== undefined) store.completeWrite(decision.writeReservationId, outcome);
    } finally {
      bodyResult.release();
    }
  }

  const pruneTimer = setInterval(() => {
    try { store.prune(Date.now() - PRUNE_AGE_MS); } catch { /* ignore */ }
  }, PRUNE_INTERVAL_MS);
  if (typeof pruneTimer.unref === "function") pruneTimer.unref();

  return {
    server,
    listen: () =>
      new Promise((resolve, reject) => {
        const host = config.listenHost ?? "127.0.0.1";
        const port = config.listenPort ?? 8080;
        const onError = (err: Error): void => reject(err);
        server.once("error", onError);
        server.listen(port, host, () => {
          server.removeListener("error", onError);
          const addr = server.address();
          resolve({ port: typeof addr === "object" && addr ? addr.port : port, host });
        });
      }),
    close: () => {
      if (closePromise) return closePromise;
      shuttingDown = true;
      clearInterval(pruneTimer);
      closePromise = new Promise((resolve) => {
        const finishClose = (): void => {
          if (!serverClosed || activeHandlers !== 0) return;
          clearTimeout(forceCloseTimer);
          resolve();
        };
        resolveClose = finishClose;
        // Drain active work first. If a client or upstream never finishes, settle
        // writes as uncertain and close sockets after a bounded grace period.
        const forceCloseTimer = setTimeout(() => {
          for (const upstream of activeUpstreams) upstream.destroy(new Error("AgentGuard shutdown grace period expired"));
          const anyServer = server as unknown as { closeAllConnections?: () => void };
          anyServer.closeAllConnections?.();
        }, SHUTDOWN_GRACE_PERIOD_MS);
        if (typeof forceCloseTimer.unref === "function") forceCloseTimer.unref();
        server.close(() => {
          serverClosed = true;
          finishClose();
        });
      });
      return closePromise;
    }
  };
}
