import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { lookup as dnsLookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import type { LookupFunction } from "node:net";
import type { ValidationConfig } from "./config.js";

export interface ValidationContext {
  routePath: string;
  method: string;
  path: string;
  agentId: string;
  identity: string;
  headers: Record<string, string | string[] | undefined>;
  body: unknown;
  bodyText: string;
  bodyBase64: string | null;
  contentType: string;
  query: string;
  ts: number;
}

export interface ValidationResult {
  allow: boolean;
  reason: string;
  detail?: string;
}

const MAX_WEBHOOK_RESPONSE_BYTES = 64 * 1024;
const DENIED_IPV4 = new BlockList();
for (const [subnet, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24],
  ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24],
  ["224.0.0.0", 4], ["240.0.0.0", 4]
] as const) DENIED_IPV4.addSubnet(subnet, prefix, "ipv4");

const DENIED_IPV6 = new BlockList();
for (const [subnet, prefix] of [["2001:0::", 23], ["2001:2::", 48], ["2001:db8::", 32], ["2001:10::", 28], ["2001:20::", 28], ["2002::", 16], ["3fff::", 20]] as const) DENIED_IPV6.addSubnet(subnet, prefix, "ipv6");

export function isGloballyRoutableAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !DENIED_IPV4.check(address, "ipv4");
  if (family !== 6) return false;

  const value = address.toLowerCase();
  // Only accept global-unicast 2000::/3. This excludes loopback, link-local,
  // unique-local, multicast, unspecified and IPv4-mapped IPv6 by default.
  const firstHextet = Number.parseInt(value.split(":")[0] || "0", 16);
  if ((firstHextet & 0xe000) !== 0x2000) return false;
  return !DENIED_IPV6.check(address, "ipv6");
}

function pickHeaders(headers: Record<string, string | string[] | undefined>): Record<string, string> {
  const wanted = ["user-agent", "x-agent-id", "content-type", "idempotency-key"];
  const normalized: Record<string, string | string[] | undefined> = {};
  for (const [key, value] of Object.entries(headers)) normalized[key.toLowerCase()] = value;
  const out: Record<string, string> = {};
  for (const name of wanted) {
    const v = normalized[name];
    if (typeof v === "string") out[name] = v;
    else if (Array.isArray(v) && v.length > 0) out[name] = v[0];
  }
  return out;
}

async function postWebhook(
  url: URL,
  payload: unknown,
  timeoutMs: number
): Promise<{ status: number; body: Buffer }> {
  const startedAt = Date.now();
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const family = isIP(host);
  let pinnedAddresses: Array<{ address: string; family: number }> = [];

  if (family !== 0) {
    // Literal IP destinations are permitted only because the operator has
    // explicitly allowlisted this exact origin in configuration.
    pinnedAddresses = [{ address: host, family }];
  } else {
    let dnsTimer: ReturnType<typeof setTimeout> | undefined;
    let addresses;
    try {
      addresses = await Promise.race([
        dnsLookup(host, { all: true, verbatim: true }),
        new Promise<never>((_, reject) => { dnsTimer = setTimeout(() => reject(new Error("webhook DNS resolution timed out")), timeoutMs); })
      ]);
    } finally { if (dnsTimer) clearTimeout(dnsTimer); }
    if (addresses.length === 0) throw new Error("webhook host did not resolve to an IP address");
    if (addresses.some((entry) => !isGloballyRoutableAddress(entry.address))) {
      throw new Error("webhook hostname resolves to a private, local, link-local or special-use IP address");
    }
    // Pin the validated address for the actual socket connection. This avoids
    // a second DNS lookup and closes the common DNS-rebinding time-of-check gap.
    pinnedAddresses = addresses;
  }

  const requestTimeoutMs = timeoutMs - (Date.now() - startedAt);
  if (requestTimeoutMs < 1) throw new Error("webhook request timed out");
  const transport = url.protocol === "https:" ? httpsRequest : httpRequest;
  const body = Buffer.from(JSON.stringify(payload));
  const headers = {
    "content-type": "application/json",
    "content-length": String(body.length),
    "user-agent": "agentguard/1.0",
    host: url.host
  };

  return await new Promise((resolve, reject) => {
    let settled = false;
    let responseBytes = 0;
    const chunks: Buffer[] = [];
    const finish = (error?: Error, result?: { status: number; body: Buffer }): void => {
      if (settled) return;
      settled = true;
      clearTimeout(totalTimer);
      if (error) reject(error);
      else resolve(result!);
    };
    const options: Record<string, unknown> = {
      protocol: url.protocol,
      hostname: host,
      port: url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80,
      method: "POST",
      path: url.pathname + url.search,
      headers,
      timeout: requestTimeoutMs,
      rejectUnauthorized: true
    };
    if (url.protocol === "https:" && family === 0) options.servername = host;
    if (family === 0) {
      options.autoSelectFamily = true;
      options.autoSelectFamilyAttemptTimeout = 250;
      const pinnedLookup = ((_: string, lookupOptions: { all?: boolean; family?: number }, callback: (...args: unknown[]) => void) => {
        if (lookupOptions?.all) {
          callback(null, pinnedAddresses);
          return;
        }
        const selected = pinnedAddresses.find(entry => !lookupOptions?.family || entry.family === lookupOptions.family) ?? pinnedAddresses[0];
        if (!selected) callback(Object.assign(new Error("No validated webhook address matches the requested IP family."), { code: "ENOTFOUND" }));
        else callback(null, selected.address, selected.family);
      }) as LookupFunction;
      options.lookup = pinnedLookup;
    }

    const request = transport(options as never, (response) => {
      response.on("data", (chunk: Buffer) => {
        if (settled) return;
        responseBytes += chunk.length;
        if (responseBytes > MAX_WEBHOOK_RESPONSE_BYTES) {
          request.destroy(new Error("webhook response exceeded 64 KiB"));
          return;
        }
        chunks.push(chunk);
      });
      response.on("end", () => finish(undefined, {
        status: response.statusCode ?? 502,
        body: Buffer.concat(chunks, responseBytes)
      }));
      response.on("error", (error) => finish(error));
    });
    const totalTimer = setTimeout(() => request.destroy(new Error("webhook request timed out")), requestTimeoutMs);
    request.setTimeout(requestTimeoutMs, () => request.destroy(new Error("webhook request timed out")));
    request.on("error", (error) => finish(error));
    request.end(body);
  });
}

