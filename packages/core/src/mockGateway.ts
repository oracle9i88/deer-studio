import {
  computeBatchRequestDigest,
  DEFAULT_CAPABILITIES,
  planBatch,
  type PlanError,
  type ResolvedArtifactMetadata,
  type StandaloneEnhanceSpec,
} from "./routing";
import type {
  AspectRatio,
  CanvasGraph,
  EnhanceMode,
  GatewayCapabilities,
  NodeRun,
  RunStatus,
} from "./schema";

export interface AcceptedBatch {
  batchId: string;
  executionIntentId: string;
  projectId: string;
  idempotencyKey: string;
  requestDigest: string;
  jobs: Array<{
    jobId: string;
    upstreamId: string;
    nodeId: string;
    nodeAlias: string;
    op: NodeRun["op"];
    status: RunStatus;
    resolvedRoute: string;
    resolvedModel: string;
    routeChangeReason?: string;
    inputDigest?: string;
    sourceArtifactId?: string;
    durationSec?: number;
    aspectRatio?: AspectRatio;
    /** Enhancement this job applies; "none" produces only the original artifact. */
    enhanceMode: EnhanceMode;
    mergeJobId?: string;
    artifactIds: { orig?: string; enhanced?: string };
    previewUrls?: { orig?: string; enhanced?: string };
    error?: string;
  }>;
  createdAt: number;
}

interface ArtifactOwnerRecord {
  artifactId: string;
  mediaKind: "image" | "video" | "audio";
  variant?: "orig" | "enhanced";
  durationSec?: number;
  aspectRatio?: AspectRatio;
  sourceNodeId?: string;
  label: string;
  url: string;
}

export interface SerializedGatewaySnapshot {
  version: 2;
  instanceId?: string;
  batches: AcceptedBatch[];
  idempotencyIndex: Array<{ key: string; batchId: string; requestDigest: string }>;
  intentIndex: Array<{ key: string; batchId: string; requestDigest: string }>;
  artifactOwners: ArtifactOwnerRecord[];
}

export type ChaosMode =
  | "normal"
  | "drop_receipt_after_accept"
  | "partial_batch_fail"
  | "enhance_fail_keep_orig";

export interface SubmitBatchError {
  status: 400 | 403 | 409 | 422 | 503;
  code:
    | PlanError["code"]
    | "IDEMPOTENCY_CONFLICT"
    | "OVERLAPPING_INFLIGHT_JOB"
    | "SOURCE_ARTIFACT_UNAVAILABLE"
    | "INPUT_IMAGE_UNAVAILABLE"
    | "GATEWAY_NOT_READY"
    | "BFF_UNREACHABLE"
    | "UNAUTHORIZED"
    | "RECEIPT_DROPPED_SIMULATED";
  message: string;
  nodeId?: string;
  existingBatchId?: string;
}

/** Maps a planner refusal onto the HTTP-shaped error both the simulator and the BFF return. */
export function planErrorToSubmitError(error: PlanError): SubmitBatchError {
  const status = error.code === "EMPTY_BATCH" || error.code === "INVALID_NODE_OP" ? 400 : 422;
  return { status, code: error.code, message: error.message, nodeId: error.nodeId };
}

const SAMPLE_STILLS = [
  "/samples/shot_01_cottage.jpg",
  "/samples/shot_02_duo_closeup.jpg",
  "/samples/shot_03_night_star.jpg",
  "/samples/shot_04_candle_finale.jpg",
];

/**
 * Offline simulator that mirrors the SQLite BFF's batch semantics in the browser:
 * - Idempotency key deduplication & resolve endpoint (recovers a batch whose receipt was lost)
 * - One batch per execution intent, even across tabs
 * - Refuses a second job for a node while one is still queued or running
 * - Immutable original artifacts; a failed enhancement never discards the original
 */
export class MockStudioGateway {
  public capabilities: GatewayCapabilities = structuredClone(DEFAULT_CAPABILITIES);
  private batches = new Map<string, AcceptedBatch>();
  /** Key: `batch::${idempotencyKey}` -> batchId */
  private idempotencyIndex = new Map<string, { batchId: string; requestDigest: string }>();
  /** Key: executionIntentId -> batchId (prevents cross-tab duplicate execution of the same intent) */
  private intentIndex = new Map<string, { batchId: string; requestDigest: string }>();
  public instanceId: string = this.nextUid("idb_demo");
  private artifactOwners = new Map<string, Omit<ArtifactOwnerRecord, "artifactId">>();

