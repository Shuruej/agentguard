import { describe, it, expect, afterEach } from "vitest";
import { spawn } from "node:child_process";
import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";

import { createSqliteStore } from "../src/store.js";
import type { Store } from "../src/store.js";
import { createAgentGuard, evaluateRequest } from "../src/guard.js";
import type { GuardRequest } from "../src/guard.js";
import { createProxyServer } from "../src/proxy.js";
import { validateConfig, type AgentGuardConfig } from "../src/config.js";
import { hashPayload, parseBody } from "../src/detectors.js";

const VERIFIED_KEY = "verified-key-123";

function baseConfig(overrides: Partial<AgentGuardConfig> = {}): AgentGuardConfig {
  return {
    mode: "enforce",
    targetUrl: "http://127.0.0.1:1",
    listenPort: 0,
    listenHost: "127.0.0.1",
    verifiedKeys: [VERIFIED_KEY],
    agentIdHeader: "x-agent-id",
    dailyBudgetUsd: 100,
    windowSec: 60,
    maxSimilarCalls: 3,
    similarityThreshold: 0.8,
    writeDedupWindowSec: 60,
    routes: [],
    mcp: { enabled: true },
    webhookAllowedOrigins: overrides.webhookAllowedOrigins ?? (overrides.routes ?? []).flatMap((route) => { try { return route.validation?.webhookUrl ? [new URL(route.validation.webhookUrl).origin] : []; } catch { return []; } }),
    dbPath: ":memory:",
    upstreamTimeoutMs: 5000,
    ...overrides
  };
}

function makeReq(
  method: string,
  path: string,
  opts: { headers?: Record<string, string>; body?: unknown; rawBody?: Buffer; query?: string } = {}
): GuardRequest {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  let body: Buffer | null = null;
  if (opts.rawBody) body = opts.rawBody;
  else if (opts.body !== undefined) {
    body = Buffer.from(typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body));
    if (!headers["content-type"]) headers["content-type"] = "application/json";
  }
  return { method, path, query: opts.query ?? "", headers, body, remoteAddress: "127.0.0.1" };
}

const stores: Store[] = [];
const servers: Server[] = [];

function newStore(): Store {
  const store = createSqliteStore(":memory:");
  stores.push(store);
  return store;
}

afterEach(async () => {
  for (const store of stores.splice(0)) {
    try { store.close(); } catch { /* ignore */ }
  }
  await Promise.all(
    servers.splice(0).map(
      (srv) =>
        new Promise<void>((resolve) => {
          if (!srv.listening) return resolve();
          const anySrv = srv as unknown as { closeAllConnections?: () => void };
          if (typeof anySrv.closeAllConnections === "function") anySrv.closeAllConnections();
          srv.close(() => resolve());
        })
    )
  );
});

function listen(server: Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port));
  });
}

