import type { AgentGuardConfig } from "./config.js";
import type { Store, Identity, Verdict } from "./store.js";
import {
  classifyIdentity,
  computeAgentId,
  computePrincipalId,
  parseBody,
  isMcpLifecycle,
  isMcpToolsCall,
  tokenizePayload,
  jaccard,
  hashPayload,
  matchRoute,
  headerValue
} from "./detectors.js";
import { runValidation } from "./validators.js";

export interface GuardRequest {
  method: string;
  path: string;
  query: string;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer | null;
  remoteAddress?: string;
}

export interface GuardDecision {
  verdict: Verdict;
  identity: Identity;
  agentId: string;
  reason: string;
  status?: number;
  headers?: Record<string, string>;
  responseBody?: Record<string, unknown>;
  spendUsd: number;
  routeKey: string;
  detail?: string;
}

export interface AgentGuard {
  config: AgentGuardConfig;
  store: Store;
  evaluate: (req: GuardRequest, now?: number) => Promise<GuardDecision>;
  middleware: (req: any, res: any, next: () => void) => Promise<void>;
  handleInspection: (req: any, res: any) => Promise<boolean>;
}

export class PayloadTooLargeError extends Error { constructor(){ super("Request body exceeds 10 MB limit."); this.name="PayloadTooLargeError"; } }

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const INSTRUCTIONS: Record<string, string> = {
  budget_exceeded:
    "The daily budget for this agent has been exhausted. Stop making API calls until the budget resets at 00:00 UTC. Do not retry this request; return control to the user or wait until the next UTC day.",
  rate_limit_exceeded:
    "Rate limit exceeded for this route. Wait for the Retry-After period before sending another request. Do not retry immediately or in a tight loop.",
  semantic_loop_detected:
    "You appear to be repeating the same request with a very similar payload. Stop retrying. Use the results you already retrieved and choose a different action or a meaningfully different payload.",
  duplicate_write_blocked:
    "This identical write request was already accepted. Do not repeat it. Reuse the previous result, or include an Idempotency-Key header if a genuine retry is required.",
  validation_rejected:
    "This action requires explicit validation and was rejected. Do not retry automatically; adjust the request or ask a human to approve it."
};

const MESSAGES: Record<string, string> = {
  budget_exceeded: "Agent daily budget exceeded.",
  rate_limit_exceeded: "Per-route rate limit exceeded.",
  semantic_loop_detected: "Semantic loop detected: too many similar calls in the sliding window.",
  duplicate_write_blocked: "Duplicate write blocked: an identical payload was already accepted in the dedup window.",
  validation_rejected: "Request rejected by validation hook."
};

interface Violation {
  reason: string;
  status: number;
  retryAfterSec?: number;
  detail?: string;
}

function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

function violationToDecision(
  violation: Violation,
  identity: Identity,
  agentId: string,
  routeKey: string,
  verdict: Verdict
): GuardDecision {
  const headers: Record<string, string> = {};
  if (violation.retryAfterSec !== undefined) headers["Retry-After"] = String(violation.retryAfterSec);
  const responseBody: Record<string, unknown> = {
    error: violation.reason,
    message: MESSAGES[violation.reason] ?? violation.reason,
    instruction_for_agent: INSTRUCTIONS[violation.reason] ?? "Request blocked by AgentGuard."
  };
  if (violation.retryAfterSec !== undefined) responseBody.retry_after_sec = violation.retryAfterSec;
  if (violation.detail) responseBody.detail = violation.detail;
  return {
    verdict,
    identity,
    agentId,
    reason: violation.reason,
    status: violation.status,
    headers,
    responseBody,
    spendUsd: 0,
    routeKey,
    detail: violation.detail
  };
}

