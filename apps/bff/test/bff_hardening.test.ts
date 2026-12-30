import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDemoClayStoryboard } from "@deer-studio/core";
import { createBffApp, MAX_BFF_BODY_BYTES } from "../src/server";
import { SqliteBffStore } from "../src/sqliteLedger";

const ALPHA_AUTH = {
  Authorization: "Bearer sk-deer-alpha-demo",
  "Content-Type": "application/json",
};

describe("BFF hardening regressions", () => {
  test("tokens named after Object.prototype members never authenticate", async () => {
    const app = createBffApp(new SqliteBffStore(":memory:"));
    for (const token of ["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf"]) {
      for (const path of ["/api/usage", "/api/ledger", "/api/merge/jobs"]) {
        const res = await app.request(path, { headers: { Authorization: `Bearer ${token}` } });
        expect(res.status).toBe(401);
        expect(((await res.json()) as { code: string }).code).toBe("UNAUTHORIZED");
      }
    }
    // A real demo token still works.
    const ok = await app.request("/api/usage", { headers: ALPHA_AUTH });
    expect(ok.status).toBe(200);
  });

  test("malformed graphs get a 400 instead of crashing quote / batch handlers", async () => {
    const app = createBffApp(new SqliteBffStore(":memory:"));
    const demo = createDemoClayStoryboard(1000);
    const badGraphs: unknown[] = [
      {},
      { ...demo, nodes: "x" },
      { ...demo, timeline: null },
      { ...demo, nodes: [{ id: "n1", kind: "video" }] },
    ];
    for (const graph of badGraphs) {
      const quote = await app.request("/api/quote", {
        method: "POST",
        headers: ALPHA_AUTH,
        body: JSON.stringify({ graph, nodeIds: ["n1"] }),
      });
      expect(quote.status).toBe(400);

      const batch = await app.request("/api/batches", {
        method: "POST",
        headers: ALPHA_AUTH,
        body: JSON.stringify({ graph, nodeIds: ["n1"], idempotencyKey: "idem_bad_graph" }),
      });
      expect(batch.status).toBe(400);
    }
  });

  test("oversized request bodies are rejected with 413", async () => {
    const app = createBffApp(new SqliteBffStore(":memory:"));
    const res = await app.request("/api/quote", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({ graph: {}, nodeIds: ["n1"], pad: "x".repeat(MAX_BFF_BODY_BYTES) }),
    });
    expect(res.status).toBe(413);
    expect(((await res.json()) as { code: string }).code).toBe("PAYLOAD_TOO_LARGE");
  });

  test("a migration that breaks foreign keys rolls back and keeps failing on every open", () => {
    const dir = mkdtempSync(join(tmpdir(), "deer-bff-fk-"));
    const dbPath = join(dir, "legacy_fk.sqlite");
    try {
      // Legacy e9dce48-style intents table (has batch_id, no op) with a row for an unknown tenant.
      const legacy = new Database(dbPath, { create: true });
      legacy.exec(`
        CREATE TABLE tenants (
          tenant_id TEXT PRIMARY KEY,
          label TEXT NOT NULL,
          quota_weighted_ms INTEGER NOT NULL CHECK (quota_weighted_ms >= 0),
          reserved_weighted_ms INTEGER NOT NULL DEFAULT 0 CHECK (reserved_weighted_ms >= 0),
          settled_weighted_ms INTEGER NOT NULL DEFAULT 0 CHECK (settled_weighted_ms >= 0)
        );
        CREATE TABLE execution_intent_records (
          tenant_id TEXT NOT NULL,
          execution_intent_id TEXT NOT NULL,
          request_digest TEXT NOT NULL,
          batch_id TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (tenant_id, execution_intent_id)
        );
        INSERT INTO execution_intent_records VALUES ('tenant_ghost', 'intent_1', 'dig_1', 'batch_1', 1);
      `);
      legacy.close();

      expect(() => new SqliteBffStore(dbPath)).toThrow(/foreign_key_check failed/);
      // Second open must fail the same way: nothing was committed, so the migration re-runs.
      expect(() => new SqliteBffStore(dbPath)).toThrow(/foreign_key_check failed/);

      const check = new Database(dbPath);
      expect(check.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version).toBe(0);
      const cols = check
        .query<{ name: string }, []>("PRAGMA table_info(execution_intent_records)")
        .all()
        .map((c) => c.name);
      expect(cols).toContain("batch_id");
      expect(cols).not.toContain("op");
      check.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
