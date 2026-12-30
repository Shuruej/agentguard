#!/usr/bin/env node
import { existsSync, writeFileSync, accessSync, readFileSync, constants as fsConstants } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createConnection } from "node:net";
import { connect as tlsConnect } from "node:tls";
import { defaultConfig, loadConfig } from "./config.js";
import { createSqliteStore } from "./store.js";
import { createProxyServer } from "./proxy.js";

interface ParsedArgs {
  cmd: string;
  flags: Record<string, string>;
}

interface DoctorCheck {
  name: string;
  status: "pass" | "fail" | "warn";
  detail: string;
}

function parseArgs(argv: string[]): ParsedArgs {
  const cmd = argv[0] ?? "";
  const flags: Record<string, string> = {};
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = "true";
      }
    }
  }
  return { cmd, flags };
}

const packageVersion = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version as string;

function printUsage(): void {
  console.log(`AgentGuard v${packageVersion}

Usage:
  agentguard init    [--config agentguard.config.json]
  agentguard doctor  [--config agentguard.config.json] [--json]
  agentguard start   [--config agentguard.config.json]
  agentguard writes    [--config agentguard.config.json] [--limit 100] [--json]
  agentguard reconcile --id <write-id> --outcome committed|released --confirm-upstream-checked [--config agentguard.config.json]
  agentguard version

Inspection endpoints (on the proxy port; require x-agentguard-token from config):
  GET /__agentguard/health
  GET /__agentguard/stats
  GET /__agentguard/events?limit=50
`);
}

function checkTcpUrl(rawUrl: string, timeoutMs = 3000): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    const url = new URL(rawUrl);
    const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
    let settled = false;
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (error) rejectPromise(error);
      else resolvePromise();
    };
    const socket = url.protocol === "https:"
      ? tlsConnect({ host: url.hostname, port, servername: url.hostname, rejectUnauthorized: true })
      : createConnection({ host: url.hostname, port });
    socket.setTimeout(timeoutMs, () => finish(new Error("connection timed out")));
    socket.once(url.protocol === "https:" ? "secureConnect" : "connect", () => {
      if (url.protocol === "https:") {
        const secureSocket = socket as ReturnType<typeof tlsConnect>;
        if (secureSocket.authorized) finish();
        else finish(new Error(secureSocket.authorizationError?.toString() ?? "TLS certificate validation failed"));
      } else finish();
    });
    socket.once("error", (error) => finish(error));
  });
}

