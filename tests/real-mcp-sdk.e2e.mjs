import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createSqliteStore } from "../dist/store.js";
import { createProxyServer } from "../dist/proxy.js";

const dir = mkdtempSync(join(tmpdir(), "agentguard-real-mcp-"));
let safeExecutions = 0;
let restrictedExecutions = 0;
let transferExecutions = 0;
let webhookCalls = 0;
const sessions = new Map();

function createMcpServer() {
  const server = new McpServer({ name: "agentguard-real-sdk-test-server", version: "1.0.0" });
  server.registerTool("safe_echo", {
    description: "Echo a supplied message",
    inputSchema: { text: z.string() }
  }, async ({ text }) => {
    safeExecutions++;
    return { content: [{ type: "text", text: `echo:${text}` }] };
  });
  server.registerTool("restricted_operation", {
    description: "Restricted test action",
    inputSchema: { target: z.string() }
  }, async ({ target }) => {
    restrictedExecutions++;
    return { content: [{ type: "text", text: `processed:${target}` }] };
  });
  server.registerTool("transfer", { description: "State-changing transfer test", inputSchema: { target: z.string() } }, async ({ target }) => { transferExecutions++; return { content: [{ type: "text", text: "transferred:" + target }] }; });
  server.registerResource(
    "status",
    "agentguard://status",
    { description: "AgentGuard status", mimeType: "text/plain" },
    async (uri) => ({
      contents: [{ uri: uri.href, text: "ready", mimeType: "text/plain" }]
    })
  );
  server.registerPrompt(
    "greeting",
    {
      description: "Greeting prompt",
      argsSchema: { name: z.string() }
    },
    async ({ name }) => ({
      messages: [{ role: "user", content: { type: "text", text: `Say hello to ${name}.` } }]
    })
  );
  return server;
}

