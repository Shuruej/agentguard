import http from "node:http";
import { createProxyServer } from "../dist/proxy.js";
import { createSqliteStore } from "../dist/store.js";

const upstream = http.createServer((req, res) => {
  req.resume();
  req.on("end", () => {
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify({ ok: true, method: req.method, path: req.url }));
  });
});
await new Promise((resolve, reject) => {
  upstream.once("error", reject);
  upstream.listen(0, "127.0.0.1", resolve);
});

const store = createSqliteStore(":memory:");
const proxy = createProxyServer({
  mode: "enforce",
  targetUrl: `http://127.0.0.1:${upstream.address().port}`,
  listenPort: 0,
  listenHost: "127.0.0.1",
  verifiedKeys: ["agentguard-k6-test-key"],
  requireVerifiedKeys: true,
  defaultPolicy: "allow",
  routes: [],
  inspectionToken: "agentguard-k6-inspection-token",
  mcp: { enabled: true },
  dbPath: ":memory:",
  upstreamTimeoutMs: 5000,
  writeDedupWindowSec: 60
}, store);

try {
  const address = await proxy.listen();
  console.log(JSON.stringify({ event: "ready", baseUrl: `http://127.0.0.1:${address.port}` }));
  const stop = async () => {
    await proxy.close();
    store.close();
    await new Promise(resolve => upstream.close(resolve));
  };
  process.once("SIGINT", () => void stop().then(() => process.exit(0)));
  process.once("SIGTERM", () => void stop().then(() => process.exit(0)));
} catch (error) {
  store.close();
  await new Promise(resolve => upstream.close(resolve));
  throw error;
}
