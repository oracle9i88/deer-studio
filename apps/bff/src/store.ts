import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
  computeBatchRequestDigest,
  DEFAULT_CAPABILITIES,
  planBatch,
  planErrorToSubmitError,
  stableDigest,
  type AcceptedBatch,
  type AspectRatio,
  type CanvasGraph,
  type ChaosMode,
  type EnhanceMode,
  type GatewayCapabilities,
  type MasterNodeConfig,
  type PlannedJob,
  type ResolvedArtifactMetadata,
  type StandaloneEnhanceSpec,
  type SubmitBatchError,
} from "@deer-studio/core";

/** v3: single-user, no tenants, quotes, approvals or quota ledger. */
export const CURRENT_SCHEMA_VERSION = 3 as const;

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

export interface ArtifactRecord {
  artifactId: string;
  mediaKind: "image" | "video" | "audio";
  variant: "orig" | "enhanced";
  durationSec: number | null;
  aspectRatio: AspectRatio | null;
  sourceNodeId: string | null;
  projectId: string | null;
  label: string;
  url: string;
  /** Path of the downloaded file, relative to the BFF artifact directory (live artifacts only). */
  filePath: string | null;
  createdAt: number;
}

/** What a live job sends upstream; stored so a restarted BFF can resume or resubmit it. */
export type LiveJobSpec =
  | {
      kind: "video";
      model: string;
      prompt: string;
      seconds: number;
      ratio: AspectRatio;
      resolution: "540p" | "768p" | "1080p";
      enhance: EnhanceMode;
      targetFps: 24 | 25;
      autoAntiBlur: boolean;
      lockFirstFrame: boolean;
      cleanAudioTail: boolean;
      grainStabilize: boolean;
      seed?: number;
      firstFrameArtifactId?: string;
      lastFrameArtifactId?: string;
      referenceArtifactIds?: string[];
    }
  | {
      kind: "image";
      prompt: string;
      ratio: AspectRatio;
      seed?: number;
      referenceArtifactId?: string;
    };

export interface UnfinishedLiveJob {
  batchId: string;
  jobId: string;
  nodeId: string;
  nodeAlias: string;
  projectId: string;
  remoteJobId: string | null;
  durationSec: number | null;
  aspectRatio: AspectRatio | null;
  spec: LiveJobSpec;
}

export type LiveSpecBuilder = (
  item: PlannedJob,
) => { ok: true; spec: LiveJobSpec } | { ok: false; error: SubmitBatchError };

export interface SqliteStoreOptions {
  /**
   * When > 0 (e.g., 850ms for live local Web<->BFF preview), offline batches automatically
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

const SCHEMA_V3 = `
  CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS batches (
    batch_id TEXT PRIMARY KEY,
    execution_intent_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    request_digest TEXT NOT NULL,
    executor TEXT NOT NULL DEFAULT 'offline' CHECK (executor IN ('offline', 'live')),
    chaos_mode TEXT NOT NULL DEFAULT 'normal',
    complete_at INTEGER,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS jobs (
    job_id TEXT PRIMARY KEY,
    batch_id TEXT NOT NULL REFERENCES batches(batch_id),
    node_id TEXT NOT NULL,
    node_alias TEXT NOT NULL,
    op TEXT NOT NULL,
    resolved_route TEXT NOT NULL,
    resolved_model TEXT NOT NULL,
    route_change_reason TEXT,
    input_digest TEXT,
    source_artifact_id TEXT,
    duration_sec REAL,
    aspect_ratio TEXT,
    enhance_mode TEXT NOT NULL DEFAULT 'none',
    merge_job_id TEXT,
    upstream_id TEXT NOT NULL,
    remote_job_id TEXT,
    live_spec_json TEXT,
    status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
    artifact_ids_json TEXT NOT NULL DEFAULT '{}',
    preview_urls_json TEXT,
    error_text TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS jobs_by_batch ON jobs(batch_id);
  CREATE INDEX IF NOT EXISTS jobs_by_node_status ON jobs(node_id, status);

  CREATE TABLE IF NOT EXISTS idempotency_records (
    op TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    request_digest TEXT NOT NULL,
    target_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (op, idempotency_key)
  );

  CREATE TABLE IF NOT EXISTS execution_intent_records (
    op TEXT NOT NULL,
    execution_intent_id TEXT NOT NULL,
    request_digest TEXT NOT NULL,
    target_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (op, execution_intent_id)
  );

  CREATE TABLE IF NOT EXISTS artifacts (
    artifact_id TEXT PRIMARY KEY,
    media_kind TEXT NOT NULL CHECK (media_kind IN ('image', 'video', 'audio')),
    variant TEXT NOT NULL DEFAULT 'orig' CHECK (variant IN ('orig', 'enhanced')),
    duration_sec REAL,
    aspect_ratio TEXT,
    source_node_id TEXT,
    project_id TEXT,
    label TEXT NOT NULL,
    url TEXT NOT NULL,
    file_path TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS artifacts_by_source ON artifacts(source_node_id, variant, created_at);

  CREATE TABLE IF NOT EXISTS merge_jobs (
    merge_job_id TEXT PRIMARY KEY,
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
`;

/** Tables that only ever held pricing, quota or tenant data; dropped when upgrading to v3. */
const LEGACY_MONEY_TABLES = ["quota_ledger", "approvals", "quotes", "tenants"] as const;

/**
 * Single-user SQLite WAL store for the Deer Studio BFF.
 * - Idempotent batch & merge acceptance, recoverable through `/api/jobs/resolve` after a lost receipt.
 * - Refuses a second job for a node while one is still queued or running.
 * - Immutable artifacts: originals are never overwritten; a failed enhancement keeps the original.
 * - Live jobs persist their upstream request so a restarted BFF resumes them.
 */
export class SqliteStudioStore {
  public readonly db: Database;
  private capabilities: GatewayCapabilities = structuredClone(DEFAULT_CAPABILITIES);
  private readonly autoCompleteMs: number;
  private instanceId!: string;