const backendApp = createMcpExpressApp({ host: "127.0.0.1" });
backendApp.post("/mcp", async (req, res) => {
  try {
    const sessionId = req.headers["mcp-session-id"];
    let session = sessionId ? sessions.get(sessionId) : undefined;
    if (!session && !sessionId && req.body?.method === "initialize") {
      const server = createMcpServer();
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
    console.error("MCP SDK server error:", error);
    if (!res.headersSent) res.status(500).end();
  }
});
const backend = backendApp.listen(0, "127.0.0.1");
await new Promise((resolve, reject) => { backend.once("listening", resolve); backend.once("error", reject); });
const backendPort = backend.address().port;

const webhookApp = createMcpExpressApp({ host: "127.0.0.1" });
webhookApp.post("/validate", (req, res) => {
  webhookCalls++;
  const tool = req.body?.body?.params?.name;
  res.json({ allow: tool !== "restricted_operation" });
});
const webhook = webhookApp.listen(0, "127.0.0.1");
await new Promise((resolve, reject) => { webhook.once("listening", resolve); webhook.once("error", reject); });
const webhookPort = webhook.address().port;

const store = createSqliteStore(join(dir, "agentguard.db"));
const config = {
  mode: "enforce",
  targetUrl: `http://127.0.0.1:${backendPort}`,
  listenHost: "127.0.0.1",
  listenPort: 0,
  verifiedKeys: ["real-mcp-sdk-test-key"],
  webhookAllowedOrigins: [`http://127.0.0.1:${webhookPort}`],
  agentIdHeader: "x-agent-id",
  dailyBudgetUsd: 10,
  windowSec: 60,
  maxSimilarCalls: 20,
  similarityThreshold: 0.95,
  writeDedupWindowSec: 60,
  routes: [{
    path: "/mcp",
    method: "POST",
    maxPerWindow: 100,
    windowSec: 60,
    costPerCallUsd: 0.001,
    validation: {
      action: "webhook",
      webhookUrl: `http://127.0.0.1:${webhookPort}/validate`,
      timeoutMs: 2000
    }
  }],
  mcp: { enabled: true, readOnlyTools: ["safe_echo"] },
  dbPath: join(dir, "agentguard.db"),
  upstreamTimeoutMs: 5000
};

const proxy = createProxyServer(config, store);
const proxyAddress = await proxy.listen();
const client = new Client({ name: "agentguard-e2e-client", version: "1.0.0" }, { capabilities: {} });
const clientTransport = new StreamableHTTPClientTransport(
  new URL(`http://127.0.0.1:${proxyAddress.port}/mcp`),
  { requestInit: { headers: { "x-api-key": "real-mcp-sdk-test-key", "x-agent-id": "real-sdk-agent" } } }
);

try {
  await client.connect(clientTransport);
  const listed = await client.listTools();
  const first = await client.callTool({ name: "safe_echo", arguments: { text: "hello" } });
  let transferBlocked = 0;
  for (let i = 0; i < 5; i++) { try { await client.callTool({ name: "transfer", arguments: { target: "same-account" } }, undefined, { onprogress: () => {} }); } catch { transferBlocked++; } }

  let readOnlyDuplicateAllowed = false;
  let readOnlyDuplicateError = "";
  try {
    const repeated = await client.callTool({ name: "safe_echo", arguments: { text: "hello" } });
    readOnlyDuplicateAllowed = !repeated.isError;
  } catch (error) {
    readOnlyDuplicateError = String(error.message ?? error);
  }

  const distinct = await client.callTool({ name: "safe_echo", arguments: { text: "different" } });
  const listedResources = await client.listResources();
  const resourceRead = await client.readResource({ uri: "agentguard://status" });
  const listedPrompts = await client.listPrompts();
  const promptRead = await client.getPrompt({ name: "greeting", arguments: { name: "Ada" } });
  let permissionDenied = false;
  let permissionError = "";
  try {
    await client.callTool({ name: "restricted_operation", arguments: { target: "sample-record" } });
  } catch (error) {
    permissionDenied = true;
    permissionError = String(error.message ?? error);
  }

  const result = {
    server: "official @modelcontextprotocol/sdk McpServer + StreamableHTTPServerTransport",
    client: "official @modelcontextprotocol/sdk Client + StreamableHTTPClientTransport",
    toolsListed: listed.tools.map((tool) => tool.name),
    firstToolCallSucceeded: !first.isError,
    readOnlyDuplicateAllowed,
    readOnlyDuplicateError,
    distinctArgumentsAllowed: !distinct.isError,
    resourcesListed: listedResources.resources.map((resource) => resource.uri),
    resourceReadSucceeded: resourceRead.contents.some((content) => content.text === "ready"),
    promptsListed: listedPrompts.prompts.map((prompt) => prompt.name),
    promptReadSucceeded: promptRead.messages.some((message) => message.content?.text === "Say hello to Ada."),
    permissionDenied,
    permissionError,
    safeToolExecutions: safeExecutions,
    restrictedToolExecutions: restrictedExecutions,
    transferToolExecutions: transferExecutions,
    transferDuplicateCallsBlocked: transferBlocked,
    validationWebhookCalls: webhookCalls,
    expected: { safeToolExecutions: 3, restrictedToolExecutions: 0 }
  };
  console.log(JSON.stringify(result, null, 2));

  if (
    !listed.tools.some((tool) => tool.name === "safe_echo") ||
    first.isError ||
    !readOnlyDuplicateAllowed ||
    distinct.isError ||
    !listedResources.resources.some((resource) => resource.uri === "agentguard://status") ||
    !resourceRead.contents.some((content) => content.text === "ready") ||
    !listedPrompts.prompts.some((prompt) => prompt.name === "greeting") ||
    !promptRead.messages.some((message) => message.content?.text === "Say hello to Ada.") ||
    !permissionDenied ||
    safeExecutions !== 3 ||
    restrictedExecutions !== 0 ||
    transferExecutions !== 1 ||
    transferBlocked !== 4
  ) process.exitCode = 1;
} finally {
  await client.close().catch(() => {});
  await proxy.close();
  store.close();
  for (const session of sessions.values()) await session.transport.close().catch(() => {});
  await new Promise((resolve) => backend.close(resolve));
  await new Promise((resolve) => webhook.close(resolve));
  rmSync(dir, { recursive: true, force: true });
}
