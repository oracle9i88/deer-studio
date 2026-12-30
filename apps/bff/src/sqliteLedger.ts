import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
  computeBatchRequestDigest,
  DEFAULT_CAPABILITIES,
  UNIT_WEIGHTED_MS,
  evaluateBatchQuote,
  formatUnits,
  stableDigest,
  type AcceptedBatch,
  type ApprovalRecord,
  type AspectRatio,
  type CanvasGraph,
  type ChaosMode,
  type FeeReservation,
  type GatewayCapabilities,
  type LedgerEntry,
  type MasterNodeConfig,
  type QuoteError,
  type ResolvedArtifactMetadata,
  type ServerQuote,
  type StandaloneEnhanceSpec,
  type SubmitBatchError,
} from "@deer-studio/core";

export const CURRENT_SCHEMA_VERSION = 2 as const;

export interface BffTenantUsage {
  tenantId: string;
  label: string;
  quotaWeightedMs: number;
  reservedWeightedMs: number;
  settledWeightedMs: number;
  availableWeightedMs: number;
  availableUnitsDisplay: string;
  reservedUnitsDisplay: string;
  settledUnitsDisplay: string;
}

export interface MergeClipInput {
  clipId: string;
  sourceNodeId?: string;
  artifactId: string;
  artifactVariant: "orig" | "enhanced";
  trimStartSec: number;
  trimEndSec: number;
  transitionType?: "cut" | "xfade";
  transitionDurationSec?: number;
}

export interface MergeAudioTrackInput {
  artifactId?: string;
  trackId?: string;
  label?: string;
  startSec: number;
  endSec?: number;
  volume: number;
}

export interface MergeJobInput {
  projectId: string;
  idempotencyKey: string;
  executionIntentId: string;
  targetFps?: 24 | 25;
  clips: MergeClipInput[];
  audioTrack?: MergeAudioTrackInput | null;
}

export interface MergeJobRecord {
  mergeJobId: string;
  tenantId: string;
  projectId: string;
  batchId?: string | null;
  jobId?: string | null;
  idempotencyKey: string;
  executionIntentId: string;
  requestDigest: string;
  targetFps: 24 | 25;
  status: "queued" | "running" | "succeeded" | "failed";
  clips: MergeClipInput[];
  audioTrack: MergeAudioTrackInput | null;
  outputArtifactId: string;
  outputPreviewUrl: string;
  isOfflineSample: boolean;
  /** True only for legacy e9dce48 merge rows preserved without fabricating clip trims. */
  legacy?: boolean;
  legacyClipArtifactIds?: string[];
  createdAt: number;
}

export interface SqliteBffOptions {
  /**
   * When > 0 (e.g., 850ms for live local Web<->BFF preview), offline-mock batches automatically
   * advance once `complete_at` passes (surviving process restarts via SQLite persistence).
   * When 0 (default for deterministic unit tests), batches stay `running` until `advanceBatch()` is called.
   */
  autoCompleteMs?: number;
}

const REAL_IMAGE_SAMPLES = [
  "/samples/shot_01_cottage.jpg",
  "/samples/shot_02_duo_closeup.jpg",
  "/samples/shot_03_night_star.jpg",
  "/samples/shot_04_candle_finale.jpg",
] as const;