async function runDoctor(configPath: string, jsonOutput: boolean): Promise<void> {
  const checks: DoctorCheck[] = [];
  const add = (name: string, status: DoctorCheck["status"], detail: string): void => {
    checks.push({ name, status, detail });
  };

  const [nodeMajor, nodeMinor] = process.versions.node.split(".").map(Number);
  const supportedNode = nodeMajor > 22 || (nodeMajor === 22 && nodeMinor >= 13);
  add("node-version", supportedNode ? "pass" : "fail", `Node.js ${process.versions.node}; requires >=22.13.0`);

  let config;
  try {
    config = loadConfig(configPath);
    add("configuration", "pass", `Valid config: ${resolve(configPath)}`);
  } catch (error) {
    add("configuration", "fail", error instanceof Error ? error.message : String(error));
    printDoctor(checks, jsonOutput);
    process.exitCode = 1;
    return;
  }

  const dbPath = config.dbPath ?? "./agentguard.db";
  if (dbPath === ":memory:" || dbPath.startsWith("file:")) {
    add("database-path", "pass", `SQLite database path configured: ${dbPath}`);
  } else {
    try {
      const parent = dirname(resolve(dbPath));
      accessSync(parent, fsConstants.W_OK);
      if (existsSync(dbPath)) accessSync(dbPath, fsConstants.W_OK);
      add("database-path", "pass", `Database location is writable: ${resolve(dbPath)}`);
    } catch (error) {
      add("database-path", "fail", error instanceof Error ? error.message : String(error));
    }
  }

  let tempDir: string | undefined;
  try {
    tempDir = await mkdtemp(join(tmpdir(), "agentguard-doctor-"));
    const store = createSqliteStore(join(tempDir, "doctor.db"));
    store.recordEvent({
      ts: Date.now(), agentId: "doctor", identity: "verified_agent",
      method: "GET", path: "/doctor", routeKey: "doctor",
      verdict: "allowed", reason: "doctor_sqlite_smoke", spendUsd: 0
    });
    const stats = store.getStats();
    store.close();
    if (stats.totalEvents !== 1) throw new Error("SQLite read-after-write check failed");
    add("sqlite-engine", "pass", "Temporary database created, schema initialized, write/read succeeded");
  } catch (error) {
    add("sqlite-engine", "fail", error instanceof Error ? error.message : String(error));
  } finally {
    if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }

  try {
    if (dbPath === ":memory:" || !existsSync(resolve(dbPath))) {
      add("unresolved-writes", "warn", "No existing persistent database found; doctor did not create one and there are no persisted reservations to inspect");
    } else {
      const operationalStore = createSqliteStore(dbPath);
      try {
        const unresolved = operationalStore.getUnresolvedWrites(1000);
        add("unresolved-writes", unresolved.length > 0 ? "warn" : "pass", unresolved.length > 0 ? `${unresolved.length} pending/uncertain write reservation(s); inspect with agentguard writes and reconcile only after checking upstream outcomes` : "No pending or uncertain write reservations");
      } finally { operationalStore.close(); }
    }
  } catch (error) {
    add("unresolved-writes", "fail", error instanceof Error ? error.message : String(error));
  }

  try {
    await checkTcpUrl(config.targetUrl, Math.min(config.upstreamTimeoutMs ?? 3000, 5000));
    add("upstream-connectivity", "pass", `TCP/TLS connection succeeded: ${new URL(config.targetUrl).origin}`);
  } catch (error) {
    add("upstream-connectivity", "fail", error instanceof Error ? error.message : String(error));
  }

  const webhooks = [...new Set((config.routes ?? [])
    .map((route) => route.validation?.action === "webhook" ? route.validation.webhookUrl : undefined)
    .filter((value): value is string => typeof value === "string"))];
  if (webhooks.length === 0) {
    add("webhook-connectivity", "warn", "No validation webhooks are configured");
  } else {
    for (const webhook of webhooks) {
      try {
        await checkTcpUrl(webhook, 3000);
        add(`webhook-connectivity:${new URL(webhook).host}`, "pass", "TCP/TLS connection succeeded");
      } catch (error) {
        add(`webhook-connectivity:${new URL(webhook).host}`, "fail", error instanceof Error ? error.message : String(error));
      }
    }
  }

  add("operating-mode", config.mode === "observe" ? "warn" : "pass", config.mode === "observe" ? "Ordinary policy violations are recorded as would_block; authentication and protocol hard errors may still block" : "Enforce mode is active: matching policy violations are blocked");
  const routeCount = (config.routes ?? []).length;
  const routeDetail = routeCount > 0
    ? String(routeCount) + " explicit route policies configured"
    : config.defaultPolicy === "deny"
      ? "No explicit routes configured and defaultPolicy is deny; every request will be blocked until you add the routes your agent actually uses"
      : "No explicit routes configured; add the real API routes you intend to protect";
  add("route-coverage", routeCount > 0 ? "pass" : "warn", routeDetail);
  add("verified-keys", (config.verifiedKeys ?? []).length === 0 ? "warn" : config.requireVerifiedKeys === true ? "pass" : "warn", (config.verifiedKeys ?? []).length === 0 ? "No verified API keys configured; agent identity will not be verified by configured keys" : config.requireVerifiedKeys === true ? `${(config.verifiedKeys ?? []).length} verified API key(s) configured; unknown or missing keys are rejected` : `${(config.verifiedKeys ?? []).length} verified API key(s) configured, but unverified callers are still accepted; set requireVerifiedKeys=true to reject them`);
  add("default-policy", config.defaultPolicy === "deny" ? "pass" : "warn",
    config.defaultPolicy === "deny" ? "Unmatched routes are denied" : "defaultPolicy=allow: unmatched routes pass without route-specific controls; set defaultPolicy=deny for fail-closed routing");
  add("inspection-access", config.inspectionToken ? "pass" : "warn", config.inspectionToken ? "Inspection endpoints require the configured token" : "Inspection endpoints are disabled until inspectionToken is configured");
  add("mcp-configuration", config.mcp?.enabled ? "pass" : "warn",
    config.mcp?.enabled ? "HTTP MCP lifecycle handling is enabled; JSON-RPC batch arrays are rejected" : "MCP lifecycle handling is disabled");
  add("enforcement-boundary", "warn",
    "Doctor cannot detect every direct-network, shell, filesystem, browser, database, or non-HTTP MCP bypass. Enforce OS/container and network egress controls.");

  printDoctor(checks, jsonOutput);
  if (checks.some((check) => check.status === "fail")) process.exitCode = 1;
}

function printDoctor(checks: DoctorCheck[], jsonOutput: boolean): void {
  const failed = checks.filter((check) => check.status === "fail").length;
  const warned = checks.filter((check) => check.status === "warn").length;
  if (jsonOutput) {
    console.log(JSON.stringify({ ok: failed === 0, summary: { passed: checks.filter((c) => c.status === "pass").length, failed, warnings: warned }, checks }, null, 2));
  } else {
    console.log("AgentGuard Doctor");
    for (const check of checks) {
      const mark = check.status === "pass" ? "PASS" : check.status === "fail" ? "FAIL" : "WARN";
      console.log(`[${mark}] ${check.name}: ${check.detail}`);
    }
    console.log(`\nSummary: ${checks.filter((c) => c.status === "pass").length} passed, ${failed} failed, ${warned} warnings`);
  }
}

