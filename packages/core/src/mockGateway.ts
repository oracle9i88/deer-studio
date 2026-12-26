import {
  computeBatchRequestDigest,
  DEFAULT_CAPABILITIES,
  evaluateBatchQuote,
  formatUnits,
  UNIT_WEIGHTED_MS,
  type QuoteError,
  type ResolvedArtifactMetadata,
  type ServerQuote,
  type StandaloneEnhanceSpec,
} from "./pricing";
import type {
  AspectRatio,
  CanvasGraph,
  FeeReservation,
  GatewayCapabilities,
  NodeRun,
  RunStatus,
} from "./schema";

export interface ApprovalRecord {
  approvalId: string;
  executionIntentId: string;
  tenantId: string;
  projectId: string;
  contentRevision: number;
  priceVersion: string;
  quoteId: string;
  quoteToken: string;
  quoteCreatedAt: number;
  totalWeightedMs: number;
  maxWeightedMs: number;
  itemDigests: Record<string, string>; // nodeId -> inputDigest
  itemRoutes: Record<string, string>;  // nodeId -> resolvedRoute
  expiresAt: number;
  consumed: boolean;
  consumedBatchId?: string;
  createdAt: number;
}

export interface LedgerEntry {
  entryId: string;
  tenantId: string;
  jobId: string;
  reservationId: string;
  feeKind: FeeReservation["feeKind"];
  phase: "reserved" | "settled" | "released";
  weightedMs: number;
  at: number;
}

export interface TenantAccountState {
  tenantId: string;
  label: string;
  quotaWeightedMs: number;
  reservedWeightedMs: number;
  settledWeightedMs: number;
}

export interface AcceptedBatch {
  batchId: string;
  approvalId: string;
  executionIntentId: string;
  tenantId: string;
  projectId: string;
  idempotencyKey: string;
  requestDigest: string;
  priceVersion: string;
  jobs: Array<{
    jobId: string;
    upstreamId: string;
    nodeId: string;
    nodeAlias: string;
    op: NodeRun["op"];
    status: RunStatus;
    resolvedRoute: string;
    resolvedModel: string;
    inputDigest?: string;
    sourceArtifactId?: string;
    durationSec?: number;
    aspectRatio?: AspectRatio;
    mergeJobId?: string;
    reservations: FeeReservation[];
    artifactIds: { orig?: string; enhanced?: string };
    previewUrls?: { orig?: string; enhanced?: string };
    error?: string;
  }>;
  createdAt: number;
}

export interface SerializedGatewaySnapshot {
  version: 1;
  instanceId?: string;
  tenants: TenantAccountState[];
  quotes: ServerQuote[];
  approvals: ApprovalRecord[];
  batches: AcceptedBatch[];
  idempotencyIndex: Array<{ key: string; batchId: string; requestDigest: string }>;
  intentIndex: Array<{ key: string; batchId: string; requestDigest: string }>;
  ledger: LedgerEntry[];
  terminalReservationOutcome: Array<{ reservationId: string; outcome: "settled" | "released" }>;
  artifactOwners: Array<{
    artifactId: string;
    tenantId: string;
    mediaKind: "image" | "video" | "audio";
    variant?: "orig" | "enhanced";
    durationSec?: number;
    aspectRatio?: AspectRatio;
    sourceNodeId?: string;
    label: string;
    url: string;
  }>;
}

export type ChaosMode =
  | "normal"
  | "drop_receipt_after_accept"
  | "partial_batch_fail"
  | "enhance_fail_keep_orig";

export interface SubmitBatchError {
  status: 400 | 402 | 403 | 409 | 410;
  code:
    | "APPROVAL_REQUIRED"
    | "APPROVAL_NOT_FOUND"
    | "APPROVAL_TENANT_MISMATCH"
    | "APPROVAL_PROJECT_MISMATCH"
    | "APPROVAL_CONTENT_STALE"
    | "APPROVAL_INPUT_CHANGED"
    | "APPROVAL_EXPIRED"
    | "APPROVAL_ALREADY_CONSUMED"
    | "QUOTE_TOKEN_MISMATCH"
    | "INSUFFICIENT_QUOTA"
    | "IDEMPOTENCY_CONFLICT"
    | "EXECUTION_INTENT_MISMATCH"
    | "OVERLAPPING_INFLIGHT_JOB"
    | "QUOTE_SUPERSEDED_BY_NEWER_EXECUTION"
    | "SOURCE_ARTIFACT_UNAVAILABLE"
    | "RECEIPT_DROPPED_SIMULATED";
  message: string;
  existingBatchId?: string;
}

