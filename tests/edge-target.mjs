import http from "node:http";
import { defaultConfig } from "../dist/config.js";
import { createProxyServer } from "../dist/proxy.js";
import { createSqliteStore } from "../dist/store.js";

const upstream = http.createServer((req, res) => {
  req.resume();
  req.on("end", () => {
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify({ ok: true, path: req.url }));
  });
});
await new Promise((resolve, reject) => {
  upstream.once("error", reject);
  upstream.listen(0, "127.0.0.1", resolve);
});

const config = defaultConfig();
config.mode = "observe";
config.defaultPolicy = "allow";
config.targetUrl = `http://127.0.0.1:${upstream.address().port}`;
config.listenHost = "127.0.0.1";
config.listenPort = 43119;
config.dbPath = ":memory:";
config.mcp = { enabled: false, paths: ["/mcp"], readOnlyTools: [] };
config.routes = [];

const store = createSqliteStore(":memory:");
const proxy = createProxyServer(config, store);
await proxy.listen();
console.log(JSON.stringify({ event: "ready", listen: "http://127.0.0.1:43119" }));

let closing = false;
const stop = async () => {
  if (closing) return;
  closing = true;
  await proxy.close();
  store.close();
  await new Promise(resolve => upstream.close(resolve));
};
process.once("SIGINT", () => void stop().then(() => process.exit(0)));
process.once("SIGTERM", () => void stop().then(() => process.exit(0)));
