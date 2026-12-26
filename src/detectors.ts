import { createHash } from "node:crypto";
import { TextDecoder } from "node:util";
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

const TOKEN_RE = /[\p{L}\p{N}]+|(?:\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*)/gu;

export class InvalidPathError extends Error {
  constructor(message: string) { super(message); this.name = "InvalidPathError"; }
}

/**
 * Canonical path for case-insensitive policy matching. Do not use this value
 * for upstream forwarding: upstream identifiers may be case-sensitive.
 */
export function canonicalizePath(rawPath: string): string {
  return normalizePath(rawPath, true);
}

/** Validates and preserves the original request-target path for upstream forwarding. */
export function normalizePathForForwarding(rawPath: string): string {
  if (typeof rawPath !== "string" || !rawPath.startsWith("/")) throw new InvalidPathError("Path must be an absolute URL path.");
  if (rawPath.includes("\\") || /%(?:5c|00|3f|23)/i.test(rawPath)) throw new InvalidPathError("Path contains a backslash, null byte, or encoded query/fragment delimiter.");
  try { decodeURIComponent(rawPath); }
  catch { throw new InvalidPathError("Path contains invalid percent encoding."); }
  if (/%(?:25)*(?:5c|00|3f|23)/i.test(rawPath)) throw new InvalidPathError("Path contains a nested encoded control character or delimiter.");
  return rawPath;
}