const SAMPLE_STILLS = [
  "/samples/shot_01_cottage.jpg",
  "/samples/shot_02_duo_closeup.jpg",
  "/samples/shot_03_night_star.jpg",
  "/samples/shot_04_candle_finale.jpg",
];

/**
 * M1a Offline Acceptance Simulator modeling the exact M1b transactional invariants:
 * - Integer weightedMs accounting (30,000 = 1 支)
 * - Mandatory Quote + One-Time Approval binding
 * - Exclusive terminal ledger state per reservation (settled XOR released)
 * - Idempotency key deduplication & resolve endpoint (even after quote expiry)
 * - Multi-tenant ownership enforcement for merge/download
 */
export class MockStudioGateway {
  public capabilities: GatewayCapabilities = structuredClone(DEFAULT_CAPABILITIES);
  private tenants = new Map<string, TenantAccountState>();
  private quotes = new Map<string, ServerQuote>();
  private approvals = new Map<string, ApprovalRecord>();
  private batches = new Map<string, AcceptedBatch>();
  /** Key: `${tenantId}::${op}::${idempotencyKey}` -> batchId */
  private idempotencyIndex = new Map<string, { batchId: string; requestDigest: string }>();
  /** Key: `${tenantId}::${executionIntentId}` -> batchId (prevents cross-tab duplicate execution of same intent!) */
  private intentIndex = new Map<string, { batchId: string; requestDigest: string }>();
  private ledger: LedgerEntry[] = [];
  /** Enforces Codex Round-2 exclusive terminal invariant: at most one settled/released per reservationId. */
  private terminalReservationOutcome = new Map<string, "settled" | "released">();
  public instanceId: string = this.nextUid("idb_demo");
  private artifactOwners = new Map<
    string,
    {
      tenantId: string;
      mediaKind: "image" | "video" | "audio";
      variant?: "orig" | "enhanced";
      durationSec?: number;
      aspectRatio?: AspectRatio;
      sourceNodeId?: string;
      label: string;
      url: string;
    }
  >();

  private getArtifactMetadataMap(tenantId: string): Record<string, ResolvedArtifactMetadata> {
    const out: Record<string, ResolvedArtifactMetadata> = {};
    for (const [artifactId, owner] of this.artifactOwners.entries()) {
      if (owner.tenantId !== tenantId) continue;
      out[artifactId] = {
        artifactId,
        mediaKind: owner.mediaKind,
        variant: owner.variant ?? (artifactId.includes("_enh_") ? "enhanced" : "orig"),
        durationSec: owner.durationSec,
        aspectRatio: owner.aspectRatio,
      };
    }
    return out;
  }

  private nextUid(prefix: string): string {
    const raw =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID().replace(/-/g, "").slice(0, 14)
        : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    return `${prefix}_${raw}`;
  }

  exportSnapshot(): SerializedGatewaySnapshot {
    return {
      version: 1,
      instanceId: this.instanceId,
      tenants: [...this.tenants.values()].map((t) => ({ ...t })),
      quotes: [...this.quotes.values()].map((q) => structuredClone(q)),
      approvals: [...this.approvals.values()].map((a) => structuredClone(a)),
      batches: [...this.batches.values()].map((b) => structuredClone(b)),
      idempotencyIndex: [...this.idempotencyIndex.entries()].map(([key, v]) => ({ key, ...v })),
      intentIndex: [...this.intentIndex.entries()].map(([key, v]) => ({ key, ...v })),
      ledger: this.ledger.map((l) => ({ ...l })),
      terminalReservationOutcome: [...this.terminalReservationOutcome.entries()].map(
        ([reservationId, outcome]) => ({ reservationId, outcome }),
      ),
      artifactOwners: [...this.artifactOwners.entries()].map(([artifactId, v]) => ({ artifactId, ...v })),
    };
  }