function nextUid(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`;
}

/**
 * Production-grade M1b SQLite WAL transactional ledger & idempotent batch/merge engine.
 * - Versioned transactional schema migrations (`PRAGMA user_version = 2`), preserving legacy e9dce48 & 48c27c2 DBs.
 * - Persistent `ledgerInstanceId` for strict Web <-> Ledger affinity (P0-1).
 * - Atomic server-side overlap & post-quote superseded execution guard (P0-2).
 * - Immutable source artifact metadata (`duration_sec`, `aspect_ratio`, `variant`) for truthful enhance/trim pricing (P0-3).
 * - Unified master-merge persistence inside single-approval `submitBatch` (P1-2).
 */
export class SqliteBffStore {
  public readonly db: Database;
  private capabilities: GatewayCapabilities = structuredClone(DEFAULT_CAPABILITIES);
  private readonly autoCompleteMs: number;
  private ledgerInstanceId!: string;

  constructor(dbPath: string = ":memory:", options: SqliteBffOptions = {}) {
    if (dbPath !== ":memory:") {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.autoCompleteMs = Math.max(0, options.autoCompleteMs ?? 0);
    this.db = new Database(dbPath, { create: true });
    this.initAndMigrateSchema();
    this.seedDefaultTenants();
    this.ledgerInstanceId = this.ensureLedgerInstanceId();
  }

  private tableExists(table: string): boolean {
    const row = this.db
      .query<{ name: string }, [string]>(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`,
      )
      .get(table);
    return Boolean(row);
  }

  private hasColumn(table: string, column: string): boolean {
    if (!this.tableExists(table)) return false;
    const cols = this.db.query<{ name: string }, []>(`PRAGMA table_info(${table})`).all();
    return cols.some((c) => c.name === column);
  }

  private ensureColumn(table: string, column: string, colDef: string): void {
    if (!this.hasColumn(table, column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${colDef}`);
    }
  }

  /**
   * Versioned atomic schema bootstrap + transactional migration engine (Codex P1-1).
   * - Cleanly upgrades legacy `e9dce48` DBs (with `batch_id` / old `merge_jobs`) & `48c27c2` DBs in place.
   * - Preserves ALL pending orders, reservations, idempotency keys, intents, and legacy merge records.
   * - Rejects unsupported future schema versions without mutating the database.
   */
  private initAndMigrateSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
    `);

    const userVersionRow = this.db.query<{ user_version: number }, []>(`PRAGMA user_version`).get();
    const currentVer = userVersionRow?.user_version ?? 0;

    if (currentVer > CURRENT_SCHEMA_VERSION) {
      throw new Error(
        `UNSUPPORTED_SCHEMA_VERSION: database version ${currentVer} is newer than supported version ${CURRENT_SCHEMA_VERSION}.`,
      );
    }

    // Temporarily disable FK checks during structural table rebuilds inside the migration tx,
    // then re-enable and verify PRAGMA foreign_key_check!
    const migrateTx = this.db.transaction(() => {
      // Base tables for brand-new databases (no-op on existing tables)
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS ledger_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS tenants (
          tenant_id TEXT PRIMARY KEY,
          label TEXT NOT NULL,
          quota_weighted_ms INTEGER NOT NULL CHECK (quota_weighted_ms >= 0),
          reserved_weighted_ms INTEGER NOT NULL DEFAULT 0 CHECK (reserved_weighted_ms >= 0),
          settled_weighted_ms INTEGER NOT NULL DEFAULT 0 CHECK (settled_weighted_ms >= 0)
        );

        CREATE TABLE IF NOT EXISTS quotes (
          quote_id TEXT PRIMARY KEY,
          quote_token TEXT NOT NULL UNIQUE,
          tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
          project_id TEXT NOT NULL,
          content_revision INTEGER NOT NULL,
          price_version TEXT NOT NULL,
          total_weighted_ms INTEGER NOT NULL,
          quote_batch_watermark INTEGER NOT NULL DEFAULT 0,
          expires_at INTEGER NOT NULL,
          payload_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS approvals (
          approval_id TEXT PRIMARY KEY,
          execution_intent_id TEXT NOT NULL,
          tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
          project_id TEXT NOT NULL,
          content_revision INTEGER NOT NULL,
          price_version TEXT NOT NULL,
          quote_id TEXT NOT NULL REFERENCES quotes(quote_id),
          quote_token TEXT NOT NULL,
          quote_created_at INTEGER NOT NULL DEFAULT 0,
          quote_batch_watermark INTEGER NOT NULL DEFAULT 0,
          total_weighted_ms INTEGER NOT NULL,
          max_weighted_ms INTEGER NOT NULL,
          item_digests_json TEXT NOT NULL,
          item_routes_json TEXT NOT NULL,
          expires_at INTEGER NOT NULL,
          consumed INTEGER NOT NULL DEFAULT 0 CHECK (consumed IN (0, 1)),
          created_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS batches (
          batch_id TEXT PRIMARY KEY,
          approval_id TEXT NOT NULL REFERENCES approvals(approval_id),
          execution_intent_id TEXT NOT NULL,
          tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
          project_id TEXT NOT NULL,
          idempotency_key TEXT NOT NULL,
          request_digest TEXT NOT NULL,
          price_version TEXT NOT NULL,
          chaos_mode TEXT NOT NULL DEFAULT 'normal',
          complete_at INTEGER,
          created_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS jobs (
          job_id TEXT PRIMARY KEY,
          batch_id TEXT NOT NULL REFERENCES batches(batch_id),
          tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
          node_id TEXT NOT NULL,
          node_alias TEXT NOT NULL,
          op TEXT NOT NULL,
          resolved_route TEXT NOT NULL,
          resolved_model TEXT NOT NULL,
          input_digest TEXT,
          source_artifact_id TEXT,
          duration_sec REAL,
          aspect_ratio TEXT,
          merge_job_id TEXT,
          upstream_id TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
          reservations_json TEXT NOT NULL,
          artifact_ids_json TEXT NOT NULL DEFAULT '{}',
          preview_urls_json TEXT,
          error_text TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS idempotency_records (
          tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
          op TEXT NOT NULL,
          idempotency_key TEXT NOT NULL,
          request_digest TEXT NOT NULL,
          target_id TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (tenant_id, op, idempotency_key)
        );

        CREATE TABLE IF NOT EXISTS execution_intent_records (
          tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
          op TEXT NOT NULL,
          execution_intent_id TEXT NOT NULL,
          request_digest TEXT NOT NULL,
          target_id TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (tenant_id, op, execution_intent_id)
        );

        CREATE TABLE IF NOT EXISTS quota_ledger (
          entry_id TEXT PRIMARY KEY,
          tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
          batch_id TEXT NOT NULL,
          job_id TEXT NOT NULL,
          reservation_id TEXT NOT NULL,
          fee_kind TEXT NOT NULL CHECK (fee_kind IN ('image', 'video_base', 'enhance', 'merge')),
          phase TEXT NOT NULL CHECK (phase IN ('reserved', 'settled', 'released')),
          weighted_ms INTEGER NOT NULL CHECK (weighted_ms >= 0),
          reason TEXT NOT NULL,
          at INTEGER NOT NULL
        );

        CREATE UNIQUE INDEX IF NOT EXISTS one_reservation_per_id
          ON quota_ledger(reservation_id)
          WHERE phase = 'reserved';

        CREATE UNIQUE INDEX IF NOT EXISTS one_outcome_per_reservation
          ON quota_ledger(reservation_id)
          WHERE phase IN ('settled', 'released');

        CREATE TABLE IF NOT EXISTS artifact_owners (
          artifact_id TEXT PRIMARY KEY,
          tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
          media_kind TEXT NOT NULL CHECK (media_kind IN ('image', 'video', 'audio')),
          variant TEXT NOT NULL DEFAULT 'orig',
          duration_sec REAL,
          aspect_ratio TEXT,
          source_node_id TEXT,
          label TEXT NOT NULL,
          url TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS merge_jobs (
          merge_job_id TEXT PRIMARY KEY,
          tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
          project_id TEXT NOT NULL,
          batch_id TEXT,
          job_id TEXT,
          idempotency_key TEXT NOT NULL,
          execution_intent_id TEXT NOT NULL,
          request_digest TEXT NOT NULL,
          target_fps INTEGER NOT NULL DEFAULT 24,
          status TEXT NOT NULL,
          clips_json TEXT NOT NULL,
          audio_track_json TEXT,
          output_artifact_id TEXT NOT NULL,
          output_preview_url TEXT NOT NULL,
          is_offline_sample INTEGER NOT NULL DEFAULT 1,
          legacy INTEGER NOT NULL DEFAULT 0,
          legacy_clip_artifact_ids_json TEXT,
          created_at INTEGER NOT NULL
        );
      `);

      // --- Migration from legacy e9dce48 (`idempotency_records.batch_id` -> `target_id`) ---
      if (this.hasColumn("idempotency_records", "batch_id") && !this.hasColumn("idempotency_records", "target_id")) {
        this.db.exec(`
          CREATE TABLE idempotency_records_v2 (
            tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
            op TEXT NOT NULL,
            idempotency_key TEXT NOT NULL,
            request_digest TEXT NOT NULL,
            target_id TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            PRIMARY KEY (tenant_id, op, idempotency_key)
          );
          INSERT INTO idempotency_records_v2 (tenant_id, op, idempotency_key, request_digest, target_id, created_at)
          SELECT tenant_id, op, idempotency_key, request_digest, batch_id, created_at
          FROM idempotency_records;
          DROP TABLE idempotency_records;
          ALTER TABLE idempotency_records_v2 RENAME TO idempotency_records;
        `);
      }

      // --- Migration from legacy e9dce48 (`execution_intent_records.batch_id` & missing `op`) ---
      if (
        this.hasColumn("execution_intent_records", "batch_id") ||
        !this.hasColumn("execution_intent_records", "op") ||
        !this.hasColumn("execution_intent_records", "target_id")
      ) {
        const idCol = this.hasColumn("execution_intent_records", "target_id") ? "target_id" : "batch_id";
        const opExpr = this.hasColumn("execution_intent_records", "op") ? "op" : "'batch'";
        this.db.exec(`
          CREATE TABLE execution_intent_records_v2 (
            tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
            op TEXT NOT NULL,
            execution_intent_id TEXT NOT NULL,
            request_digest TEXT NOT NULL,
            target_id TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            PRIMARY KEY (tenant_id, op, execution_intent_id)
          );
          INSERT INTO execution_intent_records_v2 (tenant_id, op, execution_intent_id, request_digest, target_id, created_at)
          SELECT tenant_id, ${opExpr}, execution_intent_id, request_digest, ${idCol}, created_at
          FROM execution_intent_records;
          DROP TABLE execution_intent_records;
          ALTER TABLE execution_intent_records_v2 RENAME TO execution_intent_records;
        `);
      }

      // --- Migration from legacy e9dce48 `merge_jobs` (preserve legacy rows WITHOUT fabricating trims!) ---
      if (this.hasColumn("merge_jobs", "clip_artifact_ids_json") && !this.hasColumn("merge_jobs", "clips_json")) {
        this.db.exec(`
          CREATE TABLE merge_jobs_v2 (
            merge_job_id TEXT PRIMARY KEY,
            tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
            project_id TEXT NOT NULL,
            batch_id TEXT,
            job_id TEXT,
            idempotency_key TEXT NOT NULL,
            execution_intent_id TEXT NOT NULL,
            request_digest TEXT NOT NULL,
            target_fps INTEGER NOT NULL DEFAULT 24,
            status TEXT NOT NULL,
            clips_json TEXT NOT NULL,
            audio_track_json TEXT,
            output_artifact_id TEXT NOT NULL,
            output_preview_url TEXT NOT NULL,
            is_offline_sample INTEGER NOT NULL DEFAULT 1,
            legacy INTEGER NOT NULL DEFAULT 0,
            legacy_clip_artifact_ids_json TEXT,
            created_at INTEGER NOT NULL
          );
          INSERT INTO merge_jobs_v2 (
            merge_job_id, tenant_id, project_id, batch_id, job_id,
            idempotency_key, execution_intent_id, request_digest,
            target_fps, status, clips_json, audio_track_json,
            output_artifact_id, output_preview_url, is_offline_sample,
            legacy, legacy_clip_artifact_ids_json, created_at
          )
          SELECT
            merge_job_id,
            tenant_id,
            project_id,
            NULL,
            NULL,
            'legacy_' || merge_job_id,
            'legacy_' || merge_job_id,
            'legacy_' || merge_job_id,
            24,
            status,
            '[]',
            CASE
              WHEN audio_artifact_id IS NOT NULL THEN json_object('artifactId', audio_artifact_id, 'startSec', 0, 'volume', 1)
              ELSE NULL
            END,
            output_artifact_id,
            '/samples/ab_enhanced_7b.jpg',
            1,
            1,
            clip_artifact_ids_json,
            created_at
          FROM merge_jobs;
          DROP TABLE merge_jobs;
          ALTER TABLE merge_jobs_v2 RENAME TO merge_jobs;
        `);
      }

      // --- Additive v2 columns for both e9dce48 and 48c27c2 DBs ---
      this.ensureColumn("quotes", "quote_batch_watermark", "INTEGER NOT NULL DEFAULT 0");
      this.ensureColumn("approvals", "quote_created_at", "INTEGER NOT NULL DEFAULT 0");
      this.ensureColumn("approvals", "quote_batch_watermark", "INTEGER NOT NULL DEFAULT 0");
      this.ensureColumn("batches", "complete_at", "INTEGER");
      this.ensureColumn("jobs", "input_digest", "TEXT");
      this.ensureColumn("jobs", "source_artifact_id", "TEXT");
      this.ensureColumn("jobs", "duration_sec", "REAL");
      this.ensureColumn("jobs", "aspect_ratio", "TEXT");
      this.ensureColumn("jobs", "merge_job_id", "TEXT");
      this.ensureColumn("artifact_owners", "variant", "TEXT NOT NULL DEFAULT 'orig'");
      this.ensureColumn("artifact_owners", "duration_sec", "REAL");
      this.ensureColumn("artifact_owners", "aspect_ratio", "TEXT");
      this.ensureColumn("artifact_owners", "source_node_id", "TEXT");
      this.ensureColumn("merge_jobs", "batch_id", "TEXT");
      this.ensureColumn("merge_jobs", "job_id", "TEXT");
      this.ensureColumn("merge_jobs", "is_offline_sample", "INTEGER NOT NULL DEFAULT 1");
      this.ensureColumn("merge_jobs", "legacy", "INTEGER NOT NULL DEFAULT 0");
      this.ensureColumn("merge_jobs", "legacy_clip_artifact_ids_json", "TEXT");

      // Backfill approvals.quote_created_at from quotes table where 0
      this.db.exec(`
        UPDATE approvals
        SET quote_created_at = COALESCE(
          (SELECT created_at FROM quotes WHERE quotes.quote_id = approvals.quote_id),
          approvals.created_at
        )
        WHERE quote_created_at = 0;
      `);

      // Backfill artifact_owners.variant from artifact_id naming when migrated from legacy rows
      this.db.exec(`
        UPDATE artifact_owners
        SET variant = 'enhanced'
        WHERE artifact_id LIKE 'art_enh_%' AND variant = 'orig';
      `);

      // Verify referential integrity BEFORE commit: throwing here rolls back every table rebuild
      // AND the user_version bump, so a bad migration is retried (and rejected) on every start
      // instead of being committed once and then skipped forever.
      const fkViolations = this.db.query<Record<string, unknown>, []>(`PRAGMA foreign_key_check`).all();
      if (fkViolations.length > 0) {
        throw new Error(`SQLite foreign_key_check failed during migration: ${JSON.stringify(fkViolations[0])}`);
      }

      this.db.exec(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION};`);
    });

    if (currentVer < CURRENT_SCHEMA_VERSION) {
      this.db.exec(`PRAGMA foreign_keys = OFF;`);
      try {
        migrateTx.immediate();
      } finally {
        this.db.exec(`PRAGMA foreign_keys = ON;`);
      }
    }
  }

  private ensureLedgerInstanceId(): string {
    const existing = this.db
      .query<{ value: string }, [string]>(`SELECT value FROM ledger_meta WHERE key = ?`)
      .get("instance_id");
    if (existing?.value) return existing.value;
    const fresh = nextUid("bff_ledger");
    this.db
      .prepare(`INSERT OR IGNORE INTO ledger_meta (key, value) VALUES (?, ?)`)
      .run("instance_id", fresh);
    return (
      this.db
        .query<{ value: string }, [string]>(`SELECT value FROM ledger_meta WHERE key = ?`)
        .get("instance_id")?.value ?? fresh
    );
  }

  getLedgerInstanceId(): string {
    return this.ledgerInstanceId;
  }

  getSchemaVersion(): number {
    return this.db.query<{ user_version: number }, []>(`PRAGMA user_version`).get()?.user_version ?? 0;
  }

  private seedDefaultTenants(): void {
    const stmt = this.db.prepare(`
      INSERT OR IGNORE INTO tenants (tenant_id, label, quota_weighted_ms, reserved_weighted_ms, settled_weighted_ms)
      VALUES (?, ?, ?, 0, 0)
    `);
    stmt.run("tenant_alpha", "内测客户 A（500 支）", 500 * UNIT_WEIGHTED_MS);
    stmt.run("tenant_beta", "内测客户 B（30 支）", 30 * UNIT_WEIGHTED_MS);
  }

  close(): void {
    this.db.close();
  }

  getCapabilities(): GatewayCapabilities {
    return structuredClone(this.capabilities);
  }

  setCapabilities(next: GatewayCapabilities): void {
    this.capabilities = structuredClone(next);
  }

  /** Builds authoritative tenant-scoped artifact metadata map for P0-3 pricing & trim bounds. */
  private getArtifactMetadataMap(tenantId: string): Record<string, ResolvedArtifactMetadata> {
    const rows = this.db
      .query<
        {
          artifact_id: string;
          media_kind: "image" | "video" | "audio";
          variant: "orig" | "enhanced";
          duration_sec: number | null;
          aspect_ratio: AspectRatio | null;
        },
        [string]
      >(
        `SELECT artifact_id, media_kind, variant, duration_sec, aspect_ratio
         FROM artifact_owners WHERE tenant_id = ?`,
      )
      .all(tenantId);

    const out: Record<string, ResolvedArtifactMetadata> = {};
    for (const r of rows) {
      out[r.artifact_id] = {
        artifactId: r.artifact_id,
        mediaKind: r.media_kind,
        variant: r.variant === "enhanced" ? "enhanced" : "orig",
        durationSec: r.duration_sec ?? undefined,
        aspectRatio: r.aspect_ratio ?? undefined,
      };
    }
    return out;
  }

  /**
   * Advances any offline-mock batches whose persisted `complete_at` deadline has elapsed.
   */
  advanceDueOfflineBatches(now = Date.now()): void {
    if (this.autoCompleteMs <= 0) return;
    const due = this.db
      .query<{ batch_id: string; tenant_id: string }, [number]>(
        `SELECT DISTINCT b.batch_id, b.tenant_id
         FROM batches b
         JOIN jobs j ON j.batch_id = b.batch_id
         WHERE b.complete_at IS NOT NULL
           AND b.complete_at <= ?
           AND j.status IN ('queued', 'running')`,
      )
      .all(now);
    for (const row of due) {
      this.advanceBatch({ tenantId: row.tenant_id, batchId: row.batch_id, now });
    }
  }

  getTenantUsage(tenantId: string): BffTenantUsage | null {
    this.advanceDueOfflineBatches();
    const row = this.db
      .query<
        {
          tenant_id: string;
          label: string;
          quota_weighted_ms: number;
          reserved_weighted_ms: number;
          settled_weighted_ms: number;
        },
        [string]
      >(
        `SELECT tenant_id, label, quota_weighted_ms, reserved_weighted_ms, settled_weighted_ms
         FROM tenants WHERE tenant_id = ?`,
      )
      .get(tenantId);
    if (!row) return null;
    const available = row.quota_weighted_ms - row.reserved_weighted_ms - row.settled_weighted_ms;
    return {
      tenantId: row.tenant_id,
      label: row.label,
      quotaWeightedMs: row.quota_weighted_ms,
      reservedWeightedMs: row.reserved_weighted_ms,
      settledWeightedMs: row.settled_weighted_ms,
      availableWeightedMs: available,
      availableUnitsDisplay: formatUnits(available, 2),
      reservedUnitsDisplay: formatUnits(row.reserved_weighted_ms, 2),
      settledUnitsDisplay: formatUnits(row.settled_weighted_ms, 2),
    };
  }

  getLedger(tenantId: string): LedgerEntry[] {
    this.advanceDueOfflineBatches();
    const rows = this.db
      .query<
        {
          entry_id: string;
          tenant_id: string;
          job_id: string;
          reservation_id: string;
          fee_kind: FeeReservation["feeKind"];
          phase: "reserved" | "settled" | "released";
          weighted_ms: number;
          at: number;
        },
        [string]
      >(
        `SELECT entry_id, tenant_id, job_id, reservation_id, fee_kind, phase, weighted_ms, at
         FROM quota_ledger
         WHERE tenant_id = ?
         ORDER BY at DESC, rowid DESC`,
      )
      .all(tenantId);
    return rows.map((r) => ({
      entryId: r.entry_id,
      tenantId: r.tenant_id,
      jobId: r.job_id,
      reservationId: r.reservation_id,
      feeKind: r.fee_kind,
      phase: r.phase,
      weightedMs: r.weighted_ms,
      at: r.at,
    }));
  }

  createQuote(params: {
    graph: CanvasGraph;
    nodeIds: string[];
    tenantId: string;
    enhanceSpecs?: Record<string, StandaloneEnhanceSpec>;
    now?: number;
    ttlMs?: number;
  }): { ok: true; quote: ServerQuote } | { ok: false; error: QuoteError } {
    this.advanceDueOfflineBatches();
    const now = params.now ?? Date.now();
    const artifactMetadata = this.getArtifactMetadataMap(params.tenantId);

    // Check standalone enhance sourceArtifactId ownership BEFORE calling pricing
    if (params.enhanceSpecs) {
      for (const [nodeId, spec] of Object.entries(params.enhanceSpecs)) {
        if (!params.nodeIds.includes(nodeId)) continue;
        if (!artifactMetadata[spec.sourceArtifactId]) {
          return {
            ok: false,
            error: {
              code: "MISSING_SOURCE_ARTIFACT",
              nodeId,
              message: `原片产物 (${spec.sourceArtifactId}) 不存在或无权访问。`,
            },
          };
        }
      }
    }

    const res = evaluateBatchQuote({
      ...params,
      artifactMetadata,
      now,
      capabilities: this.capabilities,
    });
    if (!res.ok) return res;

    const q = res.quote;
    const watermarkRow = this.db
      .query<{ wm: number }, []>(`SELECT COALESCE(MAX(rowid), 0) AS wm FROM batches`)
      .get();
    const quoteBatchWatermark = watermarkRow?.wm ?? 0;
    this.db
      .prepare(
        `INSERT INTO quotes (
          quote_id, quote_token, tenant_id, project_id, content_revision,
          price_version, total_weighted_ms, quote_batch_watermark, expires_at, payload_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        q.quoteId,
        q.quoteToken,
        q.tenantId,
        q.projectId,
        q.contentRevision,
        q.priceVersion,
        q.totalWeightedMs,
        quoteBatchWatermark,
        q.expiresAt,
        JSON.stringify(q),
        now,
      );
    return { ok: true, quote: q };
  }

  approveQuote(params: {
    quoteId: string;
    tenantId: string;
    executionIntentId?: string;
    now?: number;
  }): { ok: true; approval: ApprovalRecord } | { ok: false; error: SubmitBatchError } {
    const now = params.now ?? Date.now();
    const row = this.db
      .query<
        {
          quote_id: string;
          tenant_id: string;
          expires_at: number;
          created_at: number;
          quote_batch_watermark: number;
          payload_json: string;
        },
        [string]
      >(
        `SELECT quote_id, tenant_id, expires_at, created_at, quote_batch_watermark, payload_json
         FROM quotes WHERE quote_id = ?`,
      )
      .get(params.quoteId);

    if (!row) {
      return {
        ok: false,
        error: { status: 400, code: "APPROVAL_NOT_FOUND", message: "报价单不存在，请重新询价。" },
      };
    }
    if (row.tenant_id !== params.tenantId) {
      return {
        ok: false,
        error: { status: 403, code: "APPROVAL_TENANT_MISMATCH", message: "报价归属租户与当前身份不匹配。" },
      };
    }
    if (now > row.expires_at) {
      return {
        ok: false,
        error: { status: 410, code: "APPROVAL_EXPIRED", message: "报价已过期，请重新询价确认。" },
      };
    }

    const quote = JSON.parse(row.payload_json) as ServerQuote;
    const itemDigests: Record<string, string> = {};
    const itemRoutes: Record<string, string> = {};
    for (const item of quote.items) {
      itemDigests[item.nodeId] = item.inputDigest;
      itemRoutes[item.nodeId] = item.resolvedRoute;
    }

    const approval: ApprovalRecord = {
      approvalId: nextUid("apr"),
      executionIntentId: params.executionIntentId?.trim() || nextUid("intent"),
      tenantId: quote.tenantId,
      projectId: quote.projectId,
      contentRevision: quote.contentRevision,
      priceVersion: quote.priceVersion,
      quoteId: quote.quoteId,
      quoteToken: quote.quoteToken,
      quoteCreatedAt: row.created_at,
      totalWeightedMs: quote.totalWeightedMs,
      maxWeightedMs: quote.totalWeightedMs,
      itemDigests,
      itemRoutes,
      expiresAt: quote.expiresAt,
      consumed: false,
      createdAt: now,
    };

    this.db
      .prepare(
        `INSERT INTO approvals (
          approval_id, execution_intent_id, tenant_id, project_id, content_revision,
          price_version, quote_id, quote_token, quote_created_at, quote_batch_watermark,
          total_weighted_ms, max_weighted_ms,
          item_digests_json, item_routes_json, expires_at, consumed, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      )
      .run(
        approval.approvalId,
        approval.executionIntentId,
        approval.tenantId,
        approval.projectId,
        approval.contentRevision,
        approval.priceVersion,
        approval.quoteId,
        approval.quoteToken,
        approval.quoteCreatedAt,
        row.quote_batch_watermark,
        approval.totalWeightedMs,
        approval.maxWeightedMs,
        JSON.stringify(approval.itemDigests),
        JSON.stringify(approval.itemRoutes),
        approval.expiresAt,
        now,
      );

    return { ok: true, approval };
  }

  private hydrateBatch(tenantId: string, batchId: string): AcceptedBatch | null {
    const batchRow = this.db
      .query<
        {
          batch_id: string;
          approval_id: string;
          execution_intent_id: string;
          tenant_id: string;
          project_id: string;
          idempotency_key: string;
          request_digest: string;
          price_version: string;
          created_at: number;
        },
        [string, string]
      >(
        `SELECT batch_id, approval_id, execution_intent_id, tenant_id, project_id,
                idempotency_key, request_digest, price_version, created_at
         FROM batches WHERE batch_id = ? AND tenant_id = ?`,
      )
      .get(batchId, tenantId);
    if (!batchRow) return null;

    const jobRows = this.db
      .query<
        {
          job_id: string;
          node_id: string;
          node_alias: string;
          op: AcceptedBatch["jobs"][number]["op"];
          resolved_route: string;
          resolved_model: string;
          input_digest: string | null;
          source_artifact_id: string | null;
          duration_sec: number | null;
          aspect_ratio: AspectRatio | null;
          merge_job_id: string | null;
          upstream_id: string;
          status: AcceptedBatch["jobs"][number]["status"];
          reservations_json: string;
          artifact_ids_json: string;
          preview_urls_json: string | null;
          error_text: string | null;
        },
        [string]
      >(
        `SELECT job_id, node_id, node_alias, op, resolved_route, resolved_model,
                input_digest, source_artifact_id, duration_sec, aspect_ratio, merge_job_id,
                upstream_id, status, reservations_json, artifact_ids_json, preview_urls_json, error_text
         FROM jobs WHERE batch_id = ? ORDER BY rowid ASC`,
      )
      .all(batchId);

    return {
      batchId: batchRow.batch_id,
      approvalId: batchRow.approval_id,
      executionIntentId: batchRow.execution_intent_id,
      tenantId: batchRow.tenant_id,
      projectId: batchRow.project_id,
      idempotencyKey: batchRow.idempotency_key,
      requestDigest: batchRow.request_digest,
      priceVersion: batchRow.price_version,
      createdAt: batchRow.created_at,
      jobs: jobRows.map((j) => ({
        jobId: j.job_id,
        upstreamId: j.upstream_id,
        nodeId: j.node_id,
        nodeAlias: j.node_alias,
        op: j.op,
        status: j.status,
        resolvedRoute: j.resolved_route,
        resolvedModel: j.resolved_model,
        inputDigest: j.input_digest ?? undefined,
        sourceArtifactId: j.source_artifact_id ?? undefined,
        durationSec: j.duration_sec ?? undefined,
        aspectRatio: j.aspect_ratio ?? undefined,
        mergeJobId: j.merge_job_id ?? undefined,
        reservations: JSON.parse(j.reservations_json) as FeeReservation[],
        artifactIds: JSON.parse(j.artifact_ids_json),
        previewUrls: j.preview_urls_json ? JSON.parse(j.preview_urls_json) : undefined,
        error: j.error_text ?? undefined,
      })),
    };
  }

  private hydrateMergeJob(tenantId: string, mergeJobId: string): MergeJobRecord | null {
    const row = this.db
      .query<
        {
          merge_job_id: string;
          tenant_id: string;
          project_id: string;
          batch_id: string | null;
          job_id: string | null;
          idempotency_key: string;
          execution_intent_id: string;
          request_digest: string;
          target_fps: 24 | 25;
          status: MergeJobRecord["status"];
          clips_json: string;
          audio_track_json: string | null;
          output_artifact_id: string;
          output_preview_url: string;
          is_offline_sample: number;
          legacy: number;
          legacy_clip_artifact_ids_json: string | null;
          created_at: number;
        },
        [string, string]
      >(
        `SELECT merge_job_id, tenant_id, project_id, batch_id, job_id,
                idempotency_key, execution_intent_id, request_digest, target_fps, status,
                clips_json, audio_track_json, output_artifact_id, output_preview_url,
                is_offline_sample, legacy, legacy_clip_artifact_ids_json, created_at
         FROM merge_jobs WHERE merge_job_id = ? AND tenant_id = ?`,
      )
      .get(mergeJobId, tenantId);
    if (!row) return null;
    return {
      mergeJobId: row.merge_job_id,
      tenantId: row.tenant_id,
      projectId: row.project_id,
      batchId: row.batch_id,
      jobId: row.job_id,
      idempotencyKey: row.idempotency_key,
      executionIntentId: row.execution_intent_id,
      requestDigest: row.request_digest,
      targetFps: row.target_fps,
      status: row.status,
      clips: JSON.parse(row.clips_json) as MergeClipInput[],
      audioTrack: row.audio_track_json ? (JSON.parse(row.audio_track_json) as MergeAudioTrackInput) : null,
      outputArtifactId: row.output_artifact_id,
      outputPreviewUrl: row.output_preview_url,
      isOfflineSample: row.is_offline_sample === 1,
      legacy: row.legacy === 1 ? true : undefined,
      legacyClipArtifactIds: row.legacy_clip_artifact_ids_json
        ? (JSON.parse(row.legacy_clip_artifact_ids_json) as string[])
        : undefined,
      createdAt: row.created_at,
    };
  }

  getBatch(tenantId: string, batchId: string): AcceptedBatch | null {
    this.advanceDueOfflineBatches();
    return this.hydrateBatch(tenantId, batchId);
  }

  getMergeJob(tenantId: string, mergeJobId: string): MergeJobRecord | null {
    this.advanceDueOfflineBatches();
    return this.hydrateMergeJob(tenantId, mergeJobId);
  }

  listMergeJobs(tenantId: string): MergeJobRecord[] {
    this.advanceDueOfflineBatches();
    const ids = this.db
      .query<{ merge_job_id: string }, [string]>(
        `SELECT merge_job_id FROM merge_jobs WHERE tenant_id = ? ORDER BY created_at DESC, rowid DESC`,
      )
      .all(tenantId);
    return ids.map((r) => this.hydrateMergeJob(tenantId, r.merge_job_id)!).filter(Boolean);
  }

  resolveByIdempotency(params: {
    tenantId: string;
    op: "batch" | "merge";
    idempotencyKey: string;
  }):
    | { found: true; op: "batch"; batch: AcceptedBatch }
    | { found: true; op: "merge"; mergeJob: MergeJobRecord }
    | { found: false } {
    this.advanceDueOfflineBatches();
    const rec = this.db
      .query<{ target_id: string }, [string, string, string]>(
        `SELECT target_id FROM idempotency_records WHERE tenant_id = ? AND op = ? AND idempotency_key = ?`,
      )
      .get(params.tenantId, params.op, params.idempotencyKey);
    if (!rec) return { found: false };
    if (params.op === "merge") {
      const mergeJob = this.hydrateMergeJob(params.tenantId, rec.target_id);
      return mergeJob ? { found: true, op: "merge", mergeJob } : { found: false };
    }
    const batch = this.hydrateBatch(params.tenantId, rec.target_id);
    return batch ? { found: true, op: "batch", batch } : { found: false };
  }

  /**
   * Executes canonical frozen-input idempotency/intent deduplication, strict approval/intent match,
   * P0-2 overlapping in-flight & post-quote superseded execution guard, P0-3 immutable artifact pricing,
   * P1-2 unified master `merge_jobs` creation, approval consumption, quota reservation, and ledger insert
   * inside ONE atomic SQLite `BEGIN IMMEDIATE` transaction.
   */
  submitBatch(params: {
    graph: CanvasGraph;
    tenantId: string;
    approvalId?: string;
    quoteToken?: string;
    idempotencyKey: string;
    executionIntentId?: string;
    nodeIds: string[];
    enhanceSpecs?: Record<string, StandaloneEnhanceSpec>;
    chaosMode?: ChaosMode;
    now?: number;
  }): { ok: true; batch: AcceptedBatch } | { ok: false; error: SubmitBatchError } {
    this.advanceDueOfflineBatches();
    const now = params.now ?? Date.now();
    const sortedNodeIds = [...new Set(params.nodeIds)].sort();
    const artifactMetadata = this.getArtifactMetadataMap(params.tenantId);

    // Shared canonical frozen-input digest (identical to Web Core; independent of price table!)
    const requestDigest = computeBatchRequestDigest({
      graph: params.graph,
      nodeIds: sortedNodeIds,
      enhanceSpecs: params.enhanceSpecs,
      artifactMetadata,
    });

    type TxOutcome =
      | { ok: true; batch: AcceptedBatch; dropReceiptAfterCommit: boolean }
      | { ok: false; error: SubmitBatchError };

    const runTx = this.db.transaction((): TxOutcome => {
      // 1. Idempotency check FIRST (runs BEFORE expiry/priceVersion checks so dropped receipts ALWAYS recover!)
      const existingIdem = this.db
        .query<{ request_digest: string; target_id: string }, [string, string]>(
          `SELECT request_digest, target_id FROM idempotency_records
           WHERE tenant_id = ? AND op = 'batch' AND idempotency_key = ?`,
        )
        .get(params.tenantId, params.idempotencyKey);

      if (existingIdem) {
        if (existingIdem.request_digest !== requestDigest) {
          return {
            ok: false,
            error: {
              status: 409,
              code: "IDEMPOTENCY_CONFLICT",
              message: "同一 Idempotency-Key 被用于不同有效输入参数，已拒绝执行以防错扣。",
            },
          };
        }
        const batch = this.hydrateBatch(params.tenantId, existingIdem.target_id)!;
        return { ok: true, batch, dropReceiptAfterCommit: false };
      }

      // 2. Approval existence & tenant check
      if (!params.approvalId || !params.quoteToken) {
        return {
          ok: false,
          error: {
            status: 400,
            code: "APPROVAL_REQUIRED",
            message: "所有付费生成请求必须携带用户确认后的一次性 approvalId 与 quoteToken。",
          },
        };
      }

      const aprRow = this.db
        .query<
          {
            approval_id: string;
            execution_intent_id: string;
            tenant_id: string;
            project_id: string;
            content_revision: number;
            price_version: string;
            quote_token: string;
            quote_created_at: number;
            quote_batch_watermark: number;
            max_weighted_ms: number;
            item_digests_json: string;
            item_routes_json: string;
            expires_at: number;
            consumed: number;
          },
          [string]
        >(
          `SELECT approval_id, execution_intent_id, tenant_id, project_id, content_revision,
                  price_version, quote_token, quote_created_at, quote_batch_watermark, max_weighted_ms,
                  item_digests_json, item_routes_json, expires_at, consumed
           FROM approvals WHERE approval_id = ?`,
        )
        .get(params.approvalId);

      if (!aprRow) {
        return {
          ok: false,
          error: { status: 400, code: "APPROVAL_NOT_FOUND", message: "审批单不存在，请重新询价确认。" },
        };
      }
      if (aprRow.tenant_id !== params.tenantId) {
        return {
          ok: false,
          error: { status: 403, code: "APPROVAL_TENANT_MISMATCH", message: "审批单不属于当前登录租户。" },
        };
      }

      // 3. Strict approval-vs-submit executionIntentId match BEFORE consumption/dedup!
      if (
        params.executionIntentId?.trim() &&
        params.executionIntentId.trim() !== aprRow.execution_intent_id
      ) {
        return {
          ok: false,
          error: {
            status: 409,
            code: "EXECUTION_INTENT_MISMATCH",
            message: "提交参数中的执行意图与审批记录绑定的执行意图不一致，已拦截。",
          },
        };
      }

      const effectiveIntentId = aprRow.execution_intent_id;
      const existingIntent = this.db
        .query<{ request_digest: string; target_id: string }, [string, string]>(
          `SELECT request_digest, target_id FROM execution_intent_records
           WHERE tenant_id = ? AND op = 'batch' AND execution_intent_id = ?`,
        )
        .get(params.tenantId, effectiveIntentId);

      if (existingIntent) {
        if (existingIntent.request_digest !== requestDigest) {
          return {
            ok: false,
            error: {
              status: 409,
              code: aprRow.consumed === 1 ? "APPROVAL_ALREADY_CONSUMED" : "IDEMPOTENCY_CONFLICT",
              message:
                aprRow.consumed === 1
                  ? "该确认单已消费且提交内容不一致，禁止复用。"
                  : "同一执行意图被用于不同任务参数，请重新询价确认。",
            },
          };
        }
        this.db
          .prepare(
            `INSERT OR IGNORE INTO idempotency_records (tenant_id, op, idempotency_key, request_digest, target_id, created_at)
             VALUES (?, 'batch', ?, ?, ?, ?)`,
          )
          .run(params.tenantId, params.idempotencyKey, requestDigest, existingIntent.target_id, now);
        const batch = this.hydrateBatch(params.tenantId, existingIntent.target_id)!;
        return { ok: true, batch, dropReceiptAfterCommit: false };
      }

      if (aprRow.consumed === 1) {
        return {
          ok: false,
          error: { status: 409, code: "APPROVAL_ALREADY_CONSUMED", message: "该确认单已使用过，请勿重复提交。" },
        };
      }
      if (aprRow.quote_token !== params.quoteToken) {
        return {
          ok: false,
          error: { status: 400, code: "QUOTE_TOKEN_MISMATCH", message: "报价令牌不匹配，请重新询价。" },
        };
      }
      if (now > aprRow.expires_at) {
        return {
          ok: false,
          error: { status: 410, code: "APPROVAL_EXPIRED", message: "确认单已过期，请重新询价。" },
        };
      }
      if (aprRow.project_id !== params.graph.projectId) {
        return {
          ok: false,
          error: { status: 409, code: "APPROVAL_PROJECT_MISMATCH", message: "审批单不属于当前工程，请重新询价。" },
        };
      }
      if (aprRow.content_revision !== params.graph.contentRevision) {
        return {
          ok: false,
          error: {
            status: 409,
            code: "APPROVAL_CONTENT_STALE",
            message: "画布内容在确认后已被修改，请重新询价确认。",
          },
        };
      }

      // 4. Authoritative server re-quote at submit time using immutable artifact metadata (P0-3!)
      const reQuote = evaluateBatchQuote({
        graph: params.graph,
        nodeIds: sortedNodeIds,
        tenantId: params.tenantId,
        enhanceSpecs: params.enhanceSpecs,
        artifactMetadata,
        capabilities: this.capabilities,
        now,
      });
      if (!reQuote.ok) {
        return {
          ok: false,
          error: { status: 409, code: "APPROVAL_INPUT_CHANGED", message: reQuote.error.message },
        };
      }
      if (reQuote.quote.priceVersion !== aprRow.price_version) {
        return {
          ok: false,
          error: {
            status: 409,
            code: "APPROVAL_INPUT_CHANGED",
            message: `价格目录版本已从 ${aprRow.price_version} 变更为 ${reQuote.quote.priceVersion}，请重新询价确认。`,
          },
        };
      }
      if (reQuote.quote.totalWeightedMs > aprRow.max_weighted_ms) {
        return {
          ok: false,
          error: { status: 409, code: "APPROVAL_INPUT_CHANGED", message: "重算后费用高于已确认上限，请重新询价。" },
        };
      }

      const approvedDigests = JSON.parse(aprRow.item_digests_json) as Record<string, string>;
      const approvedRoutes = JSON.parse(aprRow.item_routes_json) as Record<string, string>;
      if (reQuote.quote.items.length !== Object.keys(approvedDigests).length) {
        return {
          ok: false,
          error: { status: 409, code: "APPROVAL_INPUT_CHANGED", message: "提交节点数量与审批单不一致，请重新询价。" },
        };
      }
      for (const item of reQuote.quote.items) {
        if (approvedDigests[item.nodeId] !== item.inputDigest || approvedRoutes[item.nodeId] !== item.resolvedRoute) {
          return {
            ok: false,
            error: {
              status: 409,
              code: "APPROVAL_INPUT_CHANGED",
              message: `节点「${item.nodeTitle}」输入或执行通道已变化，请重新询价确认。`,
            },
          };
        }
        if (item.sourceArtifactId && !artifactMetadata[item.sourceArtifactId]) {
          return {
            ok: false,
            error: {
              status: 403,
              code: "SOURCE_ARTIFACT_UNAVAILABLE",
              message: `节点「${item.nodeTitle}」引用的原片产物 (${item.sourceArtifactId}) 不可用或无权访问。`,
            },
          };
        }
      }

      // 5. Codex P0-2: Server-side atomic overlap & post-quote superseded execution guard!
      //    Uses monotonic `batches.rowid > quote_batch_watermark` so even 0ms same-tick tests
      //    deterministically reject pre-opened overlapping quotes while allowing fresh post-completion redos!
      const inflightCheckStmt = this.db.query<{ job_id: string; batch_id: string }, [string, string, string]>(
        `SELECT j.job_id, j.batch_id
         FROM jobs j
         JOIN batches b ON b.batch_id = j.batch_id
         WHERE j.tenant_id = ? AND b.project_id = ? AND j.node_id = ?
           AND j.status IN ('queued', 'running')
         LIMIT 1`,
      );
      const supersededCheckStmt = this.db.query<
        { job_id: string; batch_id: string },
        [string, string, string, string, string, number]
      >(
        `SELECT j.job_id, j.batch_id
         FROM jobs j
         JOIN batches b ON b.batch_id = j.batch_id
         WHERE j.tenant_id = ? AND b.project_id = ? AND j.node_id = ?
           AND j.op = ? AND j.input_digest = ? AND b.rowid > ?
         LIMIT 1`,
      );

      for (const item of reQuote.quote.items) {
        const inflight = inflightCheckStmt.get(params.tenantId, params.graph.projectId, item.nodeId);
        if (inflight) {
          return {
            ok: false,
            error: {
              status: 409,
              code: "OVERLAPPING_INFLIGHT_JOB",
              existingBatchId: inflight.batch_id,
              message: `镜头「${item.nodeTitle}」已有在途任务 (${inflight.job_id})，此旧报价已失效，请先核对恢复原单。`,
            },
          };
        }
        const superseded = supersededCheckStmt.get(
          params.tenantId,
          params.graph.projectId,
          item.nodeId,
          item.op,
          item.inputDigest,
          aprRow.quote_batch_watermark,
        );
        if (superseded) {
          return {
            ok: false,
            error: {
              status: 409,
              code: "QUOTE_SUPERSEDED_BY_NEWER_EXECUTION",
              existingBatchId: superseded.batch_id,
              message: `该报价生成后，镜头「${item.nodeTitle}」已被另一标签页提交执行 (${superseded.job_id})；旧报价已自动失效，请刷新查看结果后再决定是否主动重做。`,
            },
          };
        }
      }

      // 5b. Pre-validate any master node timeline artifact ownership BEFORE approval consumption/reservation!
      const preNodeMap = new Map(params.graph.nodes.map((n) => [n.id, n]));
      for (const item of reQuote.quote.items) {
        if (preNodeMap.get(item.nodeId)?.kind === "master") {
          for (const clip of params.graph.timeline.clips) {
            if (clip.artifactId && !artifactMetadata[clip.artifactId]) {
              return {
                ok: false,
                error: {
                  status: 403,
                  code: "SOURCE_ARTIFACT_UNAVAILABLE",
                  message: `合片引用的素材 (${clip.artifactId}) 不可用或无权访问。`,
                },
              };
            }
          }
          const rawAudio = params.graph.timeline.audioTrack;
          if (rawAudio?.assetId && !artifactMetadata[rawAudio.assetId]) {
            return {
              ok: false,
              error: {
                status: 403,
                code: "SOURCE_ARTIFACT_UNAVAILABLE",
                message: `合片引用的配乐素材 (${rawAudio.assetId}) 不可用或无权访问。`,
              },
            };
          }
        }
      }

      // 6. Atomic tenant balance check & reservation
      const tenant = this.db
        .query<{ quota_weighted_ms: number; reserved_weighted_ms: number; settled_weighted_ms: number }, [string]>(
          `SELECT quota_weighted_ms, reserved_weighted_ms, settled_weighted_ms FROM tenants WHERE tenant_id = ?`,
        )
        .get(params.tenantId);

      if (!tenant) {
        return {
          ok: false,
          error: { status: 403, code: "APPROVAL_TENANT_MISMATCH", message: "租户不存在。" },
        };
      }
      const available = tenant.quota_weighted_ms - tenant.reserved_weighted_ms - tenant.settled_weighted_ms;
      if (reQuote.quote.totalWeightedMs > available) {
        return {
          ok: false,
          error: {
            status: 402,
            code: "INSUFFICIENT_QUOTA",
            message: `可用余额 ${formatUnits(available, 2)} 支，不足以预占本次 ${formatUnits(reQuote.quote.totalWeightedMs, 2)} 支。`,
          },
        };
      }

      // 7. Consume approval, reserve integer weightedMs, persist batch/jobs/merge_jobs/ledger atomically
      const consumeRes = this.db
        .prepare(`UPDATE approvals SET consumed = 1 WHERE approval_id = ? AND consumed = 0`)
        .run(aprRow.approval_id);
      if (consumeRes.changes !== 1) {
        return {
          ok: false,
          error: { status: 409, code: "APPROVAL_ALREADY_CONSUMED", message: "确认单并发冲突，已拦截重复消费。" },
        };
      }

      this.db
        .prepare(`UPDATE tenants SET reserved_weighted_ms = reserved_weighted_ms + ? WHERE tenant_id = ?`)
        .run(reQuote.quote.totalWeightedMs, params.tenantId);

      const batchId = nextUid("batch");
      const effectiveChaos: ChaosMode = params.chaosMode ?? "normal";
      const completeAt = this.autoCompleteMs > 0 ? now + this.autoCompleteMs : null;

      this.db
        .prepare(
          `INSERT INTO batches (
            batch_id, approval_id, execution_intent_id, tenant_id, project_id,
            idempotency_key, request_digest, price_version, chaos_mode, complete_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          batchId,
          aprRow.approval_id,
          effectiveIntentId,
          params.tenantId,
          params.graph.projectId,
          params.idempotencyKey,
          requestDigest,
          reQuote.quote.priceVersion,
          effectiveChaos,
          completeAt,
          now,
        );

      const insertJob = this.db.prepare(
        `INSERT INTO jobs (
          job_id, batch_id, tenant_id, node_id, node_alias, op, resolved_route, resolved_model,
          input_digest, source_artifact_id, duration_sec, aspect_ratio, merge_job_id,
          upstream_id, status, reservations_json, artifact_ids_json, preview_urls_json, error_text,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, NULL, NULL, ?, ?)`,
      );
      const insertLedger = this.db.prepare(
        `INSERT INTO quota_ledger (
          entry_id, tenant_id, batch_id, job_id, reservation_id, fee_kind, phase, weighted_ms, reason, at
        ) VALUES (?, ?, ?, ?, ?, ?, 'reserved', ?, ?, ?)`,
      );
      const nodeMap = new Map(params.graph.nodes.map((n) => [n.id, n]));

      for (const item of reQuote.quote.items) {
        const jobId = nextUid("job");
        let upstreamId = `up_${item.resolvedRoute}_${nextUid("u").slice(2, 10)}`;
        let mergeJobId: string | null = null;

        // Codex P1-2: Master merge/enhance inside single-approval batch atomically persists a traceable `merge_jobs` record!
        const targetNode = nodeMap.get(item.nodeId);
        if (targetNode?.kind === "master") {
          const masterCfg = targetNode.config as MasterNodeConfig;
          const resolvedClips: MergeClipInput[] = [];
          for (const clip of params.graph.timeline.clips) {
            let resolvedArtId = clip.artifactId;
            if (resolvedArtId) {
              if (!artifactMetadata[resolvedArtId]) {
                throw new Error(`MEDIA_UNAVAILABLE:${resolvedArtId}`);
              }
            } else {
              // Resolve latest owned artifact produced for this sourceNodeId & variant
              const owned = this.db
                .query<{ artifact_id: string }, [string, string, string]>(
                  `SELECT artifact_id FROM artifact_owners
                   WHERE tenant_id = ? AND source_node_id = ? AND variant = ?
                   ORDER BY created_at DESC, rowid DESC LIMIT 1`,
                )
                .get(params.tenantId, clip.sourceNodeId, clip.artifactVariant);
              resolvedArtId = owned?.artifact_id ?? `offline_sample:${clip.sourceNodeId}:${clip.artifactVariant}`;
            }
            resolvedClips.push({
              clipId: clip.clipId,
              sourceNodeId: clip.sourceNodeId,
              artifactId: resolvedArtId,
              artifactVariant: clip.artifactVariant,
              trimStartSec: clip.trimStartSec,
              trimEndSec: clip.trimEndSec,
              transitionType: clip.transitionAfter.type,
              transitionDurationSec:
                clip.transitionAfter.type === "xfade" ? clip.transitionAfter.durationSec : 0,
            });
          }

          const rawAudio = params.graph.timeline.audioTrack;
          let resolvedAudio: MergeAudioTrackInput | null = null;
          if (rawAudio) {
            if (rawAudio.assetId && !artifactMetadata[rawAudio.assetId]) {
              throw new Error(`MEDIA_UNAVAILABLE:${rawAudio.assetId}`);
            }
            resolvedAudio = {
              artifactId: rawAudio.assetId,
              trackId: rawAudio.trackId,
              label: rawAudio.label,
              startSec: rawAudio.startSec,
              endSec: rawAudio.endSec,
              volume: rawAudio.volume,
            };
          }

          mergeJobId = nextUid("merge");
          upstreamId = mergeJobId;
          const mergeOutputArtId = nextUid("art_master");
          const mergeOutputUrl = "/samples/ab_enhanced_7b.jpg";
          const mergeDigest = stableDigest({
            projectId: params.graph.projectId,
            targetFps: masterCfg.targetFps,
            clips: resolvedClips,
            audioTrack: resolvedAudio,
          });

          this.db
            .prepare(
              `INSERT INTO merge_jobs (
                merge_job_id, tenant_id, project_id, batch_id, job_id,
                idempotency_key, execution_intent_id, request_digest,
                target_fps, status, clips_json, audio_track_json,
                output_artifact_id, output_preview_url, is_offline_sample, legacy, created_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, 1, 0, ?)`,
            )
            .run(
              mergeJobId,
              params.tenantId,
              params.graph.projectId,
              batchId,
              jobId,
              params.idempotencyKey,
              effectiveIntentId,
              mergeDigest,
              masterCfg.targetFps,
              JSON.stringify(resolvedClips),
              resolvedAudio ? JSON.stringify(resolvedAudio) : null,
              mergeOutputArtId,
              mergeOutputUrl,
              now,
            );
          this.db
            .prepare(
              `INSERT OR IGNORE INTO idempotency_records (tenant_id, op, idempotency_key, request_digest, target_id, created_at)
               VALUES (?, 'merge', ?, ?, ?, ?)`,
            )
            .run(params.tenantId, params.idempotencyKey, mergeDigest, mergeJobId, now);
          this.db
            .prepare(
              `INSERT OR IGNORE INTO execution_intent_records (tenant_id, op, execution_intent_id, request_digest, target_id, created_at)
               VALUES (?, 'merge', ?, ?, ?, ?)`,
            )
            .run(params.tenantId, effectiveIntentId, mergeDigest, mergeJobId, now);
        }

        const reservations: FeeReservation[] = [];
        for (const fee of item.feeBreakdown) {
          if (fee.weightedMs <= 0) continue;
          const rId = nextUid(fee.feeKind === "enhance" ? "rsv_enh" : "rsv_gen");
          reservations.push({
            reservationId: rId,
            feeKind: fee.feeKind,
            weightedMs: fee.weightedMs,
            phase: "reserved",
          });
          insertLedger.run(
            nextUid("led"),
            params.tenantId,
            batchId,
            jobId,
            rId,
            fee.feeKind,
            fee.weightedMs,
            `预占 · ${item.nodeTitle} · ${fee.label}`,
            now,
          );
        }

        insertJob.run(
          jobId,
          batchId,
          params.tenantId,
          item.nodeId,
          item.nodeAlias,
          item.op,
          item.resolvedRoute,
          item.resolvedModel,
          item.inputDigest,
          item.sourceArtifactId ?? null,
          item.durationSec ?? item.durationNote?.outputRenderedSec ?? null,
          item.aspectRatio ?? item.durationNote?.derivedRatios?.[0] ?? null,
          mergeJobId,
          upstreamId,
          JSON.stringify(reservations),
          JSON.stringify(item.sourceArtifactId ? { orig: item.sourceArtifactId } : {}),
          now,
          now,
        );
      }

      this.db
        .prepare(
          `INSERT INTO idempotency_records (tenant_id, op, idempotency_key, request_digest, target_id, created_at)
           VALUES (?, 'batch', ?, ?, ?, ?)`,
        )
        .run(params.tenantId, params.idempotencyKey, requestDigest, batchId, now);

      this.db
        .prepare(
          `INSERT INTO execution_intent_records (tenant_id, op, execution_intent_id, request_digest, target_id, created_at)
           VALUES (?, 'batch', ?, ?, ?, ?)`,
        )
        .run(params.tenantId, effectiveIntentId, requestDigest, batchId, now);

      const batch = this.hydrateBatch(params.tenantId, batchId)!;
      return {
        ok: true,
        batch,
        dropReceiptAfterCommit: effectiveChaos === "drop_receipt_after_accept",
      };
    });

    let outcome: TxOutcome;
    try {
      outcome = runTx.immediate();
    } catch (e) {
      if (e instanceof Error && e.message.startsWith("MEDIA_UNAVAILABLE:")) {
        return {
          ok: false,
          error: {
            status: 403,
            code: "SOURCE_ARTIFACT_UNAVAILABLE",
            message: "时间线包含不可用或无权访问的素材，整单已回滚拒绝。",
          },
        };
      }
      throw e;
    }

    if (!outcome.ok) return outcome;
    if (outcome.dropReceiptAfterCommit) {
      return {
        ok: false,
        error: {
          status: 409,
          code: "RECEIPT_DROPPED_SIMULATED",
          existingBatchId: outcome.batch.batchId,
          message:
            "网络在服务端受理并落盘后断开（模拟丢回执）：请调用 /api/jobs/resolve 按原 Idempotency-Key 核对找回，严禁换键重发。",
        },
      };
    }
    return { ok: true, batch: outcome.batch };
  }

  /**
   * Atomically settles or releases a single reservation inside SQLite.
   * Enforces BOTH exclusive terminal outcome AND strict Ledger Amount Conservation.
   */
  finalizeReservation(params: {
    tenantId: string;
    batchId: string;
    jobId: string;
    reservationId: string;
    feeKind: FeeReservation["feeKind"];
    weightedMs?: number;
    phase: "settled" | "released";
    reason: string;
    now?: number;
  }): void {
    const now = params.now ?? Date.now();
    const tx = this.db.transaction(() => {
      const reservedRow = this.db
        .query<
          {
            tenant_id: string;
            batch_id: string;
            job_id: string;
            fee_kind: FeeReservation["feeKind"];
            weighted_ms: number;
          },
          [string]
        >(
          `SELECT tenant_id, batch_id, job_id, fee_kind, weighted_ms
           FROM quota_ledger WHERE reservation_id = ? AND phase = 'reserved'`,
        )
        .get(params.reservationId);

      if (!reservedRow) {
        throw new Error(`LEDGER_RESERVATION_NOT_FOUND: ${params.reservationId}`);
      }
      if (
        reservedRow.tenant_id !== params.tenantId ||
        reservedRow.batch_id !== params.batchId ||
        reservedRow.job_id !== params.jobId ||
        reservedRow.fee_kind !== params.feeKind
      ) {
        throw new Error(`LEDGER_CONSERVATION_IDENTITY_MISMATCH: ${params.reservationId}`);
      }
      if (params.weightedMs !== undefined && params.weightedMs !== reservedRow.weighted_ms) {
        throw new Error(
          `LEDGER_CONSERVATION_AMOUNT_MISMATCH: reserved=${reservedRow.weighted_ms}, requested=${params.weightedMs}`,
        );
      }

      const exactAmount = reservedRow.weighted_ms;

      this.db
        .prepare(
          `INSERT INTO quota_ledger (
            entry_id, tenant_id, batch_id, job_id, reservation_id, fee_kind, phase, weighted_ms, reason, at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          nextUid("led"),
          reservedRow.tenant_id,
          reservedRow.batch_id,
          reservedRow.job_id,
          params.reservationId,
          reservedRow.fee_kind,
          params.phase,
          exactAmount,
          params.reason,
          now,
        );

      if (params.phase === "settled") {
        const res = this.db
          .prepare(
            `UPDATE tenants
             SET reserved_weighted_ms = reserved_weighted_ms - ?,
                 settled_weighted_ms = settled_weighted_ms + ?
             WHERE tenant_id = ? AND reserved_weighted_ms >= ?`,
          )
          .run(exactAmount, exactAmount, reservedRow.tenant_id, exactAmount);
        if (res.changes !== 1) {
          throw new Error(`LEDGER_RESERVED_UNDERFLOW: ${params.reservationId}`);
        }
      } else {
        const res = this.db
          .prepare(
            `UPDATE tenants
             SET reserved_weighted_ms = reserved_weighted_ms - ?
             WHERE tenant_id = ? AND reserved_weighted_ms >= ?`,
          )
          .run(exactAmount, reservedRow.tenant_id, exactAmount);
        if (res.changes !== 1) {
          throw new Error(`LEDGER_RESERVED_UNDERFLOW: ${params.reservationId}`);
        }
      }
    });
    tx.immediate();
  }

  /**
   * Offline deterministic batch completion helper (also called by `advanceDueOfflineBatches`).
   */
  advanceBatch(params: {
    tenantId: string;
    batchId: string;
    chaosModeOverride?: ChaosMode;
    now?: number;
  }): AcceptedBatch | null {
    const now = params.now ?? Date.now();
    const tx = this.db.transaction((): AcceptedBatch | null => {
      const batchRow = this.db
        .query<{ batch_id: string; chaos_mode: ChaosMode }, [string, string]>(
          `SELECT batch_id, chaos_mode FROM batches WHERE batch_id = ? AND tenant_id = ?`,
        )
        .get(params.batchId, params.tenantId);
      if (!batchRow) return null;

      const mode =
        params.chaosModeOverride ??
        (batchRow.chaos_mode === "drop_receipt_after_accept" ? "normal" : batchRow.chaos_mode);
      const batch = this.hydrateBatch(params.tenantId, params.batchId);
      if (!batch) return null;

      const updateJob = this.db.prepare(
        `UPDATE jobs SET status = ?, reservations_json = ?, artifact_ids_json = ?, preview_urls_json = ?, error_text = ?, updated_at = ?
         WHERE job_id = ?`,
      );
      const insertArtifact = this.db.prepare(
        `INSERT OR REPLACE INTO artifact_owners (
          artifact_id, tenant_id, media_kind, variant, duration_sec, aspect_ratio, source_node_id, label, url, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      batch.jobs.forEach((job, idx) => {
        if (job.status === "succeeded" || job.status === "failed") return;

        // Unified Master Merge Job completion (P1-2)
        if (job.mergeJobId) {
          const mj = this.hydrateMergeJob(params.tenantId, job.mergeJobId);
          const outArtId = mj?.outputArtifactId ?? nextUid("art_master");
          const outUrl = mj?.outputPreviewUrl ?? "/samples/ab_enhanced_7b.jpg";
          const artifactIds: { orig?: string; enhanced?: string } = { orig: outArtId };
          const previewUrls: { orig?: string; enhanced?: string } = { orig: outUrl };
          let errorText: string | null = null;

          insertArtifact.run(
            outArtId,
            params.tenantId,
            "video",
            "orig",
            job.durationSec ?? null,
            job.aspectRatio ?? "16:9",
            job.nodeId,
            `合片成片（离线样片预览 · ${job.mergeJobId}）`,
            outUrl,
            now,
          );

          const updatedRsvs: FeeReservation[] = job.reservations.map((r) => {
            if (r.feeKind === "enhance" && mode === "enhance_fail_keep_orig") {
              this.finalizeReservation({
                tenantId: params.tenantId,
                batchId: batch.batchId,
                jobId: job.jobId,
                reservationId: r.reservationId,
                feeKind: r.feeKind,
                weightedMs: r.weightedMs,
                phase: "released",
                reason: `释放 · ${job.nodeAlias} 母带精修失败（合片原片已保留）`,
                now,
              });
              errorText = "合片已完成（离线样片预览）；精修阶段失败，精修费用已释放。";
              return { ...r, phase: "released", releasedAt: now };
            }
            if (r.feeKind === "enhance") {
              const enhId = nextUid("art_enh");
              insertArtifact.run(
                enhId,
                params.tenantId,
                "video",
                "enhanced",
                job.durationSec ?? null,
                job.aspectRatio ?? "16:9",
                job.nodeId,
                `合片母带精修（离线样片 · ${job.mergeJobId}）`,
                "/samples/ab_enhanced_7b.jpg",
                now,
              );
              artifactIds.enhanced = enhId;
              previewUrls.enhanced = "/samples/ab_enhanced_7b.jpg";
            }
            this.finalizeReservation({
              tenantId: params.tenantId,
              batchId: batch.batchId,
              jobId: job.jobId,
              reservationId: r.reservationId,
              feeKind: r.feeKind,
              weightedMs: r.weightedMs,
              phase: "settled",
              reason: `结算 · ${job.nodeAlias} 合片任务完成 (${job.mergeJobId})`,
              now,
            });
            return { ...r, phase: "settled", settledAt: now };
          });

          this.db
            .prepare(`UPDATE merge_jobs SET status = 'succeeded' WHERE merge_job_id = ?`)
            .run(job.mergeJobId);
          updateJob.run(
            "succeeded",
            JSON.stringify(updatedRsvs),
            JSON.stringify(artifactIds),
            JSON.stringify(previewUrls),
            errorText,
            now,
            job.jobId,
          );
          return;
        }

        // Standalone enhance-only retry: NEVER regenerate original artifact!
        if (job.op === "enhance" && job.sourceArtifactId) {
          const origRow = this.db
            .query<{ url: string; duration_sec: number | null; aspect_ratio: string | null }, [string, string]>(
              `SELECT url, duration_sec, aspect_ratio FROM artifact_owners WHERE artifact_id = ? AND tenant_id = ?`,
            )
            .get(job.sourceArtifactId, params.tenantId);
          const origUrl = origRow?.url ?? "/samples/ab_orig_draft.jpg";
          const artifactIds: { orig?: string; enhanced?: string } = { orig: job.sourceArtifactId };
          const previewUrls: { orig?: string; enhanced?: string } = { orig: origUrl };
          let errorText: string | null = null;

          const updatedRsvs: FeeReservation[] = job.reservations.map((r) => {
            if (mode === "enhance_fail_keep_orig") {
              this.finalizeReservation({
                tenantId: params.tenantId,
                batchId: batch.batchId,
                jobId: job.jobId,
                reservationId: r.reservationId,
                feeKind: r.feeKind,
                weightedMs: r.weightedMs,
                phase: "released",
                reason: `释放 · ${job.nodeAlias} 单独精修再次失败（原片未变动）`,
                now,
              });
              errorText = "原片保持不变；本次单独精修失败，精修费用已全额释放退回。";
              return { ...r, phase: "released", releasedAt: now };
            }
            const enhId = nextUid("art_enh");
            const enhUrl = "/samples/ab_enhanced_7b.jpg";
            insertArtifact.run(
              enhId,
              params.tenantId,
              "video",
              "enhanced",
              origRow?.duration_sec ?? job.durationSec ?? null,
              origRow?.aspect_ratio ?? job.aspectRatio ?? "16:9",
              job.nodeId,
              `${job.nodeAlias} 独立精修`,
              enhUrl,
              now,
            );
            artifactIds.enhanced = enhId;
            previewUrls.enhanced = enhUrl;
            this.finalizeReservation({
              tenantId: params.tenantId,
              batchId: batch.batchId,
              jobId: job.jobId,
              reservationId: r.reservationId,
              feeKind: r.feeKind,
              weightedMs: r.weightedMs,
              phase: "settled",
              reason: `结算 · ${job.nodeAlias} 单独精修完成（保留原片）`,
              now,
            });
            return { ...r, phase: "settled", settledAt: now };
          });

          updateJob.run(
            "succeeded",
            JSON.stringify(updatedRsvs),
            JSON.stringify(artifactIds),
            JSON.stringify(previewUrls),
            errorText,
            now,
            job.jobId,
          );
          return;
        }

        const failWholeJob = mode === "partial_batch_fail" && batch.jobs.length > 1 && idx === batch.jobs.length - 1;
        const failEnhanceOnly =
          mode === "enhance_fail_keep_orig" && job.reservations.some((r) => r.feeKind === "enhance");

        if (failWholeJob) {
          const updatedRsvs: FeeReservation[] = job.reservations.map((r) => {
            this.finalizeReservation({
              tenantId: params.tenantId,
              batchId: batch.batchId,
              jobId: job.jobId,
              reservationId: r.reservationId,
              feeKind: r.feeKind,
              weightedMs: r.weightedMs,
              phase: "released",
              reason: `释放 · ${job.nodeAlias} 生成失败（离线演练）`,
              now,
            });
            return { ...r, phase: "released", releasedAt: now };
          });
          updateJob.run(
            "failed",
            JSON.stringify(updatedRsvs),
            "{}",
            null,
            "离线演练：该片段生成超时，配额已全额释放。",
            now,
            job.jobId,
          );
          return;
        }

        const mediaKind: "image" | "video" = job.op === "image" ? "image" : "video";
        const origId = nextUid("art_orig");
        const origUrl =
          job.op === "image"
            ? REAL_IMAGE_SAMPLES[idx % REAL_IMAGE_SAMPLES.length]!
            : "/samples/ab_orig_draft.jpg";
        insertArtifact.run(
          origId,
          params.tenantId,
          mediaKind,
          "orig",
          job.durationSec ?? null,
          job.aspectRatio ?? null,
          job.nodeId,
          `${job.nodeAlias} 原片`,
          origUrl,
          now,
        );

        const artifactIds: { orig?: string; enhanced?: string } = { orig: origId };
        const previewUrls: { orig?: string; enhanced?: string } = { orig: origUrl };
        let errorText: string | null = null;

        const updatedRsvs: FeeReservation[] = job.reservations.map((r) => {
          if (r.feeKind === "enhance") {
            if (failEnhanceOnly) {
              this.finalizeReservation({
                tenantId: params.tenantId,
                batchId: batch.batchId,
                jobId: job.jobId,
                reservationId: r.reservationId,
                feeKind: r.feeKind,
                weightedMs: r.weightedMs,
                phase: "released",
                reason: `释放 · ${job.nodeAlias} 精修失败（原片已保留）`,
                now,
              });
              errorText = "原片生成成功并已保留；精修阶段失败，精修费用已单独释放退回。";
              return { ...r, phase: "released", releasedAt: now };
            }
            const enhId = nextUid("art_enh");
            const enhUrl = "/samples/ab_enhanced_7b.jpg";
            insertArtifact.run(
              enhId,
              params.tenantId,
              mediaKind,
              "enhanced",
              job.durationSec ?? null,
              job.aspectRatio ?? null,
              job.nodeId,
              `${job.nodeAlias} 精修`,
              enhUrl,
              now,
            );
            artifactIds.enhanced = enhId;
            previewUrls.enhanced = enhUrl;
            this.finalizeReservation({
              tenantId: params.tenantId,
              batchId: batch.batchId,
              jobId: job.jobId,
              reservationId: r.reservationId,
              feeKind: r.feeKind,
              weightedMs: r.weightedMs,
              phase: "settled",
              reason: `结算 · ${job.nodeAlias} 精修完成`,
              now,
            });
            return { ...r, phase: "settled", settledAt: now };
          }

          this.finalizeReservation({
            tenantId: params.tenantId,
            batchId: batch.batchId,
            jobId: job.jobId,
            reservationId: r.reservationId,
            feeKind: r.feeKind,
            weightedMs: r.weightedMs,
            phase: "settled",
            reason: `结算 · ${job.nodeAlias} 原片已落盘`,
            now,
          });
          return { ...r, phase: "settled", settledAt: now };
        });

        updateJob.run(
          "succeeded",
          JSON.stringify(updatedRsvs),
          JSON.stringify(artifactIds),
          JSON.stringify(previewUrls),
          errorText,
          now,
          job.jobId,
        );
      });

      this.db.prepare(`UPDATE batches SET complete_at = NULL WHERE batch_id = ?`).run(batch.batchId);
      return this.hydrateBatch(params.tenantId, params.batchId);
    });

    return tx.immediate();
  }

  registerOwnedArtifact(params: {
    artifactId: string;
    tenantId: string;
    mediaKind: "image" | "video" | "audio";
    variant?: "orig" | "enhanced";
    durationSec?: number | null;
    aspectRatio?: AspectRatio | null;
    sourceNodeId?: string | null;
    label: string;
    url: string;
    now?: number;
  }): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO artifact_owners (
          artifact_id, tenant_id, media_kind, variant, duration_sec, aspect_ratio, source_node_id, label, url, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        params.artifactId,
        params.tenantId,
        params.mediaKind,
        params.variant ?? "orig",
        params.durationSec ?? null,
        params.aspectRatio ?? null,
        params.sourceNodeId ?? null,
        params.label,
        params.url,
        params.now ?? Date.now(),
      );
  }

  /**
   * Direct idempotent intranet merge job endpoint (also shares exact table & schema with batch-dispatched master jobs!).
   */
  createMergeJob(
    tenantId: string,
    input: MergeJobInput,
    now = Date.now(),
  ): { ok: true; job: MergeJobRecord; replayed: boolean } | { ok: false; status: 400 | 404 | 409; code: string; message: string } {
    if (input.clips.length === 0) {
      return {
        ok: false,
        status: 400,
        code: "EMPTY_TIMELINE",
        message: "时间线至少需要 1 个有效片段才可发起合片。",
      };
    }

    const durs: number[] = [];
    for (const c of input.clips) {
      if (!Number.isFinite(c.trimStartSec) || !Number.isFinite(c.trimEndSec) || c.trimStartSec < 0 || c.trimEndSec <= c.trimStartSec) {
        return {
          ok: false,
          status: 400,
          code: "INVALID_TIMELINE_CLIP",
          message: `片段 ${c.clipId} 裁点 [${c.trimStartSec}–${c.trimEndSec}s] 无效。`,
        };
      }
      durs.push(Number((c.trimEndSec - c.trimStartSec).toFixed(3)));
    }
    for (let i = 0; i < input.clips.length; i++) {
      const c = input.clips[i]!;
      const prevXf =
        i > 0 && input.clips[i - 1]!.transitionType === "xfade"
          ? Math.max(0, input.clips[i - 1]!.transitionDurationSec ?? 0)
          : 0;
      const nextXf =
        i < input.clips.length - 1 && c.transitionType === "xfade"
          ? Math.max(0, c.transitionDurationSec ?? 0)
          : 0;
      if (i < input.clips.length - 1 && c.transitionType === "xfade") {
        if (nextXf <= 0 || nextXf >= durs[i]! || nextXf >= durs[i + 1]!) {
          return {
            ok: false,
            status: 400,
            code: "INVALID_TRANSITION_OVERLAP",
            message: `片段 ${c.clipId} 与下段之间的 ${nextXf}s 叠化超出相邻片段时长。`,
          };
        }
      }
      if (prevXf + nextXf >= durs[i]!) {
        return {
          ok: false,
          status: 400,
          code: "INVALID_TRANSITION_OVERLAP",
          message: `片段 ${c.clipId} 前后叠化总时长耗尽有效画面。`,
        };
      }
    }

    const normalizedClips: MergeClipInput[] = input.clips.map((c) => ({
      clipId: c.clipId,
      sourceNodeId: c.sourceNodeId,
      artifactId: c.artifactId,
      artifactVariant: c.artifactVariant,
      trimStartSec: c.trimStartSec,
      trimEndSec: c.trimEndSec,
      transitionType: c.transitionType ?? "cut",
      transitionDurationSec: c.transitionType === "xfade" ? (c.transitionDurationSec ?? 0.5) : 0,
    }));
    const normalizedAudio: MergeAudioTrackInput | null = input.audioTrack
      ? {
          artifactId: input.audioTrack.artifactId,
          trackId: input.audioTrack.trackId,
          label: input.audioTrack.label ?? "配乐轨道",
          startSec: input.audioTrack.startSec,
          endSec: input.audioTrack.endSec,
          volume: input.audioTrack.volume,
        }
      : null;
    const targetFps: 24 | 25 = input.targetFps ?? 24;
    const requestDigest = stableDigest({
      projectId: input.projectId,
      targetFps,
      clips: normalizedClips,
      audioTrack: normalizedAudio,
    });

    type MergeTxResult =
      | { ok: true; job: MergeJobRecord; replayed: boolean }
      | { ok: false; status: 400 | 404 | 409; code: string; message: string };

    const tx = this.db.transaction((): MergeTxResult => {
      const existingIdem = this.db
        .query<{ request_digest: string; target_id: string }, [string, string]>(
          `SELECT request_digest, target_id FROM idempotency_records
           WHERE tenant_id = ? AND op = 'merge' AND idempotency_key = ?`,
        )
        .get(tenantId, input.idempotencyKey);
      if (existingIdem) {
        if (existingIdem.request_digest !== requestDigest) {
          return {
            ok: false,
            status: 409,
            code: "IDEMPOTENCY_CONFLICT",
            message: "同一合片幂等键被用于不同剪辑参数，已拒绝。",
          };
        }
        return { ok: true, job: this.hydrateMergeJob(tenantId, existingIdem.target_id)!, replayed: true };
      }

      const existingIntent = this.db
        .query<{ request_digest: string; target_id: string }, [string, string]>(
          `SELECT request_digest, target_id FROM execution_intent_records
           WHERE tenant_id = ? AND op = 'merge' AND execution_intent_id = ?`,
        )
        .get(tenantId, input.executionIntentId);
      if (existingIntent) {
        if (existingIntent.request_digest !== requestDigest) {
          return {
            ok: false,
            status: 409,
            code: "IDEMPOTENCY_CONFLICT",
            message: "同一合片执行意图被用于不同剪辑参数，已拒绝。",
          };
        }
        this.db
          .prepare(
            `INSERT OR IGNORE INTO idempotency_records (tenant_id, op, idempotency_key, request_digest, target_id, created_at)
             VALUES (?, 'merge', ?, ?, ?, ?)`,
          )
          .run(tenantId, input.idempotencyKey, requestDigest, existingIntent.target_id, now);
        return { ok: true, job: this.hydrateMergeJob(tenantId, existingIntent.target_id)!, replayed: true };
      }

      // Per-artifact strict ownership & real duration boundary check
      const checkStmt = this.db.query<{ tenant_id: string; duration_sec: number | null }, [string]>(
        `SELECT tenant_id, duration_sec FROM artifact_owners WHERE artifact_id = ?`,
      );
      for (const clip of normalizedClips) {
        const owner = checkStmt.get(clip.artifactId);
        if (!owner || owner.tenant_id !== tenantId) {
          return {
            ok: false,
            status: 404,
            code: "MEDIA_UNAVAILABLE",
            message: "所选素材不可用或无权访问。",
          };
        }
        if (typeof owner.duration_sec === "number" && owner.duration_sec > 0 && clip.trimEndSec > owner.duration_sec) {
          return {
            ok: false,
            status: 400,
            code: "INVALID_TIMELINE_CLIP",
            message: `片段 ${clip.clipId} 出点 ${clip.trimEndSec}s 超出所选产物实际时长 (${owner.duration_sec}s)。`,
          };
        }
      }
      if (normalizedAudio?.artifactId) {
        const owner = checkStmt.get(normalizedAudio.artifactId);
        if (!owner || owner.tenant_id !== tenantId) {
          return {
            ok: false,
            status: 404,
            code: "MEDIA_UNAVAILABLE",
            message: "所选素材不可用或无权访问。",
          };
        }
      }

      const mergeJobId = nextUid("merge");
      const outputArtifactId = nextUid("art_master");
      const outputPreviewUrl = "/samples/ab_enhanced_7b.jpg";

      this.db
        .prepare(
          `INSERT INTO merge_jobs (
            merge_job_id, tenant_id, project_id, batch_id, job_id,
            idempotency_key, execution_intent_id, request_digest, target_fps, status,
            clips_json, audio_track_json, output_artifact_id, output_preview_url,
            is_offline_sample, legacy, created_at
          ) VALUES (?, ?, ?, NULL, NULL, ?, ?, ?, ?, 'succeeded', ?, ?, ?, ?, 1, 0, ?)`,
        )
        .run(
          mergeJobId,
          tenantId,
          input.projectId,
          input.idempotencyKey,
          input.executionIntentId,
          requestDigest,
          targetFps,
          JSON.stringify(normalizedClips),
          normalizedAudio ? JSON.stringify(normalizedAudio) : null,
          outputArtifactId,
          outputPreviewUrl,
          now,
        );
      this.db
        .prepare(
          `INSERT INTO artifact_owners (
            artifact_id, tenant_id, media_kind, variant, duration_sec, aspect_ratio, source_node_id, label, url, created_at
          ) VALUES (?, ?, 'video', 'orig', NULL, '16:9', NULL, ?, ?, ?)`,
        )
        .run(outputArtifactId, tenantId, `合片成片（离线样片 · ${mergeJobId}）`, outputPreviewUrl, now);

      this.db
        .prepare(
          `INSERT INTO idempotency_records (tenant_id, op, idempotency_key, request_digest, target_id, created_at)
           VALUES (?, 'merge', ?, ?, ?, ?)`,
        )
        .run(tenantId, input.idempotencyKey, requestDigest, mergeJobId, now);
      this.db
        .prepare(
          `INSERT INTO execution_intent_records (tenant_id, op, execution_intent_id, request_digest, target_id, created_at)
           VALUES (?, 'merge', ?, ?, ?, ?)`,
        )
        .run(tenantId, input.executionIntentId, requestDigest, mergeJobId, now);

      return { ok: true, job: this.hydrateMergeJob(tenantId, mergeJobId)!, replayed: false };
    });

    return tx.immediate();
  }

  /** Tenant-scoped artifact ownership lookup for live media serving (prevents cross-tenant leak). */
  getArtifactOwner(
    tenantId: string,
    artifactId: string,
  ): { artifactId: string; mediaKind: string; variant: string; url: string; label: string } | null {
    const row = this.db
      .query<
        { artifact_id: string; media_kind: string; variant: string; url: string; label: string },
        [string, string]
      >(
        `SELECT artifact_id, media_kind, variant, url, label
         FROM artifact_owners WHERE artifact_id = ? AND tenant_id = ?`,
      )
      .get(artifactId, tenantId);
    if (!row) return null;
    return {
      artifactId: row.artifact_id,
      mediaKind: row.media_kind,
      variant: row.variant,
      url: row.url,
      label: row.label,
    };
  }

  /**
   * Atomically records a completed live upstream H3 v1.7.0 job, registers tenant-owned artifact,
   * and settles all reserved fees using the identical exclusive terminal ledger invariant.
   */
  settleLiveJob(params: {
    tenantId: string;
    batchId: string;
    jobId: string;
    upstreamId: string;
    artifactId: string;
    mediaKind: "image" | "video";
    previewUrl: string;
    durationSec?: number | null;
    aspectRatio?: string | null;
    label?: string;
    now?: number;
  }): AcceptedBatch | null {
    const now = params.now ?? Date.now();
    const tx = this.db.transaction((): AcceptedBatch | null => {
      const batch = this.hydrateBatch(params.tenantId, params.batchId);
      if (!batch) return null;
      const job = batch.jobs.find((j) => j.jobId === params.jobId);
      if (!job || job.status === "succeeded" || job.status === "failed") return batch;

      this.db
        .prepare(
          `INSERT OR REPLACE INTO artifact_owners (
            artifact_id, tenant_id, media_kind, variant, duration_sec, aspect_ratio, source_node_id, label, url, created_at
          ) VALUES (?, ?, ?, 'orig', ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          params.artifactId,
          params.tenantId,
          params.mediaKind,
          params.durationSec ?? job.durationSec ?? null,
          params.aspectRatio ?? job.aspectRatio ?? "16:9",
          job.nodeId,
          params.label ?? `${job.nodeAlias} 实机成片 (${params.upstreamId})`,
          params.previewUrl,
          now,
        );

      const updatedRsvs: FeeReservation[] = job.reservations.map((r) => {
        this.finalizeReservation({
          tenantId: params.tenantId,
          batchId: params.batchId,
          jobId: job.jobId,
          reservationId: r.reservationId,
          feeKind: r.feeKind,
          weightedMs: r.weightedMs,
          phase: "settled",
          reason: `实机结算 · ${job.nodeAlias} (${job.resolvedRoute} · ${params.upstreamId})`,
          now,
        });
        return { ...r, phase: "settled", settledAt: now };
      });

      this.db
        .prepare(
          `UPDATE jobs SET status = 'succeeded', upstream_id = ?, reservations_json = ?,
           artifact_ids_json = ?, preview_urls_json = ?, error_text = NULL, updated_at = ?
           WHERE job_id = ?`,
        )
        .run(
          params.upstreamId,
          JSON.stringify(updatedRsvs),
          JSON.stringify({ orig: params.artifactId }),
          JSON.stringify({ orig: params.previewUrl }),
          now,
          job.jobId,
        );
      return this.hydrateBatch(params.tenantId, params.batchId);
    });
    return tx.immediate();
  }

  /** Atomically marks a live upstream job failed and releases 100% of its reserved fees. */
  failLiveJob(params: {
    tenantId: string;
    batchId: string;
    jobId: string;
    errorMessage: string;
    now?: number;
  }): AcceptedBatch | null {
    const now = params.now ?? Date.now();
    const tx = this.db.transaction((): AcceptedBatch | null => {
      const batch = this.hydrateBatch(params.tenantId, params.batchId);
      if (!batch) return null;
      const job = batch.jobs.find((j) => j.jobId === params.jobId);
      if (!job || job.status === "succeeded" || job.status === "failed") return batch;

      const updatedRsvs: FeeReservation[] = job.reservations.map((r) => {
        this.finalizeReservation({
          tenantId: params.tenantId,
          batchId: params.batchId,
          jobId: job.jobId,
          reservationId: r.reservationId,
          feeKind: r.feeKind,
          weightedMs: r.weightedMs,
          phase: "released",
          reason: `实机失败释放 · ${job.nodeAlias} (${params.errorMessage.slice(0, 120)})`,
          now,
        });
        return { ...r, phase: "released", releasedAt: now };
      });

      this.db
        .prepare(
          `UPDATE jobs SET status = 'failed', reservations_json = ?, error_text = ?, updated_at = ?
           WHERE job_id = ?`,
        )
        .run(JSON.stringify(updatedRsvs), params.errorMessage.slice(0, 400), now, job.jobId);
      return this.hydrateBatch(params.tenantId, params.batchId);
    });
    return tx.immediate();
  }
}
