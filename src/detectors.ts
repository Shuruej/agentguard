import { createHash } from "node:crypto";
import type { RouteConfig } from "./config.js";
import type { Identity } from "./store.js";

export const MCP_LIFECYCLE_METHODS = new Set<string>([
  "initialize",
  "notifications/initialized",
  "tools/list",
  "resources/list",
  "prompts/list",
  "ping"
]);

export interface ParsedBody {
  raw: Buffer | null;
  json: unknown | null;
  isJson: boolean;
}

const BOT_UA_RE =
  /(bot|crawler|spider|agent|script|curl|wget|python|node-fetch|node|axios|undici|go-http|java\/|okhttp|libwww|httpclient|postman|insomnia|powershell|scrapy)/i;

const TOKEN_RE = /[a-z0-9]+/gi;

export class InvalidPathError extends Error {
  constructor(message: string) { super(message); this.name = "InvalidPathError"; }
}

/** Canonical path used identically for policy evaluation and upstream forwarding. */
export function canonicalizePath(rawPath: string): string {
  if (typeof rawPath !== "string" || !rawPath.startsWith("/")) throw new InvalidPathError("Path must be an absolute URL path.");
  if (rawPath.includes("\\") || /%(?:2f|5c|00|3f|23)/i.test(rawPath)) throw new InvalidPathError("Encoded path separators, null bytes, and encoded query/fragment delimiters are not allowed.");
  let decoded: string;
  try { decoded = decodeURIComponent(rawPath); }
  catch { throw new InvalidPathError("Path contains invalid percent encoding."); }
  if (decoded.includes("\\") || decoded.includes("\0") || decoded.includes("?") || decoded.includes("#") || /%(?:2f|5c|00)/i.test(decoded)) {
    throw new InvalidPathError("Path contains an ambiguous separator or control character.");
  }
  const segments: string[] = [];
  for (const segment of decoded.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") { segments.pop(); continue; }
    segments.push(segment);
  }
  const normalized = ("/" + segments.join("/")).toLowerCase();
  try { return encodeURI(normalized.replace(/%/g, "%25")); }
  catch { throw new InvalidPathError("Path cannot be safely encoded for upstream forwarding."); }
}

export function headerValue(
  headers: Record<string, string | string[] | undefined>,
  name: string
): string | undefined {
  const lower = name.toLowerCase();
  let v = headers[lower];
  if (v === undefined) {
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === lower) {
        v = headers[key];
        break;
      }
    }
  }
  if (Array.isArray(v)) return v[0];
  return v;
}