  importSnapshot(snap: SerializedGatewaySnapshot): void {
    if (!snap || snap.version !== 1) return;
    if (snap.instanceId) this.instanceId = snap.instanceId;
    this.tenants = new Map(snap.tenants.map((t) => [t.tenantId, { ...t }]));
    this.quotes = new Map(snap.quotes.map((q) => [q.quoteId, structuredClone(q)]));
    this.approvals = new Map(snap.approvals.map((a) => [a.approvalId, structuredClone(a)]));
    this.batches = new Map(snap.batches.map((b) => [b.batchId, structuredClone(b)]));
    this.idempotencyIndex = new Map(
      snap.idempotencyIndex.map((r) => [r.key, { batchId: r.batchId, requestDigest: r.requestDigest }]),
    );
    this.intentIndex = new Map(
      (snap.intentIndex ?? []).map((r) => [r.key, { batchId: r.batchId, requestDigest: r.requestDigest }]),
    );
    this.ledger = snap.ledger.map((l) => ({ ...l }));
    this.terminalReservationOutcome = new Map(
      snap.terminalReservationOutcome.map((r) => [r.reservationId, r.outcome]),
    );
    this.artifactOwners = new Map(
      snap.artifactOwners.map((r) => [
        r.artifactId,
        {
          tenantId: r.tenantId,
          mediaKind: r.mediaKind === "image" || r.mediaKind === "audio" ? r.mediaKind : "video",
          variant: r.variant,
          durationSec: r.durationSec,
          aspectRatio: r.aspectRatio,
          sourceNodeId: r.sourceNodeId,
          label: r.label,
          url: r.url,
        },
      ]),
    );
  }

  getBatch(tenantId: string, batchId: string): AcceptedBatch | null {
    const b = this.batches.get(batchId);
    if (!b || b.tenantId !== tenantId) return null;
    return structuredClone(b);
  }

  constructor() {
    this.registerTenant({
      tenantId: "tenant_alpha",
      label: "内测客户 A（500 支）",
      quotaWeightedMs: 500 * UNIT_WEIGHTED_MS,
      reservedWeightedMs: 0,
      settledWeightedMs: 0,
    });
    this.registerTenant({
      tenantId: "tenant_beta",
      label: "内测客户 B（30 支）",
      quotaWeightedMs: 30 * UNIT_WEIGHTED_MS,
      reservedWeightedMs: 0,
      settledWeightedMs: 0,
    });
  }

  registerTenant(account: TenantAccountState): void {
    this.tenants.set(account.tenantId, { ...account });
  }

  getTenantUsage(tenantId: string): TenantAccountState & {
    availableWeightedMs: number;
    availableUnitsDisplay: string;
    reservedUnitsDisplay: string;
    settledUnitsDisplay: string;
  } {
    const t = this.tenants.get(tenantId);
    if (!t) throw new Error(`Unknown tenant: ${tenantId}`);
    const available = t.quotaWeightedMs - t.reservedWeightedMs - t.settledWeightedMs;
    return {
      ...t,
      availableWeightedMs: available,
      availableUnitsDisplay: formatUnits(available, 2),
      reservedUnitsDisplay: formatUnits(t.reservedWeightedMs, 2),
      settledUnitsDisplay: formatUnits(t.settledWeightedMs, 2),
    };
  }

  getLedger(tenantId?: string): LedgerEntry[] {
    return tenantId ? this.ledger.filter((e) => e.tenantId === tenantId) : [...this.ledger];
  }

  createQuote(params: {
    graph: CanvasGraph;
    nodeIds: string[];
    tenantId: string;
    enhanceSpecs?: Record<string, StandaloneEnhanceSpec>;
    now?: number;
    ttlMs?: number;
  }): { ok: true; quote: ServerQuote } | { ok: false; error: QuoteError } {
    const res = evaluateBatchQuote({
      ...params,
      artifactMetadata: this.getArtifactMetadataMap(params.tenantId),
      capabilities: this.capabilities,
    });
    if (res.ok) {
      this.quotes.set(res.quote.quoteId, res.quote);
    }
    return res;
  }