export async function runValidation(
  validation: ValidationConfig,
  ctx: ValidationContext,
  allowedOrigins: readonly string[] = []
): Promise<ValidationResult> {
  if (validation.action === "block") {
    return {
      allow: false,
      reason: "validation_blocked",
      detail: "route configured with validation.action = block"
    };
  }

  if (validation.action === "webhook") {
    if (!validation.webhookUrl) {
      return { allow: false, reason: "validation_misconfigured", detail: "webhookUrl is missing" };
    }

    let webhook: URL;
    try { webhook = new URL(validation.webhookUrl); }
    catch { return { allow: false, reason: "validation_rejected", detail: "webhookUrl must be a valid http(s) URL" }; }
    if (webhook.protocol !== "http:" && webhook.protocol !== "https:") {
      return { allow: false, reason: "validation_rejected", detail: "webhookUrl protocol must be http or https" };
    }
    if (webhook.username || webhook.password || webhook.hash) {
      return { allow: false, reason: "validation_rejected", detail: "webhookUrl must not contain credentials or a fragment" };
    }
    if (!allowedOrigins.includes(webhook.origin)) {
      return { allow: false, reason: "validation_rejected", detail: "webhook origin is not present in webhookAllowedOrigins" };
    }

    const timeoutMs = validation.timeoutMs ?? 3000;
    try {
      const payload = {
        route: ctx.routePath,
        method: ctx.method,
        path: ctx.path,
        agentId: ctx.agentId,
        identity: ctx.identity,
        ts: ctx.ts,
        headers: pickHeaders(ctx.headers),
        contentType: ctx.contentType,
        query: ctx.query,
        body: ctx.body,
        bodyText: ctx.bodyText,
        bodyBase64: ctx.bodyBase64
      };

      const response = await postWebhook(webhook, payload, timeoutMs);
      if (response.status >= 300 && response.status < 400) {
        return { allow: false, reason: "validation_rejected", detail: `webhook redirect rejected (HTTP ${response.status})` };
      }
      if (response.status < 200 || response.status >= 300) {
        return { allow: false, reason: "validation_rejected", detail: `webhook responded with status ${response.status}` };
      }

      let data: unknown = null;
      try { data = JSON.parse(response.body.toString("utf8")); }
      catch { data = null; }

      if (data !== null && typeof data === "object" && !Array.isArray(data) && (data as Record<string, unknown>).allow === true) {
        return { allow: true, reason: "validation_approved" };
      }
      return {
        allow: false,
        reason: "validation_rejected",
        detail: 'webhook did not respond with { "allow": true }'
      };
    } catch (err) {
      return {
        allow: false,
        reason: "validation_rejected",
        detail: `webhook error/timeout: ${(err as Error).message}`
      };
    }
  }

  return { allow: true, reason: "validation_none" };
}
