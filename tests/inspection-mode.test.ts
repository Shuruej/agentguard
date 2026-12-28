import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultConfig } from "../src/config.js";
import { createSqliteStore } from "../src/store.js";
import { handleInspectionRequest } from "../src/guard.js";

const previousConfigPath = process.env.AGENTGUARD_CONFIG_PATH;
afterEach(() => {
  if (previousConfigPath === undefined) delete process.env.AGENTGUARD_CONFIG_PATH;
  else process.env.AGENTGUARD_CONFIG_PATH = previousConfigPath;
});

describe("inspection mode control", () => {
  it("persists authenticated mode changes atomically to the active config", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agentguard-mode-"));
    const path = join(dir, "config.json");
    const config = { ...defaultConfig(), inspectionToken: "a".repeat(64), mode: "observe" as const };
    writeFileSync(path, JSON.stringify(config), { mode: 0o600 });
    process.env.AGENTGUARD_CONFIG_PATH = path;
    const store = createSqliteStore(":memory:");
    try {
      const req = { url: "/__agentguard/mode", method: "POST", headers: { "x-agentguard-token": config.inspectionToken }, readableEnded: false, on(event: string, cb: (chunk?: Buffer) => void) { if (event === "data") cb(Buffer.from(JSON.stringify({ mode: "enforce" }))); if (event === "end") { this.readableEnded = true; cb(); } return this; } };
      const res: any = { statusCode: 0, headers: {} as Record<string,string>, body: "", setHeader(k:string,v:string){this.headers[k]=v;}, end(v:string){this.body=v;} };
      const handled = await handleInspectionRequest(req, res, config, store);
      expect(handled).toBe(true);
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body)).toEqual({ ok: true, mode: "enforce", persisted: true });
      expect(config.mode).toBe("enforce");
      expect(JSON.parse(readFileSync(path, "utf8")).mode).toBe("enforce");
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not change mode when the inspection token is invalid", async () => {
    const config = { ...defaultConfig(), inspectionToken: "a".repeat(64), mode: "observe" as const };
    const store = createSqliteStore(":memory:");
    const req = { url: "/__agentguard/mode", method: "POST", headers: { "x-agentguard-token": "wrong" }, readableEnded: false };
    const res: any = { statusCode: 0, headers: {} as Record<string,string>, body: "", setHeader(k:string,v:string){this.headers[k]=v;}, end(v:string){this.body=v;} };
    try {
      await handleInspectionRequest(req, res, config, store);
      expect(res.statusCode).toBe(401);
      expect(config.mode).toBe("observe");
    } finally { store.close(); }
  });
});