  /**
   * Produces a server-bound one-time ApprovalRecord ONLY from trusted UI confirmation.
   * AI director proposals can never forge or bypass this record.
   */
  approveQuote(params: {
    quoteId: string;
    tenantId: string;
    executionIntentId?: string;
    now?: number;
  }): { ok: true; approval: ApprovalRecord } | { ok: false; error: SubmitBatchError } {
    const now = params.now ?? Date.now();
    const quote = this.quotes.get(params.quoteId);
    if (!quote) {
      return {
        ok: false,
        error: { status: 400, code: "APPROVAL_NOT_FOUND", message: "报价单不存在，请重新询价。" },
      };
    }
    if (quote.tenantId !== params.tenantId) {
      return {
        ok: false,
        error: { status: 403, code: "APPROVAL_TENANT_MISMATCH", message: "报价归属租户与当前身份不匹配。" },
      };
    }
    if (now > quote.expiresAt) {
      return {
        ok: false,
        error: { status: 410, code: "APPROVAL_EXPIRED", message: "报价已过期，请重新询价确认。" },
      };
    }
    const approvalId = this.nextUid("apr");
    const executionIntentId = params.executionIntentId?.trim() || this.nextUid("intent");
    const itemDigests: Record<string, string> = {};
    const itemRoutes: Record<string, string> = {};
    for (const item of quote.items) {
      itemDigests[item.nodeId] = item.inputDigest;
      itemRoutes[item.nodeId] = item.resolvedRoute;
    }
    const approval: ApprovalRecord = {
      approvalId,
      executionIntentId,
      tenantId: quote.tenantId,
      projectId: quote.projectId,
      contentRevision: quote.contentRevision,
      priceVersion: quote.priceVersion,
      quoteId: quote.quoteId,
      quoteToken: quote.quoteToken,
      quoteCreatedAt: quote.createdAt,
      totalWeightedMs: quote.totalWeightedMs,
      maxWeightedMs: quote.totalWeightedMs,
      itemDigests,
      itemRoutes,
      expiresAt: quote.expiresAt,
      consumed: false,
      createdAt: now,
    };
    this.approvals.set(approvalId, approval);
    return { ok: true, approval };
  }

