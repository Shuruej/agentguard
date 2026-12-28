import { existsSync, readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { isIP } from "node:net";
import { dirname, isAbsolute, resolve } from "node:path";
import { canonicalizePath } from "./detectors.js";

export interface ValidationConfig {
  action: "block" | "webhook";
  webhookUrl?: string;
  timeoutMs?: number;
}

export interface RouteConfig {
  path: string;
  method?: string;
  maxPerWindow?: number;
  windowSec?: number;
  costPerCallUsd?: number;
  /** Explicitly declare a non-MCP HTTP route read-only for duplicate-write classification. */
  readOnly?: boolean;
  semanticLoopDetection?: boolean;
  /** Release a write reservation on upstream 4xx only when this API guarantees no side effect occurred. */
  releaseWriteOn4xx?: boolean;
  /** Override the upstream idle timeout for this route (useful for long-running LLM/MCP calls). */
  upstreamTimeoutMs?: number;
  validation?: ValidationConfig;
}

export interface AgentGuardConfig {
  mode: "observe" | "enforce";
  targetUrl: string;
  defaultPolicy?: "allow" | "deny";
  listenPort?: number;
  listenHost?: string;
  verifiedKeys?: string[];
  /** Require a configured API key before assigning a trusted principal. */
  requireVerifiedKeys?: boolean;
  agentIdHeader?: string;
  dailyBudgetUsd?: number;
  windowSec?: number;
  maxSimilarCalls?: number;
  similarityThreshold?: number;
  writeDedupWindowSec?: number;
  loopDetectionEnabled?: boolean;
  writeDedupEnabled?: boolean;
  routes?: RouteConfig[];
  mcp?: { enabled?: boolean; paths?: string[]; readOnlyTools?: string[] };
  webhookAllowedOrigins?: string[];
  inspectionToken?: string;
  dbPath?: string;
  upstreamTimeoutMs?: number;
  requestBodyIdleTimeoutMs?: number;
  requestBodyTimeoutMs?: number;
}

export function defaultConfig(): AgentGuardConfig {
  return {
    mode: "observe",
    targetUrl: "http://127.0.0.1:3000",
    defaultPolicy: "deny",
    listenPort: 8080,
    listenHost: "127.0.0.1",
    verifiedKeys: [],
    requireVerifiedKeys: false,
    agentIdHeader: "x-agent-id",
    dailyBudgetUsd: 5,
    windowSec: 60,
    maxSimilarCalls: 3,
    similarityThreshold: 0.8,
    writeDedupWindowSec: 60,
    loopDetectionEnabled: true,
    writeDedupEnabled: true,
    routes: [],
    mcp: { enabled: true, paths: ["/mcp"], readOnlyTools: [] },
    webhookAllowedOrigins: [],
    inspectionToken: randomBytes(32).toString("hex"),
    dbPath: "./agentguard.db",
    upstreamTimeoutMs: 120000,
    requestBodyIdleTimeoutMs: 15000,
    requestBodyTimeoutMs: 120000
  };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function rejectUnknownKeys(value: Record<string, unknown>, allowed: readonly string[], prefix: string, errors: string[]): void {
  const known = new Set(allowed);
  for (const key of Object.keys(value)) if (!known.has(key)) errors.push(`${prefix}${key} is unknown`);
}

export function validateConfig(raw: unknown): AgentGuardConfig {
  if (!isRecord(raw)) throw new Error("config must be a JSON object");
  const r = raw;
  const errors: string[] = [];
  rejectUnknownKeys(r, ["mode","targetUrl","defaultPolicy","listenPort","listenHost","verifiedKeys","requireVerifiedKeys","agentIdHeader","dailyBudgetUsd","windowSec","maxSimilarCalls","similarityThreshold","writeDedupWindowSec","loopDetectionEnabled","writeDedupEnabled","routes","mcp","webhookAllowedOrigins","inspectionToken","dbPath","upstreamTimeoutMs","requestBodyIdleTimeoutMs","requestBodyTimeoutMs"], "", errors);

  const mode = r.mode;
  if (r.defaultPolicy !== undefined && r.defaultPolicy !== "allow" && r.defaultPolicy !== "deny") errors.push('defaultPolicy must be "allow" or "deny"');
  if (mode !== "observe" && mode !== "enforce") {
    errors.push('mode must be "observe" or "enforce"');
  }

  const targetUrl = r.targetUrl;
  if (typeof targetUrl !== "string" || targetUrl.length === 0) {
    errors.push("targetUrl is required and must be a non-empty string");
  } else {
    try {
      const u = new URL(targetUrl);
      if (u.protocol !== "http:" && u.protocol !== "https:") {
        errors.push("targetUrl must use http:// or https://");
      }
      if (u.username || u.password) errors.push("targetUrl must not contain credentials; configure upstream authentication through request headers or a trusted gateway");
    } catch {
      errors.push("targetUrl must be a valid URL");
    }
  }

  const checkNumber = (key: string, min: number, max: number): void => {
    const v = r[key];
    if (v === undefined) return;
    if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) {
      errors.push(`${key} must be a number between ${min} and ${max}`);
    }
  };
  checkNumber("listenPort", 1, 65535);
  if (r.listenPort !== undefined && !Number.isInteger(r.listenPort)) errors.push("listenPort must be an integer");
  checkNumber("dailyBudgetUsd", 0, Number.MAX_SAFE_INTEGER / 1_000_000);
  checkNumber("windowSec", 1, 86400);
  if (r.windowSec !== undefined && !Number.isInteger(r.windowSec)) errors.push("windowSec must be an integer");
  checkNumber("maxSimilarCalls", 1, 100000);
  if (r.maxSimilarCalls !== undefined && !Number.isInteger(r.maxSimilarCalls)) errors.push("maxSimilarCalls must be an integer");
  checkNumber("similarityThreshold", Number.EPSILON, 1);
  checkNumber("writeDedupWindowSec", 1, 86400);
  if (r.writeDedupWindowSec !== undefined && !Number.isInteger(r.writeDedupWindowSec)) errors.push("writeDedupWindowSec must be an integer");
  if (r.loopDetectionEnabled !== undefined && typeof r.loopDetectionEnabled !== "boolean") errors.push("loopDetectionEnabled must be a boolean");
  if (r.writeDedupEnabled !== undefined && typeof r.writeDedupEnabled !== "boolean") errors.push("writeDedupEnabled must be a boolean");
  checkNumber("upstreamTimeoutMs", 1, 3600000);
  if (r.upstreamTimeoutMs !== undefined && !Number.isInteger(r.upstreamTimeoutMs)) errors.push("upstreamTimeoutMs must be an integer");
  checkNumber("requestBodyIdleTimeoutMs", 100, 300000);
  if (r.requestBodyIdleTimeoutMs !== undefined && !Number.isInteger(r.requestBodyIdleTimeoutMs)) errors.push("requestBodyIdleTimeoutMs must be an integer");
  checkNumber("requestBodyTimeoutMs", 100, 600000);
  if (r.requestBodyTimeoutMs !== undefined && !Number.isInteger(r.requestBodyTimeoutMs)) errors.push("requestBodyTimeoutMs must be an integer");
  const requestBodyIdleTimeoutMs = typeof r.requestBodyIdleTimeoutMs === "number" ? r.requestBodyIdleTimeoutMs : 15000;
  const requestBodyTimeoutMs = typeof r.requestBodyTimeoutMs === "number" ? r.requestBodyTimeoutMs : 120000;
  if (requestBodyTimeoutMs < requestBodyIdleTimeoutMs) errors.push("requestBodyTimeoutMs must be greater than or equal to requestBodyIdleTimeoutMs");

  if (r.listenHost !== undefined && (typeof r.listenHost !== "string" || r.listenHost.trim().length === 0)) errors.push("listenHost must be a non-empty string");
  if (r.agentIdHeader !== undefined && (typeof r.agentIdHeader !== "string" || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(r.agentIdHeader))) errors.push("agentIdHeader must be a valid HTTP header name");
  if (typeof r.agentIdHeader === "string" && ["authorization","x-api-key","x-agentguard-token","host","content-length","connection"].includes(r.agentIdHeader.toLowerCase())) errors.push("agentIdHeader cannot use a credential or reserved transport header");
  const listenHost = typeof r.listenHost === "string" ? r.listenHost.trim().toLowerCase() : "127.0.0.1";
  const loopbackHost = listenHost === "localhost" || listenHost === "::1" || listenHost === "::ffff:127.0.0.1" || (isIP(listenHost) === 4 && listenHost.startsWith("127."));
  if (!loopbackHost && !(typeof r.inspectionToken === "string" && r.inspectionToken.length >= 32)) errors.push("inspectionToken must contain at least 32 characters when listenHost is not loopback");
  if (r.dbPath !== undefined && typeof r.dbPath !== "string") errors.push("dbPath must be a string");
  if (r.inspectionToken !== undefined && typeof r.inspectionToken !== "string") errors.push("inspectionToken must be a string");

  const webhookAllowedOrigins: string[] = [];
  if (r.webhookAllowedOrigins !== undefined) {
    if (!Array.isArray(r.webhookAllowedOrigins) || r.webhookAllowedOrigins.some((origin) => typeof origin !== "string" || origin.trim().length === 0)) {
      errors.push("webhookAllowedOrigins must be an array of exact http(s) origins");
    } else {
      for (const origin of r.webhookAllowedOrigins as string[]) {
        try {
          const parsed = new URL(origin);
          if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.hostname.includes("*") || parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash || origin !== parsed.origin) {
            errors.push("webhookAllowedOrigins entries must be exact origins (scheme + host + optional port), without paths, credentials, query or fragment");
          } else if (webhookAllowedOrigins.includes(parsed.origin)) {
            errors.push("webhookAllowedOrigins must not contain duplicates");
          } else webhookAllowedOrigins.push(parsed.origin);
        } catch { errors.push("webhookAllowedOrigins entries must be valid exact http(s) origins"); }
      }
    }
  }

  if (r.requireVerifiedKeys !== undefined && typeof r.requireVerifiedKeys !== "boolean") errors.push("requireVerifiedKeys must be a boolean");
  if (r.verifiedKeys !== undefined) {
    if (!Array.isArray(r.verifiedKeys) || r.verifiedKeys.some((k) => typeof k !== "string" || k.trim().length === 0)) {
      errors.push("verifiedKeys must be an array of non-empty strings");
    } else if (new Set(r.verifiedKeys).size !== r.verifiedKeys.length) errors.push("verifiedKeys must not contain duplicates");
  }
  if (r.requireVerifiedKeys === true && (!Array.isArray(r.verifiedKeys) || r.verifiedKeys.length === 0)) errors.push("requireVerifiedKeys=true requires at least one configured verifiedKeys entry");

  const routes: RouteConfig[] = [];
  if (r.routes !== undefined) {
    if (!Array.isArray(r.routes)) {
      errors.push("routes must be an array");
    } else {
      const seenRoutes: Array<{ method: string; path: string; index: number }> = [];
      r.routes.forEach((rt, i) => {
        if (!isRecord(rt)) {
          errors.push(`routes[${i}] must be an object`);
          return;
        }
        rejectUnknownKeys(rt, ["path","method","maxPerWindow","windowSec","costPerCallUsd","readOnly","semanticLoopDetection","releaseWriteOn4xx","upstreamTimeoutMs","validation"], `routes[${i}].`, errors);
        let canonicalRoutePath = "";
        if (typeof rt.path === "string") {
          try { canonicalRoutePath = canonicalizePath(rt.path); }
          catch (error) { errors.push(`routes[${i}].path is invalid: ${(error as Error).message}`); canonicalRoutePath = rt.path; }
        }
        if (typeof rt.path !== "string" || rt.path.length === 0) {
          errors.push(`routes[${i}].path must be a non-empty string`);
        }
        const method = rt.method === undefined ? "*" : typeof rt.method === "string" ? rt.method.toUpperCase() : "INVALID";
        const allowedMethods = new Set(["*","GET","HEAD","POST","PUT","PATCH","DELETE","OPTIONS"]);
        if (!allowedMethods.has(method)) errors.push("routes[" + i + "].method is not an allowed HTTP method");
        if (typeof rt.path === "string" && rt.path.includes("*") && !rt.path.endsWith("*")) errors.push("routes[" + i + "].path wildcard is only allowed at the end");
        if (typeof rt.path === "string" && canonicalRoutePath) {
          const prior = seenRoutes.find(x => (x.method === method || x.method === "*" || method === "*") && (x.path === canonicalRoutePath || (x.path.endsWith("*") && canonicalRoutePath.startsWith(x.path.slice(0,-1)))));
          if (prior) errors.push("routes[" + i + "] is shadowed or duplicated by routes[" + prior.index + "]");
          seenRoutes.push({method,path:canonicalRoutePath,index:i});
        }
        if (rt.readOnly !== undefined && typeof rt.readOnly !== "boolean") errors.push("routes[" + i + "].readOnly must be a boolean");
        if (rt.readOnly === true && typeof rt.path === "string" && rt.path.includes("*")) errors.push("routes[" + i + "].readOnly cannot be used with wildcard paths; declare each side-effect-free endpoint explicitly");
        if (rt.semanticLoopDetection !== undefined && typeof rt.semanticLoopDetection !== "boolean") errors.push("routes[" + i + "].semanticLoopDetection must be a boolean");
        if (rt.releaseWriteOn4xx !== undefined && typeof rt.releaseWriteOn4xx !== "boolean") errors.push("routes[" + i + "].releaseWriteOn4xx must be a boolean");
        if (rt.upstreamTimeoutMs !== undefined && (typeof rt.upstreamTimeoutMs !== "number" || !Number.isInteger(rt.upstreamTimeoutMs) || rt.upstreamTimeoutMs < 1 || rt.upstreamTimeoutMs > 3600000)) errors.push("routes[" + i + "].upstreamTimeoutMs must be an integer between 1 and 3600000");
        for (const k of ["maxPerWindow", "windowSec", "costPerCallUsd"] as const) {
          const v = rt[k];
          if (v !== undefined && (typeof v !== "number" || !Number.isFinite(v) || v < 0 || (k === "costPerCallUsd" && v > Number.MAX_SAFE_INTEGER / 1_000_000) || (k !== "costPerCallUsd" && (!Number.isInteger(v) || v < 1))) ) {
            errors.push("routes[" + i + "]." + k + " must be a non-negative finite cost or a positive integer limit");
          }
        }

        let validation: ValidationConfig | undefined;
        if (rt.validation !== undefined) {
          if (!isRecord(rt.validation)) {
            errors.push(`routes[${i}].validation must be an object`);
          } else {
            const vv = rt.validation;
            rejectUnknownKeys(vv, ["action","webhookUrl","timeoutMs"], `routes[${i}].validation.`, errors);
            if (vv.action !== "block" && vv.action !== "webhook") {
              errors.push(`routes[${i}].validation.action must be "block" or "webhook"`);
            }
            if (vv.action === "webhook" && typeof vv.webhookUrl !== "string") {
              errors.push(`routes[${i}].validation.webhookUrl is required for action "webhook"`);
            }
            if (vv.action === "webhook" && typeof vv.webhookUrl === "string") {
              try { const webhook = new URL(vv.webhookUrl); if (webhook.protocol !== "http:" && webhook.protocol !== "https:") errors.push("routes[" + i + "].validation.webhookUrl must use http:// or https://"); if (webhook.username || webhook.password || webhook.hash) errors.push("routes[" + i + "].validation.webhookUrl must not contain credentials or a fragment"); if (!webhookAllowedOrigins.includes(webhook.origin)) errors.push("routes[" + i + "].validation.webhookUrl origin must be listed in webhookAllowedOrigins"); }
              catch { errors.push("routes[" + i + "].validation.webhookUrl must be a valid URL"); }
            }
            if (vv.timeoutMs !== undefined && (typeof vv.timeoutMs !== "number" || !Number.isInteger(vv.timeoutMs) || vv.timeoutMs < 1 || vv.timeoutMs > 30000)) {
              errors.push("routes[" + i + "].validation.timeoutMs must be a positive number (integer between 1 and 30000)");
            }
            validation = {
              action: vv.action === "block" ? "block" : "webhook",
              webhookUrl: typeof vv.webhookUrl === "string" ? vv.webhookUrl : undefined,
              timeoutMs: typeof vv.timeoutMs === "number" ? vv.timeoutMs : undefined
            };
          }
        }

        routes.push({
          path: canonicalRoutePath,
          method: typeof rt.method === "string" ? rt.method : undefined,
          maxPerWindow: typeof rt.maxPerWindow === "number" ? rt.maxPerWindow : undefined,
          windowSec: typeof rt.windowSec === "number" ? rt.windowSec : undefined,
          costPerCallUsd: typeof rt.costPerCallUsd === "number" ? rt.costPerCallUsd : undefined,
          readOnly: rt.readOnly === true,
          semanticLoopDetection: typeof rt.semanticLoopDetection === "boolean" ? rt.semanticLoopDetection : undefined,
          releaseWriteOn4xx: rt.releaseWriteOn4xx === true,
          upstreamTimeoutMs: typeof rt.upstreamTimeoutMs === "number" ? rt.upstreamTimeoutMs : undefined,
          validation
        });
      });
    }
  }

  if (r.mcp !== undefined) {
    if (!isRecord(r.mcp)) {
      errors.push("mcp must be an object");
    } else {
      rejectUnknownKeys(r.mcp, ["enabled", "paths", "readOnlyTools"], "mcp.", errors);
      if (r.mcp.enabled !== undefined && typeof r.mcp.enabled !== "boolean") errors.push("mcp.enabled must be a boolean");
      if (r.mcp.readOnlyTools !== undefined) {
        if (!Array.isArray(r.mcp.readOnlyTools) || r.mcp.readOnlyTools.some(name => typeof name !== "string" || name.trim().length === 0)) {
          errors.push("mcp.readOnlyTools must be an array of non-empty tool-name strings");
        } else {
          if ((r.mcp.readOnlyTools as string[]).some(name => name.includes("*"))) errors.push("mcp.readOnlyTools entries must be exact tool names; wildcards are not supported");
          if (new Set(r.mcp.readOnlyTools).size !== r.mcp.readOnlyTools.length) errors.push("mcp.readOnlyTools must not contain duplicate tool names");
        }
      }
      if (r.mcp.paths !== undefined) {
        if (!Array.isArray(r.mcp.paths) || r.mcp.paths.some(path => typeof path !== "string" || path.length === 0)) errors.push("mcp.paths must be an array of non-empty path strings");
        else {
          const normalized = r.mcp.paths.map(path => {
            if (path.includes("*") && !path.endsWith("/*")) { errors.push("mcp.paths wildcard must be a final /* segment"); return path; }
            const wildcard = path.endsWith("/*");
            const base = wildcard ? path.slice(0,-2) : path;
            try { return canonicalizePath(base) + (wildcard ? "/*" : ""); }
            catch { errors.push("mcp.paths contains an invalid absolute URL path"); return path; }
          });
          if (new Set(normalized).size !== normalized.length) errors.push("mcp.paths must not contain duplicate paths");
        }
      }
    }
  }

  if (errors.length > 0) {
    throw new Error(`Invalid agentguard config:\n - ${errors.join("\n - ")}`);
  }

  const mcpEnabled = isRecord(r.mcp) && typeof r.mcp.enabled === "boolean" ? r.mcp.enabled : true;
  const mcpReadOnlyTools = isRecord(r.mcp) && Array.isArray(r.mcp.readOnlyTools) ? r.mcp.readOnlyTools.filter((name): name is string => typeof name === "string") : [];
  const mcpPaths = isRecord(r.mcp) && Array.isArray(r.mcp.paths) ? r.mcp.paths.filter((path): path is string => typeof path === "string").map(path => {
    const wildcard = path.endsWith("/*");
    const base = wildcard ? path.slice(0,-2) : path;
    try { return canonicalizePath(base) + (wildcard ? "/*" : ""); } catch { return path; }
  }) : ["/mcp"];

  return {
    mode: mode as "observe" | "enforce",
    targetUrl: targetUrl as string,
    defaultPolicy: r.defaultPolicy === "deny" ? "deny" : "allow",
    listenPort: typeof r.listenPort === "number" ? r.listenPort : 8080,
    listenHost: typeof r.listenHost === "string" ? r.listenHost : "127.0.0.1",
    verifiedKeys: Array.isArray(r.verifiedKeys) ? (r.verifiedKeys as string[]) : [],
    requireVerifiedKeys: r.requireVerifiedKeys === true,
    agentIdHeader: typeof r.agentIdHeader === "string" ? r.agentIdHeader : "x-agent-id",
    dailyBudgetUsd: typeof r.dailyBudgetUsd === "number" ? r.dailyBudgetUsd : undefined,
    windowSec: typeof r.windowSec === "number" ? r.windowSec : 60,
    maxSimilarCalls: typeof r.maxSimilarCalls === "number" ? r.maxSimilarCalls : 3,
    similarityThreshold: typeof r.similarityThreshold === "number" ? r.similarityThreshold : 0.8,
    writeDedupWindowSec: typeof r.writeDedupWindowSec === "number" ? r.writeDedupWindowSec : 60,
    loopDetectionEnabled: r.loopDetectionEnabled !== false,
    writeDedupEnabled: r.writeDedupEnabled !== false,
    routes,
    mcp: { enabled: mcpEnabled, paths: mcpPaths, readOnlyTools: mcpReadOnlyTools },
    webhookAllowedOrigins,
    inspectionToken: typeof r.inspectionToken === "string" ? r.inspectionToken : undefined,
    dbPath: typeof r.dbPath === "string" ? r.dbPath : "./agentguard.db",
    upstreamTimeoutMs: typeof r.upstreamTimeoutMs === "number" ? r.upstreamTimeoutMs : 120000,
    requestBodyIdleTimeoutMs: typeof r.requestBodyIdleTimeoutMs === "number" ? r.requestBodyIdleTimeoutMs : 15000,
    requestBodyTimeoutMs: typeof r.requestBodyTimeoutMs === "number" ? r.requestBodyTimeoutMs : 120000
  };
}

export function loadConfig(configPath: string): AgentGuardConfig {
  const abs = resolve(configPath);
  if (!existsSync(abs)) throw new Error(`Config file not found: ${abs}`);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(abs, "utf8").replace(/^\uFEFF/, ""));
  } catch (err) {
    throw new Error(`Failed to parse config ${abs}: ${(err as Error).message}`);
  }
  const cfg = validateConfig(raw);
  if (cfg.dbPath && cfg.dbPath !== ":memory:" && !cfg.dbPath.startsWith("file:") && !isAbsolute(cfg.dbPath)) {
    cfg.dbPath = resolve(dirname(abs), cfg.dbPath);
  }
  return cfg;
}