function normalizePath(rawPath: string, lowercase: boolean): string {
  if (typeof rawPath !== "string" || !rawPath.startsWith("/")) throw new InvalidPathError("Path must be an absolute URL path.");
  if (rawPath.includes("\\") || /%(?:5c|00|3f|23)/i.test(rawPath)) throw new InvalidPathError("Encoded backslashes, null bytes, and encoded query/fragment delimiters are not allowed.");
  let decoded: string;
  try { decoded = decodeURIComponent(rawPath); }
  catch { throw new InvalidPathError("Path contains invalid percent encoding."); }
  if (decoded.includes("\\") || decoded.includes("\0") || decoded.includes("?") || decoded.includes("#") || /%(?:25)*(?:2e|2f|5c|00|3f|23)/i.test(decoded)) {
    throw new InvalidPathError("Path contains an ambiguous separator or control character.");
  }
  const segments: string[] = [];
  for (const rawSegment of decoded.split("/")) {
    // Matrix parameters and trailing dot/space variants are treated as equivalent
    // for policy matching because common upstream stacks discard them.
    const matrixFreeSegment = rawSegment.split(";", 1)[0];
    if (matrixFreeSegment === ".") continue;
    if (matrixFreeSegment === "..") { segments.pop(); continue; }
    const segment = matrixFreeSegment.replace(/[. ]+$/g, "");
    if (!segment) continue;
    segments.push(lowercase ? segment.toLowerCase() : segment);
  }
  const normalized = "/" + segments.join("/");
  try { return encodeURI(normalized); }
  catch { throw new InvalidPathError("Path cannot be safely canonicalized."); }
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

export function parseBody(buf: Buffer | null, contentType?: string, parseJson = true): ParsedBody {
  if (!buf || buf.length === 0) return { raw: null, json: null, isJson: false };
  const ct = (contentType ?? "").toLowerCase();
  const firstNonWhitespace = buf.find(byte => byte !== 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d);
  const looksJson = ct.includes("json") || firstNonWhitespace === 0x7b || firstNonWhitespace === 0x5b;
  if (looksJson) {
    if (!parseJson) {
      try { new TextDecoder("utf-8", { fatal: true }).decode(buf); return { raw: buf, json: null, isJson: true }; }
      catch { return { raw: buf, json: null, isJson: false }; }
    }
    try {
      // Buffer.toString("utf8") silently replaces malformed byte sequences with U+FFFD.
      // MCP requires UTF-8, so decode strictly before parsing rather than accepting
      // a transformed representation that differs from the bytes sent upstream.
      const decoded = new TextDecoder("utf-8", { fatal: true }).decode(buf);
      const json = JSON.parse(decoded.replace(/^\uFEFF/, ""));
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

const MCP_READ_ONLY_METHODS = new Set<string>([
  "resources/templates/list",
  "resources/read",
  "prompts/get",
  "completion/complete",
  "server/discover"
]);

export function isMcpReadOnlyMethod(body: ParsedBody): boolean {
  const j = body.json;
  if (!body.isJson || !j || typeof j !== "object" || Array.isArray(j)) return false;
  const request = j as Record<string, unknown>;
  return request.jsonrpc === "2.0" && typeof request.method === "string" && MCP_READ_ONLY_METHODS.has(request.method);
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
    for (const match of text.normalize("NFKC").toLowerCase().matchAll(TOKEN_RE)) {
      const token = match[0];
      if (token.length > 0) {
        seen.add(token);
        if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(token)) {
          const chars = Array.from(token);
          for (const ch of chars) seen.add(ch);
          for (let i = 0; i + 1 < chars.length; i++) seen.add(chars[i] + chars[i + 1]);
        }
      }
    }
  };

  if (body.raw && body.raw.length > 0) {
    const rawText = body.raw.toString("utf8").replace(/^\uFEFF/, "");
    if (body.isJson) {
      try {
        const parsed = body.json as Record<string, unknown> | null;
        const isToolCall = Boolean(parsed && !Array.isArray(parsed) && parsed.jsonrpc === "2.0" && parsed.method === "tools/call");
        addFrom(canonicalJsonLossless(rawText, isToolCall));
      } catch { addFrom(rawText); }
    } else addFrom(rawText);
  }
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
  if (a.length === 0 && b.length === 0) return 0;
  const setA = new Set(a);
  const setB = new Set(b);
  let inter = 0;
  for (const token of setA) if (setB.has(token)) inter++;
  const union = setA.size + setB.size - inter;
  if (union === 0) return 0;
  return inter / union;
}

function normalizeNumberToken(token: string): string {
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(token);
  if (!match) throw new Error("invalid JSON number");
  const sign = match[1] === "-" ? "-" : "";
  const fraction = match[3] ?? "";
  let digits = (match[2] + fraction).replace(/^0+/, "");
  if (!digits) return "0";
  let exponent = BigInt(match[4] ?? "0") - BigInt(fraction.length);
  while (digits.length > 1 && digits.endsWith("0")) { digits = digits.slice(0, -1); exponent++; }
  return sign + digits + "e" + exponent.toString();
}

function canonicalJsonLossless(source: string, omitTopLevelId = false): string {
  let i = 0;
  const ws = (): void => {
    while (i < source.length) {
      const c = source.charCodeAt(i);
      if (c !== 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) break;
      i++;
    }
  };
  const numberPattern = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
  const parseString = (): string => { const start = i++; while (i < source.length) { const c = source[i++]!; if (c === "\\") { i++; continue; } if (c === '"') return JSON.stringify(JSON.parse(source.slice(start, i))); } throw new Error("unterminated JSON string"); };
  const parseValue = (omitId = false): string => {
    ws(); const c = source[i]; if (c === '"') return parseString();
    if (c === "[") { i++; ws(); const items:string[]=[]; if(source[i]==="]"){i++;return "[]";} while(true){items.push(parseValue());ws();if(source[i]==="]"){i++;break;}if(source[i++]!==",")throw new Error("invalid JSON array");}return "["+items.join(",")+"]"; }
    if (c === "{") { i++;ws();const entries:Array<[string,string]>=[];if(source[i]==="}"){i++;return "{}";}while(true){ws();if(source[i]!== '"')throw new Error("invalid JSON key");const keyToken=parseString();const key=JSON.parse(keyToken) as string;ws();if(source[i++]!==":")throw new Error("missing colon");const v=parseValue();entries.push([key,v]);ws();if(source[i]==="}"){i++;break;}if(source[i++]!==",")throw new Error("invalid object");}const last=new Map<string,string>();for(const [k,v] of entries)last.set(k,v);const keys=[...last.keys()].filter(k=>!(omitId&&k==="id")).sort();return "{"+keys.map(k=>JSON.stringify(k)+":"+last.get(k)).join(",")+"}"; }
    numberPattern.lastIndex = i;
    const num = numberPattern.exec(source);
    if (num && num.index === i) { i = numberPattern.lastIndex; return normalizeNumberToken(num[0]); }
    for (const literal of ["true", "false", "null"]) if (source.startsWith(literal, i)) { i += literal.length; return literal; }
    throw new Error("invalid JSON value");
  };
  const result=parseValue(omitTopLevelId);ws();if(i!==source.length)throw new Error("trailing JSON data");return result;
}

export function hashPayload(body: ParsedBody): string {
  const h = createHash("sha256");
  if (body.isJson && body.raw) {
    try {
      const text = body.raw.toString("utf8").replace(/^\uFEFF/, "");
      const parsed = body.json as Record<string, unknown> | null;
      const isToolCall = Boolean(parsed && !Array.isArray(parsed) && parsed.jsonrpc === "2.0" && parsed.method === "tools/call");
      h.update(canonicalJsonLossless(text, isToolCall));
    } catch { h.update(body.raw); }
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
