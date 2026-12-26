import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { z } from "zod";
import { createProxyServer } from "../dist/proxy.js";
import { createSqliteStore } from "../dist/store.js";
import { defaultConfig, validateConfig } from "../dist/config.js";

const API_KEY = process.env.AGENTGUARD_API_KEY;
if (!API_KEY) throw new Error("Set AGENTGUARD_API_KEY to a non-production test credential before starting the example.");

const sessions = new Map();

function createToolsServer() {
  const server = new McpServer({ name: "agentguard-example", version: "1.0.0" });
  server.registerTool("safe_echo", {
    description: "Return the supplied message without side effects.",
    inputSchema: { message: z.string().max(1000) }
  }, async ({ message }) => ({
    content: [{ type: "text", text: "Echo: " + message }]
  }));
  server.registerTool("create_demo_record", {
    description: "Demonstrate a protected write operation.",
    inputSchema: { name: z.string().min(1).max(100) }
  }, async ({ name }) => ({
    content: [{ type: "text", text: "Demo record created: " + name }]
  }));
  return server;
}

// Backend MCP server. The AgentGuard proxy listens separately on port 8080.
const backendApp = createMcpExpressApp({ host: "127.0.0.1" });
backendApp.post("/mcp", async (req, res) => {
  try {
    const sessionId = req.headers["mcp-session-id"];
    const session = sessionId ? sessions.get(sessionId) : undefined;

    if (!session && !sessionId && req.body?.method === "initialize") {
      const server = createToolsServer();
      let transport;
      transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (id) => sessions.set(id, { transport, server })
      });
      transport.onclose = () => {
        const id = transport.sessionId;
        if (id) sessions.delete(id);
      };
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
      return;
    }

    if (!session) {
      res.status(404).json({ error: "unknown MCP session" });
      return;
    }
    await session.transport.handleRequest(req, res, req.body);
  } catch (error) {
    console.error("MCP server error:", error);
    if (!res.headersSent) res.status(500).end();
  }
});

const backend = backendApp.listen(3001, "127.0.0.1");
await new Promise((resolve, reject) => {
  backend.once("listening", resolve);
  backend.once("error", reject);
});

const config = validateConfig({
  ...defaultConfig(),
  mode: "observe",
  targetUrl: "http://127.0.0.1:3001",
  listenHost: "127.0.0.1",
  listenPort: 8080,
  verifiedKeys: [API_KEY],
  requireVerifiedKeys: true,
  defaultPolicy: "deny",
  routes: [
    { path: "/mcp", method: "POST", maxPerWindow: 100, windowSec: 60 }
  ],
  mcp: { enabled: true, paths: ["/mcp"], readOnlyTools: ["safe_echo"] }
});

const store = createSqliteStore(config.dbPath);
const proxy = createProxyServer(config, store);
const address = await proxy.listen();
console.log("[example] MCP backend listening on http://127.0.0.1:3001/mcp");
console.log("[example] AgentGuard proxy listening on http://" + address.host + ":" + address.port + "/mcp");
console.log("[example] Send x-api-key with your AGENTGUARD_API_KEY value.");
console.log("[example] Started in observe mode. Review decisions before enabling enforce mode.");

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  try { await proxy.close(); } catch {}
  try { store.close(); } catch {}
  await new Promise((resolve) => backend.close(resolve));
}
process.once("SIGINT", () => void shutdown().then(() => process.exit(0)));
process.once("SIGTERM", () => void shutdown().then(() => process.exit(0)));