export function sha256hex(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

function sanitizeId(value: string): string {
  return value.trim().replace(/[\x00-\x1f\x7f]/g, "").slice(0, 128);
}

export function extractApiKey(headers: Record<string, string | string[] | undefined>): string | null {
  const xApiKey = headerValue(headers, "x-api-key");
  if (xApiKey && xApiKey.trim().length > 0) return xApiKey.trim();

  const authorization = headerValue(headers, "authorization");
  if (authorization) {
    const bearer = /^Bearer\s+(.+)$/i.exec(authorization);
    if (bearer && bearer[1].trim().length > 0) return bearer[1].trim();
    const apiKeyScheme = /^ApiKey\s+(.+)$/i.exec(authorization);
    if (apiKeyScheme && apiKeyScheme[1].trim().length > 0) return apiKeyScheme[1].trim();
  }
  return null;
}

export function hasConflictingApiCredentials(headers: Record<string, string | string[] | undefined>): boolean {
  const xApiKey = headerValue(headers, "x-api-key")?.trim();
  const authorization = headerValue(headers, "authorization");
  const match = authorization ? /^(?:Bearer|ApiKey)\s+(.+)$/i.exec(authorization) : null;
  const authorizationKey = match?.[1].trim();
  return Boolean(xApiKey && authorizationKey && xApiKey !== authorizationKey);
}

export function classifyIdentity(
  headers: Record<string, string | string[] | undefined>,
  config: { verifiedKeys?: string[] }
): Identity {
  const key = extractApiKey(headers);
  if (key) {
    if (config.verifiedKeys && config.verifiedKeys.includes(key)) return "verified_agent";
    return "unverified_agent";
  }
  const ua = headerValue(headers, "user-agent") ?? "";
  if (BOT_UA_RE.test(ua)) return "unverified_bot";
  return "human";
}

export function computePrincipalId(headers: Record<string, string | string[] | undefined>, identity: Identity, remoteAddress: string | undefined): string {
  const key = extractApiKey(headers);
  if ((identity === "verified_agent" || identity === "unverified_agent") && key) return identity + ":" + sha256hex(key).slice(0, 16);
  const ua = headerValue(headers, "user-agent") ?? "";
  return identity + ":" + sha256hex((remoteAddress ?? "") + "|" + ua).slice(0, 16);
}

export function computeAgentId(
  headers: Record<string, string | string[] | undefined>,
  identity: Identity,
  remoteAddress: string | undefined,
  config: { agentIdHeader?: string }
): string {
  const headerName = config.agentIdHeader ?? "x-agent-id";
  const explicit = headerValue(headers, headerName);
  const key = extractApiKey(headers);

  if (identity === "verified_agent" && key) {
    const keyHash = sha256hex(key).slice(0, 16);
    if (explicit && explicit.trim().length > 0) {
      return `verified_agent:${keyHash}:${sanitizeId(explicit)}`;
    }
    return `verified_agent:${keyHash}`;
  }

  if (identity === "unverified_agent" && key) {
    return `unverified_agent:${sha256hex(key).slice(0, 16)}`;
  }

  const ua = headerValue(headers, "user-agent") ?? "";
  return `${identity}:${sha256hex(`${remoteAddress ?? ""}|${ua}`).slice(0, 16)}`;
}

export function parseBody(buf: Buffer | null, contentType?: string): ParsedBody {
  if (!buf || buf.length === 0) return { raw: null, json: null, isJson: false };
  const ct = (contentType ?? "").toLowerCase();
  const firstNonWhitespace = buf.find(byte => byte !== 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d);
  const looksJson = ct.includes("json") || firstNonWhitespace === 0x7b || firstNonWhitespace === 0x5b;
  if (looksJson) {
    try {
      const jsonBytes = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf ? buf.subarray(3) : buf;
      const json = JSON.parse(jsonBytes.toString("utf8"));
      return { raw: buf, json, isJson: true };
    } catch {
      return { raw: buf, json: null, isJson: false };
    }
  }
  return { raw: buf, json: null, isJson: false };
}

export function isMcpLifecycle(body: ParsedBody): boolean {
  const j = body.json;
  if (!body.isJson || !j || typeof j !== "object" || Array.isArray(j)) return false;
  const o = j as Record<string, unknown>;
  if (o.jsonrpc !== "2.0") return false;
  return typeof o.method === "string" && MCP_LIFECYCLE_METHODS.has(o.method);
}

export function isMcpToolsCall(body: ParsedBody): boolean {
  const j = body.json;
  if (!body.isJson || !j || typeof j !== "object" || Array.isArray(j)) return false;
  const o = j as Record<string, unknown>;
  return o.jsonrpc === "2.0" && o.method === "tools/call";
}

export function tokenizePayload(body: ParsedBody, query?: string): string[] {
  const seen = new Set<string>();
  const addFrom = (text: string): void => {
    for (const match of text.toLowerCase().matchAll(TOKEN_RE)) {
      const token = match[0];
      if (token.length >= 2) seen.add(token);
    }
  };

  if (body.raw && body.raw.length > 0) addFrom(body.raw.toString("utf8"));
  if (query && query.length > 0) {
    const q = query.startsWith("?") ? query.slice(1) : query;
    try {
      addFrom(decodeURIComponent(q.replace(/\+/g, " ")));
    } catch {
      addFrom(q);
    }
  }
  return Array.from(seen);
}

export function jaccard(a: string[], b: string[]): number {
  if (a.length === 0 && b.length === 0) return 1;
  const setA = new Set(a);
  const setB = new Set(b);
  let inter = 0;
  for (const token of setA) if (setB.has(token)) inter++;
  const union = setA.size + setB.size - inter;
  if (union === 0) return 0;
  return inter / union;
}

function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  const t = typeof value;
  if (t === "string" || t === "number" || t === "boolean") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  if (t === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJson(obj[k])).join(",") + "}";
  }
  return "null";
}

export function hashPayload(body: ParsedBody): string {
  const h = createHash("sha256");
  if (body.isJson && body.json !== null) {
    const value = body.json;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const message = value as Record<string, unknown>;
      if (message.jsonrpc === "2.0" && message.method === "tools/call") {
        // JSON-RPC ids correlate responses; they do not change the requested tool action.
        const { id: _requestId, ...action } = message;
        h.update(canonicalJson(action));
      } else {
        h.update(canonicalJson(value));
      }
    } else {
      h.update(canonicalJson(value));
    }
  } else if (body.raw) h.update(body.raw);
  return h.digest("hex");
}

export function hashWriteRequest(body: ParsedBody, method: string, path: string, query: string): string {
  return sha256hex([method.toUpperCase(), path, query, hashPayload(body)].join("\n"));
}

export function pathMatches(pattern: string, path: string): boolean {
  if (pattern === path) return true;
  if (pattern.endsWith("*")) return path.startsWith(pattern.slice(0, -1));
  if (pattern.endsWith("/")) return path.startsWith(pattern);
  return false;
}

export function matchRoute(method: string, path: string, routes: RouteConfig[]): RouteConfig | null {
  const m = method.toUpperCase();
  const canonicalPath = canonicalizePath(path);
  for (const route of routes) {
    const rm = (route.method ?? "*").toUpperCase();
    if (rm !== "*" && rm !== m) continue;
    if (pathMatches(canonicalizePath(route.path), canonicalPath)) return route;
  }
  return null;
}
