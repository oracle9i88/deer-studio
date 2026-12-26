import {
  MockStudioGateway,
  stableDigest,
  type AcceptedBatch,
  type ApprovalRecord,
  type CanvasGraph,
  type ChaosMode,
  type LedgerEntry,
  type QuoteError,
  type ServerQuote,
  type StandaloneEnhanceSpec,
  type SubmitBatchError,
} from "@deer-studio/core";
import { studioDb, type StoredGatewayStateRow } from "./db";

const LOCK_NAME = "deer_studio_persistent_gateway_tx";
const SYNC_CHANNEL = "deer_studio_gateway_sync_v1";

type SyncListener = () => void;
const listeners = new Set<SyncListener>();

let bc: BroadcastChannel | null = null;
if (typeof BroadcastChannel !== "undefined") {
  bc = new BroadcastChannel(SYNC_CHANNEL);
  bc.onmessage = () => {
    for (const fn of listeners) fn();
  };
}

export function subscribeGatewaySync(fn: SyncListener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function notifyOtherTabs() {
  try {
    bc?.postMessage({ type: "gateway_updated", at: Date.now() });
  } catch {
    // Ignore BroadcastChannel errors in restricted contexts
  }
}

async function withGatewayTx<T>(
  fn: (
    gw: MockStudioGateway,
    schedule: StoredGatewayStateRow["pendingJobsSchedule"],
  ) => Promise<{ result: T; mutate: boolean }>,
): Promise<T> {
  const exec = async () => {
    const gw = new MockStudioGateway();
    const row = await studioDb.gatewayState.get("singleton");
    const schedule = row ? structuredClone(row.pendingJobsSchedule) : [];
    if (row) {
      gw.importSnapshot(row.snapshot);
    }

    // Advance any simulated server-side batches whose completion deadline has passed
    // (guarantees completions NEVER vanish on page reload or tenant switch!)
    const now = Date.now();
    let scheduleDirty = false;
    const remaining: StoredGatewayStateRow["pendingJobsSchedule"] = [];
    for (const item of schedule) {
      if (now >= item.completeAt) {
        gw.completeBatch(item.batchId, item.chaosMode, now);
        scheduleDirty = true;
      } else {
        remaining.push(item);
      }
    }

    const { result, mutate } = await fn(gw, remaining);
    if (mutate || scheduleDirty || !row) {
      await studioDb.gatewayState.put({
        id: "singleton",
        snapshot: gw.exportSnapshot(),
        pendingJobsSchedule: remaining,
        updatedAt: Date.now(),
      });
      if (mutate || scheduleDirty) notifyOtherTabs();
    }
    return result;
  };

  if (typeof navigator !== "undefined" && navigator.locks?.request) {
    return navigator.locks.request(LOCK_NAME, exec);
  }
  return exec();
}

/**
 * Returns or creates a stable persistent executionIntentId for (tenantId, projectId, nodeIds, inputDigests)
 * so two open tabs confirming the SAME unchanged scope share one execution intent and never double-charge.
 * Passing `forceNew = true` (explicit user "再生成" button) generates a fresh intent!
 */
export async function getOrCreateExecutionIntent(params: {
  tenantId: string;
  projectId: string;
  quote: ServerQuote;
  forceNew?: boolean;
}): Promise<string> {
  const scopeHash = stableDigest({
    contentRevision: params.quote.contentRevision,
    items: params.quote.items
      .map((i) => ({
        n: i.nodeId,
        op: i.op,
        d: i.inputDigest,
        r: i.resolvedRoute,
        src: i.sourceArtifactId ?? null,
      }))
      .sort((a, b) => a.n.localeCompare(b.n)),
  });
  const intentKey = `${params.tenantId}::${params.projectId}::${scopeHash}`;
  const exec = async () => {
    if (!params.forceNew) {
      const existing = await studioDb.executionIntents.get(intentKey);
      if (existing) return existing.executionIntentId;
    }
    const freshId =
      "exec_" +
      (typeof crypto !== "undefined" && crypto.randomUUID
        ? crypto.randomUUID().replace(/-/g, "").slice(0, 14)
        : Date.now().toString(36));
    await studioDb.executionIntents.put({
      intentKey,
      executionIntentId: freshId,
      tenantId: params.tenantId,
      projectId: params.projectId,
      createdAt: Date.now(),
    });
    return freshId;
  };
  if (typeof navigator !== "undefined" && navigator.locks?.request) {
    return navigator.locks.request(`${LOCK_NAME}_intent`, exec);
  }
  return exec();
}

export const persistentGateway = {
  async getInstanceId(): Promise<string> {
    return withGatewayTx(async (gw) => ({
      result: gw.instanceId,
      mutate: false,
    }));
  },

  async getTenantUsage(tenantId: string) {
    return withGatewayTx(async (gw) => ({
      result: gw.getTenantUsage(tenantId),
      mutate: false,
    }));
  },

  async getLedger(tenantId: string): Promise<LedgerEntry[]> {
    return withGatewayTx(async (gw) => ({
      result: gw.getLedger(tenantId),
      mutate: false,
    }));
  },

  async createQuote(params: {
    graph: CanvasGraph;
    nodeIds: string[];
    tenantId: string;
    enhanceSpecs?: Record<string, StandaloneEnhanceSpec>;
  }): Promise<{ ok: true; quote: ServerQuote } | { ok: false; error: QuoteError }> {
    return withGatewayTx(async (gw) => {
      const res = gw.createQuote(params);
      return { result: res, mutate: res.ok };
    });
  },

  /**
   * Single transactional Approve + Submit so no double-approval race can occur
   * across re-entrant clicks or multiple open tabs sharing an executionIntentId.
   */
  async approveAndSubmitBatch(params: {
    graph: CanvasGraph;
    quoteId: string;
    quoteToken: string;
    tenantId: string;
    executionIntentId: string;
    idempotencyKey: string;
    nodeIds: string[];
    enhanceSpecs?: Record<string, StandaloneEnhanceSpec>;
    chaosMode: ChaosMode;
  }): Promise<
    | { ok: true; approval: ApprovalRecord; batch: AcceptedBatch }
    | { ok: false; error: SubmitBatchError; approval?: ApprovalRecord }
  > {
    type ApproveAndSubmitResult =
      | { ok: true; approval: ApprovalRecord; batch: AcceptedBatch }
      | { ok: false; error: SubmitBatchError; approval?: ApprovalRecord };
    return withGatewayTx<ApproveAndSubmitResult>(async (gw, schedule) => {
      const now = Date.now();
      const aprRes = gw.approveQuote({
        quoteId: params.quoteId,
        tenantId: params.tenantId,
        executionIntentId: params.executionIntentId,
        now,
      });
      if (!aprRes.ok) {
        return { result: { ok: false as const, error: aprRes.error }, mutate: false };
      }

      const subRes = gw.submitBatch({
        graph: params.graph,
        tenantId: params.tenantId,
        approvalId: aprRes.approval.approvalId,
        quoteToken: params.quoteToken,
        idempotencyKey: params.idempotencyKey,
        executionIntentId: params.executionIntentId,
        nodeIds: params.nodeIds,
        enhanceSpecs: params.enhanceSpecs,
        chaosMode: params.chaosMode,
        now,
      });

      // Even if HTTP receipt dropped after accept, the server-side batch WAS accepted and will complete!
      if (!subRes.ok) {
        if (subRes.error.code === "RECEIPT_DROPPED_SIMULATED") {
          const resolved = gw.resolveByIdempotency({
            tenantId: params.tenantId,
            op: "batch",
            idempotencyKey: params.idempotencyKey,
          });
          if (resolved.found && !schedule.some((s) => s.batchId === resolved.batch.batchId)) {
            // Note: drop_receipt_after_accept completes normally on the server after 850ms!
            schedule.push({
              batchId: resolved.batch.batchId,
              chaosMode: "normal",
              completeAt: now + 850,
            });
          }
          return {
            result: { ok: false as const, error: subRes.error, approval: aprRes.approval },
            mutate: true,
          };
        }
        return { result: { ok: false as const, error: subRes.error }, mutate: true };
      }

      if (!schedule.some((s) => s.batchId === subRes.batch.batchId)) {
        const allTerminal = subRes.batch.jobs.every((j) => j.status === "succeeded" || j.status === "failed");
        if (!allTerminal) {
          schedule.push({
            batchId: subRes.batch.batchId,
            chaosMode: params.chaosMode,
            completeAt: now + 850,
          });
        }
      }
      return {
        result: { ok: true as const, approval: aprRes.approval, batch: subRes.batch },
        mutate: true,
      };
    });
  },

  /**
   * Pure read/query reconciliation distinguishing:
   * - `{ ok: true, found: true, batch }` (authoritatively accepted)
   * - `{ ok: true, found: false }` (authoritatively never accepted)
   * - `{ ok: false, error }` (query failed -> caller MUST keep `unknown`!)
   */
  async resolveByIdempotency(params: {
    tenantId: string;
    op: "batch";
    idempotencyKey: string;
  }): Promise<
    | { ok: true; found: true; batch: AcceptedBatch }
    | { ok: true; found: false }
    | { ok: false; error: string }
  > {
    try {
      const res = await withGatewayTx(async (gw) => ({
        result: gw.resolveByIdempotency(params),
        mutate: false,
      }));
      return res.found ? { ok: true, found: true, batch: res.batch } : { ok: true, found: false };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : "核对查询失败，状态仍未知" };
    }
  },

  async getBatch(tenantId: string, batchId: string): Promise<AcceptedBatch | null> {
    return withGatewayTx(async (gw) => ({
      result: gw.getBatch(tenantId, batchId),
      mutate: false,
    }));
  },

  async verifyArtifactAccess(tenantId: string, artifactIds: string[]) {
    return withGatewayTx(async (gw) => ({
      result: gw.verifyArtifactAccess(tenantId, artifactIds),
      mutate: false,
    }));
  },
};
