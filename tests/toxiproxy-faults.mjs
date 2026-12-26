import assert from "node:assert/strict";
import http from "node:http";
import { createProxyServer } from "../dist/proxy.js";
import { createSqliteStore } from "../dist/store.js";

const apiUrl = process.env.AGENTGUARD_TOXIPROXY_URL;
const authToken = process.env.TOXIPROXY_AUTH_TOKEN;
if (!apiUrl) throw new Error("Set AGENTGUARD_TOXIPROXY_URL to an isolated Toxiproxy API endpoint.");
if (!authToken) throw new Error("Set TOXIPROXY_AUTH_TOKEN; the Toxiproxy API must be authenticated.");

const apiHeaders = { authorization: `Bearer ${authToken}`, "content-type": "application/json" };
async function api(path, method = "GET", body) {
  const response = await fetch(new URL(path, apiUrl), {
    method,
    headers: apiHeaders,
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`Toxiproxy API ${method} ${path} failed: ${response.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}

const writes = [];
const upstream = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", chunk => chunks.push(chunk));
  req.on("end", () => {
    if (req.method === "POST") writes.push(Buffer.concat(chunks).toString("utf8"));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, method: req.method, path: req.url }));
  });
});
await new Promise((resolve, reject) => {
  upstream.once("error", reject);
  upstream.listen(0, "127.0.0.1", resolve);
});
const upstreamPort = upstream.address().port;
const proxyName = `agentguard-${process.pid}`;
let proxy;
let store;
const report = [];

async function addToxic(name, type, stream, attributes) {
  await api(`/proxies/${proxyName}/toxics`, "POST", { name, type, stream, toxicity: 1, attributes });
}
async function removeToxic(name) {
  await api(`/proxies/${proxyName}/toxics/${name}`, "DELETE");
}
async function clearToxics() {
  const toxics = await api(`/proxies/${proxyName}/toxics`);
  for (const toxic of toxics) await removeToxic(toxic.name);
}
async function closeQuietly(resource) {
  if (!resource) return;
  await new Promise(resolve => {
    resource.closeAllConnections?.();
    resource.close(() => resolve());
  });
}

try {
  const version = await api("/version");
  const created = await api("/proxies", "POST", {
    name: proxyName,
    listen: "127.0.0.1:0",
    upstream: `127.0.0.1:${upstreamPort}`
  });
  const toxiproxyListenPort = Number(created.listen.split(":").at(-1));
  assert.ok(toxiproxyListenPort > 0, "Toxiproxy must allocate an ephemeral listener");

  store = createSqliteStore(":memory:");
  proxy = createProxyServer({
    mode: "enforce",
    targetUrl: `http://127.0.0.1:${toxiproxyListenPort}`,
    listenPort: 0,
    listenHost: "127.0.0.1",
    verifiedKeys: ["toxiproxy-integration-key"],
    defaultPolicy: "allow",
    routes: [{ path: "/write", method: "POST", maxPerWindow: 1000 }],
    inspectionToken: "toxiproxy-integration-inspection-token",
    mcp: { enabled: true },
    dbPath: ":memory:",
    writeDedupWindowSec: 60,
    upstreamTimeoutMs: 600
  }, store);
  const address = await proxy.listen();
  const base = `http://127.0.0.1:${address.port}`;
  const headers = { "x-api-key": "toxiproxy-integration-key", "content-type": "application/json" };

  const baseline = await fetch(`${base}/baseline`);
  assert.equal(baseline.status, 200);
  report.push({ scenario: "baseline", status: baseline.status });

  await addToxic("latency_up", "latency", "upstream", { latency: 90, jitter: 0 });
  await addToxic("latency_down", "latency", "downstream", { latency: 90, jitter: 0 });
  const latencyStarted = performance.now();
  const delayed = await fetch(`${base}/latency`);
  await delayed.arrayBuffer();
  const latencyMs = Math.round(performance.now() - latencyStarted);
  assert.equal(delayed.status, 200);
  assert.ok(latencyMs >= 150, `expected bidirectional latency >=150ms, observed ${latencyMs}ms`);
  report.push({ scenario: "bidirectional-latency", status: delayed.status, elapsedMs: latencyMs });
  await clearToxics();

  await addToxic("response_blackhole", "timeout", "downstream", { timeout: 0 });
  const timeoutStarted = performance.now();
  const timedOut = await fetch(`${base}/timeout`);
  const timeoutBody = await timedOut.text();
  const timeoutMs = Math.round(performance.now() - timeoutStarted);
  assert.equal(timedOut.status, 502, `expected upstream timeout 502, got ${timedOut.status}: ${timeoutBody}`);
  assert.ok(timeoutMs >= 400 && timeoutMs < 3000, `unexpected timeout duration: ${timeoutMs}ms`);
  report.push({ scenario: "upstream-response-timeout", status: timedOut.status, elapsedMs: timeoutMs });
  await clearToxics();

  const beforeWrites = writes.length;
  const uncertainBody = JSON.stringify({ action: "charge", amount: 17, reference: "toxiproxy-reset-case" });
  await addToxic("response_reset", "reset_peer", "downstream", { timeout: 0 });
  let resetObserved = false;
  try {
    const response = await fetch(`${base}/write`, { method: "POST", headers, body: uncertainBody });
    await response.arrayBuffer();
    resetObserved = response.status >= 500;
  } catch {
    resetObserved = true;
  }
  assert.ok(resetObserved, "downstream TCP reset must be visible to the caller");
  assert.equal(writes.length, beforeWrites + 1, "upstream must receive the write before its response is reset");
  const unresolved = store.getUnresolvedWrites(20);
  assert.equal(unresolved.length, 1, "the interrupted write must remain unresolved for reconciliation");
  assert.equal(unresolved[0].state, "uncertain", "a write with an ambiguous upstream outcome must be uncertain");
  report.push({ scenario: "downstream-reset-after-write", callerObservedFailure: true, upstreamReceivedWrite: true, unresolvedState: unresolved[0].state });

  await clearToxics();
  const duplicateRetry = await fetch(`${base}/write`, { method: "POST", headers, body: uncertainBody });
  await duplicateRetry.arrayBuffer();
  assert.equal(duplicateRetry.status, 409, "an unresolved write must block an automatic duplicate retry");
  assert.equal(writes.length, beforeWrites + 1, "blocked duplicate retry must not reach upstream");
  report.push({ scenario: "uncertain-write-retry", status: duplicateRetry.status, upstreamWriteCountUnchanged: true });

  const refusedBody = JSON.stringify({ action: "notify", reference: "toxiproxy-refused-case" });
  const beforeRefused = writes.length;
  await api(`/proxies/${proxyName}`, "POST", { ...created, enabled: false });
  const refused = await fetch(`${base}/write`, { method: "POST", headers, body: refusedBody });
  await refused.arrayBuffer();
  assert.equal(refused.status, 502);
  assert.equal(refused.headers.get("x-agentguard-not-forwarded"), "true", "a fresh refused connection must be identified as not forwarded");
  assert.equal(writes.length, beforeRefused, "a disabled proxy must not deliver the write upstream");
  await api(`/proxies/${proxyName}`, "POST", { ...created, enabled: true });
  const safeRetry = await fetch(`${base}/write`, { method: "POST", headers, body: refusedBody });
  await safeRetry.arrayBuffer();
  assert.equal(safeRetry.status, 200, "a proven-not-forwarded write must be safely retryable");
  assert.equal(writes.length, beforeRefused + 1, "the safe retry must be delivered exactly once");
  report.push({ scenario: "refused-connection-safe-retry", firstStatus: refused.status, notForwarded: true, retryStatus: safeRetry.status, deliveredOnce: true });

  console.log(JSON.stringify({
    toxiproxy: version.version ?? "available",
    scenarios: report,
    result: "passed"
  }, null, 2));
} finally {
  if (proxy) await proxy.close();
  if (store) store.close();
  try { await clearToxics(); } catch { /* proxy may not have been created */ }
  try { await api(`/proxies/${proxyName}`, "DELETE"); } catch { /* proxy may not have been created */ }
  await closeQuietly(upstream);
}