describe("identity tagging", () => {
  it("tags verified, unverified agent, bot, and human", async () => {
    const store = newStore();
    const cfg = baseConfig();
    expect((await evaluateRequest(makeReq("GET", "/ping", { headers: { "x-api-key": VERIFIED_KEY } }), cfg, store)).identity).toBe("verified_agent");
    expect((await evaluateRequest(makeReq("GET", "/ping", { headers: { "x-api-key": "unknown-key" } }), cfg, store)).identity).toBe("unverified_agent");
    expect((await evaluateRequest(makeReq("GET", "/ping", { headers: { "user-agent": "my-agent/1.0" } }), cfg, store)).identity).toBe("unverified_bot");
    expect((await evaluateRequest(makeReq("GET", "/ping", { headers: { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" } }), cfg, store)).identity).toBe("human");
  });
});

describe("verified identity enforcement", () => {
  it("rejects missing and attacker-controlled credentials before they create principals", async () => {
    const store = newStore();
    const cfg = baseConfig({ mode: "observe", requireVerifiedKeys: true, routes: [{ path: "/api/write", method: "POST" }] });
    const attempts = [
      makeReq("POST", "/api/write", { headers: { "x-api-key": "attacker-a", "user-agent": "agent-a" }, body: { action: "run" } }),
      makeReq("POST", "/api/write", { headers: { "x-api-key": "attacker-b", "user-agent": "agent-b" }, body: { action: "run" } }),
      makeReq("POST", "/api/write", { headers: { "user-agent": "my-agent/1.0" }, body: { action: "run" } }),
      makeReq("POST", "/api/write", { body: { action: "run" } })
    ];
    for (const req of attempts) {
      const decision = await evaluateRequest(req, cfg, store);
      expect(decision.verdict).toBe("blocked");
      expect(decision.reason).toBe("verified_identity_required");
      expect(decision.status).toBe(401);
    }
    expect(store.getEvents(20).filter((event) => event.reason === "verified_identity_required")).toHaveLength(4);
    const trusted = await evaluateRequest(makeReq("POST", "/api/write", { headers: { "x-api-key": VERIFIED_KEY }, body: { action: "run" } }), cfg, store);
    expect(trusted.verdict).toBe("allowed");
    expect(trusted.identity).toBe("verified_agent");
  });
});

describe("x-agent-id spoofing protection", () => {
  it("ignores x-agent-id for unverified_agent callers", async () => {
    const store = newStore();
    const cfg = baseConfig();
    const a = await evaluateRequest(makeReq("GET", "/ping", { headers: { "x-api-key": "attacker-a", "x-agent-id": "victim" } }), cfg, store);
    const b = await evaluateRequest(makeReq("GET", "/ping", { headers: { "x-api-key": "attacker-b", "x-agent-id": "victim" } }), cfg, store);
    expect(a.agentId).not.toBe(b.agentId);
    expect(a.agentId).not.toContain("victim");
    expect(b.agentId).not.toContain("victim");
  });

  it("ignores x-agent-id for unverified_bot and human callers", async () => {
    const store = newStore();
    const cfg = baseConfig();
    const bot = await evaluateRequest(makeReq("GET", "/ping", { headers: { "user-agent": "my-bot/1.0", "x-agent-id": "spoofed" } }), cfg, store);
    const human = await evaluateRequest(makeReq("GET", "/ping", { headers: { "user-agent": "Mozilla/5.0 (X11; Linux x86_64)", "x-agent-id": "spoofed" } }), cfg, store);
    expect(bot.agentId).not.toContain("spoofed");
    expect(human.agentId).not.toContain("spoofed");
  });

  it("scopes x-agent-id with keyHash for verified_agent callers", async () => {
    const store = newStore();
    const cfg = baseConfig({ verifiedKeys: ["key-1", "key-2"] });
    const a = await evaluateRequest(makeReq("GET", "/ping", { headers: { "x-api-key": "key-1", "x-agent-id": "worker-1" } }), cfg, store);
    const b = await evaluateRequest(makeReq("GET", "/ping", { headers: { "x-api-key": "key-2", "x-agent-id": "worker-1" } }), cfg, store);
    expect(a.agentId).toMatch(/^verified_agent:[a-f0-9]{16}:worker-1$/);
    expect(a.agentId).not.toBe(b.agentId);
  });
});

describe("daily budget kill-switch", () => {
  it("blocks once spent or when next call would overshoot dailyBudgetUsd", async () => {
    const store = newStore();
    const cfg = baseConfig({ dailyBudgetUsd: 1.5, routes: [{ path: "/api/cost", method: "POST", costPerCallUsd: 1 }] });
    const headers = { "x-api-key": VERIFIED_KEY };
    expect((await evaluateRequest(makeReq("POST", "/api/cost", { headers, body: { n: 1 } }), cfg, store)).verdict).toBe("allowed");
    const b = await evaluateRequest(makeReq("POST", "/api/cost", { headers, body: { n: 2 } }), cfg, store);
    expect(b.verdict).toBe("blocked");
    expect(b.reason).toBe("budget_exceeded");
    expect(b.status).toBe(429);
    expect(b.headers?.["Retry-After"]).toBe("3600");
  });

  it("persists spend across store restarts", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agentguard-test-"));
    const dbPath = join(dir, "guard.db");
    const cfg = baseConfig({ dailyBudgetUsd: 1, dbPath, routes: [{ path: "/api/cost", method: "POST", costPerCallUsd: 1 }] });
    const headers = { "x-api-key": VERIFIED_KEY };
    const s1 = createSqliteStore(dbPath);
    expect((await evaluateRequest(makeReq("POST", "/api/cost", { headers, body: { n: 1 } }), cfg, s1)).verdict).toBe("allowed");
    s1.close();
    const s2 = createSqliteStore(dbPath);
    expect((await evaluateRequest(makeReq("POST", "/api/cost", { headers, body: { n: 2 } }), cfg, s2)).verdict).toBe("blocked");
    s2.close();
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("per-route caps & semantic loop detection", () => {
  it("enforces maxPerWindow and returns 429", async () => {
    const store = newStore();
    const cfg = baseConfig({ routes: [{ path: "/api/rate", method: "GET", maxPerWindow: 2, windowSec: 60 }] });
    const headers = { "x-api-key": VERIFIED_KEY };
    expect((await evaluateRequest(makeReq("GET", "/api/rate", { headers }), cfg, store)).verdict).toBe("allowed");
    expect((await evaluateRequest(makeReq("GET", "/api/rate", { headers }), cfg, store)).verdict).toBe("allowed");
    const r3 = await evaluateRequest(makeReq("GET", "/api/rate", { headers }), cfg, store);
    expect(r3.verdict).toBe("blocked");
    expect(r3.reason).toBe("rate_limit_exceeded");
  });

  it("detects POST semantic loops with Jaccard similarity", async () => {
    const store = newStore();
    const cfg = baseConfig({ maxSimilarCalls: 2, similarityThreshold: 0.8, routes: [{ path: "/api/gen", method: "POST", maxPerWindow: 1000, semanticLoopDetection: true }] });
    const headers = { "x-api-key": VERIFIED_KEY };
    expect((await evaluateRequest(makeReq("POST", "/api/gen", { headers, body: { prompt: "write a blog post about cats and dogs" } }), cfg, store)).verdict).toBe("allowed");
    expect((await evaluateRequest(makeReq("POST", "/api/gen", { headers, body: { prompt: "write a blog post about cats and dogs please" } }), cfg, store)).verdict).toBe("allowed");
    const r3 = await evaluateRequest(makeReq("POST", "/api/gen", { headers, body: { prompt: "write a blog post about cats and dogs today" } }), cfg, store);
    expect(r3.verdict).toBe("blocked");
    expect(r3.reason).toBe("semantic_loop_detected");
  });

  it("respects the global loopDetectionEnabled switch", async () => {
    const store = newStore();
    const cfg = baseConfig({ loopDetectionEnabled: false, maxSimilarCalls: 2, similarityThreshold: 0.8,
      routes: [{ path: "/api/gen", method: "POST", maxPerWindow: 1000, semanticLoopDetection: true }] });
    const headers = { "x-api-key": VERIFIED_KEY };
    const bodies = [
      { prompt: "write a blog post about cats and dogs" },
      { prompt: "write a blog post about cats and dogs please" },
      { prompt: "write a blog post about cats and dogs today" }
    ];
    for (const body of bodies) {
      expect((await evaluateRequest(makeReq("POST", "/api/gen", { headers, body }), cfg, store)).verdict).toBe("allowed");
    }
  });

  it("allows legitimate bulk updates with changing record identifiers by default", async () => {
    const store = newStore();
    const cfg = baseConfig({ maxSimilarCalls: 3, similarityThreshold: 0.8, routes: [{ path: "/api/bulk", method: "POST", maxPerWindow: 1000 }] });
    const headers = { "x-api-key": VERIFIED_KEY };
    for (let customerId = 1001; customerId <= 1008; customerId++) {
      const result = await evaluateRequest(makeReq("POST", "/api/bulk", { headers, body: { customerId, status: "active", notify: true, source: "batch-import", metadata: { region: "west", plan: "standard" } } }), cfg, store);
      expect(result.verdict).toBe("allowed");
    }
  });

  it("detects GET query-string semantic loops", async () => {
    const store = newStore();
    const cfg = baseConfig({ maxSimilarCalls: 2, similarityThreshold: 0.7, routes: [{ path: "/api/search", method: "GET", maxPerWindow: 1000, semanticLoopDetection: true }] });
    const headers = { "x-api-key": VERIFIED_KEY };
    expect((await evaluateRequest(makeReq("GET", "/api/search", { headers, query: "?q=weather+in+paris" }), cfg, store)).verdict).toBe("allowed");
    expect((await evaluateRequest(makeReq("GET", "/api/search", { headers, query: "?q=weather+in+paris" }), cfg, store)).verdict).toBe("allowed");
    const r3 = await evaluateRequest(makeReq("GET", "/api/search", { headers, query: "?q=weather+in+paris+today" }), cfg, store);
    expect(r3.verdict).toBe("blocked");
    expect(r3.reason).toBe("semantic_loop_detected");
  });
});

describe("duplicate write & MCP handling", () => {
  it("ignores JSON-RPC request ids when fingerprinting repeated MCP tool actions", () => {
    const first = parseBody(Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "transfer", arguments: { amount: 5, to: "acct-1" } } })), "application/json");
    const retry = parseBody(Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: 11, method: "tools/call", params: { name: "transfer", arguments: { amount: 5, to: "acct-1" } } })), "application/json");
    const different = parseBody(Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: 12, method: "tools/call", params: { name: "transfer", arguments: { amount: 50, to: "acct-1" } } })), "application/json");
    expect(hashPayload(first)).toBe(hashPayload(retry));
    expect(hashPayload(first)).not.toBe(hashPayload(different));
  });

  it("keeps duplicate protection when Idempotency-Key is present and rejects key conflicts", async () => {
    const store = newStore();
    const cfg = baseConfig({ routes: [{ path: "/api/write", method: "POST", maxPerWindow: 1000 }] });
    const headers = { "x-api-key": VERIFIED_KEY, "idempotency-key": "abc-123" };
    const body = { item: "widget", qty: 1 };
    expect((await evaluateRequest(makeReq("POST", "/api/write", { headers, body }), cfg, store)).verdict).toBe("allowed");
    expect((await evaluateRequest(makeReq("POST", "/api/write", { headers, body }), cfg, store)).status).toBe(409);
    const conflict = await evaluateRequest(makeReq("POST", "/api/write", { headers, body: { item: "widget", qty: 2 } }), cfg, store);
    expect(conflict.status).toBe(422);
    expect(conflict.reason).toBe("idempotency_key_conflict");
    const randomKey = await evaluateRequest(makeReq("POST", "/api/write", { headers: { "x-api-key": VERIFIED_KEY, "idempotency-key": "random-new-key" }, body }), cfg, store);
    expect(randomKey.status).toBe(409);
  });

  it("respects the global writeDedupEnabled switch", async () => {
    const store = newStore();
    const cfg = baseConfig({ writeDedupEnabled: false,
      routes: [{ path: "/api/write", method: "POST", maxPerWindow: 1000 }] });
    const headers = { "x-api-key": VERIFIED_KEY };
    const body = { item: "widget", quantity: 1 };
    expect((await evaluateRequest(makeReq("POST", "/api/write", { headers, body }), cfg, store)).verdict).toBe("allowed");
    expect((await evaluateRequest(makeReq("POST", "/api/write", { headers, body }), cfg, store)).verdict).toBe("allowed");
  });

  it("does not semantic-loop block allowlisted read-only MCP tools with varied arguments", async () => {
    const store = newStore();
    const cfg = baseConfig({
      maxSimilarCalls: 3,
      similarityThreshold: 0.8,
      routes: [{ path: "/mcp", method: "POST", maxPerWindow: 6, semanticLoopDetection: true }],
      mcp: { enabled: true, readOnlyTools: ["get_weather"] }
    });
    const headers = { "x-api-key": VERIFIED_KEY };
    const cities = ["Karachi", "Lahore", "Islamabad", "Peshawar", "Quetta", "Multan"];
    for (const [index, city] of cities.entries()) {
      const result = await evaluateRequest(makeReq("POST", "/mcp", {
        headers,
        body: { jsonrpc: "2.0", id: index + 1, method: "tools/call", params: { name: "get_weather", arguments: { city } } }
      }), cfg, store);
      expect(result.verdict).toBe("allowed");
    }
    const limited = await evaluateRequest(makeReq("POST", "/mcp", {
      headers,
      body: { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "get_weather", arguments: { city: "Hyderabad" } } }
    }), cfg, store);
    expect(limited.verdict).toBe("blocked");
    expect(limited.reason).toBe("rate_limit_exceeded");
  });

  it("keeps budget and validation enforcement active for allowlisted read-only MCP tools", async () => {
    const store = newStore();
    const budgetConfig = baseConfig({
      dailyBudgetUsd: 0.2,
      routes: [{ path: "/mcp", method: "POST", costPerCallUsd: 0.1 }],
      mcp: { enabled: true, readOnlyTools: ["get_weather"] }
    });
    const headers = { "x-api-key": VERIFIED_KEY };
    const call = (id: number) => makeReq("POST", "/mcp", {
      headers,
      body: { jsonrpc: "2.0", id, method: "tools/call", params: { name: "get_weather", arguments: { city: "Karachi" } } }
    });
    expect((await evaluateRequest(call(1), budgetConfig, store)).verdict).toBe("allowed");
    expect((await evaluateRequest(call(2), budgetConfig, store)).verdict).toBe("allowed");
    const overBudget = await evaluateRequest(call(3), budgetConfig, store);
    expect(overBudget.verdict).toBe("blocked");
    expect(overBudget.reason).toBe("budget_exceeded");

    const webhook = createServer((req, res) => { req.resume(); res.statusCode = 403; res.end("denied"); });
    servers.push(webhook);
    const webhookPort = await listen(webhook);
    const validationStore = newStore();
    const validationConfig = baseConfig({
      routes: [{ path: "/mcp", method: "POST", validation: { action: "webhook", webhookUrl: "http://127.0.0.1:" + webhookPort + "/validate", timeoutMs: 1000 } }],
      mcp: { enabled: true, readOnlyTools: ["get_weather"] }
    });
    const rejected = await evaluateRequest(call(4), validationConfig, validationStore);
    expect(rejected.verdict).toBe("blocked");
    expect(rejected.reason).toBe("validation_rejected");
  });
  it("honors mcp.enabled toggle", async () => {
    const storeOn = newStore();
    const cfgOn = baseConfig({ mcp: { enabled: true }, routes: [{ path: "/mcp", method: "POST", maxPerWindow: 1 }] });
    const init = { jsonrpc: "2.0", id: 1, method: "initialize", params: {} };
    const headers = { "x-api-key": VERIFIED_KEY };
    expect((await evaluateRequest(makeReq("POST", "/mcp", { headers, body: init }), cfgOn, storeOn)).verdict).toBe("allowed");
    const lifecycleLimited = await evaluateRequest(makeReq("POST", "/mcp", { headers, body: init }), cfgOn, storeOn);
    expect(lifecycleLimited.verdict).toBe("blocked");
    expect(lifecycleLimited.reason).toBe("rate_limit_exceeded");
    expect((await evaluateRequest(makeReq("POST", "/mcp", { headers, body: init }), cfgOn, storeOn)).reason).toBe("rate_limit_exceeded");

    const storeOff = newStore();
    const cfgOff = baseConfig({ mcp: { enabled: false }, routes: [{ path: "/mcp", method: "POST", maxPerWindow: 1 }] });
    expect((await evaluateRequest(makeReq("POST", "/mcp", { headers, body: init }), cfgOff, storeOff)).verdict).toBe("allowed");
    expect((await evaluateRequest(makeReq("POST", "/mcp", { headers, body: init }), cfgOff, storeOff)).verdict).toBe("blocked");
  });
});