  private getArtifactMetadataMap(): Record<string, ResolvedArtifactMetadata> {
    const out: Record<string, ResolvedArtifactMetadata> = {};
    for (const [artifactId, owner] of this.artifactOwners.entries()) {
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
      version: 2,
      instanceId: this.instanceId,
      batches: [...this.batches.values()].map((b) => structuredClone(b)),
      idempotencyIndex: [...this.idempotencyIndex.entries()].map(([key, v]) => ({ key, ...v })),
      intentIndex: [...this.intentIndex.entries()].map(([key, v]) => ({ key, ...v })),
      artifactOwners: [...this.artifactOwners.entries()].map(([artifactId, v]) => ({ artifactId, ...v })),
    };
  }

  /**
   * Restores a snapshot. Version-1 snapshots (written before Deer Studio became free and
   * single-user) are migrated: their batches, artifacts and dedupe indexes are kept, while
   * tenants, quotes, approvals and ledger rows are dropped.
   */
  importSnapshot(raw: unknown): void {
    const snap = raw as (Omit<Partial<SerializedGatewaySnapshot>, "version"> & { version?: number }) | null;
    if (!snap || (snap.version !== 1 && snap.version !== 2)) return;
    const legacy = snap.version === 1;
    if (snap.instanceId) this.instanceId = snap.instanceId;

    this.batches = new Map(
      (snap.batches ?? []).map((b) => {
        const batch = legacy ? migrateLegacyBatch(b) : structuredClone(b);
        return [batch.batchId, batch];
      }),
    );
    const stripTenant = (key: string) => (legacy ? key.replace(/^[^:]+::/, "") : key);
    this.idempotencyIndex = new Map(
      (snap.idempotencyIndex ?? []).map((r) => [stripTenant(r.key), { batchId: r.batchId, requestDigest: r.requestDigest }]),
    );
    this.intentIndex = new Map(
      (snap.intentIndex ?? []).map((r) => [stripTenant(r.key), { batchId: r.batchId, requestDigest: r.requestDigest }]),
    );
    this.artifactOwners = new Map(
      (snap.artifactOwners ?? []).map((r) => [
        r.artifactId,
        {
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

  getBatch(batchId: string): AcceptedBatch | null {
    const b = this.batches.get(batchId);
    return b ? structuredClone(b) : null;
  }

  /**
   * Atomic acceptance: replays the original batch for a known idempotency key or execution
   * intent, then plans the request, refuses overlapping in-flight work, and records the jobs
   * before any (simulated) inference starts.
   */
  submitBatch(params: {
    graph: CanvasGraph;
    idempotencyKey: string;
    executionIntentId?: string;
    nodeIds: string[];
    enhanceSpecs?: Record<string, StandaloneEnhanceSpec>;
    now?: number;
    chaosMode?: ChaosMode;
  }): { ok: true; batch: AcceptedBatch } | { ok: false; error: SubmitBatchError } {
    const now = params.now ?? Date.now();
    const opKey = `batch::${params.idempotencyKey}`;

    const artifactMetadata = this.getArtifactMetadataMap();
    const requestDigest = computeBatchRequestDigest({
      graph: params.graph,
      nodeIds: params.nodeIds,
      enhanceSpecs: params.enhanceSpecs,
      artifactMetadata,
    });

    // 1. Idempotency check FIRST (depends ONLY on frozen inputs)
    const existingIdem = this.idempotencyIndex.get(opKey);
    if (existingIdem) {
      if (existingIdem.requestDigest !== requestDigest) {
        return {
          ok: false,
          error: {
            status: 409,
            code: "IDEMPOTENCY_CONFLICT",
            message: "同一幂等键被用于不同输入参数，已拒绝执行以防重复生成。",
          },
        };
      }
      return { ok: true, batch: structuredClone(this.batches.get(existingIdem.batchId)!) };
    }

    const intentId = params.executionIntentId?.trim() || this.nextUid("intent");
    const existingIntent = this.intentIndex.get(intentId);
    if (existingIntent) {
      if (existingIntent.requestDigest !== requestDigest) {
        return {
          ok: false,
          error: {
            status: 409,
            code: "IDEMPOTENCY_CONFLICT",
            message: "同一执行意图被用于不同输入参数，已拒绝以防重复生成。",
          },
        };
      }
      const priorBatch = this.batches.get(existingIntent.batchId)!;
      this.idempotencyIndex.set(opKey, { batchId: priorBatch.batchId, requestDigest });
      return { ok: true, batch: structuredClone(priorBatch) };
    }

    // 2. Plan routes and validate inputs
    const planned = planBatch({
      graph: params.graph,
      nodeIds: params.nodeIds,
      enhanceSpecs: params.enhanceSpecs,
      artifactMetadata,
      capabilities: this.capabilities,
    });
    if (!planned.ok) {
      return { ok: false, error: planErrorToSubmitError(planned.error) };
    }

    // 3. One in-flight job per node
    for (const item of planned.plan.items) {
      for (const existingBatch of this.batches.values()) {
        if (existingBatch.projectId !== params.graph.projectId) continue;
        for (const existingJob of existingBatch.jobs) {
          if (existingJob.nodeId !== item.nodeId) continue;
          if (existingJob.status === "queued" || existingJob.status === "running") {
            return {
              ok: false,
              error: {
                status: 409,
                code: "OVERLAPPING_INFLIGHT_JOB",
                existingBatchId: existingBatch.batchId,
                nodeId: item.nodeId,
                message: `镜头「${item.nodeTitle}」已有进行中的任务 (${existingJob.jobId})，请等它完成后再重新生成。`,
              },
            };
          }
        }
      }
      if (item.sourceArtifactId && !this.artifactOwners.has(item.sourceArtifactId)) {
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
    }

    const batchId = this.nextUid("bat");
    const jobs: AcceptedBatch["jobs"] = planned.plan.items.map((item) => ({
      jobId: this.nextUid(`h3_${item.op}`),
      upstreamId: this.nextUid("up"), // Globally unique & persisted immediately on acceptance!
      nodeId: item.nodeId,
      nodeAlias: item.nodeAlias,
      op: item.op,
      status: "queued",
      resolvedRoute: item.resolvedRoute,
      resolvedModel: item.resolvedModel,
      routeChangeReason: item.routeChangeReason,
      inputDigest: item.inputDigest,
      sourceArtifactId: item.sourceArtifactId,
      durationSec: item.durationSec,
      aspectRatio: item.aspectRatio,
      enhanceMode: item.enhanceMode,
      artifactIds: item.sourceArtifactId ? { orig: item.sourceArtifactId } : {},
    }));

    const batch: AcceptedBatch = {
      batchId,
      executionIntentId: intentId,
      projectId: params.graph.projectId,
      idempotencyKey: params.idempotencyKey,
      requestDigest,
      jobs,
      createdAt: now,
    };

    this.batches.set(batchId, batch);
    this.idempotencyIndex.set(opKey, { batchId, requestDigest });
    this.intentIndex.set(intentId, { batchId, requestDigest });

    // Chaos drill: simulate a network drop AFTER the gateway has atomically accepted the batch.
    if (params.chaosMode === "drop_receipt_after_accept") {
      return {
        ok: false,
        error: {
          status: 503,
          code: "RECEIPT_DROPPED_SIMULATED",
          existingBatchId: batchId,
          message: "模拟网络中断：网关已受理该批次，但客户端未收到回执。请走核对接口恢复原单，切勿换键重发。",
        },
      };
    }

    return { ok: true, batch: structuredClone(batch) };
  }

  /** Equivalent of `POST /api/jobs/resolve`: recovers the original batch for an idempotency key. */
  resolveByIdempotency(params: {
    op: "batch";
    idempotencyKey: string;
  }): { found: true; batch: AcceptedBatch } | { found: false } {
    const rec = this.idempotencyIndex.get(`${params.op}::${params.idempotencyKey}`);
    if (!rec) return { found: false };
    const batch = this.batches.get(rec.batchId);
    if (!batch) return { found: false };
    return { found: true, batch: structuredClone(batch) };
  }

  /**
   * Completes all jobs in an accepted batch under the chosen simulation mode,
   * creating immutable orig & enhanced artifacts.
   */
  completeBatch(
    batchId: string,
    chaosMode: ChaosMode = "normal",
  ): AcceptedBatch | null {
    const batch = this.batches.get(batchId);
    if (!batch) return null;

    batch.jobs.forEach((job, idx) => {
      if (job.status === "succeeded" || job.status === "failed") return;

      // Partial batch failure: last job in multi-job batch fails cleanly
      if (chaosMode === "partial_batch_fail" && batch.jobs.length > 1 && idx === batch.jobs.length - 1) {
        job.status = "failed";
        job.error = "模拟算力节点偶发失败：其余成功片段可直接复用，失败的镜头可单独重新生成。";
        return;
      }

      // Standalone enhance-only job: NEVER regenerate original artifactId! Preserve exact orig!
      if (job.op === "enhance" && job.sourceArtifactId) {
        const origOwner = this.artifactOwners.get(job.sourceArtifactId);
        const origUrl = origOwner?.url ?? "/samples/ab_orig_draft.jpg";
        job.artifactIds.orig = job.sourceArtifactId;
        job.previewUrls = { orig: origUrl };

        if (chaosMode === "enhance_fail_keep_orig") {
          job.status = "succeeded";
          job.error = "原片保持不变；本次单独精修失败，可稍后重试。";
          return;
        }

        const enhId = `art_enh_${job.jobId}`;
        this.artifactOwners.set(enhId, {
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
        job.status = "succeeded";
        return;
      }

      const sampleUrl = SAMPLE_STILLS[idx % SAMPLE_STILLS.length]!;
      const origUrl = job.op === "image" ? sampleUrl : "/samples/ab_orig_draft.jpg";
      const origId = `art_orig_${job.jobId}`;
      this.artifactOwners.set(origId, {
        mediaKind: job.op === "image" ? "image" : "video",
        variant: "orig",
        durationSec: job.durationSec,
        aspectRatio: job.aspectRatio,
        sourceNodeId: job.nodeId,
        label: `${job.nodeAlias} 原片`,
        url: origUrl,
      });
      job.artifactIds.orig = origId;
      job.previewUrls = { orig: origUrl };

      if (job.enhanceMode !== "none") {
        if (chaosMode === "enhance_fail_keep_orig") {
          // The original stays immutable & usable even though enhancement failed.
          job.status = "succeeded";
          job.error = "原片生成成功并已保留；精修阶段失败，可稍后单独补精修。";
          return;
        }
        const enhId = `art_enh_${job.jobId}`;
        this.artifactOwners.set(enhId, {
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

      job.status = "succeeded";
    });

    return structuredClone(batch);
  }
}

/** Strips tenant, approval, price and fee fields from a batch saved by an older version. */
function migrateLegacyBatch(raw: unknown): AcceptedBatch {
  type LegacyJob = Omit<AcceptedBatch["jobs"][number], "enhanceMode"> & {
    enhanceMode?: AcceptedBatch["jobs"][number]["enhanceMode"];
    reservations?: Array<{ feeKind?: string }>;
  };
  const b = raw as Omit<AcceptedBatch, "jobs"> & { jobs?: LegacyJob[] };
  return {
    batchId: b.batchId,
    executionIntentId: b.executionIntentId,
    projectId: b.projectId,
    idempotencyKey: b.idempotencyKey,
    requestDigest: b.requestDigest,
    createdAt: b.createdAt,
    jobs: (b.jobs ?? []).map((j) => ({
      jobId: j.jobId,
      upstreamId: j.upstreamId,
      nodeId: j.nodeId,
      nodeAlias: j.nodeAlias,
      op: j.op,
      status: j.status,
      resolvedRoute: j.resolvedRoute,
      resolvedModel: j.resolvedModel,
      inputDigest: j.inputDigest,
      sourceArtifactId: j.sourceArtifactId,
      durationSec: j.durationSec,
      aspectRatio: j.aspectRatio,
      // Older batches marked enhancement by carrying an "enhance" fee reservation.
      enhanceMode:
        j.enhanceMode ?? (j.reservations?.some((r) => r.feeKind === "enhance") || j.op === "enhance" ? "4k" : "none"),
      mergeJobId: j.mergeJobId,
      artifactIds: j.artifactIds ?? {},
      previewUrls: j.previewUrls,
      error: j.error,
    })),
  };
}
