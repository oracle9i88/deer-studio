import {
  MockStudioGateway,
  type AcceptedBatch,
  type CanvasGraph,
  type ChaosMode,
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
    // (guarantees completions NEVER vanish on page reload!)
    const now = Date.now();
    let scheduleDirty = false;
    const remaining: StoredGatewayStateRow["pendingJobsSchedule"] = [];
    for (const item of schedule) {
      if (now >= item.completeAt) {
        gw.completeBatch(item.batchId, item.chaosMode);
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

/** A fresh execution intent for one generate click (shared by the batch's idempotency key). */
export function newExecutionIntentId(): string {
  return (
    "exec_" +
    (typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID().replace(/-/g, "").slice(0, 14)
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`)
  );
}

/** Offline simulated backend persisted in IndexedDB (used when no BFF is reachable). */
export const persistentGateway = {
  async getInstanceId(): Promise<string> {
    return withGatewayTx(async (gw) => ({
      result: gw.instanceId,
      mutate: false,
    }));
  },

  async submitBatch(params: {
    graph: CanvasGraph;
    executionIntentId: string;
    idempotencyKey: string;
    nodeIds: string[];
    enhanceSpecs?: Record<string, StandaloneEnhanceSpec>;
    chaosMode: ChaosMode;
  }): Promise<{ ok: true; batch: AcceptedBatch } | { ok: false; error: SubmitBatchError }> {
    type SubmitResult = { ok: true; batch: AcceptedBatch } | { ok: false; error: SubmitBatchError };
    return withGatewayTx<SubmitResult>(async (gw, schedule) => {
      const now = Date.now();
      const subRes = gw.submitBatch({
        graph: params.graph,
        idempotencyKey: params.idempotencyKey,
        executionIntentId: params.executionIntentId,
        nodeIds: params.nodeIds,
        enhanceSpecs: params.enhanceSpecs,
        chaosMode: params.chaosMode,
        now,
      });

      if (!subRes.ok) {
        // Even if the receipt dropped after accept, the batch WAS accepted and will complete.
        if (subRes.error.code === "RECEIPT_DROPPED_SIMULATED") {
          const resolved = gw.resolveByIdempotency({ op: "batch", idempotencyKey: params.idempotencyKey });
          if (resolved.found && !schedule.some((s) => s.batchId === resolved.batch.batchId)) {
            schedule.push({ batchId: resolved.batch.batchId, chaosMode: "normal", completeAt: now + 850 });
          }
          return { result: { ok: false as const, error: subRes.error }, mutate: true };
        }
        return { result: { ok: false as const, error: subRes.error }, mutate: false };
      }

      if (!schedule.some((s) => s.batchId === subRes.batch.batchId)) {
        const allTerminal = subRes.batch.jobs.every((j) => j.status === "succeeded" || j.status === "failed");
        if (!allTerminal) {
          schedule.push({ batchId: subRes.batch.batchId, chaosMode: params.chaosMode, completeAt: now + 850 });
        }
      }
      return { result: { ok: true as const, batch: subRes.batch }, mutate: true };
    });
  },

  /**
   * Pure read/query reconciliation distinguishing:
   * - `{ ok: true, found: true, batch }` (authoritatively accepted)
   * - `{ ok: true, found: false }` (authoritatively never accepted)
   * - `{ ok: false, error }` (query failed -> caller MUST keep `unknown`!)
   */
  async resolveByIdempotency(params: {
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

  async getBatch(batchId: string): Promise<AcceptedBatch | null> {
    return withGatewayTx(async (gw) => ({
      result: gw.getBatch(batchId),
      mutate: false,
    }));
  },
};