describe("observe mode & validation webhooks", () => {
  it("logs would_block in observe mode", async () => {
    const store = newStore();
    const cfg = baseConfig({ mode: "observe", routes: [{ path: "/api/rate", method: "GET", maxPerWindow: 1 }] });
    const headers = { "x-api-key": VERIFIED_KEY };
    expect((await evaluateRequest(makeReq("GET", "/api/rate", { headers }), cfg, store)).verdict).toBe("allowed");
    expect((await evaluateRequest(makeReq("GET", "/api/rate", { headers }), cfg, store)).verdict).toBe("would_block");
  });

  it("does not leak credentials in webhook HTTP headers OR JSON body payload.headers", async () => {
    let capturedHttpHeaders: Record<string, string | string[] | undefined> = {};
    let capturedBody: Record<string, unknown> = {};
    const webhook = createServer((req, res) => {
      capturedHttpHeaders = req.headers;
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        capturedBody = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        res.statusCode = 200;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ allow: true }));
      });
    });
    servers.push(webhook);
    const port = await listen(webhook);

    const store = newStore();
    const cfg = baseConfig({
      routes: [{ path: "/api/publish", method: "POST", validation: { action: "webhook", webhookUrl: `http://127.0.0.1:${port}/validate`, timeoutMs: 2000 } }]
    });

    const d = await evaluateRequest(
      makeReq("POST", "/api/publish", {
        headers: { "x-api-key": VERIFIED_KEY, authorization: "Bearer verified-key-123", "content-type": "application/json" },
        body: { id: 1 }
      }),
      cfg,
      store
    );
    expect(d.verdict).toBe("allowed");
    expect(capturedHttpHeaders["x-api-key"]).toBeUndefined();
    expect(capturedHttpHeaders["authorization"]).toBeUndefined();
    const forwardedHeaders = (capturedBody.headers ?? {}) as Record<string, string>;
    expect(forwardedHeaders["x-api-key"]).toBeUndefined();
    expect(forwardedHeaders["authorization"]).toBeUndefined();
    expect(forwardedHeaders["content-type"]).toBe("application/json");
  });

  it("fails closed when validation webhook times out", async () => {
    const webhook = createServer((req) => { req.resume(); });
    servers.push(webhook);
    const port = await listen(webhook);
    const store = newStore();
    const cfg = baseConfig({
      routes: [{ path: "/api/slow", method: "POST", validation: { action: "webhook", webhookUrl: `http://127.0.0.1:${port}/v`, timeoutMs: 150 } }]
    });
    const d = await evaluateRequest(makeReq("POST", "/api/slow", { headers: { "x-api-key": VERIFIED_KEY }, body: { z: 1 } }), cfg, store);
    expect(d.verdict).toBe("blocked");
    expect(d.status).toBe(403);
  });
});

