#!/usr/bin/env node
import { existsSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { defaultConfig, loadConfig } from "./config.js";
import { createSqliteStore } from "./store.js";
import { createProxyServer } from "./proxy.js";

interface ParsedArgs {
  cmd: string;
  flags: Record<string, string>;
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

function printUsage(): void {
  console.log(`AgentGuard v1.0.0

Usage:
  agentguard init    [--config agentguard.config.json]
  agentguard start   [--config agentguard.config.json]
  agentguard version

Inspection endpoints (on the proxy port):
  GET /__agentguard/health
  GET /__agentguard/stats
  GET /__agentguard/events?limit=50
`);
}

async function main(): Promise<void> {
  const { cmd, flags } = parseArgs(process.argv.slice(2));

  if (cmd === "init") {
    const targetPath = resolve(flags.config ?? "agentguard.config.json");
    if (existsSync(targetPath)) {
      console.log(`[agentguard] ${targetPath} already exists; leaving it unchanged.`);
      return;
    }
    writeFileSync(targetPath, JSON.stringify(defaultConfig(), null, 2) + "\n", "utf8");
    console.log(`[agentguard] wrote ${targetPath}`);
    console.log(`[agentguard] edit "targetUrl" and "verifiedKeys", then run: agentguard start --config ${targetPath}`);
    return;
  }

  if (cmd === "start") {
    const configPath = resolve(flags.config ?? "agentguard.config.json");
    const config = loadConfig(configPath);
    const dbPath = config.dbPath ?? "./agentguard.db";
    const store = createSqliteStore(dbPath);
    const proxy = createProxyServer(config, store);
    const { port, host } = await proxy.listen();
    console.log(`[agentguard] mode=${config.mode} listening on http://${host}:${port} -> ${config.targetUrl}`);
    console.log(`[agentguard] db=${dbPath}`);
    console.log(`[agentguard] inspection: GET /__agentguard/health | /stats | /events?limit=50`);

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
    console.log("agentguard 1.0.0");
    return;
  }

  printUsage();
}

main().catch((err: unknown) => {
  console.error("[agentguard] fatal:", err);
  process.exit(1);
});