export async function evaluateRequest(
  req: GuardRequest,
  config: AgentGuardConfig,
  store: Store,
  now: number = Date.now()
): Promise<GuardDecision> {
  const identity = classifyIdentity(req.headers, config);
  const agentId = computeAgentId(req.headers, identity, req.remoteAddress, config);
  const principalId = computePrincipalId(req.headers, identity, req.remoteAddress);
  const contentType = headerValue(req.headers, "content-type");
  const body = parseBody(req.body, contentType);
  const route = matchRoute(req.method, req.path, config.routes ?? []);
  const routeKey = route
    ? `${(route.method ?? "*").toUpperCase()}:${route.path}`
    : `${req.method.toUpperCase()}:${req.path}`;

  const mcpEnabled = config.mcp?.enabled !== false;
  const mcpLifecycle = mcpEnabled && isMcpLifecycle(body);
  const toolsCall = mcpEnabled && isMcpToolsCall(body);

  const isMutating = MUTATING_METHODS.has(req.method.toUpperCase()) || toolsCall;
  const tokens = tokenizePayload(body, req.query);
  const idemKey = headerValue(req.headers, "idempotency-key");
  const payloadHash = isMutating ? hashPayload(body) : "";
  const cost = route?.costPerCallUsd ?? 0;
  const day = utcDay(now);

  let violation: Violation | null = null;

  let reservation: ReturnType<Store["reserveRequest"]> | null = null;
  let reservedSpend = false;
  if (config.mode !== "enforce" && typeof config.dailyBudgetUsd === "number") {
    const spentToday = store.getSpend(principalId, day);
    const spentMicro = Math.round(spentToday * 1_000_000);
    const costMicro = Math.round(cost * 1_000_000);
    const limitMicro = Math.round(config.dailyBudgetUsd * 1_000_000);
    if (spentMicro >= limitMicro || spentMicro + costMicro > limitMicro) {
      violation = { reason: "budget_exceeded", status: 429, retryAfterSec: 3600,
        detail: `spent=${spentToday.toFixed(6)} budget=${config.dailyBudgetUsd} cost=${cost}` };
    }
  }

  if (config.mode !== "enforce" && !violation && !mcpLifecycle && route && typeof route.maxPerWindow === "number") {
    const windowSec = route.windowSec ?? config.windowSec ?? 60;
    const since = now - windowSec * 1000;
    const count = store.countRateHits(principalId, routeKey, since);
    if (count >= route.maxPerWindow) violation = {
      reason: "rate_limit_exceeded", status: 429,
      retryAfterSec: Math.max(1, Math.ceil(windowSec)),
      detail: `count=${count} max=${route.maxPerWindow} windowSec=${windowSec}`
    };
  }
  if (!violation && !mcpLifecycle && tokens.length > 0) {
    const windowSec = config.windowSec ?? 60;
    const maxSimilar = config.maxSimilarCalls ?? 3;
    const threshold = config.similarityThreshold ?? 0.8;
    const since = now - windowSec * 1000;
    const previous = store.getLoopEvents(principalId, routeKey, since);
    let similar = 0;
    for (const entry of previous) {
      if (jaccard(tokens, entry.tokens) >= threshold) similar++;
    }
    if (similar >= maxSimilar) {
      violation = {
        reason: "semantic_loop_detected",
        status: 429,
        retryAfterSec: Math.max(1, Math.ceil(windowSec)),
        detail: `similar=${similar} maxSimilar=${maxSimilar} threshold=${threshold}`
      };
    }
  }

  if (config.mode !== "enforce" && !violation && isMutating && !mcpLifecycle && !idemKey) {
    const windowSec = config.writeDedupWindowSec ?? 60;
    const since = now - windowSec * 1000;
    if (store.hasWrite(principalId, routeKey, payloadHash, since)) {
      violation = {
        reason: "duplicate_write_blocked",
        status: 409,
        detail: `routeKey=${routeKey}`
      };
    }
  }

  if (config.mode === "enforce" && !violation) {
    const windowSec = route?.windowSec ?? config.windowSec ?? 60;
    reservation = store.reserveRequest({
      principalId, day, amountUsd: cost, budgetLimitUsd: config.dailyBudgetUsd,
      routeKey: !mcpLifecycle ? routeKey : undefined,
      rateLimit: (!mcpLifecycle && route && typeof route.maxPerWindow === "number") ? route.maxPerWindow : undefined,
      rateSinceTs: now - windowSec * 1000, ts: now,
      payloadHash: (isMutating && !mcpLifecycle && !idemKey) ? payloadHash : undefined,
      writeSinceTs: now - (config.writeDedupWindowSec ?? 60) * 1000
    });
    reservedSpend = reservation.spendReserved;
    if (!reservation.ok) {
      const reason = reservation.reason ?? "budget_exceeded";
      violation = {
        reason, status: reason === "duplicate_write_blocked" ? 409 : 429,
        retryAfterSec: reason === "duplicate_write_blocked" ? undefined :
          reason === "rate_limit_exceeded" ? Math.max(1, Math.ceil(windowSec)) : 3600,
        detail: reason === "rate_limit_exceeded"
          ? `count=${reservation.count ?? 0} max=${route?.maxPerWindow ?? 0} windowSec=${windowSec}`
          : reason === "duplicate_write_blocked" ? `routeKey=${routeKey}` : `budget reservation rejected cost=${cost}`
      };
      reservation = null;
    }
  }

  if (!violation && route?.validation) {
    const result = await runValidation(route.validation, {
      routePath: route.path,
      method: req.method,
      path: req.path,
      agentId,
      identity,
      headers: req.headers,
      body: body.json,
      bodyText: body.raw ? body.raw.toString("utf8") : "",
      ts: now
    });
    if (!result.allow) {
      violation = {
        reason: "validation_rejected",
        status: 403,
        detail: result.detail ?? result.reason
      };
    }
  }

  const applyState = (): void => {
    if (!mcpLifecycle) {
      if (config.mode !== "enforce") store.addRateHit(principalId, routeKey, now);
      if (tokens.length > 0) store.addLoopEvent(principalId, routeKey, tokens, now);
    }
    if (config.mode !== "enforce" && isMutating && !mcpLifecycle && !idemKey) store.addWrite(principalId, routeKey, payloadHash, now);
    if (cost > 0 && config.mode !== "enforce") store.addSpend(principalId, day, cost);
  };

  if (violation) {
    if (config.mode === "enforce") {
      if (reservation) store.rollbackRequest(reservation, principalId, day, cost);
      else if (reservedSpend) store.refundSpend(principalId, day, cost);
      store.recordEvent({
        ts: now, agentId, identity, method: req.method, path: req.path, routeKey,
        verdict: "blocked", reason: violation.reason, spendUsd: 0, detail: violation.detail
      });
      return violationToDecision(violation, identity, agentId, routeKey, "blocked");
    }

    store.recordEvent({
      ts: now, agentId, identity, method: req.method, path: req.path, routeKey,
      verdict: "would_block", reason: violation.reason, spendUsd: cost, detail: violation.detail
    });
    applyState();
    return {
      verdict: "would_block", identity, agentId, reason: violation.reason,
      spendUsd: cost, routeKey, detail: violation.detail
    };
  }

  store.recordEvent({
    ts: now, agentId, identity, method: req.method, path: req.path, routeKey,
    verdict: "allowed", reason: "allowed", spendUsd: cost
  });
  applyState();

  return { verdict: "allowed", identity, agentId, reason: "allowed", spendUsd: cost, routeKey };
}