describe("middleware & end-to-end reverse proxy", () => {
  it("matches routes case-insensitively but forwards case-sensitive identifiers unchanged", async () => {
    let upstreamPath = "";
    const upstream = createServer((req, res) => { upstreamPath = req.url ?? ""; req.resume(); res.end("ok"); });
    servers.push(upstream);
    const upstreamPort = await listen(upstream);
    const proxy = createProxyServer(baseConfig({
      targetUrl: "http://127.0.0.1:" + upstreamPort,
      routes: [{ path: "/api/customers/*", method: "GET", maxPerWindow: 1, windowSec: 60 }]
    }), newStore());
    const address = await proxy.listen();
    try {
      const first = await new Promise<number>((resolve, reject) => {
        const req = httpRequest({ hostname: "127.0.0.1", port: address.port, path: "/API/CUSTOMERS/ABC123?expand=OrderItems", headers: { "x-api-key": VERIFIED_KEY } }, (res) => { res.resume(); res.on("end", () => resolve(res.statusCode ?? 0)); });
        req.on("error", reject); req.end();
      });
      expect(first).toBe(200);
      expect(upstreamPath).toBe("/API/CUSTOMERS/ABC123?expand=OrderItems");
      const second = await new Promise<number>((resolve, reject) => {
        const req = httpRequest({ hostname: "127.0.0.1", port: address.port, path: "/api/customers/second", headers: { "x-api-key": VERIFIED_KEY } }, (res) => { res.resume(); res.on("end", () => resolve(res.statusCode ?? 0)); });
        req.on("error", reject); req.end();
      });
      expect(second).toBe(429);
    } finally { await proxy.close(); }
  });

  it("releases a write reservation only when ECONNREFUSED proves no request bytes reached upstream", async () => {
    const probe = createServer();
    const port = await listen(probe);
    await new Promise<void>((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
    const store = newStore();
    const proxy = createProxyServer(baseConfig({
      targetUrl: `http://127.0.0.1:${port}`,
      routes: [{ path: "/api/charge", method: "POST", maxPerWindow: 10, windowSec: 60 }]
    }), store);
    const address = await proxy.listen();
    const payload = Buffer.from(JSON.stringify({ amount: 25, currency: "USD" }));
    const send = () => new Promise<{ status: number; body: string; headers: import("node:http").IncomingHttpHeaders }>((resolve, reject) => {
      const request = httpRequest({ hostname: "127.0.0.1", port: address.port, path: "/api/charge", method: "POST", headers: { "content-type": "application/json", "content-length": String(payload.length), "x-api-key": VERIFIED_KEY } }, (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8"), headers: response.headers }));
      });
      request.on("error", reject);
      request.end(payload);
    });
    try {
      const refused = await send();
      expect(refused.status).toBe(502);
      expect(refused.headers["x-agentguard-not-forwarded"]).toBe("true");
      expect(JSON.parse(refused.body).not_forwarded).toBe(true);
      expect(store.getUnresolvedWrites(10)).toHaveLength(0);

      let upstreamHits = 0;
      const upstream = createServer((req, res) => { upstreamHits++; req.resume(); res.end("charged"); });
      servers.push(upstream);
      await new Promise<void>((resolve, reject) => upstream.listen(port, "127.0.0.1", (error?: Error) => error ? reject(error) : resolve()));
      const retried = await send();
      expect(retried.status).toBe(200);
      expect(retried.body).toBe("charged");
      expect(upstreamHits).toBe(1);
      expect(store.getUnresolvedWrites(10)).toHaveLength(0);
    } finally {
      await proxy.close();
      store.close();
    }
  });
  it("streams Server-Sent Events without buffering the upstream response", async () => {
    const upstream = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", "x-accel-buffering": "no" });
      res.flushHeaders();
      res.write("event: ready\ndata: first\n\n");
      const timer = setTimeout(() => { res.write("event: update\ndata: second\n\n"); res.end(); }, 250);
      res.on("close", () => clearTimeout(timer));
    });
    servers.push(upstream);
    const upstreamPort = await listen(upstream);
    const proxy = createProxyServer(baseConfig({ targetUrl: "http://127.0.0.1:" + upstreamPort }), newStore());
    const address = await proxy.listen();
    try {
      let firstByteAt = 0;
      const started = performance.now();
      let resolveFirst!: (value: { headers: import("node:http").IncomingHttpHeaders; firstChunk: string }) => void;
      const firstChunk = new Promise<{ headers: import("node:http").IncomingHttpHeaders; firstChunk: string }>((resolve) => { resolveFirst = resolve; });
      const completed = new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = httpRequest({ hostname: "127.0.0.1", port: address.port, path: "/events" }, (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => {
            chunks.push(chunk);
            if (!firstByteAt) { firstByteAt = performance.now(); resolveFirst({ headers: res.headers, firstChunk: chunk.toString("utf8") }); }
          });
          res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
          res.on("error", reject);
        });
        req.on("error", reject); req.end();
      });
      const first = await firstChunk;
      expect(performance.now() - started).toBeLessThan(200);
      expect(first.headers["content-type"]).toContain("text/event-stream");
      expect(first.headers["content-length"]).toBeUndefined();
      expect(first.firstChunk).toContain("data: first");
      const final = await completed;
      expect(final.status).toBe(200);
      expect(final.body).toContain("event: ready\ndata: first");
      expect(final.body).toContain("event: update\ndata: second");
      expect(firstByteAt).toBeGreaterThan(0);
    } finally { await proxy.close(); }
  });

  it("aborts an incomplete MCP SSE response on upstream idle timeout and keeps the write uncertain", async () => {
    let upstreamClosed = false;
    const upstream = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" });
      res.flushHeaders();
      res.write("event: message\ndata: {\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"content\":[]}}\n\n");
      res.on("close", () => { upstreamClosed = true; });
    });
    servers.push(upstream);
    const upstreamPort = await listen(upstream);
    const store = createSqliteStore(":memory:");
    const proxy = createProxyServer(baseConfig({
      targetUrl: "http://127.0.0.1:" + upstreamPort,
      upstreamTimeoutMs: 1500,
      routes: [{ path: "/mcp", method: "POST", maxPerWindow: 100, upstreamTimeoutMs: 250 }]
    }), store);
    const address = await proxy.listen();
    const payload = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "slow_tool", arguments: {} } }));
    try {
      const result = await new Promise<{ status: number; aborted: boolean }>((resolve, reject) => {
        const req = httpRequest({ hostname: "127.0.0.1", port: address.port, path: "/mcp", method: "POST", headers: { "content-type": "application/json", "content-length": String(payload.length), "x-api-key": VERIFIED_KEY } }, (res) => {
          let settled = false;
          res.on("data", () => {});
          res.on("aborted", () => { if (!settled) { settled = true; resolve({ status: res.statusCode ?? 0, aborted: true }); } });
          res.on("end", () => { if (!settled) { settled = true; resolve({ status: res.statusCode ?? 0, aborted: false }); } });
          res.on("error", () => { if (!settled) { settled = true; resolve({ status: res.statusCode ?? 0, aborted: true }); } });
        });
        req.on("error", (error) => reject(error));
        req.end(payload);
      });
      expect(result.status).toBe(200);
      expect(result.aborted).toBe(true);
      expect(upstreamClosed).toBe(true);
      const unresolved = store.getUnresolvedWrites(10);
      expect(unresolved).toHaveLength(1);
      expect(unresolved[0]?.state).toBe("uncertain");
    } finally {
      await proxy.close();
      store.close();
    }
  });
  it("works with Express 5 body parsers while preserving the exact original bytes", async () => {
    let captured: Record<string, unknown> = {};
    const webhook = createServer((req, res) => { const chunks: Buffer[] = []; req.on("data", (c: Buffer) => chunks.push(c)); req.on("end", () => { captured = JSON.parse(Buffer.concat(chunks).toString("utf8")); res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ allow: true })); }); });
    servers.push(webhook); const webhookPort = await listen(webhook);
    const store = newStore();
    const cfg = baseConfig({ routes: [{ path: "/api/form", method: "POST", validation: { action: "webhook", webhookUrl: `http://127.0.0.1:${webhookPort}/validate`, timeoutMs: 2000 } }] });
    const guard = createAgentGuard(cfg, store);
    const app = express();
    app.use(express.urlencoded({ extended: false, verify(req, _res, buffer) { (req as any).rawBody = Buffer.from(buffer); } }));
    app.use(guard.middleware);
    app.post("/api/form", (req, res) => { res.json({ parsed: req.body }); });
    const server = createServer(app); servers.push(server); const port = await listen(server);
    const original = Buffer.from("amount=10&memo=hello+world");
    const response = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const request = httpRequest({ hostname: "127.0.0.1", port, path: "/api/form", method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "content-length": String(original.length), "x-api-key": VERIFIED_KEY } }, (res) => { const chunks: Buffer[] = []; res.on("data", (chunk: Buffer) => chunks.push(chunk)); res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") })); });
      request.on("error", reject); request.end(original);
    });
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body).parsed).toEqual({ amount: "10", memo: "hello world" });
    expect(captured.bodyText).toBe("amount=10&memo=hello+world");
    expect(captured.bodyBase64).toBe(original.toString("base64"));
  });

  it("prefers body-parser rawBody bytes over re-serializing a parsed body", async () => {
    let captured: Record<string, unknown> = {};
    const webhook = createServer((req, res) => { const chunks: Buffer[] = []; req.on("data", (c: Buffer) => chunks.push(c)); req.on("end", () => { captured = JSON.parse(Buffer.concat(chunks).toString("utf8")); res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ allow: true })); }); });
    servers.push(webhook); const webhookPort = await listen(webhook);
    const store = newStore();
    const cfg = baseConfig({ routes: [{ path: "/api/form", method: "POST", validation: { action: "webhook", webhookUrl: `http://127.0.0.1:${webhookPort}/validate`, timeoutMs: 2000 } }] });
    const guard = createAgentGuard(cfg, store);
    const original = Buffer.from("amount=10&memo=hello+world");
    const req: any = { method: "POST", url: "/api/form", headers: { "content-type": "application/x-www-form-urlencoded", "x-api-key": VERIFIED_KEY }, body: { amount: "10", memo: "hello world" }, rawBody: original, socket: { remoteAddress: "127.0.0.1" } };
    const res: any = { statusCode: 200, setHeader() {}, end() {}, once() {} };
    let nextCalled = false;
    await guard.middleware(req, res, () => { nextCalled = true; });
    expect(nextCalled).toBe(true);
    expect(captured.bodyText).toBe("amount=10&memo=hello+world");
    expect(captured.bodyBase64).toBe(original.toString("base64"));
    expect(req.body).toEqual({ amount: "10", memo: "hello world" });
  });

  it("assigns req.body from raw stream when no body parser ran", async () => {
    const store = newStore();
    const guard = createAgentGuard(baseConfig(), store);
    const app = createServer((req, res) => {
      void guard.middleware(req, res, () => {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ isBuffer: Buffer.isBuffer((req as any).body), data: JSON.parse((req as any).body.toString("utf8")) }));
      });
    });
    servers.push(app);
    const port = await listen(app);
    const res = await fetch(`http://127.0.0.1:${port}/any`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": VERIFIED_KEY },
      body: JSON.stringify({ hello: "world" })
    });
    const json = (await res.json()) as { isBuffer: boolean; data: { hello: string } };
    expect(json.isBuffer).toBe(true);
    expect(json.data.hello).toBe("world");
  });

  it("proxies allowed requests and blocks duplicates", async () => {
    const target = createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        res.statusCode = 200;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ ok: true }));
      });
    });
    servers.push(target);
    const targetPort = await listen(target);
    const store = newStore();
    const proxy = createProxyServer(
      baseConfig({ targetUrl: `http://127.0.0.1:${targetPort}`, inspectionToken: "test-inspection-token", routes: [{ path: "/api/write", method: "POST", maxPerWindow: 1000 }] }),
      store
    );
    const { port } = await proxy.listen();
    try {
      expect((await fetch(`http://127.0.0.1:${port}/__agentguard/health`, { headers: { "x-agentguard-token": "test-inspection-token" } })).status).toBe(200);
      expect((await fetch(`http://127.0.0.1:${port}/api/write`, { method: "POST", headers: { "content-type": "application/json", "x-api-key": VERIFIED_KEY }, body: JSON.stringify({ a: 1 }) })).status).toBe(200);
      expect((await fetch(`http://127.0.0.1:${port}/api/write`, { method: "POST", headers: { "content-type": "application/json", "x-api-key": VERIFIED_KEY }, body: JSON.stringify({ a: 1 }) })).status).toBe(409);
    } finally {
      await proxy.close();
    }
  });
});

