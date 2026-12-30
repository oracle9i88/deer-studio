import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBffApp } from "../src/server";
import { CURRENT_SCHEMA_VERSION, SqliteStudioStore } from "../src/store";
import { MONEY_KEY, moneyKeys } from "./moneyKeys";

const AUTH = { Authorization: "Bearer deer-local-dev", "Content-Type": "application/json" };
const MONEY_TABLES = ["tenants", "quotes", "approvals", "quota_ledger"];

function loadFixture(dir: string, name: string): string {
  const dbPath = join(dir, `${name}.sqlite`);
  const db = new Database(dbPath, { create: true });
  db.exec(readFileSync(join(import.meta.dir, "fixtures", `${name}.sql`), "utf8"));
  db.close();
  return dbPath;
}

function tableNames(store: SqliteStudioStore): string[] {
  return store.db
    .query<{ name: string }, []>(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`)
    .all()
    .map((r) => r.name);
}

function columnNames(store: SqliteStudioStore, table: string): string[] {
  return store.db
    .query<{ name: string }, []>(`PRAGMA table_info(${table})`)
    .all()
    .map((c) => c.name);
}

describe("SQLite store upgrade to the free, single-user schema", () => {
  test("a real v2 database keeps its batches, artifacts and recovery keys and loses every money table", async () => {
    const dir = mkdtempSync(join(tmpdir(), "deer-store-v2-"));
    try {
      const dbPath = loadFixture(dir, "v2_store");
      const store = new SqliteStudioStore(dbPath);
      expect(store.getSchemaVersion()).toBe(CURRENT_SCHEMA_VERSION);
      expect(store.db.query<{ integrity_check: string }, []>(`PRAGMA integrity_check`).get()?.integrity_check).toBe("ok");
      // The old instance id survives, so web clients keep their jobs pinned to this store.
      expect(store.getInstanceId()).toBe("bff_ledger_5a2128ec77084f");

      const tables = tableNames(store);
      for (const t of MONEY_TABLES) expect(tables).not.toContain(t);
      expect(tables.some((t) => t.startsWith("legacy_"))).toBe(false);
      for (const t of tables) {
        if (t === "meta") continue;
        for (const col of columnNames(store, t)) expect(MONEY_KEY.test(col)).toBe(false);
      }

      const app = createBffApp(store);
      // Finished alpha batch: both shots succeeded, the 4K shot still has its enhanced artifact.
      const done = await app.request("/api/jobs/resolve", {
        method: "POST",
        headers: AUTH,
        body: JSON.stringify({ op: "batch", idempotencyKey: "idem_done" }),
      });
      const doneBody = (await done.json()) as any;
      expect(done.status).toBe(200);
      expect(doneBody.found).toBe(true);
      expect(doneBody.batch.batchId).toBe("batch_df664089a1a042");
      expect(doneBody.batch.jobs.map((j: any) => j.status)).toEqual(["succeeded", "succeeded"]);
      const vid2 = doneBody.batch.jobs.find((j: any) => j.nodeId === "alpha_n_vid2");
      expect(vid2.enhanceMode).toBe("4k");
      expect(vid2.artifactIds.enhanced).toBeTruthy();
      expect(moneyKeys(doneBody.batch)).toEqual([]);

      // The former beta workspace's in-flight batch is recoverable too (one workspace now).
      const inflight = (await (
        await app.request("/api/batches/batch_b1508c9f5f134f", { headers: AUTH })
      ).json()) as any;
      expect(inflight.batch.jobs[0].status).toBe("running");

      // Same key, same input after the upgrade replays instead of generating twice.
      expect(store.resolveByIdempotency({ op: "batch", idempotencyKey: "idem_inflight" }).found).toBe(true);

      // The live-era artifact keeps its metadata.
      const art = store.getArtifact("art_live_vid_1");
      expect(art?.mediaKind).toBe("video");
      expect(art?.durationSec).toBe(5);
      expect(art?.sourceNodeId).toBe("alpha_n_vid1");
      // The 2026-12-28 build stored live downloads under a per-tenant folder.
      expect(art?.filePath).toBe("tenant_alpha/art_live_vid_1.mp4");
      store.close();

      // Reopening an upgraded database is a no-op.
      const again = new SqliteStudioStore(dbPath);
      expect(again.getSchemaVersion()).toBe(CURRENT_SCHEMA_VERSION);
      expect(again.getBatch("batch_df664089a1a042")?.jobs).toHaveLength(2);
      again.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a legacy e9dce48 (v0) database keeps its in-flight job and merge job", async () => {
    const dir = mkdtempSync(join(tmpdir(), "deer-store-v0-"));
    try {
      const dbPath = loadFixture(dir, "v0_e9dce48_store");
      const store = new SqliteStudioStore(dbPath);
      expect(store.getSchemaVersion()).toBe(CURRENT_SCHEMA_VERSION);
      expect(store.getInstanceId()).toMatch(/^bff_/);
      for (const t of MONEY_TABLES) expect(tableNames(store)).not.toContain(t);

      const resolved = store.resolveByIdempotency({ op: "batch", idempotencyKey: "idem_legacy_30k" });
      expect(resolved.found).toBe(true);
      if (resolved.found && resolved.op === "batch") {
        expect(resolved.batch.batchId).toBe("batch_legacy_1");
        expect(resolved.batch.jobs[0]!.status).toBe("running");
        expect(resolved.batch.jobs[0]!.resolvedRoute).toBe("omni");
      }

      const merges = store.listMergeJobs();
      expect(merges).toHaveLength(1);
      expect(merges[0]!.mergeJobId).toBe("merge_legacy_1");
      expect(merges[0]!.legacy).toBe(true);
      expect(merges[0]!.legacyClipArtifactIds).toEqual(["art_old_1", "art_old_2"]);
      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a migration that fails part-way rolls back completely and fails the same way on the next open", () => {
    const dir = mkdtempSync(join(tmpdir(), "deer-store-rollback-"));
    const dbPath = join(dir, "broken_legacy.sqlite");
    try {
      // A legacy jobs table missing node_alias: the copy into v3 fails after the tables were renamed.
      const legacy = new Database(dbPath, { create: true });
      legacy.exec(`
        CREATE TABLE batches (
          batch_id TEXT PRIMARY KEY, execution_intent_id TEXT NOT NULL, project_id TEXT NOT NULL,
          idempotency_key TEXT NOT NULL, request_digest TEXT NOT NULL, created_at INTEGER NOT NULL
        );
        CREATE TABLE jobs (
          job_id TEXT PRIMARY KEY, batch_id TEXT NOT NULL, node_id TEXT NOT NULL, op TEXT NOT NULL,
          resolved_route TEXT NOT NULL, resolved_model TEXT NOT NULL, upstream_id TEXT NOT NULL,
          status TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
        );
        INSERT INTO batches VALUES ('b1', 'i1', 'p1', 'k1', 'd1', 1);
        INSERT INTO jobs VALUES ('j1', 'b1', 'n1', 'video', 'fast', 'm', 'u1', 'running', 1, 1);
      `);
      legacy.close();

      expect(() => new SqliteStudioStore(dbPath)).toThrow(/node_alias/);
      expect(() => new SqliteStudioStore(dbPath)).toThrow(/node_alias/);

      const check = new Database(dbPath);
      expect(check.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version).toBe(0);
      const tables = check
        .query<{ name: string }, []>(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`)
        .all()
        .map((r) => r.name);
      expect(tables).toEqual(["batches", "jobs"]);
      expect(check.query<{ n: number }, []>("SELECT count(*) AS n FROM jobs").get()?.n).toBe(1);
      check.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a database written by a newer build is refused rather than downgraded", () => {
    const dir = mkdtempSync(join(tmpdir(), "deer-store-newer-"));
    const dbPath = join(dir, "newer.sqlite");
    try {
      const db = new Database(dbPath, { create: true });
      db.exec(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION + 1};`);
      db.close();
      expect(() => new SqliteStudioStore(dbPath)).toThrow(/UNSUPPORTED_SCHEMA_VERSION/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
