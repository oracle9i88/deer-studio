import type {
  AcceptedBatch,
  ApprovalRecord,
  CanvasGraph,
  ChaosMode,
  LedgerEntry,
  QuoteError,
  ServerQuote,
  StandaloneEnhanceSpec,
  SubmitBatchError,
} from "@deer-studio/core";
import { persistentGateway, subscribeGatewaySync } from "./persistentGateway";

export type GatewayTransportMode = "sqlite-bff" | "local-indexeddb";

const BFF_SYNC_CHANNEL = "deer_studio_bff_sync_v1";
let bffChannel: BroadcastChannel | null = null;
const bffListeners = new Set<() => void>();

if (typeof BroadcastChannel !== "undefined") {
  bffChannel = new BroadcastChannel(BFF_SYNC_CHANNEL);
  bffChannel.onmessage = () => {
    for (const fn of bffListeners) fn();
  };
}

function notifyTabs() {
  try {
    bffChannel?.postMessage({ type: "bff_updated", at: Date.now() });
  } catch {
    // ignore
  }
}

export function subscribeStudioGatewaySync(fn: () => void): () => void {
  const unsubLocal = subscribeGatewaySync(fn);
  bffListeners.add(fn);
  return () => {
    unsubLocal();
    bffListeners.delete(fn);
  };
}

// Offline M1b demo Bearer tokens (NEVER real production credentials!)
function demoBearerForTenant(tenantId: string): string {
  return tenantId === "tenant_beta" ? "sk-deer-beta-demo" : "sk-deer-alpha-demo";
}

let activeMode: GatewayTransportMode = "local-indexeddb";
let probePromise: Promise<GatewayTransportMode> | null = null;

/**
 * Probes same-origin `/api/health` (proxied by Vite dev/preview to local SQLite BFF on :8787).
 * Uses real SQLite BFF automatically whenever available; falls back cleanly to local IndexedDB
 * persistent mock ONLY when no BFF server is running (e.g., standalone static preview).
 */
export async function detectGatewayTransport(force = false): Promise<GatewayTransportMode> {
  if (probePromise && !force) return probePromise;
  probePromise = (async () => {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 800);
      const res = await fetch("/api/health", { signal: ctrl.signal });
      clearTimeout(timer);
      if (res.ok) {
        const data = (await res.json()) as { ok?: boolean; service?: string };
        if (data.ok && data.service === "deer-studio-bff") {
          activeMode = "sqlite-bff";
          return activeMode;
        }
      }
    } catch {
      // BFF not reachable -> keep offline IndexedDB fallback
    }
    activeMode = "local-indexeddb";
    return activeMode;
  })();
  return probePromise;
}

export function getGatewayTransportMode(): GatewayTransportMode {
  return activeMode;
}