describe("AgentGuard hardening regressions", () => {
  it("atomically reserves budget across concurrent async webhook validations", async () => {
    const webhook = createServer((req, res) => {
      req.resume();
      req.on("end", () => setTimeout(() => {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ allow: true }));
      }, 120));
    });
    servers.push(webhook);
    const port = await listen(webhook);
    const store = newStore();
    const cfg = baseConfig({
      dailyBudgetUsd: 1.5,
      routes: [{ path: "/charge", method: "POST", costPerCallUsd: 1,
        validation: { action: "webhook", webhookUrl: `http://127.0.0.1:${port}/validate`, timeoutMs: 1000 } }]
    });
    const headers = { "x-api-key": VERIFIED_KEY };
    const results = await Promise.all([
      evaluateRequest(makeReq("POST", "/charge", { headers, body: { id: "a" } }), cfg, store),
      evaluateRequest(makeReq("POST", "/charge", { headers, body: { id: "b" } }), cfg, store)
    ]);
    expect(results.filter(r => r.verdict === "allowed")).toHaveLength(1);
    expect(results.filter(r => r.reason === "budget_exceeded")).toHaveLength(1);
    expect(store.getSpend("verified_agent:" + (await import("node:crypto")).createHash("sha256").update(VERIFIED_KEY).digest("hex").slice(0,16), new Date().toISOString().slice(0,10))).toBe(1);
  });

  it("shares the verified principal budget across x-agent-id rotations", async () => {
    const store = newStore();
    const cfg = baseConfig({ dailyBudgetUsd: 1.5, routes: [{ path: "/cost", method: "GET", costPerCallUsd: 1 }] });
    const a = await evaluateRequest(makeReq("GET", "/cost", { headers: { "x-api-key": VERIFIED_KEY, "x-agent-id": "worker-a" } }), cfg, store);
    const b = await evaluateRequest(makeReq("GET", "/cost", { headers: { "x-api-key": VERIFIED_KEY, "x-agent-id": "worker-b" } }), cfg, store);
    expect(a.verdict).toBe("allowed");
    expect(b.verdict).toBe("blocked");
    expect(a.agentId).not.toBe(b.agentId);
  });

  it("returns deterministic 413 for proxy bodies over 10 MB", async () => {
    const target = createServer((req, res) => { req.resume(); res.end("unexpected"); });
    servers.push(target);
    const targetPort = await listen(target);
    const proxy = createProxyServer(baseConfig({ targetUrl: `http://127.0.0.1:${targetPort}`, inspectionToken: "test-inspection-token" }), newStore());
    const { port } = await proxy.listen();
    try {
      const response = await fetch(`http://127.0.0.1:${port}/oversized`, {
        method: "POST", headers: { "content-type": "application/octet-stream" }, body: Buffer.alloc(10 * 1024 * 1024 + 1)
      });
      expect(response.status).toBe(413);
      expect(await response.json()).toEqual({ error: "payload_too_large", message: "Request body exceeds 10 MB limit." });
    } finally { await proxy.close(); }
  });

  it("strips Connection-nominated request and response headers", async () => {
    let received: Record<string, string | string[] | undefined> = {};
    const target = createServer((req, res) => {
      received = req.headers;
      req.resume();
      res.setHeader("connection", "x-secret-response");
      res.setHeader("x-secret-response", "must-not-pass");
      res.end("ok");
    });
    servers.push(target);
    const targetPort = await listen(target);
    const proxy = createProxyServer(baseConfig({ targetUrl: `http://127.0.0.1:${targetPort}`, inspectionToken: "test-inspection-token" }), newStore());
    const { port } = await proxy.listen();
    try {
      const response = await new Promise<{ headers: Record<string, string | string[] | undefined> }>((resolve, reject) => {
        const req = httpRequest({ hostname: "127.0.0.1", port, path: "/headers", headers: { connection: "keep-alive, x-secret-hop, x-secret-response", "x-secret-hop": "must-not-pass" } }, res => {
          res.resume(); res.on("end", () => resolve({ headers: res.headers }));
        });
        req.on("error", reject); req.end();
      });
      expect(received["x-secret-hop"]).toBeUndefined();
      expect(response.headers["x-secret-response"]).toBeUndefined();
    } finally { await proxy.close(); }
  });
});

  it("returns deterministic 413 from middleware for bodies over 10 MB", async () => {
    const store = newStore();
    const guard = createAgentGuard(baseConfig(), store);
    const app = createServer((req, res) => {
      void guard.middleware(req, res, () => { res.end("unexpected"); });
    });
    servers.push(app);
    const port = await listen(app);
    const response = await fetch(`http://127.0.0.1:${port}/oversized-middleware`, {
      method: "POST", headers: { "content-type": "application/octet-stream" }, body: Buffer.alloc(10 * 1024 * 1024 + 1)
    });
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: "payload_too_large", message: "Request body exceeds 10 MB limit." });
  });

