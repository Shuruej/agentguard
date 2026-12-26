import { expect, it } from "vitest";
import Database from "better-sqlite3";
import { createServer, request as httpRequest, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createProxyServer } from "../src/proxy.js";
import { createSqliteStore } from "../src/store.js";
import type { AgentGuardConfig } from "../src/config.js";

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve((server.address() as import("node:net").AddressInfo).port);
    });
  });
}

function get(port: number): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      hostname: "127.0.0.1",
      port,
      path: "/storage-failure-check",
      headers: { "x-api-key": "storage-test-key" }
    }, res => {
      const chunks: Buffer[] = [];
      res.on("data", chunk => chunks.push(Buffer.from(chunk)));
      res.on("end", () => resolve({
        status: res.statusCode ?? 0,
        body: Buffer.concat(chunks).toString("utf8")
      }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end();
  });
}

it("fails closed and never forwards when the audit store cannot commit a decision", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agentguard-store-proxy-failure-"));
  const dbPath = join(dir, "agentguard.db");
  let upstreamHits = 0;
  const upstream = createServer((_req, res) => {
    upstreamHits++;
    res.end("upstream-ok");
  });
  const upstreamPort = await listen(upstream);
  const store = createSqliteStore(dbPath);
  const injector = new Database(dbPath);
  const config: AgentGuardConfig = {
    mode: "enforce",
    targetUrl: `http://127.0.0.1:${upstreamPort}`,
    defaultPolicy: "allow",
    listenPort: 0,
    listenHost: "127.0.0.1",
    verifiedKeys: ["storage-test-key"],
    requireVerifiedKeys: true,
    routes: [],
    mcp: { enabled: false },
    dbPath,
    upstreamTimeoutMs: 5000
  };
  const proxy = createProxyServer(config, store);
  try {
    injector.exec("CREATE TRIGGER reject_agentguard_events BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT, 'injected storage failure'); END");
    const proxyAddress = await proxy.listen();
    const failed = await get(proxyAddress.port);
    expect(failed.status).toBe(502);
    expect(JSON.parse(failed.body).error).toBe("agentguard_proxy_error");
    expect(upstreamHits).toBe(0);

    injector.exec("DROP TRIGGER reject_agentguard_events");
    const recovered = await get(proxyAddress.port);
    expect(recovered.status).toBe(200);
    expect(recovered.body).toBe("upstream-ok");
    expect(upstreamHits).toBe(1);
  } finally {
    await proxy.close();
    injector.close();
    store.close();
    await new Promise<void>(resolve => {
      upstream.closeAllConnections?.();
      upstream.close(() => resolve());
    });
    rmSync(dir, { recursive: true, force: true });
  }
});