async function bffFetch<T>(
  tenantId: string,
  path: string,
  init: RequestInit = {},
): Promise<{ status: number; data: T }> {
  const res = await fetch(path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${demoBearerForTenant(tenantId)}`,
      ...(init.headers ?? {}),
    },
  });
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

export const studioGateway = {
  async getTenantUsage(tenantId: string) {
    if (activeMode === "sqlite-bff") {
      const { data } = await bffFetch<{
        ok: boolean;
        usage: Awaited<ReturnType<typeof persistentGateway.getTenantUsage>>;
      }>(tenantId, "/api/usage");
      if (data.ok && data.usage) return data.usage;
    }
    return persistentGateway.getTenantUsage(tenantId);
  },

  async getLedger(tenantId: string): Promise<LedgerEntry[]> {
    if (activeMode === "sqlite-bff") {
      const { data } = await bffFetch<{ ok: boolean; entries: LedgerEntry[] }>(
        tenantId,
        "/api/ledger",
      );
      if (data.ok && Array.isArray(data.entries)) return data.entries;
    }
    return persistentGateway.getLedger(tenantId);
  },

  async createQuote(params: {
    graph: CanvasGraph;
    nodeIds: string[];
    tenantId: string;
    enhanceSpecs?: Record<string, StandaloneEnhanceSpec>;
  }): Promise<{ ok: true; quote: ServerQuote } | { ok: false; error: QuoteError }> {
    if (activeMode === "sqlite-bff") {
      const { data } = await bffFetch<
        { ok: true; quote: ServerQuote } | { ok: false; error: QuoteError }
      >(params.tenantId, "/api/quote", {
        method: "POST",
        body: JSON.stringify({
          graph: params.graph,
          nodeIds: params.nodeIds,
          enhanceSpecs: params.enhanceSpecs,
        }),
      });
      return data;
    }
    return persistentGateway.createQuote(params);
  },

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
    if (activeMode === "sqlite-bff") {
      const apr = await bffFetch<
        { ok: true; approval: ApprovalRecord } | { ok: false; error: SubmitBatchError }
      >(params.tenantId, "/api/approvals", {
        method: "POST",
        body: JSON.stringify({
          quoteId: params.quoteId,
          executionIntentId: params.executionIntentId,
        }),
      });
      if (!apr.data.ok) {
        return { ok: false, error: apr.data.error };
      }
      const sub = await bffFetch<
        { ok: true; batch: AcceptedBatch } | { ok: false; error: SubmitBatchError }
      >(params.tenantId, "/api/batches", {
        method: "POST",
        body: JSON.stringify({
          graph: params.graph,
          approvalId: apr.data.approval.approvalId,
          quoteToken: params.quoteToken,
          idempotencyKey: params.idempotencyKey,
          executionIntentId: params.executionIntentId,
          nodeIds: params.nodeIds,
          enhanceSpecs: params.enhanceSpecs,
          chaosMode: params.chaosMode,
        }),
      });
      notifyTabs();
      if (!sub.data.ok) {
        return { ok: false, error: sub.data.error, approval: apr.data.approval };
      }
      return { ok: true, approval: apr.data.approval, batch: sub.data.batch };
    }
    return persistentGateway.approveAndSubmitBatch(params);
  },

  async resolveByIdempotency(params: {
    tenantId: string;
    op: "batch";
    idempotencyKey: string;
  }): Promise<
    | { ok: true; found: true; batch: AcceptedBatch }
    | { ok: true; found: false }
    | { ok: false; error: string }
  > {
    if (activeMode === "sqlite-bff") {
      try {
        const { status, data } = await bffFetch<
          { ok: true; found: true; batch: AcceptedBatch } | { ok: true; found: false } | { ok: false; message?: string }
        >(params.tenantId, "/api/jobs/resolve", {
          method: "POST",
          body: JSON.stringify({ op: params.op, idempotencyKey: params.idempotencyKey }),
        });
        if (status >= 500 || !data.ok) {
          return {
            ok: false,
            error: "message" in data && data.message ? data.message : `BFF 返回 HTTP ${status}`,
          };
        }
        return data.found ? { ok: true, found: true, batch: data.batch } : { ok: true, found: false };
      } catch (e) {
        return {
          ok: false,
          error: e instanceof Error ? e.message : "无法连接到本地 SQLite BFF",
        };
      }
    }
    return persistentGateway.resolveByIdempotency(params);
  },

  async getBatch(tenantId: string, batchId: string): Promise<AcceptedBatch | null> {
    if (activeMode === "sqlite-bff") {
      const { status, data } = await bffFetch<{ ok: boolean; batch?: AcceptedBatch }>(
        tenantId,
        `/api/batches/${encodeURIComponent(batchId)}`,
      );
      if (status === 200 && data.ok && data.batch) return data.batch;
      return null;
    }
    return persistentGateway.getBatch(tenantId, batchId);
  },

  async verifyArtifactAccess(
    tenantId: string,
    artifactIds: string[],
  ): Promise<{ ok: true } | { ok: false; code: string; message: string }> {
    if (activeMode === "sqlite-bff") {
      const { status, data } = await bffFetch<{ ok: boolean; code?: string; message?: string }>(
        tenantId,
        "/api/merge/jobs",
        {
          method: "POST",
          body: JSON.stringify({
            projectId: "guard_check",
            idempotencyKey: `idem_guard_${Date.now().toString(36)}`,
            executionIntentId: `intent_guard_${Date.now().toString(36)}`,
            clips: artifactIds.map((id, i) => ({
              clipId: `guard_${i}`,
              artifactId: id,
              artifactVariant: "orig",
              trimStartSec: 0,
              trimEndSec: 5,
            })),
          }),
        },
      );
      if (status === 404 || !data.ok) {
        return {
          ok: false,
          code: data.code ?? "MEDIA_UNAVAILABLE",
          message: data.message ?? "所选素材不可用或无权访问。",
        };
      }
      return { ok: true };
    }
    return persistentGateway.verifyArtifactAccess(tenantId, artifactIds);
  },
};