describe("deep QA regression fixes", () => {
  it("atomically reserves a per-route rate slot before delayed webhook validation", async () => {
    const webhook = createServer((req, res) => { req.resume(); req.on("end", () => setTimeout(() => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ allow: true })); }, 120)); });
    servers.push(webhook); const port = await listen(webhook); const store = newStore();
    const cfg = baseConfig({ routes: [{ path: "/atomic-rate", method: "GET", maxPerWindow: 1, validation: { action: "webhook", webhookUrl: "http://127.0.0.1:" + port + "/v", timeoutMs: 1500 } }] });
    const results = await Promise.all([evaluateRequest(makeReq("GET", "/atomic-rate"), cfg, store), evaluateRequest(makeReq("GET", "/atomic-rate"), cfg, store)]);
    expect(results.filter(x => x.verdict === "allowed")).toHaveLength(1); expect(results.find(x => x.reason === "rate_limit_exceeded")?.status).toBe(429);
  });
  it("atomically reserves duplicate-write hashes before delayed webhook validation", async () => {
    const webhook = createServer((req, res) => { req.resume(); req.on("end", () => setTimeout(() => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ allow: true })); }, 120)); });
    servers.push(webhook); const port = await listen(webhook); const store = newStore();
    const cfg = baseConfig({ routes: [{ path: "/atomic-write", method: "POST", validation: { action: "webhook", webhookUrl: "http://127.0.0.1:" + port + "/v", timeoutMs: 1500 } }] });
    const input = makeReq("POST", "/atomic-write", { headers: { "x-api-key": VERIFIED_KEY }, body: { transfer: 100, to: "acct-2" } });
    const results = await Promise.all([evaluateRequest(input, cfg, store), evaluateRequest(input, cfg, store)]);
    expect(results.filter(x => x.verdict === "allowed")).toHaveLength(1); expect(results.find(x => x.reason === "duplicate_write_blocked")?.status).toBe(409);
  });
  it("rejects webhook redirects without contacting the redirect target", async () => {
    let secondHits = 0; const second = createServer((req, res) => { secondHits++; req.resume(); res.end(JSON.stringify({ allow: true })); });
    servers.push(second); const secondPort = await listen(second);
    const first = createServer((req, res) => { req.resume(); res.writeHead(307, { location: "http://127.0.0.1:" + secondPort + "/internal" }); res.end(); });
    servers.push(first); const firstPort = await listen(first); const store = newStore();
    const cfg = baseConfig({ routes: [{ path: "/redirect-check", method: "POST", validation: { action: "webhook", webhookUrl: "http://127.0.0.1:" + firstPort + "/validate", timeoutMs: 1000 } }] });
    const d = await evaluateRequest(makeReq("POST", "/redirect-check", { body: { canary: "not-forwarded" } }), cfg, store);
    expect(d.verdict).toBe("blocked"); expect(d.status).toBe(403); expect(d.reason).toBe("validation_rejected"); expect(secondHits).toBe(0);
  });
  it("uses integer microdollars for exact $0.30 budget boundaries", async () => {
    const store = newStore(); const cfg = baseConfig({ dailyBudgetUsd: 0.30, routes: [{ path: "/fractional", method: "GET", costPerCallUsd: 0.10 }] });
    const results = []; for (let i = 0; i < 4; i++) results.push(await evaluateRequest(makeReq("GET", "/fractional", { headers: { "x-api-key": VERIFIED_KEY } }), cfg, store));
    expect(results.slice(0, 3).every(x => x.verdict === "allowed")).toBe(true); expect(results[3].verdict).toBe("blocked"); expect(results[3].reason).toBe("budget_exceeded");
    const principal = "verified_agent:" + (await import("node:crypto")).createHash("sha256").update(VERIFIED_KEY).digest("hex").slice(0, 16);
    expect(store.getSpend(principal, new Date().toISOString().slice(0,10))).toBe(0.3);
  });
  it("strips headers nominated by the upstream response Connection header", async () => {
    const target = createServer((req, res) => { req.resume(); res.setHeader("Connection", "keep-alive, x-private-response"); res.setHeader("x-private-response", "secret"); res.end("ok"); });
    servers.push(target); const targetPort = await listen(target); const proxy = createProxyServer(baseConfig({ targetUrl: "http://127.0.0.1:" + targetPort }), newStore()); const address = await proxy.listen();
    try { const response = await fetch("http://127.0.0.1:" + address.port + "/response-headers"); expect(response.status).toBe(200); expect(response.headers.get("x-private-response")).toBeNull(); await response.text(); } finally { await proxy.close(); }
  });
  it("rejects non-finite webhook timeoutMs in config", () => {
    const raw = { ...baseConfig({ listenPort: 8080 }), routes: [{ path: "/bad-timeout", method: "POST", validation: { action: "webhook", webhookUrl: "http://127.0.0.1:4000/v", timeoutMs: Infinity } }] };
    expect(() => validateConfig(raw)).toThrow(/timeoutMs must be a positive number/);
  });
  it("validates and preserves a route-specific upstream timeout", () => {
    const raw = { ...baseConfig({ listenPort: 8080 }), routes: [{ path: "/slow-mcp", method: "POST", upstreamTimeoutMs: 240000 }] };
    expect(validateConfig(raw).routes?.[0]?.upstreamTimeoutMs).toBe(240000);
    expect(() => validateConfig({ ...raw, routes: [{ path: "/slow-mcp", method: "POST", upstreamTimeoutMs: 3600001 }] })).toThrow(/upstreamTimeoutMs must be an integer between 1 and 3600000/);
  });  it("rejects non-http webhook URL protocols in config", () => {
    const raw = { ...baseConfig({ listenPort: 8080 }), routes: [{ path: "/bad-protocol", method: "POST", validation: { action: "webhook", webhookUrl: "file:///etc/passwd" } }] };
    expect(() => validateConfig(raw)).toThrow(/must use http/);
  });
  it("refunds budget, route slot and duplicate-write reservation after webhook rejection", async () => {
    let calls = 0; const webhook = createServer((req, res) => { req.resume(); req.on("end", () => { calls++; if (calls === 1) { res.statusCode = 403; res.end("no"); } else { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ allow: true })); } }); });
    servers.push(webhook); const port = await listen(webhook); const store = newStore();
    const cfg = baseConfig({ dailyBudgetUsd: 1, routes: [{ path: "/rollback-all", method: "POST", maxPerWindow: 1, costPerCallUsd: 0.5, validation: { action: "webhook", webhookUrl: "http://127.0.0.1:" + port + "/v", timeoutMs: 1000 } }] });
    const input = makeReq("POST", "/rollback-all", { headers: { "x-api-key": VERIFIED_KEY }, body: { payment: "same" } }); const first = await evaluateRequest(input, cfg, store); const second = await evaluateRequest(input, cfg, store);
    expect(first.status).toBe(403); expect(second.verdict).toBe("allowed");
    const principal = "verified_agent:" + (await import("node:crypto")).createHash("sha256").update(VERIFIED_KEY).digest("hex").slice(0,16);
    expect(store.getSpend(principal, new Date().toISOString().slice(0,10))).toBe(0.5);
  });
  it("prunes audit events beyond 30 days while retaining events inside the window", () => {
    const store = newStore();
    const old = Date.now() - 31 * 24 * 60 * 60 * 1000;
    const recent = Date.now() - 29 * 24 * 60 * 60 * 1000;
    store.recordEvent({ ts: old, agentId: "qa", identity: "human", method: "GET", path: "/old", routeKey: "GET:/old", verdict: "allowed", reason: "allowed", spendUsd: 0 });
    store.recordEvent({ ts: recent, agentId: "qa", identity: "human", method: "GET", path: "/recent", routeKey: "GET:/recent", verdict: "allowed", reason: "allowed", spendUsd: 0 });
    store.prune(Date.now() - 24 * 60 * 60 * 1000);
    expect(store.getEvents(10).map(event => event.path)).toEqual(["/recent"]);
  });
  it("retains unresolved spend and prunes only settled spend beyond 90 days", () => {
    const store = newStore();
    const day91 = new Date(Date.now() - 91 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const day89 = new Date(Date.now() - 89 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const day100 = new Date(Date.now() - 100 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    store.addSpend("settled-old-agent", day91, 0.2);
    store.addSpend("settled-recent-agent", day89, 0.4);
    const pending = store.reserveRequest({ principalId: "pending-old-agent", day: day100, amountUsd: 0.3, routeKey: "POST:/old", payloadHash: "old-pending", writeSinceTs: 0, ts: Date.now() - 100 * 24 * 60 * 60 * 1000 });
    expect(pending.ok).toBe(true);
    store.prune(Date.now() - 24 * 60 * 60 * 1000);
    expect(store.getSpend("settled-old-agent", day91)).toBe(0);
    expect(store.getSpend("settled-recent-agent", day89)).toBe(0.4);
    expect(store.getSpend("pending-old-agent", day100)).toBe(0.3);
    expect(store.getUnresolvedWrites(10)).toHaveLength(1);
  });
});
describe("SQLite multi-process contention", () => {
  it("initializes a fresh shared SQLite database and serializes 320 reservations across eight Node processes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agentguard-contention-test-")); const dbPath = join(dir, "shared.db");
    const day = new Date().toISOString().slice(0, 10);
    try {
      const workerPath = join(process.cwd(), "tests", "sqlite-contention-worker.mjs");
      const results = await Promise.all(Array.from({ length: 8 }, () => new Promise<{ succeeded:number; rejected:number; errors:number }>((resolve, reject) => {
        const child = spawn(process.execPath, [workerPath, dbPath, "shared-principal", day, "0.05", "40"], { cwd: process.cwd() });
        let stdout = ""; let stderr = ""; child.stdout.on("data", chunk => stdout += chunk); child.stderr.on("data", chunk => stderr += chunk);
        child.on("error", reject); child.on("close", code => { try { if (code !== 0) throw new Error(stderr || "worker exit " + code); resolve(JSON.parse(stdout)); } catch (e) { reject(e); } });
      })));
      const totals = results.reduce((a, x) => ({ succeeded:a.succeeded+x.succeeded, rejected:a.rejected+x.rejected, errors:a.errors+x.errors }), { succeeded:0, rejected:0, errors:0 });
      const verify = createSqliteStore(dbPath); const stored = verify.getSpend("shared-principal", day); verify.close();
      expect(totals).toEqual({ succeeded:5, rejected:315, errors:0 }); expect(stored).toBe(0.05);
    } finally { rmSync(dir, { recursive:true, force:true }); }
  });
});
