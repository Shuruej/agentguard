import { existsSync, readFileSync } from "node:fs";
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
  validation?: ValidationConfig;
}

export interface AgentGuardConfig {
  mode: "observe" | "enforce";
  targetUrl: string;
  defaultPolicy?: "allow" | "deny";
  listenPort?: number;
  listenHost?: string;
  verifiedKeys?: string[];
  agentIdHeader?: string;
  dailyBudgetUsd?: number;
  windowSec?: number;
  maxSimilarCalls?: number;
  similarityThreshold?: number;
  writeDedupWindowSec?: number;
  routes?: RouteConfig[];
  mcp?: { enabled?: boolean };
  inspectionToken?: string;
  dbPath?: string;
  upstreamTimeoutMs?: number;
}

export function defaultConfig(): AgentGuardConfig {
  return {
    mode: "enforce",
    targetUrl: "http://127.0.0.1:3000",
    defaultPolicy: "allow",
    listenPort: 8080,
    listenHost: "127.0.0.1",
    verifiedKeys: ["ag_verified_key_change_me"],
    agentIdHeader: "x-agent-id",
    dailyBudgetUsd: 5,
    windowSec: 60,
    maxSimilarCalls: 3,
    similarityThreshold: 0.8,
    writeDedupWindowSec: 60,
    routes: [
      { path: "/api/generate", method: "POST", maxPerWindow: 20, windowSec: 60, costPerCallUsd: 0.02 },
      { path: "/api/limited", method: "GET", maxPerWindow: 2, windowSec: 60 },
      { path: "/api/budget-demo", method: "GET", costPerCallUsd: 1 },
      {
        path: "/api/publish",
        method: "POST",
        costPerCallUsd: 0.1,
        validation: { action: "webhook", webhookUrl: "http://127.0.0.1:4000/validate", timeoutMs: 3000 }
      },
      { path: "/api/danger", method: "*", validation: { action: "block" } },
      { path: "/mcp", method: "POST", maxPerWindow: 100, windowSec: 60, costPerCallUsd: 0.001 }
    ],
    mcp: { enabled: true },
    inspectionToken: "",
    dbPath: "./agentguard.db",
    upstreamTimeoutMs: 30000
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
  rejectUnknownKeys(r, ["mode","targetUrl","defaultPolicy","listenPort","listenHost","verifiedKeys","agentIdHeader","dailyBudgetUsd","windowSec","maxSimilarCalls","similarityThreshold","writeDedupWindowSec","routes","mcp","inspectionToken","dbPath","upstreamTimeoutMs"], "", errors);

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
  checkNumber("dailyBudgetUsd", 0, Number.MAX_SAFE_INTEGER);
  checkNumber("windowSec", 1, 86400);
  checkNumber("maxSimilarCalls", 1, 100000);
  checkNumber("similarityThreshold", 0, 1);
  checkNumber("writeDedupWindowSec", 1, 86400);
  checkNumber("upstreamTimeoutMs", 1, 3600000);

  if (r.listenHost !== undefined && typeof r.listenHost !== "string") errors.push("listenHost must be a string");
  if (r.agentIdHeader !== undefined && typeof r.agentIdHeader !== "string") errors.push("agentIdHeader must be a string");
  if (r.dbPath !== undefined && typeof r.dbPath !== "string") errors.push("dbPath must be a string");
  if (r.inspectionToken !== undefined && typeof r.inspectionToken !== "string") errors.push("inspectionToken must be a string");

  if (r.verifiedKeys !== undefined) {
    if (!Array.isArray(r.verifiedKeys) || r.verifiedKeys.some((k) => typeof k !== "string")) {
      errors.push("verifiedKeys must be an array of strings");
    }
  }

  const routes: RouteConfig[] = [];
  if (r.routes !== undefined) {
    if (!Array.isArray(r.routes)) {
      errors.push("routes must be an array");
    } else {
      r.routes.forEach((rt, i) => {
        if (!isRecord(rt)) {
          errors.push(`routes[${i}] must be an object`);
          return;
        }
        rejectUnknownKeys(rt, ["path","method","maxPerWindow","windowSec","costPerCallUsd","validation"], `routes[${i}].`, errors);
        let canonicalRoutePath = "";
        if (typeof rt.path === "string") {
          try { canonicalRoutePath = canonicalizePath(rt.path); }
          catch (error) { errors.push(`routes[${i}].path is invalid: ${(error as Error).message}`); canonicalRoutePath = rt.path; }
        }
        if (typeof rt.path !== "string" || rt.path.length === 0) {
          errors.push(`routes[${i}].path must be a non-empty string`);
        }
        if (rt.method !== undefined && typeof rt.method !== "string") {
          errors.push(`routes[${i}].method must be a string`);
        }
        for (const k of ["maxPerWindow", "windowSec", "costPerCallUsd"] as const) {
          const v = rt[k];
          if (v !== undefined && (typeof v !== "number" || !Number.isFinite(v) || v < 0)) {
            errors.push(`routes[${i}].${k} must be a non-negative number`);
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
              try { const webhook = new URL(vv.webhookUrl); if (webhook.protocol !== "http:" && webhook.protocol !== "https:") errors.push("routes[" + i + "].validation.webhookUrl must use http:// or https://"); }
              catch { errors.push("routes[" + i + "].validation.webhookUrl must be a valid URL"); }
            }
            if (vv.timeoutMs !== undefined && (typeof vv.timeoutMs !== "number" || !Number.isFinite(vv.timeoutMs) || vv.timeoutMs < 1)) {
              errors.push(`routes[${i}].validation.timeoutMs must be a positive number`);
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
          validation
        });
      });
    }
  }

  if (r.mcp !== undefined) {
    if (!isRecord(r.mcp)) {
      errors.push("mcp must be an object");
    } else {
      rejectUnknownKeys(r.mcp, ["enabled"], "mcp.", errors);
      if (r.mcp.enabled !== undefined && typeof r.mcp.enabled !== "boolean") errors.push("mcp.enabled must be a boolean");
    }
  }

  if (errors.length > 0) {
    throw new Error(`Invalid agentguard config:\n - ${errors.join("\n - ")}`);
  }

  const mcpEnabled = isRecord(r.mcp) && typeof r.mcp.enabled === "boolean" ? r.mcp.enabled : true;

  return {
    mode: mode as "observe" | "enforce",
    targetUrl: targetUrl as string,
    defaultPolicy: r.defaultPolicy === "deny" ? "deny" : "allow",
    listenPort: typeof r.listenPort === "number" ? r.listenPort : 8080,
    listenHost: typeof r.listenHost === "string" ? r.listenHost : "127.0.0.1",
    verifiedKeys: Array.isArray(r.verifiedKeys) ? (r.verifiedKeys as string[]) : [],
    agentIdHeader: typeof r.agentIdHeader === "string" ? r.agentIdHeader : "x-agent-id",
    dailyBudgetUsd: typeof r.dailyBudgetUsd === "number" ? r.dailyBudgetUsd : undefined,
    windowSec: typeof r.windowSec === "number" ? r.windowSec : 60,
    maxSimilarCalls: typeof r.maxSimilarCalls === "number" ? r.maxSimilarCalls : 3,
    similarityThreshold: typeof r.similarityThreshold === "number" ? r.similarityThreshold : 0.8,
    writeDedupWindowSec: typeof r.writeDedupWindowSec === "number" ? r.writeDedupWindowSec : 60,
    routes,
    mcp: { enabled: mcpEnabled },
    inspectionToken: typeof r.inspectionToken === "string" ? r.inspectionToken : undefined,
    dbPath: typeof r.dbPath === "string" ? r.dbPath : "./agentguard.db",
    upstreamTimeoutMs: typeof r.upstreamTimeoutMs === "number" ? r.upstreamTimeoutMs : 30000
  };
}

export function loadConfig(configPath: string): AgentGuardConfig {
  const abs = resolve(configPath);
  if (!existsSync(abs)) throw new Error(`Config file not found: ${abs}`);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(abs, "utf8"));
  } catch (err) {
    throw new Error(`Failed to parse config ${abs}: ${(err as Error).message}`);
  }
  const cfg = validateConfig(raw);
  if (cfg.dbPath && cfg.dbPath !== ":memory:" && !cfg.dbPath.startsWith("file:") && !isAbsolute(cfg.dbPath)) {
    cfg.dbPath = resolve(dirname(abs), cfg.dbPath);
  }
  return cfg;
}
