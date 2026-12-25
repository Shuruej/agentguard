import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSqliteStore } from "../src/store.js";

describe("durable write reconciliation recovery", () => {
  it("preserves uncertain writes across process restart and reconciles release/commit accounting exactly once", () => {
    const dir = mkdtempSync(join(tmpdir(), "agentguard-recovery-"));
    const dbPath = join(dir, "agentguard.db");
    const day = new Date().toISOString().slice(0, 10);
    const now = Date.now();
    try {
      let store = createSqliteStore(dbPath);
      const first = store.reserveRequest({
        principalId: "recovery-agent", day, amountUsd: 0.25, budgetLimitUsd: 1,
        routeKey: "POST:/charge", rateLimit: 3, rateSinceTs: now - 60_000,
        ts: now, payloadHash: "charge-a", writeSinceTs: now - 60_000,
        idempotencyKey: "charge-a-key"
      });
      expect(first.ok).toBe(true);
      store.completeWrite(first.writeId!, "uncertain");
      store.close();

      store = createSqliteStore(dbPath);
      expect(store.getUnresolvedWrites(10)).toHaveLength(1);
      expect(store.checkWrite("recovery-agent", "POST:/charge", "charge-a", now - 60_000, "charge-a-key").state).toBe("uncertain");
      expect(store.getSpend("recovery-agent", day)).toBe(0.25);
      expect(store.reconcileWrite(first.writeId!, "released")).toBe(true);
      expect(store.getSpend("recovery-agent", day)).toBe(0);
      expect(store.countRateHits("recovery-agent", "POST:/charge", now - 60_000)).toBe(0);
      expect(store.getUnresolvedWrites(10)).toHaveLength(0);
      expect(store.reconcileWrite(first.writeId!, "released")).toBe(false);

      const retry = store.reserveRequest({
        principalId: "recovery-agent", day, amountUsd: 0.25, budgetLimitUsd: 1,
        routeKey: "POST:/charge", rateLimit: 3, rateSinceTs: now - 60_000,
        ts: now + 1, payloadHash: "charge-a", writeSinceTs: now - 60_000,
        idempotencyKey: "charge-a-key"
      });
      expect(retry.ok).toBe(true);
      store.completeWrite(retry.writeId!, "uncertain");
      store.close();

      store = createSqliteStore(dbPath);
      expect(store.getUnresolvedWrites(10)).toHaveLength(1);
      expect(store.reconcileWrite(retry.writeId!, "committed")).toBe(true);
      expect(store.getSpend("recovery-agent", day)).toBe(0.25);
      expect(store.countRateHits("recovery-agent", "POST:/charge", now - 60_000)).toBe(1);
      expect(store.getUnresolvedWrites(10)).toHaveLength(0);
      expect(store.reconcileWrite(retry.writeId!, "committed")).toBe(false);
      store.close();
    } finally {
      try { const cleanup = createSqliteStore(dbPath); cleanup.close(); } catch {}
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