  constructor(dbPath: string = ":memory:", options: SqliteStoreOptions = {}) {
    if (dbPath !== ":memory:") {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.autoCompleteMs = Math.max(0, options.autoCompleteMs ?? 0);
    this.db = new Database(dbPath, { create: true });
    this.initAndMigrateSchema();
    this.instanceId = this.ensureMeta("instance_id", () => nextUid("bff_store"));
  }

  // ---------------------------------------------------------------- schema & migration

  private tableExists(table: string): boolean {
    return Boolean(
      this.db
        .query<{ name: string }, [string]>(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`)
        .get(table),
    );
  }

  private hasColumn(table: string, column: string): boolean {
    if (!this.tableExists(table)) return false;
    const cols = this.db.query<{ name: string }, []>(`PRAGMA table_info(${table})`).all();
    return cols.some((c) => c.name === column);
  }

  /** Column expression for a legacy table, or a fallback SQL expression when the column is absent. */
  private col(table: string, column: string, fallback: string): string {
    return this.hasColumn(table, column) ? column : fallback;
  }

  private initAndMigrateSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
    `);

    const currentVer =
      this.db.query<{ user_version: number }, []>(`PRAGMA user_version`).get()?.user_version ?? 0;
    if (currentVer > CURRENT_SCHEMA_VERSION) {
      throw new Error(
        `UNSUPPORTED_SCHEMA_VERSION: database version ${currentVer} is newer than supported version ${CURRENT_SCHEMA_VERSION}.`,
      );
    }
    if (currentVer === CURRENT_SCHEMA_VERSION) {
      this.db.exec(SCHEMA_V3);
      return;
    }

    const migrateTx = this.db.transaction(() => {
      const isLegacy = this.tableExists("batches") || this.tableExists("artifact_owners") || this.tableExists("tenants");
      if (isLegacy) {
        this.migrateLegacyToV3();
      } else {
        this.db.exec(SCHEMA_V3);
      }

      // Verify referential integrity BEFORE commit: throwing here rolls back every table rebuild
      // AND the user_version bump, so a bad migration is retried (and rejected) on every start
      // instead of being committed once and then skipped forever.
      const fkViolations = this.db.query<Record<string, unknown>, []>(`PRAGMA foreign_key_check`).all();
      if (fkViolations.length > 0) {
        throw new Error(`SQLite foreign_key_check failed during migration: ${JSON.stringify(fkViolations[0])}`);
      }
      this.db.exec(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION};`);
    });

    this.db.exec(`PRAGMA foreign_keys = OFF;`);
    try {
      migrateTx.immediate();
    } finally {
      this.db.exec(`PRAGMA foreign_keys = ON;`);
    }
  }

  /**
   * Upgrades a v0 (e9dce48), v1 (48c27c2) or v2 ledger database. Every tenant's batches, jobs,
   * artifacts, merge jobs and dedupe records move into the single workspace; tenants, quotes,
   * approvals and the quota ledger are dropped.
   */
  private migrateLegacyToV3(): void {
    const legacyTables = [
      "batches",
      "jobs",
      "idempotency_records",
      "execution_intent_records",
      "artifact_owners",
      "merge_jobs",
      "ledger_meta",
    ].filter((t) => this.tableExists(t));
    for (const t of legacyTables) {
      this.db.exec(`ALTER TABLE ${t} RENAME TO legacy_${t};`);
    }
    // Indexes created on the legacy tables keep their names; drop them so v3 can recreate its own.
    for (const idx of this.db
      .query<{ name: string }, []>(
        `SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name LIKE 'legacy_%' AND sql IS NOT NULL`,
      )
      .all()) {
      this.db.exec(`DROP INDEX IF EXISTS ${idx.name};`);
    }
    this.db.exec(SCHEMA_V3);

    if (this.tableExists("legacy_ledger_meta")) {
      this.db.exec(`INSERT OR IGNORE INTO meta (key, value) SELECT key, value FROM legacy_ledger_meta;`);
    }

    if (this.tableExists("legacy_batches")) {
      const t = "legacy_batches";
      this.db.exec(`
        INSERT OR IGNORE INTO batches (
          batch_id, execution_intent_id, project_id, idempotency_key, request_digest,
          executor, chaos_mode, complete_at, created_at
        )
        SELECT batch_id, execution_intent_id, project_id, idempotency_key, request_digest,
               'offline', ${this.col(t, "chaos_mode", "'normal'")}, ${this.col(t, "complete_at", "NULL")}, created_at
        FROM ${t} ORDER BY created_at ASC, rowid ASC;
      `);
    }

    if (this.tableExists("legacy_jobs")) {
      const t = "legacy_jobs";
      const reservations = this.col(t, "reservations_json", "'[]'");
      this.db.exec(`
        INSERT OR IGNORE INTO jobs (
          job_id, batch_id, node_id, node_alias, op, resolved_route, resolved_model,
          input_digest, source_artifact_id, duration_sec, aspect_ratio, enhance_mode, merge_job_id,
          upstream_id, status, artifact_ids_json, preview_urls_json, error_text, created_at, updated_at
        )
        SELECT job_id, batch_id, node_id, node_alias, op, resolved_route, resolved_model,
               ${this.col(t, "input_digest", "NULL")},
               ${this.col(t, "source_artifact_id", "NULL")},
               ${this.col(t, "duration_sec", "NULL")},
               ${this.col(t, "aspect_ratio", "NULL")},
               CASE WHEN ${reservations} LIKE '%"enhance"%' OR op = 'enhance' THEN '4k' ELSE 'none' END,
               ${this.col(t, "merge_job_id", "NULL")},
               upstream_id,
               CASE WHEN status IN ('queued', 'running', 'succeeded', 'failed') THEN status ELSE 'failed' END,
               ${this.col(t, "artifact_ids_json", "'{}'")},
               ${this.col(t, "preview_urls_json", "NULL")},
               ${this.col(t, "error_text", "NULL")},
               created_at, updated_at
        FROM ${t}
        WHERE batch_id IN (SELECT batch_id FROM batches)
        ORDER BY created_at ASC, rowid ASC;
      `);
    }

    if (this.tableExists("legacy_idempotency_records")) {
      const t = "legacy_idempotency_records";
      this.db.exec(`
        INSERT OR IGNORE INTO idempotency_records (op, idempotency_key, request_digest, target_id, created_at)
        SELECT op, idempotency_key, request_digest, ${this.col(t, "target_id", "batch_id")}, created_at
        FROM ${t} ORDER BY created_at ASC, rowid ASC;
      `);
    }

    if (this.tableExists("legacy_execution_intent_records")) {
      const t = "legacy_execution_intent_records";
      this.db.exec(`
        INSERT OR IGNORE INTO execution_intent_records (op, execution_intent_id, request_digest, target_id, created_at)
        SELECT ${this.col(t, "op", "'batch'")}, execution_intent_id, request_digest,
               ${this.col(t, "target_id", "batch_id")}, created_at
        FROM ${t} ORDER BY created_at ASC, rowid ASC;
      `);
    }

    if (this.tableExists("legacy_artifact_owners")) {
      const t = "legacy_artifact_owners";
      const tenant = this.col(t, "tenant_id", "NULL");
      // Live artifacts downloaded by the 2026-12-28 build were stored as <dir>/<tenant>/<id>.<ext>.
      this.db.exec(`
        INSERT OR IGNORE INTO artifacts (
          artifact_id, media_kind, variant, duration_sec, aspect_ratio, source_node_id, project_id,
          label, url, file_path, created_at
        )
        SELECT artifact_id,
               CASE WHEN media_kind IN ('image', 'video', 'audio') THEN media_kind ELSE 'video' END,
               CASE
                 WHEN ${this.col(t, "variant", "NULL")} = 'enhanced' OR artifact_id LIKE 'art_enh_%' THEN 'enhanced'
                 ELSE 'orig'
               END,
               ${this.col(t, "duration_sec", "NULL")},
               ${this.col(t, "aspect_ratio", "NULL")},
               ${this.col(t, "source_node_id", "NULL")},
               NULL,
               label, url,
               CASE
                 WHEN url LIKE '/api/artifacts/%' AND ${tenant} IS NOT NULL
                   THEN ${tenant} || '/' || artifact_id || CASE WHEN media_kind = 'image' THEN '.png' ELSE '.mp4' END
                 ELSE NULL
               END,
               created_at
        FROM ${t} ORDER BY created_at ASC, rowid ASC;
      `);
    }

    if (this.tableExists("legacy_merge_jobs")) {
      const t = "legacy_merge_jobs";
      if (this.hasColumn(t, "clips_json")) {
        this.db.exec(`
          INSERT OR IGNORE INTO merge_jobs (
            merge_job_id, project_id, batch_id, job_id, idempotency_key, execution_intent_id, request_digest,
            target_fps, status, clips_json, audio_track_json, output_artifact_id, output_preview_url,
            is_offline_sample, legacy, legacy_clip_artifact_ids_json, created_at
          )
          SELECT merge_job_id, project_id, ${this.col(t, "batch_id", "NULL")}, ${this.col(t, "job_id", "NULL")},
                 idempotency_key, execution_intent_id, request_digest, ${this.col(t, "target_fps", "24")},
                 status, clips_json, ${this.col(t, "audio_track_json", "NULL")}, output_artifact_id,
                 ${this.col(t, "output_preview_url", "'/samples/ab_enhanced_7b.jpg'")},
                 ${this.col(t, "is_offline_sample", "1")}, ${this.col(t, "legacy", "0")},
                 ${this.col(t, "legacy_clip_artifact_ids_json", "NULL")}, created_at
          FROM ${t} ORDER BY created_at ASC, rowid ASC;
        `);
      } else {
        // e9dce48 rows only recorded artifact ids: keep them as legacy rows WITHOUT fabricating trims.
        this.db.exec(`
          INSERT OR IGNORE INTO merge_jobs (
            merge_job_id, project_id, batch_id, job_id, idempotency_key, execution_intent_id, request_digest,
            target_fps, status, clips_json, audio_track_json, output_artifact_id, output_preview_url,
            is_offline_sample, legacy, legacy_clip_artifact_ids_json, created_at
          )
          SELECT merge_job_id, project_id, NULL, NULL,
                 'legacy_' || merge_job_id, 'legacy_' || merge_job_id, 'legacy_' || merge_job_id,
                 24, status, '[]',
                 CASE
                   WHEN ${this.col(t, "audio_artifact_id", "NULL")} IS NOT NULL
                     THEN json_object('artifactId', ${this.col(t, "audio_artifact_id", "NULL")}, 'startSec', 0, 'volume', 1)
                   ELSE NULL
                 END,
                 output_artifact_id, '/samples/ab_enhanced_7b.jpg', 1, 1,
                 ${this.col(t, "clip_artifact_ids_json", "NULL")}, created_at
          FROM ${t} ORDER BY created_at ASC, rowid ASC;
        `);
      }
    }

    for (const t of legacyTables) {
      this.db.exec(`DROP TABLE IF EXISTS legacy_${t};`);
    }
    for (const t of LEGACY_MONEY_TABLES) {
      this.db.exec(`DROP TABLE IF EXISTS ${t};`);
    }
  }

  private ensureMeta(key: string, create: () => string): string {
    const existing = this.db.query<{ value: string }, [string]>(`SELECT value FROM meta WHERE key = ?`).get(key);
    if (existing?.value) return existing.value;
    this.db.prepare(`INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)`).run(key, create());
    return this.db.query<{ value: string }, [string]>(`SELECT value FROM meta WHERE key = ?`).get(key)!.value;
  }

  getInstanceId(): string {
    return this.instanceId;
  }

  /** Random per-database secret used to sign artifact content URLs. */
  getArtifactUrlSecret(): string {
    return this.ensureMeta("artifact_url_secret", () => {
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      return Buffer.from(bytes).toString("hex");
    });
  }

  getSchemaVersion(): number {
    return this.db.query<{ user_version: number }, []>(`PRAGMA user_version`).get()?.user_version ?? 0;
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

  // ---------------------------------------------------------------- artifacts

  private hydrateArtifact(row: {
    artifact_id: string;
    media_kind: ArtifactRecord["mediaKind"];
    variant: string;
    duration_sec: number | null;
    aspect_ratio: AspectRatio | null;
    source_node_id: string | null;
    project_id: string | null;
    label: string;
    url: string;
    file_path: string | null;
    created_at: number;
  }): ArtifactRecord {
    return {
      artifactId: row.artifact_id,
      mediaKind: row.media_kind,
      variant: row.variant === "enhanced" ? "enhanced" : "orig",
      durationSec: row.duration_sec,
      aspectRatio: row.aspect_ratio,
      sourceNodeId: row.source_node_id,
      projectId: row.project_id,
      label: row.label,
      url: row.url,
      filePath: row.file_path,
      createdAt: row.created_at,
    };
  }

  getArtifact(artifactId: string): ArtifactRecord | null {
    const row = this.db
      .query<Parameters<SqliteStudioStore["hydrateArtifact"]>[0], [string]>(
        `SELECT artifact_id, media_kind, variant, duration_sec, aspect_ratio, source_node_id, project_id,
                label, url, file_path, created_at
         FROM artifacts WHERE artifact_id = ?`,
      )
      .get(artifactId);
    return row ? this.hydrateArtifact(row) : null;
  }

  registerArtifact(params: {
    artifactId: string;
    mediaKind: "image" | "video" | "audio";
    variant?: "orig" | "enhanced";
    durationSec?: number | null;
    aspectRatio?: AspectRatio | null;
    sourceNodeId?: string | null;
    projectId?: string | null;
    label: string;
    url: string;
    filePath?: string | null;
    now?: number;
  }): void {
    // Plain INSERT: an artifact id can never be re-pointed at different media.
    this.db
      .prepare(
        `INSERT INTO artifacts (
          artifact_id, media_kind, variant, duration_sec, aspect_ratio, source_node_id, project_id,
          label, url, file_path, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        params.artifactId,
        params.mediaKind,
        params.variant ?? "orig",
        params.durationSec ?? null,
        params.aspectRatio ?? null,
        params.sourceNodeId ?? null,
        params.projectId ?? null,
        params.label,
        params.url,
        params.filePath ?? null,
        params.now ?? Date.now(),
      );
  }

  /** Metadata for exactly the artifacts a request references (enhance sources, timeline clips). */
  private getArtifactMetadataFor(ids: Iterable<string>): Record<string, ResolvedArtifactMetadata> {
    const out: Record<string, ResolvedArtifactMetadata> = {};
    for (const id of new Set(ids)) {
      const a = this.getArtifact(id);
      if (!a) continue;
      out[id] = {
        artifactId: id,
        mediaKind: a.mediaKind,
        variant: a.variant,
        durationSec: a.durationSec ?? undefined,
        aspectRatio: a.aspectRatio ?? undefined,
      };
    }
    return out;
  }

  private referencedArtifactIds(
    graph: CanvasGraph,
    enhanceSpecs?: Record<string, StandaloneEnhanceSpec>,
  ): string[] {
    const ids: string[] = [];
    for (const spec of Object.values(enhanceSpecs ?? {})) ids.push(spec.sourceArtifactId);
    for (const clip of graph.timeline.clips) if (clip.artifactId) ids.push(clip.artifactId);
    if (graph.timeline.audioTrack?.assetId) ids.push(graph.timeline.audioTrack.assetId);
    return ids;
  }

  // ---------------------------------------------------------------- hydration

  private hydrateBatch(batchId: string): AcceptedBatch | null {
    const batchRow = this.db
      .query<
        {
          batch_id: string;
          execution_intent_id: string;
          project_id: string;
          idempotency_key: string;
          request_digest: string;
          created_at: number;
        },
        [string]
      >(
        `SELECT batch_id, execution_intent_id, project_id, idempotency_key, request_digest, created_at
         FROM batches WHERE batch_id = ?`,
      )
      .get(batchId);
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
          route_change_reason: string | null;
          input_digest: string | null;
          source_artifact_id: string | null;
          duration_sec: number | null;
          aspect_ratio: AspectRatio | null;
          enhance_mode: EnhanceMode;
          merge_job_id: string | null;
          upstream_id: string;
          status: AcceptedBatch["jobs"][number]["status"];
          artifact_ids_json: string;
          preview_urls_json: string | null;
          error_text: string | null;
        },
        [string]
      >(
        `SELECT job_id, node_id, node_alias, op, resolved_route, resolved_model, route_change_reason,
                input_digest, source_artifact_id, duration_sec, aspect_ratio, enhance_mode, merge_job_id,
                upstream_id, status, artifact_ids_json, preview_urls_json, error_text
         FROM jobs WHERE batch_id = ? ORDER BY rowid ASC`,
      )
      .all(batchId);

    return {
      batchId: batchRow.batch_id,
      executionIntentId: batchRow.execution_intent_id,
      projectId: batchRow.project_id,
      idempotencyKey: batchRow.idempotency_key,
      requestDigest: batchRow.request_digest,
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
        routeChangeReason: j.route_change_reason ?? undefined,
        inputDigest: j.input_digest ?? undefined,
        sourceArtifactId: j.source_artifact_id ?? undefined,
        durationSec: j.duration_sec ?? undefined,
        aspectRatio: j.aspect_ratio ?? undefined,
        enhanceMode: j.enhance_mode ?? "none",
        mergeJobId: j.merge_job_id ?? undefined,
        artifactIds: JSON.parse(j.artifact_ids_json),
        previewUrls: j.preview_urls_json ? JSON.parse(j.preview_urls_json) : undefined,
        error: j.error_text ?? undefined,
      })),
    };
  }

