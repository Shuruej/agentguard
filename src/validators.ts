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

export async function runValidation(
  validation: ValidationConfig,
  ctx: ValidationContext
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
    try { webhook = new URL(validation.webhookUrl); } catch { return { allow: false, reason: "validation_rejected", detail: "webhookUrl must be a valid http(s) URL" }; }
    if (webhook.protocol !== "http:" && webhook.protocol !== "https:") return { allow: false, reason: "validation_rejected", detail: "webhookUrl protocol must be http or https" };

    const timeoutMs = validation.timeoutMs ?? 3000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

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

      const res = await fetch(webhook, {
        redirect: "manual",
        method: "POST",
        headers: {
          "content-type": "application/json",
          "user-agent": "agentguard/1.0"
        },
        body: JSON.stringify(payload),
        signal: controller.signal
      });

      if (res.status >= 300 && res.status < 400) {
        return { allow: false, reason: "validation_rejected", detail: `webhook redirect rejected (HTTP ${res.status})` };
      }

      if (!res.ok) {
        return {
          allow: false,
          reason: "validation_rejected",
          detail: `webhook responded with status ${res.status}`
        };
      }

      let data: unknown = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }

      if (
        data !== null &&
        typeof data === "object" &&
        !Array.isArray(data) &&
        (data as Record<string, unknown>).allow === true
      ) {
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
    } finally {
      clearTimeout(timer);
    }
  }

  return { allow: true, reason: "validation_none" };
}