async function main(): Promise<void> {
  const { cmd, flags } = parseArgs(process.argv.slice(2));

  if (cmd === "init") {
    const targetPath = resolve(flags.config ?? "agentguard.config.json");
    if (existsSync(targetPath)) {
      console.log(`[agentguard] ${targetPath} already exists; leaving it unchanged.`);
      return;
    }
    writeFileSync(targetPath, JSON.stringify(defaultConfig(), null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
    console.log(`[agentguard] wrote ${targetPath}`);
    console.log(`[agentguard] starter profile: observe mode, deny-by-default, no demo routes or placeholder API keys.`);
    console.log(`[agentguard] edit targetUrl, add real routes and verifiedKeys, then run doctor.`);
    console.log(`[agentguard] review would_block events before switching mode to enforce. Keep the generated inspectionToken secret.`);
    console.log(`[agentguard] configuration guide: CONFIGURATION.md`);
    console.log(`[agentguard] then run: agentguard start --config ${targetPath}`);
    return;
  }

  if (cmd === "doctor") {
    await runDoctor(resolve(flags.config ?? "agentguard.config.json"), flags.json === "true");
    return;
  }

  if (cmd === "writes") {
    const config = loadConfig(resolve(flags.config ?? "agentguard.config.json"));
    const store = createSqliteStore(config.dbPath ?? "./agentguard.db");
    try {
      const limit = Number(flags.limit ?? 100);
      if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error("--limit must be an integer from 1 to 1000");
      const writes = store.getUnresolvedWrites(limit);
      if (flags.json === "true") console.log(JSON.stringify({ count: writes.length, writes }, null, 2));
      else if (writes.length === 0) console.log("No pending or uncertain write reservations.");
      else {
        console.log("Unresolved write reservations (verify upstream outcome before reconciling):");
        for (const write of writes) console.log(`#${write.id} ${write.state} ${write.routeKey} agent=${write.agentId} ts=${new Date(write.ts).toISOString()}`);
      }
    } finally { store.close(); }
    return;
  }

  if (cmd === "reconcile") {
    const id = Number(flags.id);
    const outcome = flags.outcome;
    if (!Number.isSafeInteger(id) || id < 1) throw new Error("reconcile requires a positive integer --id");
    if (outcome !== "committed" && outcome !== "released") throw new Error("--outcome must be committed or released");
    if (flags["confirm-upstream-checked"] !== "true") throw new Error("reconcile requires --confirm-upstream-checked after you verify the upstream side-effect outcome and ensure the original request is no longer in flight");
    const config = loadConfig(resolve(flags.config ?? "agentguard.config.json"));
    const store = createSqliteStore(config.dbPath ?? "./agentguard.db");
    try {
      const changed = store.reconcileWrite(id, outcome);
      if (!changed) { console.error(`[agentguard] write #${id} was not pending or uncertain; no change made.`); process.exitCode = 1; }
      else console.log(`[agentguard] write #${id} reconciled as ${outcome}. ${outcome === "released" ? "Recorded budget and route-rate reservations were refunded when available; legacy records may not contain refund metadata." : "Its reserved budget remains charged."}`);
    } finally { store.close(); }
    return;
  }

  if (cmd === "start") {
    const configPath = resolve(flags.config ?? "agentguard.config.json");
    const config = loadConfig(configPath);
    process.env.AGENTGUARD_CONFIG_PATH = configPath;
    const dbPath = config.dbPath ?? "./agentguard.db";
    const store = createSqliteStore(dbPath);
    const proxy = createProxyServer(config, store);
    const { port, host } = await proxy.listen();
    console.log(`[agentguard] mode=${config.mode} listening on http://${host}:${port} -> ${config.targetUrl}`);
    console.log(`[agentguard] db=${dbPath}`);
    console.log("[agentguard] inspection: GET /__agentguard/health | /stats | /events?limit=50 (requires x-agentguard-token)");

    let shuttingDown = false;
    const shutdown = async (): Promise<void> => {
      if (shuttingDown) return;
      shuttingDown = true;
      console.log("\n[agentguard] shutting down...");
      try { await proxy.close(); } catch { /* ignore */ }
      try { store.close(); } catch { /* ignore */ }
      process.exit(0);
    };

    process.on("SIGINT", () => void shutdown());
    process.on("SIGTERM", () => void shutdown());
    return;
  }

  if (cmd === "version" || flags.version === "true") {
    console.log("agentguard " + packageVersion);
    return;
  }

  printUsage();
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error("[agentguard]", message);
  if (process.env.AGENTGUARD_DEBUG === "1" && err instanceof Error && err.stack) console.error(err.stack);
  process.exit(1);
});