  private hydrateMergeJob(mergeJobId: string): MergeJobRecord | null {
    const row = this.db
      .query<
        {
          merge_job_id: string;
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
        [string]
      >(
        `SELECT merge_job_id, project_id, batch_id, job_id,
                idempotency_key, execution_intent_id, request_digest, target_fps, status,
                clips_json, audio_track_json, output_artifact_id, output_preview_url,
                is_offline_sample, legacy, legacy_clip_artifact_ids_json, created_at
         FROM merge_jobs WHERE merge_job_id = ?`,
      )
      .get(mergeJobId);
    if (!row) return null;
    return {
      mergeJobId: row.merge_job_id,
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

  // ---------------------------------------------------------------- reads

  /** Advances offline batches whose persisted `complete_at` deadline has elapsed. */
  advanceDueOfflineBatches(now = Date.now()): void {
    if (this.autoCompleteMs <= 0) return;
    const due = this.db
      .query<{ batch_id: string }, [number]>(
        `SELECT DISTINCT b.batch_id
         FROM batches b
         JOIN jobs j ON j.batch_id = b.batch_id
         WHERE b.executor = 'offline'
           AND b.complete_at IS NOT NULL
           AND b.complete_at <= ?
           AND j.status IN ('queued', 'running')`,
      )
      .all(now);
    for (const row of due) {
      this.advanceBatch({ batchId: row.batch_id, now });
    }
  }

  getBatch(batchId: string): AcceptedBatch | null {
    this.advanceDueOfflineBatches();
    return this.hydrateBatch(batchId);
  }

  getMergeJob(mergeJobId: string): MergeJobRecord | null {
    this.advanceDueOfflineBatches();
    return this.hydrateMergeJob(mergeJobId);
  }

  listMergeJobs(): MergeJobRecord[] {
    this.advanceDueOfflineBatches();
    const ids = this.db
      .query<{ merge_job_id: string }, []>(`SELECT merge_job_id FROM merge_jobs ORDER BY created_at DESC, rowid DESC`)
      .all();
    return ids.map((r) => this.hydrateMergeJob(r.merge_job_id)).filter((j): j is MergeJobRecord => Boolean(j));
  }

  resolveByIdempotency(params: {
    op: "batch" | "merge";
    idempotencyKey: string;
  }):
    | { found: true; op: "batch"; batch: AcceptedBatch }
    | { found: true; op: "merge"; mergeJob: MergeJobRecord }
    | { found: false } {
    this.advanceDueOfflineBatches();
    const rec = this.db
      .query<{ target_id: string }, [string, string]>(
        `SELECT target_id FROM idempotency_records WHERE op = ? AND idempotency_key = ?`,
      )
      .get(params.op, params.idempotencyKey);
    if (!rec) return { found: false };
    if (params.op === "merge") {
      const mergeJob = this.hydrateMergeJob(rec.target_id);
      return mergeJob ? { found: true, op: "merge", mergeJob } : { found: false };
    }
    const batch = this.hydrateBatch(rec.target_id);
    return batch ? { found: true, op: "batch", batch } : { found: false };
  }

  // ---------------------------------------------------------------- batch acceptance

  /**
   * Accepts a batch inside ONE `BEGIN IMMEDIATE` transaction: idempotency/intent replay first,
   * then planning, the in-flight overlap guard, artifact checks, master `merge_jobs` creation and
   * the job rows. `executor: "live"` jobs carry the upstream request built by `buildLiveSpec`.
   */
  submitBatch(params: {
    graph: CanvasGraph;
    idempotencyKey: string;
    executionIntentId?: string;
    nodeIds: string[];
    enhanceSpecs?: Record<string, StandaloneEnhanceSpec>;
    chaosMode?: ChaosMode;
    executor?: "offline" | "live";
    buildLiveSpec?: LiveSpecBuilder;
    now?: number;
  }): { ok: true; batch: AcceptedBatch; replayed: boolean } | { ok: false; error: SubmitBatchError } {
    this.advanceDueOfflineBatches();
    const now = params.now ?? Date.now();
    const executor = params.executor ?? "offline";
    const sortedNodeIds = [...new Set(params.nodeIds)].sort();
    const artifactMetadata = this.getArtifactMetadataFor(this.referencedArtifactIds(params.graph, params.enhanceSpecs));

    // Shared canonical frozen-input digest (identical to Web Core)
    const requestDigest = computeBatchRequestDigest({
      graph: params.graph,
      nodeIds: sortedNodeIds,
      enhanceSpecs: params.enhanceSpecs,
      artifactMetadata,
    });

    type TxOutcome =
      | { ok: true; batch: AcceptedBatch; replayed: boolean; dropReceiptAfterCommit: boolean }
      | { ok: false; error: SubmitBatchError };

    const runTx = this.db.transaction((): TxOutcome => {
      // 1. Idempotency check FIRST so a lost receipt ALWAYS recovers the original batch.
      const existingIdem = this.db
        .query<{ request_digest: string; target_id: string }, [string]>(
          `SELECT request_digest, target_id FROM idempotency_records WHERE op = 'batch' AND idempotency_key = ?`,
        )
        .get(params.idempotencyKey);
      if (existingIdem) {
        if (existingIdem.request_digest !== requestDigest) {
          return {
            ok: false,
            error: {
              status: 409,
              code: "IDEMPOTENCY_CONFLICT",
              message: "同一 Idempotency-Key 被用于不同输入参数，已拒绝执行以防重复生成。",
            },
          };
        }
        return { ok: true, batch: this.hydrateBatch(existingIdem.target_id)!, replayed: true, dropReceiptAfterCommit: false };
      }

      const intentId = params.executionIntentId?.trim() || nextUid("intent");
      const existingIntent = this.db
        .query<{ request_digest: string; target_id: string }, [string]>(
          `SELECT request_digest, target_id FROM execution_intent_records WHERE op = 'batch' AND execution_intent_id = ?`,
        )
        .get(intentId);
      if (existingIntent) {
        if (existingIntent.request_digest !== requestDigest) {
          return {
            ok: false,
            error: {
              status: 409,
              code: "IDEMPOTENCY_CONFLICT",
              message: "同一执行意图被用于不同任务参数，已拒绝以防重复生成。",
            },
          };
        }
        this.db
          .prepare(
            `INSERT OR IGNORE INTO idempotency_records (op, idempotency_key, request_digest, target_id, created_at)
             VALUES ('batch', ?, ?, ?, ?)`,
          )
          .run(params.idempotencyKey, requestDigest, existingIntent.target_id, now);
        return { ok: true, batch: this.hydrateBatch(existingIntent.target_id)!, replayed: true, dropReceiptAfterCommit: false };
      }

      // 2. Plan routes with the gateway's current capabilities.
      const planned = planBatch({
        graph: params.graph,
        nodeIds: sortedNodeIds,
        enhanceSpecs: params.enhanceSpecs,
        artifactMetadata,
        capabilities: this.capabilities,
      });
      if (!planned.ok) return { ok: false, error: planErrorToSubmitError(planned.error) };
      const items = planned.plan.items;

      // 3. One in-flight job per node, and referenced artifacts must exist.
      const inflightStmt = this.db.query<{ job_id: string; batch_id: string }, [string, string]>(
        `SELECT j.job_id, j.batch_id
         FROM jobs j JOIN batches b ON b.batch_id = j.batch_id
         WHERE b.project_id = ? AND j.node_id = ? AND j.status IN ('queued', 'running')
         LIMIT 1`,
      );
      const nodeMap = new Map(params.graph.nodes.map((n) => [n.id, n]));
      for (const item of items) {
        const inflight = inflightStmt.get(params.graph.projectId, item.nodeId);
        if (inflight) {
          return {
            ok: false,
            error: {
              status: 409,
              code: "OVERLAPPING_INFLIGHT_JOB",
              existingBatchId: inflight.batch_id,
              nodeId: item.nodeId,
              message: `镜头「${item.nodeTitle}」已有进行中的任务 (${inflight.job_id})，请等它完成后再重新生成。`,
            },
          };
        }
        if (item.sourceArtifactId && !artifactMetadata[item.sourceArtifactId]) {
          return {
            ok: false,
            error: {
              status: 403,
              code: "SOURCE_ARTIFACT_UNAVAILABLE",
              nodeId: item.nodeId,
              message: `节点「${item.nodeTitle}」引用的原片产物 (${item.sourceArtifactId}) 不可用。`,
            },
          };
        }
        if (nodeMap.get(item.nodeId)?.kind === "master") {
          for (const clip of params.graph.timeline.clips) {
            if (clip.artifactId && !artifactMetadata[clip.artifactId]) {
              return {
                ok: false,
                error: {
                  status: 403,
                  code: "SOURCE_ARTIFACT_UNAVAILABLE",
                  nodeId: item.nodeId,
                  message: `合片引用的素材 (${clip.artifactId}) 不可用。`,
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
                nodeId: item.nodeId,
                message: `合片引用的配乐素材 (${rawAudio.assetId}) 不可用。`,
              },
            };
          }
        }
      }

      // 4. Live jobs: build the exact upstream request now, so nothing is dispatched unresolvable.
      const liveSpecs = new Map<string, LiveJobSpec>();
      if (executor === "live") {
        if (!params.buildLiveSpec) throw new Error("live executor requires buildLiveSpec");
        for (const item of items) {
          const built = params.buildLiveSpec(item);
          if (!built.ok) return { ok: false, error: built.error };
          liveSpecs.set(item.nodeId, built.spec);
        }
      }

      // 5. Persist batch, jobs and master merge jobs atomically.
      const batchId = nextUid("batch");
      const effectiveChaos: ChaosMode = executor === "live" ? "normal" : (params.chaosMode ?? "normal");
      const completeAt = executor === "offline" && this.autoCompleteMs > 0 ? now + this.autoCompleteMs : null;

      this.db
        .prepare(
          `INSERT INTO batches (
            batch_id, execution_intent_id, project_id, idempotency_key, request_digest,
            executor, chaos_mode, complete_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          batchId,
          intentId,
          params.graph.projectId,
          params.idempotencyKey,
          requestDigest,
          executor,
          effectiveChaos,
          completeAt,
          now,
        );

      const insertJob = this.db.prepare(
        `INSERT INTO jobs (
          job_id, batch_id, node_id, node_alias, op, resolved_route, resolved_model, route_change_reason,
          input_digest, source_artifact_id, duration_sec, aspect_ratio, enhance_mode, merge_job_id,
          upstream_id, remote_job_id, live_spec_json, status, artifact_ids_json, preview_urls_json, error_text,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, NULL, NULL, ?, ?)`,
      );

      for (const item of items) {
        const jobId = nextUid("job");
        let upstreamId = `up_${item.resolvedRoute}_${nextUid("u").slice(2, 10)}`;
        let mergeJobId: string | null = null;

        const targetNode = nodeMap.get(item.nodeId);
        if (targetNode?.kind === "master") {
          const masterCfg = targetNode.config as MasterNodeConfig;
          const resolvedClips: MergeClipInput[] = params.graph.timeline.clips.map((clip) => {
            let resolvedArtId = clip.artifactId;
            if (!resolvedArtId) {
              // Latest artifact produced for this clip's source node & variant
              const owned = this.db
                .query<{ artifact_id: string }, [string, string, string]>(
                  `SELECT artifact_id FROM artifacts
                   WHERE source_node_id = ? AND variant = ? AND (project_id = ? OR project_id IS NULL)
                   ORDER BY created_at DESC, rowid DESC LIMIT 1`,
                )
                .get(clip.sourceNodeId, clip.artifactVariant, params.graph.projectId);
              resolvedArtId = owned?.artifact_id ?? `offline_sample:${clip.sourceNodeId}:${clip.artifactVariant}`;
            }
            return {
              clipId: clip.clipId,
              sourceNodeId: clip.sourceNodeId,
              artifactId: resolvedArtId,
              artifactVariant: clip.artifactVariant,
              trimStartSec: clip.trimStartSec,
              trimEndSec: clip.trimEndSec,
              transitionType: clip.transitionAfter.type,
              transitionDurationSec: clip.transitionAfter.type === "xfade" ? clip.transitionAfter.durationSec : 0,
            };
          });
          const rawAudio = params.graph.timeline.audioTrack;
          const resolvedAudio: MergeAudioTrackInput | null = rawAudio
            ? {
                artifactId: rawAudio.assetId,
                trackId: rawAudio.trackId,
                label: rawAudio.label,
                startSec: rawAudio.startSec,
                endSec: rawAudio.endSec,
                volume: rawAudio.volume,
              }
            : null;

          mergeJobId = nextUid("merge");
          upstreamId = mergeJobId;
          const mergeDigest = stableDigest({
            projectId: params.graph.projectId,
            targetFps: masterCfg.targetFps,
            clips: resolvedClips,
            audioTrack: resolvedAudio,
          });
          this.db
            .prepare(
              `INSERT INTO merge_jobs (
                merge_job_id, project_id, batch_id, job_id,
                idempotency_key, execution_intent_id, request_digest,
                target_fps, status, clips_json, audio_track_json,
                output_artifact_id, output_preview_url, is_offline_sample, legacy, created_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, 1, 0, ?)`,
            )
            .run(
              mergeJobId,
              params.graph.projectId,
              batchId,
              jobId,
              params.idempotencyKey,
              intentId,
              mergeDigest,
              masterCfg.targetFps,
              JSON.stringify(resolvedClips),
              resolvedAudio ? JSON.stringify(resolvedAudio) : null,
              nextUid("art_master"),
              "/samples/ab_enhanced_7b.jpg",
              now,
            );
          this.db
            .prepare(
              `INSERT OR IGNORE INTO idempotency_records (op, idempotency_key, request_digest, target_id, created_at)
               VALUES ('merge', ?, ?, ?, ?)`,
            )
            .run(params.idempotencyKey, mergeDigest, mergeJobId, now);
          this.db
            .prepare(
              `INSERT OR IGNORE INTO execution_intent_records (op, execution_intent_id, request_digest, target_id, created_at)
               VALUES ('merge', ?, ?, ?, ?)`,
            )
            .run(intentId, mergeDigest, mergeJobId, now);
        }

        const spec = liveSpecs.get(item.nodeId);
        insertJob.run(
          jobId,
          batchId,
          item.nodeId,
          item.nodeAlias,
          item.op,
          item.resolvedRoute,
          item.resolvedModel,
          item.routeChangeReason ?? null,
          item.inputDigest,
          item.sourceArtifactId ?? null,
          item.durationSec ?? null,
          item.aspectRatio ?? null,
          item.enhanceMode,
          mergeJobId,
          upstreamId,
          spec ? JSON.stringify(spec) : null,
          executor === "live" ? "queued" : "running",
          JSON.stringify(item.sourceArtifactId ? { orig: item.sourceArtifactId } : {}),
          now,
          now,
        );
      }

      this.db
        .prepare(
          `INSERT INTO idempotency_records (op, idempotency_key, request_digest, target_id, created_at)
           VALUES ('batch', ?, ?, ?, ?)`,
        )
        .run(params.idempotencyKey, requestDigest, batchId, now);
      this.db
        .prepare(
          `INSERT INTO execution_intent_records (op, execution_intent_id, request_digest, target_id, created_at)
           VALUES ('batch', ?, ?, ?, ?)`,
        )
        .run(intentId, requestDigest, batchId, now);

      return {
        ok: true,
        batch: this.hydrateBatch(batchId)!,
        replayed: false,
        dropReceiptAfterCommit: effectiveChaos === "drop_receipt_after_accept",
      };
    });

    const outcome = runTx.immediate();
    if (!outcome.ok) return outcome;
    if (outcome.dropReceiptAfterCommit) {
      return {
        ok: false,
        error: {
          status: 503,
          code: "RECEIPT_DROPPED_SIMULATED",
          existingBatchId: outcome.batch.batchId,
          message:
            "网络在服务端受理并落盘后断开（模拟丢回执）：请调用 /api/jobs/resolve 按原 Idempotency-Key 核对找回，切勿换键重发。",
        },
      };
    }
    return { ok: true, batch: outcome.batch, replayed: outcome.replayed };
  }

  // ---------------------------------------------------------------- offline completion

  /** Offline deterministic batch completion (also called by `advanceDueOfflineBatches`). */
  advanceBatch(params: {
    batchId: string;
    chaosModeOverride?: ChaosMode;
    now?: number;
  }): AcceptedBatch | null {
    const now = params.now ?? Date.now();
    const tx = this.db.transaction((): AcceptedBatch | null => {
      const batchRow = this.db
        .query<{ batch_id: string; chaos_mode: ChaosMode; executor: string; project_id: string }, [string]>(
          `SELECT batch_id, chaos_mode, executor, project_id FROM batches WHERE batch_id = ?`,
        )
        .get(params.batchId);
      if (!batchRow) return null;
      // Live batches complete only through the upstream gateway.
      if (batchRow.executor !== "offline") return this.hydrateBatch(params.batchId);

      const mode =
        params.chaosModeOverride ??
        (batchRow.chaos_mode === "drop_receipt_after_accept" ? "normal" : batchRow.chaos_mode);
      const batch = this.hydrateBatch(params.batchId);
      if (!batch) return null;

      const updateJob = this.db.prepare(
        `UPDATE jobs SET status = ?, artifact_ids_json = ?, preview_urls_json = ?, error_text = ?, updated_at = ?
         WHERE job_id = ?`,
      );
      const addArtifact = (a: {
        mediaKind: "image" | "video";
        variant: "orig" | "enhanced";
        durationSec?: number | null;
        aspectRatio?: AspectRatio | null;
        sourceNodeId: string;
        label: string;
        url: string;
        artifactId?: string;
      }): string => {
        const artifactId = a.artifactId ?? nextUid(a.variant === "enhanced" ? "art_enh" : "art_orig");
        this.registerArtifact({ ...a, artifactId, projectId: batchRow.project_id, now });
        return artifactId;
      };

      batch.jobs.forEach((job, idx) => {
        if (job.status === "succeeded" || job.status === "failed") return;
        const withEnhance = job.enhanceMode !== "none";

        // Master merge job completion
        if (job.mergeJobId) {
          const mj = this.hydrateMergeJob(job.mergeJobId);
          const outUrl = mj?.outputPreviewUrl ?? "/samples/ab_enhanced_7b.jpg";
          const outArtId = addArtifact({
            artifactId: mj?.outputArtifactId,
            mediaKind: "video",
            variant: "orig",
            durationSec: job.durationSec ?? null,
            aspectRatio: job.aspectRatio ?? "16:9",
            sourceNodeId: job.nodeId,
            label: `合片成片（离线样片预览 · ${job.mergeJobId}）`,
            url: outUrl,
          });
          const artifactIds: { orig?: string; enhanced?: string } = { orig: outArtId };
          const previewUrls: { orig?: string; enhanced?: string } = { orig: outUrl };
          let errorText: string | null = null;
          if (withEnhance && mode === "enhance_fail_keep_orig") {
            errorText = "合片已完成（离线样片预览）；精修阶段失败，合片原片已保留。";
          } else if (withEnhance) {
            artifactIds.enhanced = addArtifact({
              mediaKind: "video",
              variant: "enhanced",
              durationSec: job.durationSec ?? null,
              aspectRatio: job.aspectRatio ?? "16:9",
              sourceNodeId: job.nodeId,
              label: `合片母带精修（离线样片 · ${job.mergeJobId}）`,
              url: "/samples/ab_enhanced_7b.jpg",
            });
            previewUrls.enhanced = "/samples/ab_enhanced_7b.jpg";
          }
          this.db.prepare(`UPDATE merge_jobs SET status = 'succeeded' WHERE merge_job_id = ?`).run(job.mergeJobId);
          updateJob.run("succeeded", JSON.stringify(artifactIds), JSON.stringify(previewUrls), errorText, now, job.jobId);
          return;
        }

        // Standalone enhance-only retry: NEVER regenerate the original artifact!
        if (job.op === "enhance" && job.sourceArtifactId) {
          const orig = this.getArtifact(job.sourceArtifactId);
          const origUrl = orig?.url ?? "/samples/ab_orig_draft.jpg";
          const artifactIds: { orig?: string; enhanced?: string } = { orig: job.sourceArtifactId };
          const previewUrls: { orig?: string; enhanced?: string } = { orig: origUrl };
          let errorText: string | null = null;
          if (mode === "enhance_fail_keep_orig") {
            errorText = "原片保持不变；本次单独精修失败，可稍后重试。";
          } else {
            artifactIds.enhanced = addArtifact({
              mediaKind: "video",
              variant: "enhanced",
              durationSec: orig?.durationSec ?? job.durationSec ?? null,
              aspectRatio: orig?.aspectRatio ?? job.aspectRatio ?? "16:9",
              sourceNodeId: job.nodeId,
              label: `${job.nodeAlias} 独立精修`,
              url: "/samples/ab_enhanced_7b.jpg",
            });
            previewUrls.enhanced = "/samples/ab_enhanced_7b.jpg";
          }
          updateJob.run("succeeded", JSON.stringify(artifactIds), JSON.stringify(previewUrls), errorText, now, job.jobId);
          return;
        }

        if (mode === "partial_batch_fail" && batch.jobs.length > 1 && idx === batch.jobs.length - 1) {
          updateJob.run("failed", "{}", null, "离线演练：该片段生成超时，可单独重新生成。", now, job.jobId);
          return;
        }

        const mediaKind: "image" | "video" = job.op === "image" ? "image" : "video";
        const origUrl =
          job.op === "image" ? REAL_IMAGE_SAMPLES[idx % REAL_IMAGE_SAMPLES.length]! : "/samples/ab_orig_draft.jpg";
        const artifactIds: { orig?: string; enhanced?: string } = {
          orig: addArtifact({
            mediaKind,
            variant: "orig",
            durationSec: job.durationSec ?? null,
            aspectRatio: job.aspectRatio ?? null,
            sourceNodeId: job.nodeId,
            label: `${job.nodeAlias} 原片`,
            url: origUrl,
          }),
        };
        const previewUrls: { orig?: string; enhanced?: string } = { orig: origUrl };
        let errorText: string | null = null;
        if (withEnhance && mode === "enhance_fail_keep_orig") {
          errorText = "原片生成成功并已保留；精修阶段失败，可稍后单独补精修。";
        } else if (withEnhance) {
          artifactIds.enhanced = addArtifact({
            mediaKind,
            variant: "enhanced",
            durationSec: job.durationSec ?? null,
            aspectRatio: job.aspectRatio ?? null,
            sourceNodeId: job.nodeId,
            label: `${job.nodeAlias} 精修`,
            url: "/samples/ab_enhanced_7b.jpg",
          });
          previewUrls.enhanced = "/samples/ab_enhanced_7b.jpg";
        }
        updateJob.run("succeeded", JSON.stringify(artifactIds), JSON.stringify(previewUrls), errorText, now, job.jobId);
      });

      this.db.prepare(`UPDATE batches SET complete_at = NULL WHERE batch_id = ?`).run(batch.batchId);
      return this.hydrateBatch(params.batchId);
    });

    return tx.immediate();
  }

  // ---------------------------------------------------------------- merge jobs

  /** Direct idempotent merge job endpoint (shares the table with batch-dispatched master jobs). */
  createMergeJob(
    input: MergeJobInput,
    now = Date.now(),
  ): { ok: true; job: MergeJobRecord; replayed: boolean } | { ok: false; status: 400 | 404 | 409; code: string; message: string } {
    if (input.clips.length === 0) {
      return { ok: false, status: 400, code: "EMPTY_TIMELINE", message: "时间线至少需要 1 个有效片段才可发起合片。" };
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
        i > 0 && input.clips[i - 1]!.transitionType === "xfade" ? Math.max(0, input.clips[i - 1]!.transitionDurationSec ?? 0) : 0;
      const nextXf =
        i < input.clips.length - 1 && c.transitionType === "xfade" ? Math.max(0, c.transitionDurationSec ?? 0) : 0;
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
        .query<{ request_digest: string; target_id: string }, [string]>(
          `SELECT request_digest, target_id FROM idempotency_records WHERE op = 'merge' AND idempotency_key = ?`,
        )
        .get(input.idempotencyKey);
      if (existingIdem) {
        if (existingIdem.request_digest !== requestDigest) {
          return { ok: false, status: 409, code: "IDEMPOTENCY_CONFLICT", message: "同一合片幂等键被用于不同剪辑参数，已拒绝。" };
        }
        return { ok: true, job: this.hydrateMergeJob(existingIdem.target_id)!, replayed: true };
      }

      const existingIntent = this.db
        .query<{ request_digest: string; target_id: string }, [string]>(
          `SELECT request_digest, target_id FROM execution_intent_records WHERE op = 'merge' AND execution_intent_id = ?`,
        )
        .get(input.executionIntentId);
      if (existingIntent) {
        if (existingIntent.request_digest !== requestDigest) {
          return { ok: false, status: 409, code: "IDEMPOTENCY_CONFLICT", message: "同一合片执行意图被用于不同剪辑参数，已拒绝。" };
        }
        this.db
          .prepare(
            `INSERT OR IGNORE INTO idempotency_records (op, idempotency_key, request_digest, target_id, created_at)
             VALUES ('merge', ?, ?, ?, ?)`,
          )
          .run(input.idempotencyKey, requestDigest, existingIntent.target_id, now);
        return { ok: true, job: this.hydrateMergeJob(existingIntent.target_id)!, replayed: true };
      }

      // Every referenced artifact must exist, and trims must stay inside its real duration.
      for (const clip of normalizedClips) {
        const art = this.getArtifact(clip.artifactId);
        if (!art) {
          return { ok: false, status: 404, code: "MEDIA_UNAVAILABLE", message: "所选素材不可用。" };
        }
        if (typeof art.durationSec === "number" && art.durationSec > 0 && clip.trimEndSec > art.durationSec) {
          return {
            ok: false,
            status: 400,
            code: "INVALID_TIMELINE_CLIP",
            message: `片段 ${clip.clipId} 出点 ${clip.trimEndSec}s 超出所选产物实际时长 (${art.durationSec}s)。`,
          };
        }
      }
      if (normalizedAudio?.artifactId && !this.getArtifact(normalizedAudio.artifactId)) {
        return { ok: false, status: 404, code: "MEDIA_UNAVAILABLE", message: "所选素材不可用。" };
      }

      const mergeJobId = nextUid("merge");
      const outputArtifactId = nextUid("art_master");
      const outputPreviewUrl = "/samples/ab_enhanced_7b.jpg";

      this.db
        .prepare(
          `INSERT INTO merge_jobs (
            merge_job_id, project_id, batch_id, job_id,
            idempotency_key, execution_intent_id, request_digest, target_fps, status,
            clips_json, audio_track_json, output_artifact_id, output_preview_url,
            is_offline_sample, legacy, created_at
          ) VALUES (?, ?, NULL, NULL, ?, ?, ?, ?, 'succeeded', ?, ?, ?, ?, 1, 0, ?)`,
        )
        .run(
          mergeJobId,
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
      this.registerArtifact({
        artifactId: outputArtifactId,
        mediaKind: "video",
        variant: "orig",
        aspectRatio: "16:9",
        projectId: input.projectId,
        label: `合片成片（离线样片 · ${mergeJobId}）`,
        url: outputPreviewUrl,
        now,
      });
      this.db
        .prepare(
          `INSERT INTO idempotency_records (op, idempotency_key, request_digest, target_id, created_at)
           VALUES ('merge', ?, ?, ?, ?)`,
        )
        .run(input.idempotencyKey, requestDigest, mergeJobId, now);
      this.db
        .prepare(
          `INSERT INTO execution_intent_records (op, execution_intent_id, request_digest, target_id, created_at)
           VALUES ('merge', ?, ?, ?, ?)`,
        )
        .run(input.executionIntentId, requestDigest, mergeJobId, now);

      return { ok: true, job: this.hydrateMergeJob(mergeJobId)!, replayed: false };
    });

    return tx.immediate();
  }

  // ---------------------------------------------------------------- live jobs

  /** Live jobs not yet finished (queued or running), oldest first, for dispatch and restart recovery. */
  listUnfinishedLiveJobs(): UnfinishedLiveJob[] {
    const rows = this.db
      .query<
        {
          batch_id: string;
          job_id: string;
          node_id: string;
          node_alias: string;
          project_id: string;
          remote_job_id: string | null;
          duration_sec: number | null;
          aspect_ratio: AspectRatio | null;
          live_spec_json: string | null;
        },
        []
      >(
        `SELECT j.batch_id, j.job_id, j.node_id, j.node_alias, b.project_id, j.remote_job_id,
                j.duration_sec, j.aspect_ratio, j.live_spec_json
         FROM jobs j JOIN batches b ON b.batch_id = j.batch_id
         WHERE b.executor = 'live' AND j.status IN ('queued', 'running')
         ORDER BY j.created_at ASC, j.rowid ASC`,
      )
      .all();
    const out: UnfinishedLiveJob[] = [];
    for (const r of rows) {
      if (!r.live_spec_json) {
        this.failLiveJob({ jobId: r.job_id, errorMessage: "缺少实机请求参数，无法恢复该任务，请重新生成。" });
        continue;
      }
      out.push({
        batchId: r.batch_id,
        jobId: r.job_id,
        nodeId: r.node_id,
        nodeAlias: r.node_alias,
        projectId: r.project_id,
        remoteJobId: r.remote_job_id,
        durationSec: r.duration_sec,
        aspectRatio: r.aspect_ratio,
        spec: JSON.parse(r.live_spec_json) as LiveJobSpec,
      });
    }
    return out;
  }

  /** Records that the gateway accepted a job, so a restart polls it instead of resubmitting. */
  markLiveJobRunning(jobId: string, remoteJobId: string | null, now = Date.now()): void {
    this.db
      .prepare(
        `UPDATE jobs SET status = 'running', remote_job_id = COALESCE(?, remote_job_id), updated_at = ?
         WHERE job_id = ? AND status IN ('queued', 'running')`,
      )
      .run(remoteJobId, now, jobId);
  }

  /** Atomically registers the downloaded artifact and marks the live job succeeded. */
  completeLiveJob(params: {
    jobId: string;
    upstreamId: string;
    artifactId: string;
    mediaKind: "image" | "video";
    filePath: string;
    previewUrl: string;
    now?: number;
  }): AcceptedBatch | null {
    const now = params.now ?? Date.now();
    const tx = this.db.transaction((): AcceptedBatch | null => {
      const job = this.db
        .query<
          {
            batch_id: string;
            node_id: string;
            node_alias: string;
            resolved_route: string;
            status: string;
            duration_sec: number | null;
            aspect_ratio: AspectRatio | null;
            project_id: string;
          },
          [string]
        >(
          `SELECT j.batch_id, j.node_id, j.node_alias, j.resolved_route, j.status, j.duration_sec, j.aspect_ratio, b.project_id
           FROM jobs j JOIN batches b ON b.batch_id = j.batch_id WHERE j.job_id = ?`,
        )
        .get(params.jobId);
      if (!job) return null;
      if (job.status === "succeeded" || job.status === "failed") return this.hydrateBatch(job.batch_id);

      this.registerArtifact({
        artifactId: params.artifactId,
        mediaKind: params.mediaKind,
        variant: "orig",
        durationSec: params.mediaKind === "video" ? job.duration_sec : null,
        aspectRatio: job.aspect_ratio ?? "16:9",
        sourceNodeId: job.node_id,
        projectId: job.project_id,
        label: `${job.node_alias} 实机成片 (${job.resolved_route})`,
        url: params.previewUrl,
        filePath: params.filePath,
        now,
      });
      this.db
        .prepare(
          `UPDATE jobs SET status = 'succeeded', upstream_id = ?, artifact_ids_json = ?, preview_urls_json = ?,
           error_text = NULL, updated_at = ?
           WHERE job_id = ?`,
        )
        .run(
          params.upstreamId,
          JSON.stringify({ orig: params.artifactId }),
          JSON.stringify({ orig: params.previewUrl }),
          now,
          params.jobId,
        );
      return this.hydrateBatch(job.batch_id);
    });
    return tx.immediate();
  }

  /** Marks a live job failed (no-op once the job is terminal). */
  failLiveJob(params: { jobId: string; errorMessage: string; now?: number }): void {
    this.db
      .prepare(
        `UPDATE jobs SET status = 'failed', error_text = ?, updated_at = ?
         WHERE job_id = ? AND status IN ('queued', 'running')`,
      )
      .run(params.errorMessage.slice(0, 400), params.now ?? Date.now(), params.jobId);
  }
}
