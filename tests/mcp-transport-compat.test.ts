import { afterEach, describe, expect, it } from "vitest";
import { createServer, request as httpRequest, type Server } from "node:http";
import { createProxyServer } from "../src/proxy.js";
import { createSqliteStore } from "../src/store.js";
import { parseBody, isMcpReadOnlyMethod, isMcpToolsCall } from "../src/detectors.js";
import type { AgentGuardConfig } from "../src/config.js";

const servers: Server[] = [];
const proxies: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(proxies.splice(0).map(proxy => proxy.close()));
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  })));
});

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve((server.address() as import("node:net").AddressInfo).port);
    });
  });
}

describe("MCP transport compatibility", () => {
  it("classifies protocol read methods as reads and tools/call as a write", () => {
    for (const method of [
      "resources/templates/list",
      "resources/read",
      "prompts/get",
      "completion/complete",
      "server/discover"
    ]) {
      const body = parseBody(Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: 1, method })), "application/json");
      expect(isMcpReadOnlyMethod(body), method).toBe(true);
      expect(isMcpToolsCall(body), method).toBe(false);
    }
    const write = parseBody(Buffer.from(JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "send_payment", arguments: { amount: 10 } }
    })), "application/json");
    expect(isMcpReadOnlyMethod(write)).toBe(false);
    expect(isMcpToolsCall(write)).toBe(true);
  });

  it("forwards MCP OAuth bearer, Last-Event-ID and protocol negotiation headers unchanged", async () => {
    let received: Record<string, string | string[] | undefined> = {};
    const upstream = createServer((req, res) => {
      received = req.headers;
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" });
      res.end("event: message\ndata: resumed\n\n");
    });
    servers.push(upstream);
    const upstreamPort = await listen(upstream);
    const config: AgentGuardConfig = {
      mode: "enforce",
      targetUrl: `http://127.0.0.1:${upstreamPort}`,
      defaultPolicy: "allow",
      listenPort: 0,
      listenHost: "127.0.0.1",
      verifiedKeys: ["resume-test-token"],
      requireVerifiedKeys: true,
      agentIdHeader: "x-agent-id",
      dailyBudgetUsd: 5,
      windowSec: 60,
      maxSimilarCalls: 100,
      similarityThreshold: 0.99,
      writeDedupWindowSec: 60,
      routes: [],
      mcp: { enabled: true, paths: ["/mcp"] },
      webhookAllowedOrigins: [],
      inspectionToken: "mcp-transport-test-inspection-token",
      dbPath: ":memory:",
      upstreamTimeoutMs: 5000
    };
    const store = createSqliteStore(":memory:");
    const proxy = createProxyServer(config, store);
    proxies.push({ close: async () => { await proxy.close(); store.close(); } });
    const address = await proxy.listen();

    const response = await new Promise<{ status: number; body: string; headers: import("node:http").IncomingHttpHeaders }>((resolve, reject) => {
      const req = httpRequest({
        hostname: "127.0.0.1",
        port: address.port,
        path: "/mcp",
        method: "GET",
        headers: {
          authorization: "Bearer resume-test-token",
          accept: "text/event-stream",
          "last-event-id": "event-00042",
          "mcp-protocol-version": "2025-11-25"
        }
      }, res => {
        const chunks: Buffer[] = [];
        res.on("data", chunk => chunks.push(Buffer.from(chunk)));
        res.on("end", () => resolve({
          status: res.statusCode ?? 0,
          body: Buffer.concat(chunks).toString("utf8"),
          headers: res.headers
        }));
        res.on("error", reject);
      });
      req.on("error", reject);
      req.end();
    });

    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toContain("text/event-stream");
    expect(response.body).toContain("data: resumed");
    expect(received.authorization).toBe("Bearer resume-test-token");
    expect(received["last-event-id"]).toBe("event-00042");
    expect(received.accept).toBe("text/event-stream");
    expect(received["mcp-protocol-version"]).toBe("2025-11-25");
  });
});
