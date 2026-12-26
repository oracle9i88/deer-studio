import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
  DEFAULT_CAPABILITIES,
  UNIT_WEIGHTED_MS,
  evaluateBatchQuote,
  formatUnits,
  stableDigest,
  type AcceptedBatch,
  type ApprovalRecord,
  type CanvasGraph,
  type ChaosMode,
  type FeeReservation,
  type GatewayCapabilities,
  type LedgerEntry,
  type QuoteError,
  type ServerQuote,
  type SubmitBatchError,
} from "@deer-studio/core";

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

export interface MergeJobInput {
  projectId: string;
  clips: Array<{
    artifactId: string;
    trimStartSec: number;
    trimEndSec: number;
    transition?: "cut" | "xfade";
  }>;
  audioArtifactId?: string | null;
}

export interface MergeJobRecord {
  mergeJobId: string;
  tenantId: string;
  projectId: string;
  status: "queued" | "succeeded";
  clipArtifactIds: string[];
  audioArtifactId: string | null;
  outputArtifactId: string;
  createdAt: number;
}

function nextUid(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`;
}

/**
 * Production-grade M1b SQLite WAL transactional ledger & idempotent batch engine.
 * Runs 100% offline in M1b-offline mode (never calls production clusters or charges real quotas).
 */
export class SqliteBffStore {
  public readonly db: Database;
  private capabilities: GatewayCapabilities = structuredClone(DEFAULT_CAPABILITIES);

  constructor(dbPath: string = ":memory:") {
    if (dbPath !== ":memory:") {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new Database(dbPath, { create: true });
    this.initSchema();
    this.seedDefaultTenants();
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;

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
        batch_id TEXT NOT NULL REFERENCES batches(batch_id),
        created_at INTEGER NOT NULL,
        PRIMARY KEY (tenant_id, op, idempotency_key)
      );

      CREATE TABLE IF NOT EXISTS execution_intent_records (
        tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
        execution_intent_id TEXT NOT NULL,
        request_digest TEXT NOT NULL,
        batch_id TEXT NOT NULL REFERENCES batches(batch_id),
        created_at INTEGER NOT NULL,
        PRIMARY KEY (tenant_id, execution_intent_id)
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

      -- Codex Round-2 mandatory invariants:
      -- 1. A reservation_id can be reserved at most once.
      -- 2. A reservation_id can reach AT MOST ONE terminal outcome ('settled' OR 'released'), NEVER both!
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
        label TEXT NOT NULL,
        url TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS merge_jobs (
        merge_job_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
        project_id TEXT NOT NULL,
        status TEXT NOT NULL,
        clip_artifact_ids_json TEXT NOT NULL,
        audio_artifact_id TEXT,
        output_artifact_id TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
    `);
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

  getTenantUsage(tenantId: string): BffTenantUsage | null {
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
    now?: number;
    ttlMs?: number;
  }): { ok: true; quote: ServerQuote } | { ok: false; error: QuoteError } {
    const now = params.now ?? Date.now();
    const res = evaluateBatchQuote({
      ...params,
      now,
      capabilities: this.capabilities,
    });
    if (!res.ok) return res;

    const q = res.quote;
    this.db
      .prepare(
        `INSERT INTO quotes (
          quote_id, quote_token, tenant_id, project_id, content_revision,
          price_version, total_weighted_ms, expires_at, payload_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        q.quoteId,
        q.quoteToken,
        q.tenantId,
        q.projectId,
        q.contentRevision,
        q.priceVersion,
        q.totalWeightedMs,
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
          payload_json: string;
        },
        [string]
      >(`SELECT quote_id, tenant_id, expires_at, payload_json FROM quotes WHERE quote_id = ?`)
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
          price_version, quote_id, quote_token, total_weighted_ms, max_weighted_ms,
          item_digests_json, item_routes_json, expires_at, consumed, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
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
          upstream_id: string;
          status: AcceptedBatch["jobs"][number]["status"];
          reservations_json: string;
          artifact_ids_json: string;
          preview_urls_json: string | null;
          error_text: string | null;
        },
        [string]
      >(
        `SELECT job_id, node_id, node_alias, op, resolved_route, resolved_model, upstream_id,
                status, reservations_json, artifact_ids_json, preview_urls_json, error_text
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
        reservations: JSON.parse(j.reservations_json) as FeeReservation[],
        artifactIds: JSON.parse(j.artifact_ids_json),
        previewUrls: j.preview_urls_json ? JSON.parse(j.preview_urls_json) : undefined,
        error: j.error_text ?? undefined,
      })),
    };
  }

  getBatch(tenantId: string, batchId: string): AcceptedBatch | null {
    return this.hydrateBatch(tenantId, batchId);
  }

  resolveByIdempotency(params: {
    tenantId: string;
    op: "batch";
    idempotencyKey: string;
  }): { found: true; batch: AcceptedBatch } | { found: false } {
    const rec = this.db
      .query<{ batch_id: string }, [string, string, string]>(
        `SELECT batch_id FROM idempotency_records WHERE tenant_id = ? AND op = ? AND idempotency_key = ?`,
      )
      .get(params.tenantId, params.op, params.idempotencyKey);
    if (!rec) return { found: false };
    const batch = this.hydrateBatch(params.tenantId, rec.batch_id);
    return batch ? { found: true, batch } : { found: false };
  }

  /**
   * Executes idempotency/intent deduplication, approval validation, server re-quote,
   * approval consumption, quota reservation, batch/job/upstream persistence, and ledger insert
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
    chaosMode?: ChaosMode;
    now?: number;
  }): { ok: true; batch: AcceptedBatch } | { ok: false; error: SubmitBatchError } {
    const now = params.now ?? Date.now();
    const sortedNodeIds = [...new Set(params.nodeIds)].sort();
    const requestDigest = stableDigest({
      projectId: params.graph.projectId,
      contentRevision: params.graph.contentRevision,
      nodeIds: sortedNodeIds,
    });

    type TxOutcome =
      | { ok: true; batch: AcceptedBatch; dropReceiptAfterCommit: boolean }
      | { ok: false; error: SubmitBatchError };

    const runTx = this.db.transaction((): TxOutcome => {
      // 1. Idempotency check (runs BEFORE expiry/approval checks so dropped receipts ALWAYS recover!)
      const existingIdem = this.db
        .query<{ request_digest: string; batch_id: string }, [string, string]>(
          `SELECT request_digest, batch_id FROM idempotency_records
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
              message: "同一 Idempotency-Key 被用于不同请求内容，已拒绝。",
            },
          };
        }
        const batch = this.hydrateBatch(params.tenantId, existingIdem.batch_id)!;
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
            max_weighted_ms: number;
            item_digests_json: string;
            item_routes_json: string;
            expires_at: number;
            consumed: number;
          },
          [string]
        >(
          `SELECT approval_id, execution_intent_id, tenant_id, project_id, content_revision,
                  price_version, quote_token, max_weighted_ms, item_digests_json, item_routes_json,
                  expires_at, consumed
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

      // 3. Cross-tab executionIntentId deduplication (runs BEFORE approval consumption!)
      const effectiveIntentId = params.executionIntentId?.trim() || aprRow.execution_intent_id;
      const existingIntent = this.db
        .query<{ request_digest: string; batch_id: string }, [string, string]>(
          `SELECT request_digest, batch_id FROM execution_intent_records
           WHERE tenant_id = ? AND execution_intent_id = ?`,
        )
        .get(params.tenantId, effectiveIntentId);

      if (existingIntent) {
        if (existingIntent.request_digest !== requestDigest) {
          return {
            ok: false,
            error: {
              status: 409,
              code: "IDEMPOTENCY_CONFLICT",
              message: "同一执行意图被用于不同任务范围，请重新询价确认。",
            },
          };
        }
        this.db
          .prepare(
            `INSERT OR IGNORE INTO idempotency_records (tenant_id, op, idempotency_key, request_digest, batch_id, created_at)
             VALUES (?, 'batch', ?, ?, ?, ?)`,
          )
          .run(params.tenantId, params.idempotencyKey, requestDigest, existingIntent.batch_id, now);
        const batch = this.hydrateBatch(params.tenantId, existingIntent.batch_id)!;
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

      // 4. Authoritative server re-quote at submit time
      const reQuote = evaluateBatchQuote({
        graph: params.graph,
        nodeIds: sortedNodeIds,
        tenantId: params.tenantId,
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
      }

      // 5. Atomic tenant balance check & reservation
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

      // 6. Consume approval, reserve integer weightedMs, persist batch/jobs/upstream_id/ledger atomically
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
      this.db
        .prepare(
          `INSERT INTO batches (
            batch_id, approval_id, execution_intent_id, tenant_id, project_id,
            idempotency_key, request_digest, price_version, chaos_mode, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
          now,
        );

      const insertJob = this.db.prepare(
        `INSERT INTO jobs (
          job_id, batch_id, tenant_id, node_id, node_alias, op, resolved_route, resolved_model,
          upstream_id, status, reservations_json, artifact_ids_json, preview_urls_json, error_text,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, '{}', NULL, NULL, ?, ?)`,
      );
      const insertLedger = this.db.prepare(
        `INSERT INTO quota_ledger (
          entry_id, tenant_id, batch_id, job_id, reservation_id, fee_kind, phase, weighted_ms, reason, at
        ) VALUES (?, ?, ?, ?, ?, ?, 'reserved', ?, ?, ?)`,
      );

      for (const item of reQuote.quote.items) {
        const jobId = nextUid("job");
        const upstreamId = `up_${item.resolvedRoute}_${nextUid("u").slice(2, 10)}`;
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
          upstreamId,
          JSON.stringify(reservations),
          now,
          now,
        );
      }

      this.db
        .prepare(
          `INSERT INTO idempotency_records (tenant_id, op, idempotency_key, request_digest, batch_id, created_at)
           VALUES (?, 'batch', ?, ?, ?, ?)`,
        )
        .run(params.tenantId, params.idempotencyKey, requestDigest, batchId, now);

      this.db
        .prepare(
          `INSERT INTO execution_intent_records (tenant_id, execution_intent_id, request_digest, batch_id, created_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(params.tenantId, effectiveIntentId, requestDigest, batchId, now);

      const batch = this.hydrateBatch(params.tenantId, batchId)!;
      return {
        ok: true,
        batch,
        dropReceiptAfterCommit: effectiveChaos === "drop_receipt_after_accept",
      };
    });

    const outcome = runTx.immediate();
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
   * Atomically settles or releases a single reservation inside SQLite, backed by
   * the partial unique index `one_outcome_per_reservation` so dual settle+release is impossible.
   */
  finalizeReservation(params: {
    tenantId: string;
    batchId: string;
    jobId: string;
    reservationId: string;
    feeKind: FeeReservation["feeKind"];
    weightedMs: number;
    phase: "settled" | "released";
    reason: string;
    now?: number;
  }): void {
    const now = params.now ?? Date.now();
    const tx = this.db.transaction(() => {
      const reservedRow = this.db
        .query<{ weighted_ms: number; tenant_id: string }, [string]>(
          `SELECT weighted_ms, tenant_id FROM quota_ledger WHERE reservation_id = ? AND phase = 'reserved'`,
        )
        .get(params.reservationId);
      if (!reservedRow || reservedRow.tenant_id !== params.tenantId) {
        throw new Error(`Reservation not found or tenant mismatch: ${params.reservationId}`);
      }

      // Database-enforced exclusive terminal insert (throws SQLITE_CONSTRAINT_UNIQUE on duplicate settle/release!)
      this.db
        .prepare(
          `INSERT INTO quota_ledger (
            entry_id, tenant_id, batch_id, job_id, reservation_id, fee_kind, phase, weighted_ms, reason, at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          nextUid("led"),
          params.tenantId,
          params.batchId,
          params.jobId,
          params.reservationId,
          params.feeKind,
          params.phase,
          params.weightedMs,
          params.reason,
          now,
        );

      if (params.phase === "settled") {
        this.db
          .prepare(
            `UPDATE tenants
             SET reserved_weighted_ms = reserved_weighted_ms - ?,
                 settled_weighted_ms = settled_weighted_ms + ?
             WHERE tenant_id = ?`,
          )
          .run(params.weightedMs, params.weightedMs, params.tenantId);
      } else {
        this.db
          .prepare(
            `UPDATE tenants
             SET reserved_weighted_ms = reserved_weighted_ms - ?
             WHERE tenant_id = ?`,
          )
          .run(params.weightedMs, params.tenantId);
      }
    });
    tx.immediate();
  }

  /**
   * Offline deterministic batch completion helper (for M1b offline integration testing).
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
        `INSERT OR REPLACE INTO artifact_owners (artifact_id, tenant_id, media_kind, label, url, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );

      batch.jobs.forEach((job, idx) => {
        if (job.status === "succeeded" || job.status === "failed") return;

        const failWholeJob = mode === "partial_batch_fail" && idx === batch.jobs.length - 1;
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
        const origUrl = `/samples/christmas_kf${(idx % 4) + 1}.jpg`;
        insertArtifact.run(origId, params.tenantId, mediaKind, `${job.nodeAlias} 原片`, origUrl, now);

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
            const enhUrl = `/samples/christmas_kf${(idx % 4) + 1}_enhanced.jpg`;
            insertArtifact.run(enhId, params.tenantId, mediaKind, `${job.nodeAlias} 精修`, enhUrl, now);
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

      return this.hydrateBatch(params.tenantId, params.batchId);
    });

    return tx.immediate();
  }

  registerOwnedArtifact(params: {
    artifactId: string;
    tenantId: string;
    mediaKind: "image" | "video" | "audio";
    label: string;
    url: string;
    now?: number;
  }): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO artifact_owners (artifact_id, tenant_id, media_kind, label, url, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(params.artifactId, params.tenantId, params.mediaKind, params.label, params.url, params.now ?? Date.now());
  }

  /**
   * Intranet merge endpoint backing logic: checks EVERY clip & optional audio artifact strictly
   * against `artifact_owners` for `tenantId`. Missing OR cross-tenant artifacts produce the
   * exact same 404 `MEDIA_UNAVAILABLE` error (never leaks existence, never uses super-key fallback!).
   */
  createMergeJob(
    tenantId: string,
    input: MergeJobInput,
    now = Date.now(),
  ): { ok: true; job: MergeJobRecord } | { ok: false; status: 400 | 404; code: string; message: string } {
    if (input.clips.length === 0) {
      return {
        ok: false,
        status: 400,
        code: "EMPTY_TIMELINE",
        message: "时间线至少需要 1 个有效片段才可发起合片。",
      };
    }

    const allIds = [...input.clips.map((c) => c.artifactId)];
    if (input.audioArtifactId) allIds.push(input.audioArtifactId);

    const checkStmt = this.db.query<{ tenant_id: string }, [string]>(
      `SELECT tenant_id FROM artifact_owners WHERE artifact_id = ?`,
    );
    for (const id of allIds) {
      const owner = checkStmt.get(id);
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
    const tx = this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO merge_jobs (
            merge_job_id, tenant_id, project_id, status, clip_artifact_ids_json,
            audio_artifact_id, output_artifact_id, created_at
          ) VALUES (?, ?, ?, 'succeeded', ?, ?, ?, ?)`,
        )
        .run(
          mergeJobId,
          tenantId,
          input.projectId,
          JSON.stringify(input.clips.map((c) => c.artifactId)),
          input.audioArtifactId ?? null,
          outputArtifactId,
          now,
        );
      this.db
        .prepare(
          `INSERT INTO artifact_owners (artifact_id, tenant_id, media_kind, label, url, created_at)
           VALUES (?, ?, 'video', ?, ?, ?)`,
        )
        .run(outputArtifactId, tenantId, `合片成片 ${mergeJobId}`, `/offline-masters/${outputArtifactId}.mp4`, now);
    });
    tx.immediate();

    return {
      ok: true,
      job: {
        mergeJobId,
        tenantId,
        projectId: input.projectId,
        status: "succeeded",
        clipArtifactIds: input.clips.map((c) => c.artifactId),
        audioArtifactId: input.audioArtifactId ?? null,
        outputArtifactId,
        createdAt: now,
      },
    };
  }
}
