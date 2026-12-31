import type { AgentGuardConfig } from "./config.js";
import { readFileSync, writeFileSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { timingSafeEqual, randomUUID } from "node:crypto";
import type { Store, Identity, Verdict } from "./store.js";
import {
  classifyIdentity,
  computeAgentId,
  computePrincipalId,
  parseBody,
  isMcpLifecycle,
  isMcpReadOnlyMethod,
  isMcpToolsCall,
  tokenizePayload,
  jaccard,
  hashWriteRequest,
  JsonNestingError,
  DuplicateJsonKeyError,
  validateMcpJsonBody,
  hasAmbiguousSecurityHeaders,
  canonicalizePath,
  normalizePathForForwarding,
  matchRoute,
  headerValue,
  hasConflictingApiCredentials
} from "./detectors.js";
import { runValidation } from "./validators.js";

export interface GuardRequest {
  method: string;
  path: string;
  /** Normalized path with caller casing, used only for upstream write fingerprints. */
  fingerprintPath?: string;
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
  writeReservationId?: number;
  releaseWriteOn4xx?: boolean;
  upstreamTimeoutMs?: number;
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

function isReadOnlyMcpToolCall(body: ReturnType<typeof parseBody>, readOnlyTools: readonly string[] | undefined): boolean {
  if (!readOnlyTools?.length || !body.isJson || !body.json || typeof body.json !== "object" || Array.isArray(body.json)) return false;
  const request = body.json as Record<string, unknown>;
  if (request.jsonrpc !== "2.0" || request.method !== "tools/call" || !request.params || typeof request.params !== "object" || Array.isArray(request.params)) return false;
  const toolName = (request.params as Record<string, unknown>).name;
  return typeof toolName === "string" && readOnlyTools.includes(toolName);
}

export function isMcpRoute(path: string, config: AgentGuardConfig): boolean {
  if (config.mcp?.enabled === false) return false;
  return (config.mcp?.paths ?? ["/mcp"]).some(pattern => pattern.endsWith("*") ? path.startsWith(pattern.slice(0,-1)) : path === pattern);
}

const INSTRUCTIONS: Record<string, string> = {
  budget_exceeded:
    "The daily budget for this agent has been exhausted. Stop making API calls until the budget resets at 00:00 UTC. Do not retry this request; return control to the user or wait until the next UTC day.",
  rate_limit_exceeded:
    "Rate limit exceeded for this route. Wait for the Retry-After period before sending another request. Do not retry immediately or in a tight loop.",
  json_nesting_limit_exceeded: "The JSON body is nested too deeply to be safely fingerprinted. Reduce its nesting and retry.",
  mcp_duplicate_json_keys: "The MCP JSON request contains duplicate object keys. Send an unambiguous JSON-RPC message.",
  ambiguous_security_headers: "Send exactly one value for each credential and Idempotency-Key header.",
  semantic_loop_detected:
    "You appear to be repeating the same request with a very similar payload. Stop retrying. Use the results you already retrieved and choose a different action or a meaningfully different payload.",
  duplicate_write_blocked:
    "This write is pending, committed, or uncertain. Do not retry automatically. Reconcile the upstream outcome first; an Idempotency-Key does not bypass duplicate protection.",
  idempotency_key_conflict:
    "This Idempotency-Key was already used with a different payload. Use a new key for a genuinely different operation.",
  validation_rejected:
    "This action requires explicit validation and was rejected. Do not retry automatically; adjust the request or ask a human to approve it.",
  conflicting_auth_headers: "Conflicting API credentials were supplied. Remove the ambiguous credential header and retry once.",
  mcp_invalid_json: "The MCP request body is not valid UTF-8 JSON. Send one valid JSON-RPC request at a time."
};

const MESSAGES: Record<string, string> = {
  budget_exceeded: "Agent daily budget exceeded.",
  rate_limit_exceeded: "Per-route rate limit exceeded.",
  json_nesting_limit_exceeded: "JSON nesting exceeds the safe canonicalization limit.",
  mcp_duplicate_json_keys: "Duplicate JSON object keys are not accepted on MCP routes.",
  semantic_loop_detected: "Semantic loop detected: too many similar calls in the sliding window.",
  duplicate_write_blocked: "Duplicate write blocked: an identical payload is pending, committed, or uncertain in the dedup window.",
  idempotency_key_conflict: "Idempotency-Key conflict: this key was already used with a different payload.",
  default_policy_denied: "No route policy matched and defaultPolicy is deny.",
  validation_rejected: "Request rejected by validation hook.",
  conflicting_auth_headers: "Conflicting API credentials were supplied. Send one credential or the same credential in both headers.",
  ambiguous_security_headers: "Duplicate credential or idempotency headers were rejected as ambiguous.",
  mcp_invalid_json: "MCP endpoints accept UTF-8 JSON request bodies only."
};

interface Violation {
  reason: string;
  status: number;
  retryAfterSec?: number;
  detail?: string;
  state?: string;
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
  const responseBody: Record<string, unknown> = violation.reason === "mcp_batch_not_supported"
    ? { error: "mcp_batch_not_supported", instruction_for_agent: "Send one JSON-RPC request at a time; batch arrays are disabled." }
    : {
        error: violation.reason,
        message: MESSAGES[violation.reason] ?? violation.reason,
        instruction_for_agent: INSTRUCTIONS[violation.reason] ?? "Request blocked by AgentGuard."
      };
  if (violation.retryAfterSec !== undefined) responseBody.retry_after_sec = violation.retryAfterSec;
  if (violation.detail) responseBody.detail = violation.detail;
  if (violation.state) responseBody.state = violation.state;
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
  const canonicalPath = canonicalizePath(req.path);
  const route = matchRoute(req.method, canonicalPath, config.routes ?? []);
  const mcpEnabled = config.mcp?.enabled !== false;
  const mcpRoute = isMcpRoute(canonicalPath, config);
  // Parse into an object only where protocol classification or a validation hook needs it.
  // Ordinary HTTP writes still receive lossless canonical fingerprinting from raw bytes.
  const body = parseBody(req.body, contentType, mcpRoute || Boolean(route?.validation));
  let protocolViolation: Violation | null = null;
  if (mcpRoute && body.isJson) {
    try { validateMcpJsonBody(body); }
    catch (error) {
      if (error instanceof JsonNestingError) protocolViolation = { reason: "json_nesting_limit_exceeded", status: 400 };
      else if (error instanceof DuplicateJsonKeyError) protocolViolation = { reason: "mcp_duplicate_json_keys", status: 400 };
      else throw error;
    }
  }
  const routeKey = route
    ? `${(route.method ?? "*").toUpperCase()}:${route.path}`
    : `${req.method.toUpperCase()}:${canonicalPath}`;

  // JSON-RPC lifecycle exemptions apply only on configured MCP routes. A REST
  // endpoint must never gain an exemption by sending an MCP-shaped payload.
  const mcpSessionTermination = mcpEnabled && mcpRoute && req.method.toUpperCase() === "DELETE" && Boolean(headerValue(req.headers, "mcp-session-id")?.trim());
  const mcpLifecycle = mcpEnabled && mcpRoute && (isMcpLifecycle(body) || mcpSessionTermination);
  // A POST-only MCP route still supplies the rate cap for DELETE session
  // lifecycle requests at the same MCP path.
  const lifecycleRateRoute = mcpLifecycle ? (route ?? matchRoute("POST", canonicalPath, config.routes ?? [])) : route;
  const lifecycleRateRouteKey = lifecycleRateRoute
    ? `${(lifecycleRateRoute.method ?? "*").toUpperCase()}:${lifecycleRateRoute.path}`
    : routeKey;
  const toolsCall = mcpEnabled && mcpRoute && isMcpToolsCall(body);
  const readOnlyToolCall = toolsCall && isReadOnlyMcpToolCall(body, config.mcp?.readOnlyTools);
  const readOnlyMcpMethod = mcpEnabled && mcpRoute && isMcpReadOnlyMethod(body);

  // MCP tools are writes by default. Only an operator-configured exact tool-name allowlist
  // may opt a tools/call out of duplicate-write protection.
  const isMutating = mcpRoute
    ? (toolsCall ? !readOnlyToolCall : readOnlyMcpMethod ? false : MUTATING_METHODS.has(req.method.toUpperCase()))
    : MUTATING_METHODS.has(req.method.toUpperCase()) && route?.readOnly !== true;
  const shouldDetectSemanticLoop = config.loopDetectionEnabled !== false && !readOnlyToolCall && (route?.semanticLoopDetection ?? false);
  const shouldDeduplicateWrite = config.writeDedupEnabled !== false && isMutating;
  const tokens = shouldDetectSemanticLoop ? tokenizePayload(body, req.query) : [];
  const idemKey = headerValue(req.headers, "idempotency-key")?.trim() || undefined;
  let payloadHash = "";
  let violation: Violation | null = protocolViolation;
  if (shouldDeduplicateWrite && !violation) {
    try { payloadHash = hashWriteRequest(body, req.method, req.fingerprintPath ?? canonicalPath, req.query); }
    catch (error) {
      if (error instanceof JsonNestingError) violation = { reason: "json_nesting_limit_exceeded", status: 400 };
      else throw error;
    }
  }
  const cost = route?.costPerCallUsd ?? 0;
  const day = utcDay(now);

  if (violation) {
    // Preserve the explicit payload-complexity rejection below.
  } else if (config.requireVerifiedKeys === true && identity !== "verified_agent") {
    violation = { reason: "verified_identity_required", status: 401, detail: "A configured verified API key is required." };
  } else if (hasAmbiguousSecurityHeaders(req.headers)) {
    violation = { reason: "ambiguous_security_headers", status: 400 };
  } else if (hasConflictingApiCredentials(req.headers)) {
    violation = { reason: "conflicting_auth_headers", status: 400 };
  } else if (mcpEnabled && mcpRoute && req.method.toUpperCase() === "POST" && req.body && req.body.length > 0 && !body.isJson) {
    violation = { reason: "mcp_invalid_json", status: 400 };
  } else if (mcpEnabled && mcpRoute && Array.isArray(body.json)) {
    violation = { reason: "mcp_batch_not_supported", status: 400 };
  } else if (!route && config.defaultPolicy === "deny") {
    violation = { reason: "default_policy_denied", status: 403, detail: `No route policy matched ${canonicalPath}` };
  }

  let reservation: ReturnType<Store["reserveRequest"]> | null = null;
  let reservedSpend = false;
  if (config.mode !== "enforce" && !violation && typeof config.dailyBudgetUsd === "number") {
    const spentToday = store.getSpend(principalId, day);
    const spentMicro = Math.round(spentToday * 1_000_000);
    const costMicro = Math.round(cost * 1_000_000);
    const limitMicro = Math.round(config.dailyBudgetUsd * 1_000_000);
    if (spentMicro >= limitMicro || spentMicro + costMicro > limitMicro) {
      violation = { reason: "budget_exceeded", status: 429, retryAfterSec: 3600,
        detail: `spent=${spentToday.toFixed(6)} budget=${config.dailyBudgetUsd} cost=${cost}` };
    }
  }

  if (config.mode !== "enforce" && !violation && lifecycleRateRoute && typeof lifecycleRateRoute.maxPerWindow === "number") {
    const windowSec = lifecycleRateRoute.windowSec ?? config.windowSec ?? 60;
    const since = now - windowSec * 1000;
    const count = store.countRateHits(principalId, lifecycleRateRouteKey, since);
    if (count >= lifecycleRateRoute.maxPerWindow) violation = {
      reason: "rate_limit_exceeded", status: 429,
      retryAfterSec: Math.max(1, Math.ceil(windowSec)),
      detail: `count=${count} max=${lifecycleRateRoute.maxPerWindow} windowSec=${windowSec}`
    };
  }
  // An explicitly allowlisted MCP read-only tool is safe to repeat with different arguments.
  // Keep rate limits, budgets and validation active; only skip semantic-loop classification.
  if (!violation && !mcpLifecycle && shouldDetectSemanticLoop && tokens.length > 0) {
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

  if (config.mode !== "enforce" && !violation && shouldDeduplicateWrite && !mcpLifecycle) {
    const windowSec = config.writeDedupWindowSec ?? 60;
    const since = now - windowSec * 1000;
    const existing = store.checkWrite(principalId, routeKey, payloadHash, since, idemKey);
    if (existing.reason) {
      violation = {
        reason: existing.reason,
        status: existing.reason === "idempotency_key_conflict" ? 422 : 409,
        detail: existing.reason === "idempotency_key_conflict" ? "The Idempotency-Key was already used with a different payload." : `routeKey=${routeKey} state=${existing.state ?? "committed"}`,
        state: existing.state
      };
    }
  }

  if (config.mode === "enforce" && !violation) {
    const windowSec = lifecycleRateRoute?.windowSec ?? config.windowSec ?? 60;
    reservation = store.reserveRequest({
      principalId, day, amountUsd: cost, budgetLimitUsd: config.dailyBudgetUsd,
      routeKey: lifecycleRateRouteKey,
      rateLimit: lifecycleRateRoute && typeof lifecycleRateRoute.maxPerWindow === "number" ? lifecycleRateRoute.maxPerWindow : undefined,
      rateSinceTs: now - windowSec * 1000, ts: now,
      payloadHash: (shouldDeduplicateWrite && !mcpLifecycle) ? payloadHash : undefined,
      writeSinceTs: now - (config.writeDedupWindowSec ?? 60) * 1000,
      idempotencyKey: idemKey
    });
    reservedSpend = reservation.spendReserved;
    if (!reservation.ok) {
      const reason = reservation.reason ?? "budget_exceeded";
      violation = {
        reason, status: reason === "duplicate_write_blocked" ? 409 : reason === "idempotency_key_conflict" ? 422 : 429,
        retryAfterSec: reason === "duplicate_write_blocked" || reason === "idempotency_key_conflict" ? undefined :
          reason === "rate_limit_exceeded" ? Math.max(1, Math.ceil(windowSec)) : 3600,
        detail: reason === "rate_limit_exceeded"
          ? `count=${reservation.count ?? 0} max=${route?.maxPerWindow ?? 0} windowSec=${windowSec}`
          : reason === "duplicate_write_blocked" ? `routeKey=${routeKey} state=${reservation.writeState ?? "committed"}`
          : reason === "idempotency_key_conflict" ? "Idempotency-Key was reused with a different payload."
          : `budget reservation rejected cost=${cost}`,
        state: reservation.writeState
      };
      reservation = null;
    }
  }

  if (!violation && route?.validation) {
    const result = await runValidation(route.validation, {
      routePath: route.path,
      method: req.method,
      path: canonicalPath,
      agentId,
      identity,
      headers: req.headers,
      body: body.json,
      bodyText: body.raw ? body.raw.toString("utf8") : "",
      bodyBase64: body.raw ? body.raw.toString("base64") : null,
      contentType: contentType ?? "",
      query: req.query,
      ts: now
    }, config.webhookAllowedOrigins ?? []);
    if (!result.allow) {
      violation = {
        reason: "validation_rejected",
        status: 403,
        detail: result.detail ?? result.reason
      };
    }
  }

  const applyState = (): void => {
    if (config.mode !== "enforce") store.addRateHit(principalId, lifecycleRateRouteKey, now);
    if (!mcpLifecycle && shouldDetectSemanticLoop && tokens.length > 0) store.addLoopEvent(principalId, routeKey, tokens, now);
    if (config.mode !== "enforce" && shouldDeduplicateWrite && !mcpLifecycle) store.addWrite(principalId, routeKey, payloadHash, now, idemKey);
    if (cost > 0 && config.mode !== "enforce") store.addSpend(principalId, day, cost);
  };

  if (violation) {
    if (config.mode === "enforce" || ["mcp_batch_not_supported", "mcp_invalid_json", "mcp_duplicate_json_keys", "json_nesting_limit_exceeded", "ambiguous_security_headers", "conflicting_auth_headers", "verified_identity_required"].includes(violation.reason)) {
      if (reservation) store.rollbackRequest(reservation, principalId, day, cost);
      else if (reservedSpend) store.refundSpend(principalId, day, cost);
      store.recordEvent({
        ts: now, agentId, identity, method: req.method, path: canonicalPath, routeKey,
        verdict: "blocked", reason: violation.reason, spendUsd: 0, detail: violation.detail
      });
      return violationToDecision(violation, identity, agentId, routeKey, "blocked");
    }

    store.recordEvent({
      ts: now, agentId, identity, method: req.method, path: canonicalPath, routeKey,
      verdict: "would_block", reason: violation.reason, spendUsd: cost, detail: violation.detail
    });
    applyState();
    return {
      verdict: "would_block", identity, agentId, reason: violation.reason,
      spendUsd: cost, routeKey, detail: violation.detail, upstreamTimeoutMs: route?.upstreamTimeoutMs
    };
  }

  store.recordEvent({
    ts: now, agentId, identity, method: req.method, path: canonicalPath, routeKey,
    verdict: "allowed", reason: "allowed", spendUsd: cost
  });
  applyState();

  return { verdict: "allowed", identity, agentId, reason: "allowed", spendUsd: cost, routeKey, writeReservationId: reservation?.writeId, releaseWriteOn4xx: route?.releaseWriteOn4xx === true, upstreamTimeoutMs: route?.upstreamTimeoutMs };
}

export function writeDecision(res: any, decision: GuardDecision): void {
  res.statusCode = decision.status ?? 403;
  for (const [key, value] of Object.entries(decision.headers ?? {})) res.setHeader(key, value);
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("x-agentguard-verdict", decision.verdict);
  res.setHeader("x-agentguard-reason", decision.reason);
  res.end(JSON.stringify(decision.responseBody ?? { error: decision.reason }));
}

function constantTimeStringEqual(candidate: string | undefined, expected: string): boolean {
  if (candidate === undefined) return false;
  const candidateBytes = Buffer.from(candidate, "utf8");
  const expectedBytes = Buffer.from(expected, "utf8");
  if (candidateBytes.length !== expectedBytes.length) return false;
  return timingSafeEqual(candidateBytes, expectedBytes);
}

function persistInspectionConfig(configPath: string, config: Record<string, unknown>): void {
  const tempPath = join(dirname(configPath), ".agentguard-config-" + randomUUID() + ".tmp");
  try {
    writeFileSync(tempPath, JSON.stringify(config, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
    renameSync(tempPath, configPath);
  } catch (error) {
    try { rmSync(tempPath, { force: true }); } catch { /* best-effort temporary-file cleanup */ }
    throw error;
  }
}

function isInspectionAllowed(req: any, config: AgentGuardConfig): boolean {
  const expected = config.inspectionToken;
  if (!expected) return false;
  return constantTimeStringEqual(headerValue(req.headers ?? {}, "x-agentguard-token"), expected);
}

export async function handleInspectionRequest(
  req: any,
  res: any,
  config: AgentGuardConfig,
  store: Store
): Promise<boolean> {
  const url = new URL(req.url ?? "/", "http://localhost");
  let pathname: string;
  try { pathname = canonicalizePath(url.pathname); } catch { return false; }
  if (!pathname.startsWith("/__agentguard/")) return false;

  const json = (status: number, payload: unknown): void => {
    res.statusCode = status;
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.end(JSON.stringify(payload));
  };

  if (!isInspectionAllowed(req, config)) {
    json(401, {
      error: "unauthorized",
      message: "Inspection endpoint requires a valid x-agentguard-token header; unauthenticated local access is disabled."
    });
    return true;
  }

  if (pathname === "/__agentguard/health") {
    json(200, { ok: true, name: "agentguard", version: "1.0.0-rc.3", nodeVersion: process.version, mode: config.mode, uptimeSec: Math.round(process.uptime()) });
    return true;
  }

  if (pathname === "/__agentguard/policy") {
    if (req.method === "GET") {
      json(200, { mode: config.mode, defaultPolicy: config.defaultPolicy ?? "allow",
        loopDetection: { enabled: config.loopDetectionEnabled !== false, threshold: config.similarityThreshold ?? 0.8, windowSeconds: config.windowSec ?? 60, maxSimilarCalls: config.maxSimilarCalls ?? 3 },
        writeDedup: { enabled: config.writeDedupEnabled !== false, ttlSeconds: config.writeDedupWindowSec ?? 60 },
        dailyBudgetUsd: config.dailyBudgetUsd ?? null, routes: config.routes ?? [], mcp: config.mcp ?? { enabled: true, paths: ["/mcp"], readOnlyTools: [] } });
      return true;
    }
    if (req.method === "PATCH") {
      const raw = await readStream(req); let patch: any;
      try { patch = JSON.parse((raw ?? Buffer.alloc(0)).toString("utf8")); } catch { json(400,{error:"invalid_json"}); return true; }
      const allowed = ["loopDetection", "writeDedup"];
      if (!patch || typeof patch !== "object" || Array.isArray(patch) || Object.keys(patch).length === 0 ||
          Object.keys(patch).some(k => !allowed.includes(k)) ||
          (patch.loopDetection !== undefined && (!patch.loopDetection || typeof patch.loopDetection !== "object" || Array.isArray(patch.loopDetection) || typeof patch.loopDetection.enabled !== "boolean" || Object.keys(patch.loopDetection).some(k => k !== "enabled"))) ||
          (patch.writeDedup !== undefined && (!patch.writeDedup || typeof patch.writeDedup !== "object" || Array.isArray(patch.writeDedup) || typeof patch.writeDedup.enabled !== "boolean" || Object.keys(patch.writeDedup).some(k => k !== "enabled")))) {
        json(400,{error:"invalid_policy_patch",message:"Only loopDetection.enabled and writeDedup.enabled boolean fields are supported."}); return true;
      }
      const configPath = process.env.AGENTGUARD_CONFIG_PATH;
      if (!configPath) { json(503,{error:"config_path_unavailable"}); return true; }
      try {
        const current = JSON.parse(readFileSync(configPath,"utf8").replace(/^\uFEFF/,""));
        if (patch.loopDetection) current.loopDetectionEnabled = patch.loopDetection.enabled;
        if (patch.writeDedup) current.writeDedupEnabled = patch.writeDedup.enabled;
        persistInspectionConfig(configPath, current);
        if (patch.loopDetection) config.loopDetectionEnabled = patch.loopDetection.enabled;
        if (patch.writeDedup) config.writeDedupEnabled = patch.writeDedup.enabled;
        json(200,{ok:true,persisted:true,policy:{loopDetection:{enabled:config.loopDetectionEnabled !== false},writeDedup:{enabled:config.writeDedupEnabled !== false}}});
      } catch { json(500,{error:"policy_persist_failed",message:"Unable to persist policy settings. Check service logs."}); }
      return true;
    }
    json(405,{error:"method_not_allowed"}); return true;
  }
  if (pathname === "/__agentguard/mode" && req.method === "POST") {
    const raw = await readStream(req); let body:any;
    try { body=JSON.parse((raw ?? Buffer.alloc(0)).toString("utf8")); } catch { json(400,{error:"invalid_json"}); return true; }
    if (!body || (body.mode !== "observe" && body.mode !== "enforce") || Object.keys(body).some(k=>k!=="mode")) {
      json(400,{error:"invalid_mode",message:"mode must be observe or enforce"}); return true;
    }
    const configPath=process.env.AGENTGUARD_CONFIG_PATH;
    if (!configPath) { json(503,{error:"config_path_unavailable"}); return true; }
    try {
      const current=JSON.parse(readFileSync(configPath,"utf8").replace(/^\uFEFF/,""));
      current.mode=body.mode;
      persistInspectionConfig(configPath, current);
      config.mode=body.mode;
      json(200,{ok:true,persisted:true,mode:config.mode});
    } catch { json(500,{error:"mode_persist_failed",message:"Unable to persist mode settings. Check service logs."}); }
    return true;
  }
  if (pathname === "/__agentguard/policies/reload" && req.method === "POST") {
    const configPath = process.env.AGENTGUARD_CONFIG_PATH;
    if (!configPath) { json(503,{error:"config_path_unavailable"}); return true; }
    try {
      const raw = JSON.parse(readFileSync(configPath,"utf8").replace(/^\uFEFF/,""));
      if (raw.mode === "observe" || raw.mode === "enforce") config.mode = raw.mode;
      if (typeof raw.loopDetectionEnabled === "boolean") config.loopDetectionEnabled = raw.loopDetectionEnabled;
      if (typeof raw.writeDedupEnabled === "boolean") config.writeDedupEnabled = raw.writeDedupEnabled;
      json(200,{ok:true,reloaded:true,mode:config.mode});
    } catch { json(500,{error:"policy_reload_failed",message:"Unable to reload policy settings. Check service logs."}); }
    return true;
  }
  if (pathname === "/__agentguard/activity" && req.method === "GET") {
    const limit = Math.min(1000,Math.max(1,Number(url.searchParams.get("limit") ?? "100") || 100));
    let events:any[] = store.getEvents(limit);
    const search = (url.searchParams.get("search") ?? "").toLowerCase();
    const decision = url.searchParams.get("decision"); const agent = url.searchParams.get("agent"); const route = url.searchParams.get("route");
    events = events.filter(e => (!search || JSON.stringify(e).toLowerCase().includes(search)) && (!decision || e.verdict === decision) && (!agent || e.agentId.includes(agent)) && (!route || e.path.includes(route)));
    json(200,{events,total:events.length,nextCursor:null}); return true;
  }
  if (pathname.startsWith("/__agentguard/activity/") && pathname !== "/__agentguard/activity/export" && req.method === "GET") {
    const id = Number(pathname.slice("/__agentguard/activity/".length));
    if (!Number.isSafeInteger(id) || id < 1) { json(400,{error:"invalid_event_id"}); return true; }
    const event = store.getEvents(1000).find(e => e.id === id);
    if (!event) { json(404,{error:"event_not_found"}); return true; }
    json(200,{event,evidence:[{label:"Reason",value:event.reason},{label:"Identity",value:event.identity},{label:"Route key",value:event.routeKey},{label:"Detail",value:event.detail ?? ""}],request:{id:String(event.id),method:event.method,path:event.path,headers:{},bodyPreview:""}}); return true;
  }
  if (pathname === "/__agentguard/usage" && req.method === "GET") {
    json(200,{range:url.searchParams.get("range") ?? "all",stats:store.getStats(),pricedSavingsAvailable:false}); return true;
  }
  if (pathname === "/__agentguard/connections" && req.method === "GET") {
    json(200,{api:{status:"configured",baseUrl:config.targetUrl},mcp:{status:config.mcp?.enabled === false ? "disabled":"configured",paths:config.mcp?.paths ?? ["/mcp"]}}); return true;
  }
  if (pathname === "/__agentguard/connections/diagnostics" && req.method === "POST") {
    const target = new URL(config.targetUrl); const started = Date.now();
    try { const response = await fetch(target,{method:"HEAD",signal:AbortSignal.timeout(3000),redirect:"manual"}); json(200,{health:[{name:"Engine inspection",status:"pass",detail:"Authenticated engine inspection endpoint is active."},{name:"Configured upstream",status:response.status < 500 ? "pass":"warn",detail:"Upstream responded HTTP "+response.status+" in "+(Date.now()-started)+"ms."}]}); }
    catch { json(200,{health:[{name:"Engine inspection",status:"pass",detail:"Authenticated engine inspection endpoint is active."},{name:"Configured upstream",status:"fail",detail:"Connection failed. Check the AgentGuard service logs for details."}]}); }
    return true;
  }
  if (pathname === "/__agentguard/diagnostics/logs" && req.method === "GET") { json(200,{entries:[],note:"The engine does not retain a diagnostics log stream. Runtime process logs remain in the service supervisor."}); return true; }
  if (pathname === "/__agentguard/activity/export" && req.method === "GET") {
    let events:any[] = store.getEvents(1000);
    const search = (url.searchParams.get("search") ?? "").toLowerCase();
    const decision = url.searchParams.get("decision"); const agent = url.searchParams.get("agent"); const route = url.searchParams.get("route");
    events = events.filter(e => (!search || JSON.stringify(e).toLowerCase().includes(search)) &&
      (!decision || e.verdict === decision) && (!agent || e.agentId.includes(agent)) && (!route || e.path.includes(route)));
    const esc = (v:unknown) => {
      const value = String(v ?? "");
      const safe = /^[\s]*[=+@-]/.test(value) ? "'" + value : value;
      return '"' + safe.replace(/"/g, '""') + '"';
    };
    const rows = ["id,ts,agentId,identity,method,path,routeKey,verdict,reason,spendUsd,detail",...events.map(e => [e.id,e.ts,e.agentId,e.identity,e.method,e.path,e.routeKey,e.verdict,e.reason,e.spendUsd,e.detail].map(esc).join(","))];
    res.statusCode=200; res.setHeader("content-type","text/csv; charset=utf-8"); res.setHeader("content-disposition","attachment; filename=agentguard-activity.csv"); res.end(rows.join("\r\n")); return true;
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
    req.on("close", () => {
      if (!req.readableEnded) {
        if (!done) { done = true; reject(new Error("Client disconnected before the request body completed.")); }
        return;
      }
      finish(Buffer.concat(chunks));
    });
  });
}

async function bodyFromMiddleware(req: any): Promise<Buffer | null> {
  // A body-parser verify hook can preserve the original bytes before parsing.
  // Prefer those bytes over re-serializing req.body so signatures and webhook
  // validation see the exact request representation sent by the caller.
  if (req.rawBody && Buffer.isBuffer(req.rawBody)) return req.rawBody;
  if (req.body !== undefined && req.body !== null) {
    if (Buffer.isBuffer(req.body)) return req.body;
    if (typeof req.body === "string") return Buffer.from(req.body);
    try {
      return Buffer.from(JSON.stringify(req.body));
    } catch {
      return null;
    }
  }
  return await readStream(req);
}

export function createAgentGuard(config: AgentGuardConfig, store: Store): AgentGuard {
  const evaluate = (req: GuardRequest, now?: number): Promise<GuardDecision> =>
    evaluateRequest(req, config, store, now);
  const handleInspection = (req: any, res: any): Promise<boolean> =>
    handleInspectionRequest(req, res, config, store);

  const middleware = async (req: any, res: any, next: () => void): Promise<void> => {
    const rawTarget = String(req.url ?? "/");
    const rawPath = rawTarget.split("?", 1)[0];
    let canonicalPath: string;
    let fingerprintPath: string;
    try { canonicalPath = canonicalizePath(rawPath); fingerprintPath = normalizePathForForwarding(rawPath); }
    catch (error) { res.statusCode = 400; res.setHeader("content-type", "application/json; charset=utf-8"); res.end(JSON.stringify({ error: "invalid_path", message: (error as Error).message })); return; }
    const url = new URL(req.url ?? "/", "http://localhost");
    if (await handleInspection(req, res)) return;
    if (req.headers && typeof req.headers === "object") delete req.headers["x-agentguard-token"];
    if (Array.isArray(req.rawHeaders)) {
      for (let i = req.rawHeaders.length - 2; i >= 0; i -= 2) {
        if (String(req.rawHeaders[i]).toLowerCase() === "x-agentguard-token") req.rawHeaders.splice(i, 2);
      }
    }

    const isMcpPath = isMcpRoute(canonicalPath, config);
    const contentEncoding = String(req.headers?.["content-encoding"] ?? "identity").trim().toLowerCase() || "identity";
    if (isMcpPath && contentEncoding !== "identity") {
      req.resume?.();
      res.statusCode = 415;
      res.setHeader("content-type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ error: "unsupported_content_encoding", message: "MCP requests must use identity content encoding." }));
      return;
    }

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
      path: canonicalPath,
      fingerprintPath,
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
    if (decision.writeReservationId !== undefined) {
      let settled = false;
      const settle = (state: "committed" | "uncertain"): void => {
        if (settled) return;
        settled = true;
        store.completeWrite(decision.writeReservationId!, state);
      };
      res.once("finish", () => {
        const status = Number(res.statusCode ?? 0);
        if (status >= 200 && status < 300) settle("committed");
        else if (decision.releaseWriteOn4xx === true && status >= 400 && status < 500) store.completeWrite(decision.writeReservationId!, "released");
        else settle("uncertain");
      });
      res.once("close", () => { if (!res.writableFinished) settle("uncertain"); });
    }
    next();
  };

  return { config, store, evaluate, middleware, handleInspection };
}

export { createSqliteStore } from "./store.js";
export type { Store, Identity, Verdict } from "./store.js";
export { loadConfig, validateConfig, defaultConfig } from "./config.js";
export type { AgentGuardConfig, RouteConfig, ValidationConfig } from "./config.js";