  /**
   * Atomic acceptance: verifies idempotency & executionIntentId first (returns original batch even
   * if quote expired or priceVersion changed!), then validates mandatory approval + current
   * graph/digests/routes/priceVersion + quota + single consumption, writing reservations + unique
   * jobIds + upstreamIds BEFORE invoking inference.
   */
  submitBatch(params: {
    graph: CanvasGraph;
    tenantId: string;
    approvalId: string;
    quoteToken: string;
    idempotencyKey: string;
    executionIntentId?: string;
    nodeIds: string[];
    enhanceSpecs?: Record<string, StandaloneEnhanceSpec>;
    now?: number;
    chaosMode?: ChaosMode;
  }): { ok: true; batch: AcceptedBatch } | { ok: false; error: SubmitBatchError } {
    const now = params.now ?? Date.now();
    const opKey = `${params.tenantId}::batch::${params.idempotencyKey}`;

    const artifactMetadata = this.getArtifactMetadataMap(params.tenantId);
    const requestDigest = computeBatchRequestDigest({
      graph: params.graph,
      nodeIds: params.nodeIds,
      enhanceSpecs: params.enhanceSpecs,
      artifactMetadata,
    });

    // 1. Idempotency check FIRST (depends ONLY on frozen inputs — NEVER on current price table!)
    const existingIdem = this.idempotencyIndex.get(opKey);
    if (existingIdem) {
      if (existingIdem.requestDigest !== requestDigest) {
        return {
          ok: false,
          error: {
            status: 409,
            code: "IDEMPOTENCY_CONFLICT",
            message: "同一幂等键被用于不同输入参数，已拒绝执行以防错扣。",
          },
        };
      }
      const existingBatch = this.batches.get(existingIdem.batchId)!;
      return { ok: true, batch: structuredClone(existingBatch) };
    }

    // 1b. Strict approval-vs-submit executionIntentId match BEFORE deduplication/consumption
    const approvalPreview = params.approvalId ? this.approvals.get(params.approvalId) : undefined;
    if (
      approvalPreview &&
      params.executionIntentId?.trim() &&
      params.executionIntentId.trim() !== approvalPreview.executionIntentId
    ) {
      return {
        ok: false,
        error: {
          status: 409,
          code: "EXECUTION_INTENT_MISMATCH",
          message: "提交的执行意图与审批单绑定的执行意图不一致，已拒绝执行。",
        },
      };
    }

    const intentId = approvalPreview?.executionIntentId || params.executionIntentId?.trim() || "";
    if (intentId) {
      const intentKey = `${params.tenantId}::${intentId}`;
      const existingIntent = this.intentIndex.get(intentKey);
      if (existingIntent) {
        if (existingIntent.requestDigest !== requestDigest) {
          return {
            ok: false,
            error: {
              status: 409,
              code: "IDEMPOTENCY_CONFLICT",
              message: "同一执行意图被用于不同输入参数，已拒绝以防重复或错扣。",
            },
          };
        }
        const priorBatch = this.batches.get(existingIntent.batchId)!;
        this.idempotencyIndex.set(opKey, { batchId: priorBatch.batchId, requestDigest });
        return { ok: true, batch: structuredClone(priorBatch) };
      }
    }

    // 2. Mandatory approval validation
    if (!params.approvalId || !params.quoteToken) {
      return {
        ok: false,
        error: {
          status: 403,
          code: "APPROVAL_REQUIRED",
          message: "付费执行必须同时携带有效报价令牌与一次性审批记录。",
        },
      };
    }

    const approval = this.approvals.get(params.approvalId);
    if (!approval) {
      return {
        ok: false,
        error: { status: 403, code: "APPROVAL_NOT_FOUND", message: "审批记录不存在。" },
      };
    }

    // Multi-tab race: two tabs submit the SAME approvalId with different idempotency keys
    if (approval.consumed && approval.consumedBatchId) {
      const prior = this.batches.get(approval.consumedBatchId)!;
      if (prior.requestDigest === requestDigest && approval.tenantId === params.tenantId) {
        this.idempotencyIndex.set(opKey, { batchId: prior.batchId, requestDigest });
        return { ok: true, batch: structuredClone(prior) };
      }
      return {
        ok: false,
        error: {
          status: 409,
          code: "APPROVAL_ALREADY_CONSUMED",
          message: "该一次性审批已被消费，禁止重复发起新批次。",
          existingBatchId: approval.consumedBatchId,
        },
      };
    }

    if (approval.tenantId !== params.tenantId) {
      return {
        ok: false,
        error: { status: 403, code: "APPROVAL_TENANT_MISMATCH", message: "审批租户与当前调用方不一致。" },
      };
    }
    if (approval.projectId !== params.graph.projectId) {
      return {
        ok: false,
        error: { status: 409, code: "APPROVAL_PROJECT_MISMATCH", message: "审批所属工程不匹配。" },
      };
    }
    if (approval.quoteToken !== params.quoteToken) {
      return {
        ok: false,
        error: { status: 409, code: "QUOTE_TOKEN_MISMATCH", message: "报价令牌校验失败。" },
      };
    }
    if (now > approval.expiresAt) {
      return {
        ok: false,
        error: { status: 410, code: "APPROVAL_EXPIRED", message: "审批与报价已过期，请重新询价确认。" },
      };
    }
    if (approval.contentRevision !== params.graph.contentRevision) {
      return {
        ok: false,
        error: {
          status: 409,
          code: "APPROVAL_CONTENT_STALE",
          message: "画布内容已修改，旧审批自动失效，请重新确认最新报价。",
        },
      };
    }

    const freshQuoteRes = evaluateBatchQuote({
      graph: params.graph,
      nodeIds: params.nodeIds,
      tenantId: params.tenantId,
      enhanceSpecs: params.enhanceSpecs,
      artifactMetadata,
      capabilities: this.capabilities,
      now,
    });
    if (!freshQuoteRes.ok) {
      return {
        ok: false,
        error: { status: 400, code: "APPROVAL_INPUT_CHANGED", message: freshQuoteRes.error.message },
      };
    }

    // Codex P0-2: Server-side overlapping in-flight & post-quote superseded execution guard!
    for (const item of freshQuoteRes.quote.items) {
      for (const existingBatch of this.batches.values()) {
        if (existingBatch.tenantId !== params.tenantId || existingBatch.projectId !== params.graph.projectId) {
          continue;
        }
        for (const existingJob of existingBatch.jobs) {
          if (existingJob.nodeId !== item.nodeId) continue;
          if (existingJob.status === "queued" || existingJob.status === "running") {
            return {
              ok: false,
              error: {
                status: 409,
                code: "OVERLAPPING_INFLIGHT_JOB",
                existingBatchId: existingBatch.batchId,
                message: `镜头「${item.nodeTitle}」已有在途任务 (${existingJob.jobId})，旧报价已失效，请先核对原单状态。`,
              },
            };
          }
          if (
            existingBatch.createdAt >= approval.quoteCreatedAt &&
            existingJob.op === item.op &&
            existingJob.inputDigest === item.inputDigest
          ) {
            return {
              ok: false,
              error: {
                status: 409,
                code: "QUOTE_SUPERSEDED_BY_NEWER_EXECUTION",
                existingBatchId: existingBatch.batchId,
                message: `该报价生成后，镜头「${item.nodeTitle}」已被其他标签页执行过；旧报价自动失效，如需重做请重新询价确认。`,
              },
            };
          }
        }
      }
    }

    // Verify standalone enhance sourceArtifactId ownership before reserving quota
    for (const item of freshQuoteRes.quote.items) {
      if (item.sourceArtifactId) {
        const owner = this.artifactOwners.get(item.sourceArtifactId);
        if (!owner || owner.tenantId !== params.tenantId) {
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
    }

    // Re-verify priceVersion, per-item inputDigest, per-item resolvedRoute, and total cost cap!
    const freshQuote = freshQuoteRes.quote;
    if (approval.priceVersion !== this.capabilities.priceVersion || freshQuote.priceVersion !== approval.priceVersion) {
      return {
        ok: false,
        error: {
          status: 409,
          code: "APPROVAL_INPUT_CHANGED",
          message: `价表版本已变更（原 ${approval.priceVersion} → 当前 ${this.capabilities.priceVersion}），请重新确认最新报价条款。`,
        },
      };
    }
    if (freshQuote.items.length !== Object.keys(approval.itemDigests).length) {
      return {
        ok: false,
        error: { status: 409, code: "APPROVAL_INPUT_CHANGED", message: "执行节点数量与审批单不一致。" },
      };
    }
    for (const item of freshQuote.items) {
      if (approval.itemDigests[item.nodeId] !== item.inputDigest) {
        return {
          ok: false,
          error: {
            status: 409,
            code: "APPROVAL_INPUT_CHANGED",
            message: `节点「${item.nodeTitle}」输入或上游素材已变更，请重新审批。`,
          },
        };
      }
      if (approval.itemRoutes[item.nodeId] && approval.itemRoutes[item.nodeId] !== item.resolvedRoute) {
        return {
          ok: false,
          error: {
            status: 409,
            code: "APPROVAL_INPUT_CHANGED",
            message: `节点「${item.nodeTitle}」执行路由已变化，请重新确认。`,
          },
        };
      }
    }
    if (freshQuote.totalWeightedMs > approval.maxWeightedMs) {
      return {
        ok: false,
        error: { status: 409, code: "APPROVAL_INPUT_CHANGED", message: "最新报价超出已审批金额上限。" },
      };
    }

    // 3. Atomic quota check & reservation
    const tenant = this.tenants.get(params.tenantId);
    if (!tenant) {
      return {
        ok: false,
        error: { status: 403, code: "APPROVAL_TENANT_MISMATCH", message: "租户账户不存在。" },
      };
    }
    const available = tenant.quotaWeightedMs - tenant.reservedWeightedMs - tenant.settledWeightedMs;
    if (freshQuote.totalWeightedMs > available) {
      return {
        ok: false,
        error: {
          status: 402,
          code: "INSUFFICIENT_QUOTA",
          message: `配额不足：本次需 ${formatUnits(freshQuote.totalWeightedMs)} 支，可用 ${formatUnits(available)} 支。`,
        },
      };
    }

    const batchId = this.nextUid("bat");
    const jobs: AcceptedBatch["jobs"] = [];

    for (let idx = 0; idx < freshQuote.items.length; idx++) {
      const item = freshQuote.items[idx]!;
      const jobId = this.nextUid(`h3_${item.op}`);
      const upstreamId = this.nextUid("up"); // Globally unique & persisted immediately on acceptance!
      const reservations: FeeReservation[] = item.feeBreakdown.map((fee, fIdx) => {
        const reservationId = `${jobId}_r${fIdx}_${fee.feeKind}`;
        if (fee.weightedMs > 0) {
          this.ledger.push({
            entryId: this.nextUid("led"),
            tenantId: params.tenantId,
            jobId,
            reservationId,
            feeKind: fee.feeKind,
            phase: "reserved",
            weightedMs: fee.weightedMs,
            at: now,
          });
          tenant.reservedWeightedMs += fee.weightedMs;
        }
        return {
          reservationId,
          feeKind: fee.feeKind,
          weightedMs: fee.weightedMs,
          phase: "reserved",
        };
      });

      jobs.push({
        jobId,
        upstreamId,
        nodeId: item.nodeId,
        nodeAlias: item.nodeAlias,
        op: item.op,
        status: "queued",
        resolvedRoute: item.resolvedRoute,
        resolvedModel: item.resolvedModel,
        inputDigest: item.inputDigest,
        sourceArtifactId: item.sourceArtifactId,
        durationSec: item.durationSec,
        aspectRatio: item.aspectRatio,
        reservations,
        artifactIds: item.sourceArtifactId ? { orig: item.sourceArtifactId } : {},
      });
    }

    const resolvedIntentId = intentId || approval.executionIntentId;
    const batch: AcceptedBatch = {
      batchId,
      approvalId: approval.approvalId,
      executionIntentId: resolvedIntentId,
      tenantId: params.tenantId,
      projectId: params.graph.projectId,
      idempotencyKey: params.idempotencyKey,
      requestDigest,
      priceVersion: approval.priceVersion,
      jobs,
      createdAt: now,
    };

    approval.consumed = true;
    approval.consumedBatchId = batchId;
    this.batches.set(batchId, batch);
    this.idempotencyIndex.set(opKey, { batchId, requestDigest });
    this.intentIndex.set(`${params.tenantId}::${resolvedIntentId}`, { batchId, requestDigest });

    // Chaos drill: simulate network drop AFTER gateway has atomically accepted & reserved!
    if (params.chaosMode === "drop_receipt_after_accept") {
      return {
        ok: false,
        error: {
          status: 409,
          code: "RECEIPT_DROPPED_SIMULATED",
          message: "模拟网络中断：网关已受理该批次，但客户端未收到回执。请走核对接口恢复原单，严禁换键重发。",
        },
      };
    }

    return { ok: true, batch: structuredClone(batch) };
  }

  /**
   * Whitelist resolution endpoint equivalent to `POST /api/jobs/resolve`.
   * Tenant is taken strictly from auth context; recovers original batch even after quote expiry.
   */
  resolveByIdempotency(params: {
    tenantId: string;
    op: "batch";
    idempotencyKey: string;
  }): { found: true; batch: AcceptedBatch } | { found: false } {
    const key = `${params.tenantId}::${params.op}::${params.idempotencyKey}`;
    const rec = this.idempotencyIndex.get(key);
    if (!rec) return { found: false };
    const batch = this.batches.get(rec.batchId);
    if (!batch || batch.tenantId !== params.tenantId) return { found: false };
    return { found: true, batch: structuredClone(batch) };
  }

  /**
   * Enforces exclusive terminal state: each reservationId can transition
   * reserved -> settled OR reserved -> released AT MOST ONCE.
   * Late conflicting callbacks are safely ignored.
   */
  transitionReservation(
    tenantId: string,
    jobId: string,
    reservation: FeeReservation,
    targetPhase: "settled" | "released",
    now = Date.now(),
  ): { applied: boolean; reason?: string } {
    if (reservation.weightedMs === 0) {
      reservation.phase = targetPhase;
      return { applied: true };
    }
    const existing = this.terminalReservationOutcome.get(reservation.reservationId);
    if (existing) {
      return {
        applied: false,
        reason: `互斥终态拦截：预占 ${reservation.reservationId} 已终结为 ${existing}，忽略迟到的 ${targetPhase} 回调。`,
      };
    }
    const tenant = this.tenants.get(tenantId);
    if (!tenant) return { applied: false, reason: "租户不存在" };

    this.terminalReservationOutcome.set(reservation.reservationId, targetPhase);
    tenant.reservedWeightedMs = Math.max(0, tenant.reservedWeightedMs - reservation.weightedMs);
    if (targetPhase === "settled") {
      tenant.settledWeightedMs += reservation.weightedMs;
      reservation.settledAt = now;
    } else {
      reservation.releasedAt = now;
    }
    reservation.phase = targetPhase;
    this.ledger.push({
      entryId: this.nextUid("led"),
      tenantId,
      jobId,
      reservationId: reservation.reservationId,
      feeKind: reservation.feeKind,
      phase: targetPhase,
      weightedMs: reservation.weightedMs,
      at: now,
    });
    return { applied: true };
  }

  /**
   * Completes all jobs in an accepted batch under the chosen simulation mode,
   * creating immutable orig & enhanced artifacts and settling/releasing each fee independently.
   */
  completeBatch(
    batchId: string,
    chaosMode: ChaosMode = "normal",
    now = Date.now(),
  ): AcceptedBatch | null {
    const batch = this.batches.get(batchId);
    if (!batch) return null;

    batch.jobs.forEach((job, idx) => {
      if (job.status === "succeeded" || job.status === "failed") return;

      // Partial batch failure: last job in multi-job batch fails cleanly and releases its reservation
      if (chaosMode === "partial_batch_fail" && batch.jobs.length > 1 && idx === batch.jobs.length - 1) {
        job.status = "failed";
        job.error = "模拟算力节点偶发失败：本段预占配额已全额释放，其余成功片段可直接复用。";
        for (const res of job.reservations) {
          this.transitionReservation(batch.tenantId, job.jobId, res, "released", now);
        }
        return;
      }

      // Standalone enhance-only job: NEVER regenerate original artifactId! Preserve exact orig!
      if (job.op === "enhance" && job.sourceArtifactId) {
        const origOwner = this.artifactOwners.get(job.sourceArtifactId);
        const origUrl = origOwner?.url ?? "/samples/ab_orig_draft.jpg";
        job.artifactIds.orig = job.sourceArtifactId;
        job.previewUrls = { orig: origUrl };

        if (chaosMode === "enhance_fail_keep_orig") {
          for (const res of job.reservations) {
            this.transitionReservation(batch.tenantId, job.jobId, res, "released", now);
          }
          job.status = "succeeded";
          job.error = "原片保持不变；本次单独精修再次失败，精修费用已全额释放退回。";
          return;
        }

        const enhId = `art_enh_${job.jobId}`;
        this.artifactOwners.set(enhId, {
          tenantId: batch.tenantId,
          mediaKind: "video",
          variant: "enhanced",
          durationSec: origOwner?.durationSec ?? job.durationSec,
          aspectRatio: origOwner?.aspectRatio ?? job.aspectRatio,
          sourceNodeId: job.nodeId,
          label: `${job.nodeAlias} SeedVR2-7B-Sharp 独立精修`,
          url: "/samples/ab_enhanced_7b.jpg",
        });
        job.artifactIds.enhanced = enhId;
        job.previewUrls.enhanced = "/samples/ab_enhanced_7b.jpg";
        for (const res of job.reservations) {
          this.transitionReservation(batch.tenantId, job.jobId, res, "settled", now);
        }
        job.status = "succeeded";
        return;
      }

      const sampleUrl = SAMPLE_STILLS[idx % SAMPLE_STILLS.length]!;
      const origId = `art_orig_${job.jobId}`;
      this.artifactOwners.set(origId, {
        tenantId: batch.tenantId,
        mediaKind: job.op === "image" ? "image" : "video",
        variant: "orig",
        durationSec: job.durationSec,
        aspectRatio: job.aspectRatio,
        sourceNodeId: job.nodeId,
        label: `${job.nodeAlias} 原片`,
        url: job.op === "video" ? "/samples/ab_orig_draft.jpg" : sampleUrl,
      });
      job.artifactIds.orig = origId;
      job.previewUrls = {
        orig: job.op === "video" ? "/samples/ab_orig_draft.jpg" : sampleUrl,
      };

      const hasEnhanceRes = job.reservations.some((r) => r.feeKind === "enhance");

      if (hasEnhanceRes && chaosMode === "enhance_fail_keep_orig") {
        // Base video settles; enhance releases independently; original artifact remains immutable & usable!
        for (const res of job.reservations) {
          if (res.feeKind === "enhance") {
            this.transitionReservation(batch.tenantId, job.jobId, res, "released", now);
          } else {
            this.transitionReservation(batch.tenantId, job.jobId, res, "settled", now);
          }
        }
        job.status = "succeeded";
        job.error = "原片生成成功并已保留；精修阶段失败，精修费用已单独释放退回。";
        return;
      }

      if (hasEnhanceRes) {
        const enhId = `art_enh_${job.jobId}`;
        this.artifactOwners.set(enhId, {
          tenantId: batch.tenantId,
          mediaKind: "video",
          variant: "enhanced",
          durationSec: job.durationSec,
          aspectRatio: job.aspectRatio,
          sourceNodeId: job.nodeId,
          label: `${job.nodeAlias} SeedVR2-7B-Sharp 精修`,
          url: "/samples/ab_enhanced_7b.jpg",
        });
        job.artifactIds.enhanced = enhId;
        job.previewUrls.enhanced = "/samples/ab_enhanced_7b.jpg";
      }

      for (const res of job.reservations) {
        this.transitionReservation(batch.tenantId, job.jobId, res, "settled", now);
      }
      job.status = "succeeded";
    });

    return structuredClone(batch);
  }

  /**
   * Simulates object-level tenant authorization for merge/download (prevents cross-tenant BOLA).
   * Returns a uniform error for both missing and unauthorized artifacts to prevent enumeration.
   */
  verifyArtifactAccess(
    callerTenantId: string,
    artifactIds: string[],
  ): { ok: true } | { ok: false; code: "MEDIA_UNAVAILABLE"; message: string } {
    for (const id of artifactIds) {
      const rec = this.artifactOwners.get(id);
      if (!rec || rec.tenantId !== callerTenantId) {
        return {
          ok: false,
          code: "MEDIA_UNAVAILABLE",
          message: "合片清单中包含不可用或无权访问的素材，整单已拒绝。",
        };
      }
    }
    return { ok: true };
  }
}