export function writeDecision(res: any, decision: GuardDecision): void {
  res.statusCode = decision.status ?? 403;
  for (const [key, value] of Object.entries(decision.headers ?? {})) res.setHeader(key, value);
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("x-agentguard-verdict", decision.verdict);
  res.setHeader("x-agentguard-reason", decision.reason);
  res.end(JSON.stringify(decision.responseBody ?? { error: decision.reason }));
}

function isInspectionAllowed(req: any, config: AgentGuardConfig): boolean {
  if (config.inspectionToken && config.inspectionToken.length > 0) {
    return headerValue(req.headers ?? {}, "x-agentguard-token") === config.inspectionToken;
  }
  const addr: string = req.socket?.remoteAddress ?? "";
  return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
}

export async function handleInspectionRequest(
  req: any,
  res: any,
  config: AgentGuardConfig,
  store: Store
): Promise<boolean> {
  const url = new URL(req.url ?? "/", "http://localhost");
  const pathname = url.pathname;
  if (!pathname.startsWith("/__agentguard/")) return false;

  const json = (status: number, payload: unknown): void => {
    res.statusCode = status;
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.end(JSON.stringify(payload));
  };

  if (!isInspectionAllowed(req, config)) {
    json(401, {
      error: "unauthorized",
      message: "Inspection endpoint requires a valid x-agentguard-token header (or localhost when unset)."
    });
    return true;
  }

  if (pathname === "/__agentguard/health") {
    json(200, { ok: true, name: "agentguard", version: "1.0.0", mode: config.mode, uptimeSec: Math.round(process.uptime()) });
    return true;
  }
  if (pathname === "/__agentguard/stats") {
    json(200, store.getStats());
    return true;
  }
  if (pathname === "/__agentguard/events") {
    const rawLimit = Number(url.searchParams.get("limit") ?? "50");
    const limit = Number.isFinite(rawLimit) ? Math.min(1000, Math.max(1, Math.floor(rawLimit))) : 50;
    json(200, { events: store.getEvents(limit) });
    return true;
  }

  json(404, { error: "not_found", path: pathname });
  return true;
}

