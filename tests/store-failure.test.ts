import { describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSqliteStore } from "../src/store.js";

describe("SQLite failure and budget rollover invariants", () => {
  it("rejects a directory as a database file instead of starting with unusable storage", () => {
    const dir = mkdtempSync(join(tmpdir(), "agentguard-invalid-db-path-"));
    try {
      expect(() => createSqliteStore(dir)).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rolls back a failed SQLite write and remains usable after the fault is removed", () => {
    const dir = mkdtempSync(join(tmpdir(), "agentguard-write-failure-"));
    const dbPath = join(dir, "failure.db");
    const store = createSqliteStore(dbPath);
    const injector = new Database(dbPath);
    try {
      injector.exec("CREATE TRIGGER reject_agentguard_events BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT, 'injected storage failure'); END");
      expect(() => store.recordEvent({
        ts: Date.now(),
        agentId: "storage-failure-test",
        identity: "verified_agent",
        method: "POST",
        path: "/large",
        routeKey: "POST:/large",
        verdict: "allowed",
        reason: "allowed",
        spendUsd: 0,
        detail: "x".repeat(1024 * 1024)
      })).toThrow(/injected storage failure/);
      expect(store.getEvents(10)).toHaveLength(0);
      injector.exec("DROP TRIGGER reject_agentguard_events");
      store.recordEvent({
        ts: Date.now(),
        agentId: "storage-recovery-test",
        identity: "verified_agent",
        method: "GET",
        path: "/recovered",
        routeKey: "GET:/recovered",
        verdict: "allowed",
        reason: "allowed",
        spendUsd: 0
      });
      expect(store.getEvents(10)).toHaveLength(1);
    } finally {
      injector.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("starts a fresh budget bucket for a new UTC day without changing the prior day", () => {
    const store = createSqliteStore(":memory:");
    try {
      const dayOne = "2026-12-26";
      const dayTwo = "2026-12-27";
      const reserve = (day: string, amountUsd: number) => store.reserveRequest({
        principalId: "rollover-agent",
        day,
        amountUsd,
        budgetLimitUsd: 1,
        ts: Date.parse(`${day}T00:00:00.000Z`)
      });

      expect(reserve(dayOne, 0.7).ok).toBe(true);
      expect(reserve(dayOne, 0.4)).toMatchObject({ ok: false, reason: "budget_exceeded" });
      expect(reserve(dayTwo, 0.7).ok).toBe(true);
      expect(store.getSpend("rollover-agent", dayOne)).toBe(0.7);
      expect(store.getSpend("rollover-agent", dayTwo)).toBe(0.7);
    } finally {
      store.close();
    }
  });
});
