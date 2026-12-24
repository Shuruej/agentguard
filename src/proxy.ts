import * as http from "node:http";
import * as https from "node:https";
import { URL } from "node:url";
import type { AgentGuardConfig } from "./config.js";
import type { Store } from "./store.js";
import { evaluateRequest, handleInspectionRequest, writeDecision, PayloadTooLargeError } from "./guard.js";

const MAX_BODY_BYTES = 10 * 1024 * 1024;
const PRUNE_INTERVAL_MS = 60_000;
const PRUNE_AGE_MS = 24 * 60 * 60 * 1000;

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

function connectionTokens(headers: http.IncomingHttpHeaders): Set<string> { return new Set((headers.connection ?? "").split(",").map(v => v.trim().toLowerCase()).filter(Boolean)); }

function filterRequestHeaders(headers: http.IncomingHttpHeaders): Record<string, string | string[]> {
  const nominated = connectionTokens(headers);
  const out: Record<string, string | string[]> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    if (HOP_BY_HOP.has(lower) || nominated.has(lower) || lower === "host" || lower === "content-length") continue;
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

function readBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new PayloadTooLargeError());
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function forward(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  target: URL,
  body: Buffer,
  config: AgentGuardConfig,
  incoming: URL
): Promise<void> {
  return new Promise((resolve) => {
    const isHttps = target.protocol === "https:";
    const mod = isHttps ? https : http;
    const path = joinPaths(target.pathname, incoming.pathname) + incoming.search;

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
      timeout: config.upstreamTimeoutMs ?? 30000
    };

    const upstream = mod.request(options, (upRes) => {
      try {
        res.writeHead(upRes.statusCode ?? 502, filterResponseHeaders(upRes.headers));
      } catch {
        upRes.resume();
        resolve();
        return;
      }
      upRes.on("error", () => { res.end(); resolve(); });
      upRes.on("end", () => resolve());
      upRes.pipe(res);
    });

    upstream.on("timeout", () => upstream.destroy(new Error("upstream timeout")));
    upstream.on("error", (err) => {
      if (!res.headersSent) {
        res.statusCode = 502;
        res.setHeader("content-type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ error: "upstream_error", message: err.message }));
      } else {
        res.end();
      }
      resolve();
    });

    if (body && body.length > 0) upstream.write(body);
    upstream.end();
  });
}

export function createProxyServer(config: AgentGuardConfig, store: Store): ProxyHandle {
  const target = new URL(config.targetUrl);
  const server = http.createServer((req, res) => {
    void handleRequest(req, res).catch((err: unknown) => {
      if (!res.headersSent) {
        if (err instanceof PayloadTooLargeError) { res.statusCode = 413; res.setHeader("content-type", "application/json; charset=utf-8"); res.end(JSON.stringify({ error: "payload_too_large", message: "Request body exceeds 10 MB limit." })); return; }
        res.statusCode = 502;
        res.setHeader("content-type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ error: "agentguard_proxy_error", message: (err as Error).message }));
      } else {
        res.end();
      }
    });
  });

  async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (await handleInspectionRequest(req, res, config, store)) return;

    const body = await readBody(req);
    const decision = await evaluateRequest(
      {
        method: req.method ?? "GET",
        path: url.pathname,
        query: url.search,
        headers: req.headers,
        body,
        remoteAddress: req.socket.remoteAddress
      },
      config,
      store
    );

    if (decision.verdict === "blocked") {
      writeDecision(res, decision);
      return;
    }

    res.setHeader("x-agentguard-verdict", decision.verdict);
    res.setHeader("x-agentguard-reason", decision.reason);
    await forward(req, res, target, body, config, url);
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
    close: () =>
      new Promise((resolve) => {
        clearInterval(pruneTimer);
        server.close(() => resolve());
        const anyServer = server as unknown as { closeAllConnections?: () => void };
        if (typeof anyServer.closeAllConnections === "function") anyServer.closeAllConnections();
      })
  };
}