async function readStream(req: any): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    if (!req || typeof req.on !== "function") return resolve(null);
    if (req.readableEnded) return resolve(Buffer.alloc(0));
    const chunks: Buffer[] = [];
    let total = 0;
    let done = false;
    const finish = (value: Buffer | null): void => {
      if (done) return;
      done = true;
      resolve(value);
    };
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > 10 * 1024 * 1024) { done = true; reject(new PayloadTooLargeError()); req.resume(); return; }
      chunks.push(chunk);
    });
    req.on("end", () => finish(Buffer.concat(chunks)));
    req.on("error", (err: Error) => { if (!done) { done = true; reject(err); } });
    req.on("close", () => finish(Buffer.concat(chunks)));
  });
}

async function bodyFromMiddleware(req: any): Promise<Buffer | null> {
  if (req.body !== undefined && req.body !== null) {
    if (Buffer.isBuffer(req.body)) return req.body;
    if (typeof req.body === "string") return Buffer.from(req.body);
    try {
      return Buffer.from(JSON.stringify(req.body));
    } catch {
      return null;
    }
  }
  if (req.rawBody && Buffer.isBuffer(req.rawBody)) return req.rawBody;
  return await readStream(req);
}

export function createAgentGuard(config: AgentGuardConfig, store: Store): AgentGuard {
  const evaluate = (req: GuardRequest, now?: number): Promise<GuardDecision> =>
    evaluateRequest(req, config, store, now);
  const handleInspection = (req: any, res: any): Promise<boolean> =>
    handleInspectionRequest(req, res, config, store);

  const middleware = async (req: any, res: any, next: () => void): Promise<void> => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (await handleInspection(req, res)) return;

    let body: Buffer | null;
    try { body = await bodyFromMiddleware(req); } catch (err) {
      if (err instanceof PayloadTooLargeError) { res.statusCode=413; res.setHeader("content-type","application/json; charset=utf-8"); res.end(JSON.stringify({error:"payload_too_large",message:"Request body exceeds 10 MB limit."})); return; }
      throw err;
    }
    if (req && req.body === undefined && body !== null) {
      req.body = body;
    }

    const decision = await evaluate({
      method: req.method ?? "GET",
      path: url.pathname,
      query: url.search,
      headers: req.headers ?? {},
      body,
      remoteAddress: req.socket?.remoteAddress
    });

    if (decision.verdict === "blocked") {
      writeDecision(res, decision);
      return;
    }
    try {
      res.setHeader("x-agentguard-verdict", decision.verdict);
      res.setHeader("x-agentguard-reason", decision.reason);
    } catch {
      // headers already sent
    }
    next();
  };

  return { config, store, evaluate, middleware, handleInspection };
}

export { createSqliteStore } from "./store.js";
export type { Store, Identity, Verdict } from "./store.js";
export { loadConfig, validateConfig, defaultConfig } from "./config.js";
export type { AgentGuardConfig, RouteConfig, ValidationConfig } from "./config.js";
