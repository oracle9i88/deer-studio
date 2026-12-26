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
import { isCustomerBetaMode } from "./appMode";
import { studioDb } from "./db";
import {
  evaluateLedgerAffinityForReconcile,
  resolveModeWhenHealthFails,
  type GatewayTransportMode,
  type LedgerEnv,
} from "./ledgerAffinity";
import { persistentGateway, subscribeGatewaySync } from "./persistentGateway";

export type { GatewayTransportMode, LedgerEnv };

export interface ActiveLedgerInfo {
  mode: GatewayTransportMode;
  env: LedgerEnv;
  ledgerInstanceId: string | null;
  lastKnownBffInstanceId: string | null;
  lastReachableAt: number | null;
  error?: string;
}

export interface UsageFetchResult {
  ok: boolean;
  usage: Awaited<ReturnType<typeof persistentGateway.getTenantUsage>> | null;
  cachedAt: number | null;
  stale: boolean;
  error?: string;
}

const BFF_SYNC_CHANNEL = "deer_studio_bff_sync_v1";
const META_LAST_BFF_KEY = "last_bff_ledger_v1";

let bffChannel: BroadcastChannel | null = null;
const bffListeners = new Set<() => void>();

if (typeof BroadcastChannel !== "undefined") {
  bffChannel = new BroadcastChannel(BFF_SYNC_CHANNEL);
  bffChannel.onmessage = () => {
    for (const fn of bffListeners) fn();
  };
}

export function notifyStudioTabs() {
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

let activeLedger: ActiveLedgerInfo = {
  mode: "local-demo",
  env: "local-demo",
  ledgerInstanceId: null,
  lastKnownBffInstanceId: null,
  lastReachableAt: null,
};

async function readLastBffMeta(): Promise<{ ledgerInstanceId: string; lastSeenAt: number } | null> {
  try {
    const row = await studioDb.meta.get(META_LAST_BFF_KEY);
    if (row && row.value && typeof (row.value as { ledgerInstanceId?: unknown }).ledgerInstanceId === "string") {
      return row.value as { ledgerInstanceId: string; lastSeenAt: number };
    }
  } catch {
    // ignore
  }
  return null;
}

async function writeLastBffMeta(ledgerInstanceId: string, now = Date.now()): Promise<void> {
  try {
    await studioDb.meta.put({
      key: META_LAST_BFF_KEY,
      value: { ledgerInstanceId, lastSeenAt: now },
      updatedAt: now,
    });
  } catch {
    // ignore
  }
}

async function readCachedUsage(
  tenantId: string,
): Promise<{ usage: Awaited<ReturnType<typeof persistentGateway.getTenantUsage>>; fetchedAt: number } | null> {
  try {
    const row = await studioDb.meta.get(`cached_usage_${tenantId}`);
    if (row && row.value) {
      return row.value as {
        usage: Awaited<ReturnType<typeof persistentGateway.getTenantUsage>>;
        fetchedAt: number;
      };
    }
  } catch {
    // ignore
  }
  return null;
}

async function writeCachedUsage(
  tenantId: string,
  usage: Awaited<ReturnType<typeof persistentGateway.getTenantUsage>>,
  now = Date.now(),
): Promise<void> {
  try {
    await studioDb.meta.put({
      key: `cached_usage_${tenantId}`,
      value: { usage, fetchedAt: now },
      updatedAt: now,
    });
  } catch {
    // ignore
  }
}

async function hasAnyBffBoundRuns(): Promise<boolean> {
  try {
    const all = await studioDb.runs.toArray();
    return all.some((r) => r.ledgerEnv === "sqlite-bff");
  } catch {
    return false;
  }
}

async function probeBffHealthOnce(timeoutMs = 1500): Promise<{
  ok: true;
  ledgerInstanceId: string;
} | { ok: false; error: string }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch("/api/health", { signal: ctrl.signal, cache: "no-store" });
    clearTimeout(timer);
    if (!res.ok) {
      return { ok: false, error: `健康检查返回 HTTP ${res.status}` };
    }
    const data = (await res.json()) as {
      ok?: boolean;
      service?: string;
      ledgerInstanceId?: string;
    };
    if (data.ok && data.service === "deer-studio-bff" && data.ledgerInstanceId) {
      return { ok: true, ledgerInstanceId: data.ledgerInstanceId };
    }
    return { ok: false, error: "健康检查响应缺少账本实例标识" };
  } catch (e) {
    clearTimeout(timer);
    return { ok: false, error: e instanceof Error ? e.message : "无法连接到本地 SQLite BFF" };
  }
}

/**
 * Codex P0-1 Invariant:
 * Probes `/api/health`. If this browser has EVER connected to SQLite BFF OR has ANY BFF-bound
 * order in IndexedDB, a failed health check transitions strictly to `bff-unreachable` —
 * NEVER silently switching to the isolated `local-demo` IndexedDB ledger!
 */
export async function detectGatewayTransport(): Promise<ActiveLedgerInfo> {
  const now = Date.now();

  // Customer Beta APK / offline trial flavor NEVER probes 127.0.0.1 / /api/health!
  // Starts immediately in isolated local-demo mode so Airplane Mode works with 0 network calls.
  if (isCustomerBetaMode()) {
    const demoId = await persistentGateway.getInstanceId();
    activeLedger = {
      mode: "local-demo",
      env: "local-demo",
      ledgerInstanceId: demoId,
      lastKnownBffInstanceId: null,
      lastReachableAt: now,
    };
    return { ...activeLedger };
  }

  const probe = await probeBffHealthOnce(1600);
  if (probe.ok) {
    await writeLastBffMeta(probe.ledgerInstanceId, now);
    activeLedger = {
      mode: "sqlite-bff",
      env: "sqlite-bff",
      ledgerInstanceId: probe.ledgerInstanceId,
      lastKnownBffInstanceId: probe.ledgerInstanceId,
      lastReachableAt: now,
    };
    return { ...activeLedger };
  }

  const [lastBff, hasBffRuns] = await Promise.all([readLastBffMeta(), hasAnyBffBoundRuns()]);
  const fallbackMode = resolveModeWhenHealthFails({
    hasPreviousBffMeta: Boolean(lastBff),
    hasBffBoundRuns: hasBffRuns,
  });
  if (fallbackMode === "bff-unreachable") {
    activeLedger = {
      mode: "bff-unreachable",
      env: "sqlite-bff",
      ledgerInstanceId: null,
      lastKnownBffInstanceId: lastBff?.ledgerInstanceId ?? null,
      lastReachableAt: lastBff?.lastSeenAt ?? null,
      error: probe.error,
    };
    return { ...activeLedger };
  }

  // Standalone offline static demo mode (never connected to BFF, zero BFF orders)
  const demoId = await persistentGateway.getInstanceId();
  activeLedger = {
    mode: "local-demo",
    env: "local-demo",
    ledgerInstanceId: demoId,
    lastKnownBffInstanceId: null,
    lastReachableAt: now,
  };
  return { ...activeLedger };
}

export function getActiveLedgerInfo(): ActiveLedgerInfo {
  return { ...activeLedger };
}

async function safeBffJsonFetch<T>(
  tenantId: string,
  path: string,
  init: RequestInit = {},
): Promise<{ ok: true; status: number; data: T } | { ok: false; status: number; error: string }> {
  try {
    const res = await fetch(path, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${demoBearerForTenant(tenantId)}`,
        ...(init.headers ?? {}),
      },
    });
    const text = await res.text();
    let parsed: T;
    try {
      parsed = JSON.parse(text) as T;
    } catch {
      return {
        ok: false,
        status: res.status,
        error: `响应正文不完整或非合法 JSON（HTTP ${res.status}）`,
      };
    }
    return { ok: true, status: res.status, data: parsed };
  } catch (e) {
    return {
      ok: false,
      status: 0,
      error: e instanceof Error ? e.message : "网络连接中断",
    };
  }
}

export const studioGateway = {
  async getTenantUsage(tenantId: string): Promise<UsageFetchResult> {
    if (activeLedger.env === "sqlite-bff") {
      if (activeLedger.mode === "bff-unreachable") {
        const cached = await readCachedUsage(tenantId);
        return {
          ok: false,
          usage: cached?.usage ?? null,
          cachedAt: cached?.fetchedAt ?? null,
          stale: true,
          error: activeLedger.error ?? "SQLite 账本暂不可达，已暂停余额同步（离线编辑不受影响）。",
        };
      }
      const res = await safeBffJsonFetch<{
        ok: boolean;
        usage?: Awaited<ReturnType<typeof persistentGateway.getTenantUsage>>;
      }>(tenantId, "/api/usage");
      if (res.ok && res.status === 200 && res.data.ok && res.data.usage) {
        const now = Date.now();
        await writeCachedUsage(tenantId, res.data.usage, now);
        return { ok: true, usage: res.data.usage, cachedAt: now, stale: false };
      }
      // Mark unreachable cleanly — NEVER fall back to IndexedDB mock balance!
      activeLedger = {
        ...activeLedger,
        mode: "bff-unreachable",
        ledgerInstanceId: null,
        error: res.ok ? `获取余额失败 (HTTP ${res.status})` : res.error,
      };
      const cached = await readCachedUsage(tenantId);
      return {
        ok: false,
        usage: cached?.usage ?? null,
        cachedAt: cached?.fetchedAt ?? null,
        stale: true,
        error: activeLedger.error,
      };
    }

    const usage = await persistentGateway.getTenantUsage(tenantId);
    return { ok: true, usage, cachedAt: Date.now(), stale: false };
  },

  async getLedger(tenantId: string): Promise<{ ok: boolean; entries: LedgerEntry[] }> {
    if (activeLedger.env === "sqlite-bff") {
      if (activeLedger.mode === "bff-unreachable") {
        return { ok: false, entries: [] };
      }
      const res = await safeBffJsonFetch<{ ok: boolean; entries?: LedgerEntry[] }>(
        tenantId,
        "/api/ledger",
      );
      if (res.ok && res.status === 200 && res.data.ok && Array.isArray(res.data.entries)) {
        return { ok: true, entries: res.data.entries };
      }
      return { ok: false, entries: [] };
    }
    return { ok: true, entries: await persistentGateway.getLedger(tenantId) };
  },

  async createQuote(params: {
    graph: CanvasGraph;
    nodeIds: string[];
    tenantId: string;
    enhanceSpecs?: Record<string, StandaloneEnhanceSpec>;
  }): Promise<{ ok: true; quote: ServerQuote } | { ok: false; error: QuoteError }> {
    if (activeLedger.env === "sqlite-bff") {
      if (activeLedger.mode === "bff-unreachable") {
        return {
          ok: false,
          error: {
            code: "ROUTE_UNAVAILABLE",
            message: "SQLite 账本暂不可达，无法获取服务端报价。请先恢复连接，离线编辑不受影响。",
          },
        };
      }
      const res = await safeBffJsonFetch<
        { ok: true; quote: ServerQuote } | { ok: false; error?: QuoteError; message?: string }
      >(params.tenantId, "/api/quote", {
        method: "POST",
        body: JSON.stringify({
          graph: params.graph,
          nodeIds: params.nodeIds,
          enhanceSpecs: params.enhanceSpecs,
        }),
      });
      if (!res.ok) {
        activeLedger = { ...activeLedger, mode: "bff-unreachable", ledgerInstanceId: null, error: res.error };
        return {
          ok: false,
          error: { code: "ROUTE_UNAVAILABLE", message: `询价请求失败：${res.error}` },
        };
      }
      if (!res.data.ok) {
        return {
          ok: false,
          error: res.data.error ?? {
            code: "ROUTE_UNAVAILABLE",
            message: res.data.message ?? "服务端询价失败。",
          },
        };
      }
      return { ok: true, quote: res.data.quote };
    }
    return persistentGateway.createQuote(params);
  },

  /**
   * Codex P0-1: Explicitly distinguishes:
   * - `{ ok: true, approval, batch }` (authoritatively accepted & receipt received)
   * - `{ ok: false, uncertainReceipt: true, approval?, error }` (network drop, truncated body, JSON parse error, or 5xx/503 AFTER submit -> caller MUST enter `unknown` recovery state!)
   * - `{ ok: false, uncertainReceipt: false, error }` (authoritative 4xx refusal BEFORE reservation!)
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
    | { ok: false; uncertainReceipt: boolean; error: SubmitBatchError; approval?: ApprovalRecord }
  > {
    if (activeLedger.env === "sqlite-bff") {
      if (activeLedger.mode === "bff-unreachable") {
        return {
          ok: false,
          uncertainReceipt: false,
          error: {
            status: 409,
            code: "RECEIPT_DROPPED_SIMULATED",
            message: "SQLite 账本暂不可达，已拦截提交；请先重连账本。",
          },
        };
      }

      const apr = await safeBffJsonFetch<
        { ok: true; approval: ApprovalRecord } | { ok: false; error?: SubmitBatchError; message?: string }
      >(params.tenantId, "/api/approvals", {
        method: "POST",
        body: JSON.stringify({
          quoteId: params.quoteId,
          executionIntentId: params.executionIntentId,
        }),
      });
      if (!apr.ok) {
        activeLedger = { ...activeLedger, mode: "bff-unreachable", ledgerInstanceId: null, error: apr.error };
        return {
          ok: false,
          uncertainReceipt: false,
          error: {
            status: 400,
            code: "APPROVAL_NOT_FOUND",
            message: `原 SQLite 账本暂不可达，审批请求未送达服务端（未发生预占）：${apr.error}`,
          },
        };
      }
      if (!apr.data.ok) {
        return {
          ok: false,
          uncertainReceipt: false,
          error: apr.data.error ?? {
            status: 400,
            code: "APPROVAL_NOT_FOUND",
            message: apr.data.message ?? "审批校验失败。",
          },
        };
      }

      const sub = await safeBffJsonFetch<
        { ok: true; batch: AcceptedBatch } | { ok: false; error?: SubmitBatchError; message?: string }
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
      notifyStudioTabs();

      // Real HTTP disconnect, body truncation, invalid JSON, or 5xx/503 -> UNCERTAIN RECEIPT!
      if (!sub.ok || sub.status >= 500) {
        if (!sub.ok) {
          activeLedger = { ...activeLedger, mode: "bff-unreachable", ledgerInstanceId: null, error: sub.error };
        }
        const serverErr = sub.ok && !sub.data.ok ? sub.data.error : undefined;
        return {
          ok: false,
          uncertainReceipt: true,
          approval: apr.data.approval,
          error: serverErr ?? {
            status: 409,
            code: "RECEIPT_DROPPED_SIMULATED",
            message: !sub.ok
              ? `提交响应中断或正文损坏（${sub.error}）：原账本可能已受理，已转入待核对状态，严禁换键重发。`
              : `服务端返回 HTTP ${sub.status}：受理状态待确认，已转入待核对状态，严禁换键重发。`,
          },
        };
      }

      if (!sub.data.ok) {
        const err = sub.data.error ?? {
          status: 409 as const,
          code: "APPROVAL_INPUT_CHANGED" as const,
          message: sub.data.message ?? "批次提交被服务端拒绝。",
        };
        return {
          ok: false,
          uncertainReceipt: err.code === "RECEIPT_DROPPED_SIMULATED",
          approval: apr.data.approval,
          error: err,
        };
      }

      return { ok: true, approval: apr.data.approval, batch: sub.data.batch };
    }

    const localRes = await persistentGateway.approveAndSubmitBatch(params);
    if (!localRes.ok) {
      return {
        ok: false,
        uncertainReceipt: localRes.error.code === "RECEIPT_DROPPED_SIMULATED",
        error: localRes.error,
        approval: localRes.approval,
      };
    }
    return localRes;
  },

  /**
   * Codex P0-1 Strict Ledger Affinity Reconciliation:
   * ONLY the exact `(ledgerEnv, ledgerInstanceId)` that originally owned the order may return
   * an authoritative `{ ok: true, found: false }`. If unreachable, mismatched, or missing origin
   * metadata -> returns `{ ok: false, ledgerMismatch: true }` so caller MUST keep `unknown`!
   */
  async resolveByIdempotency(params: {
    tenantId: string;
    op: "batch";
    idempotencyKey: string;
    expectedLedgerEnv?: "sqlite-bff" | "local-demo";
    expectedLedgerInstanceId?: string;
  }): Promise<
    | { ok: true; found: true; batch: AcceptedBatch }
    | { ok: true; found: false }
    | { ok: false; ledgerMismatch?: boolean; error: string }
  > {
    if (params.expectedLedgerEnv === "sqlite-bff") {
      // Always re-probe if currently unreachable or instance not yet confirmed!
      if (activeLedger.mode !== "sqlite-bff" || !activeLedger.ledgerInstanceId) {
        await detectGatewayTransport();
      }
    }

    const affinity = evaluateLedgerAffinityForReconcile({
      activeMode: activeLedger.mode,
      activeLedgerInstanceId: activeLedger.ledgerInstanceId,
      expectedLedgerEnv: params.expectedLedgerEnv,
      expectedLedgerInstanceId: params.expectedLedgerInstanceId,
    });
    if (!affinity.allowed) {
      return {
        ok: false,
        ledgerMismatch: true,
        error: affinity.reason,
      };
    }

    if (affinity.target === "sqlite-bff") {
      const res = await safeBffJsonFetch<
        | { ok: true; found: true; batch: AcceptedBatch }
        | { ok: true; found: false }
        | { ok: false; message?: string }
      >(params.tenantId, "/api/jobs/resolve", {
        method: "POST",
        body: JSON.stringify({ op: params.op, idempotencyKey: params.idempotencyKey }),
      });
      if (!res.ok || res.status >= 500 || !res.data.ok) {
        return {
          ok: false,
          error: !res.ok
            ? res.error
            : "message" in res.data && res.data.message
              ? res.data.message
              : `BFF 返回 HTTP ${res.status}`,
        };
      }
      return res.data.found
        ? { ok: true, found: true, batch: res.data.batch }
        : { ok: true, found: false };
    }

    return persistentGateway.resolveByIdempotency({
      tenantId: params.tenantId,
      op: params.op,
      idempotencyKey: params.idempotencyKey,
    });
  },

  async getBatch(
    tenantId: string,
    batchId: string,
  ): Promise<
    | { ok: true; batch: AcceptedBatch }
    | { ok: false; transient: boolean; error: string }
  > {
    if (activeLedger.env === "sqlite-bff") {
      if (activeLedger.mode === "bff-unreachable") {
        const refreshed = await detectGatewayTransport();
        if (refreshed.mode !== "sqlite-bff") {
          return { ok: false, transient: true, error: "SQLite 账本暂不可达" };
        }
      }
      const res = await safeBffJsonFetch<{ ok: boolean; batch?: AcceptedBatch; message?: string }>(
        tenantId,
        `/api/batches/${encodeURIComponent(batchId)}`,
      );
      if (!res.ok || res.status >= 500) {
        return {
          ok: false,
          transient: true,
          error: !res.ok ? res.error : `状态轮询返回 HTTP ${res.status}`,
        };
      }
      if (res.status === 200 && res.data.ok && res.data.batch) {
        return { ok: true, batch: res.data.batch };
      }
      return { ok: false, transient: false, error: res.data.message ?? "批次不存在" };
    }
    const batch = await persistentGateway.getBatch(tenantId, batchId);
    return batch ? { ok: true, batch } : { ok: false, transient: false, error: "批次不存在" };
  },

  async verifyArtifactAccess(
    tenantId: string,
    artifactIds: string[],
  ): Promise<{ ok: true } | { ok: false; code: string; message: string }> {
    if (activeLedger.env === "sqlite-bff") {
      if (activeLedger.mode === "bff-unreachable") {
        return { ok: false, code: "BFF_UNREACHABLE", message: "SQLite 账本暂不可达，无法执行合片鉴权演练。" };
      }
      const res = await safeBffJsonFetch<{ ok: boolean; code?: string; message?: string }>(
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
      if (!res.ok) {
        return { ok: false, code: "NETWORK_ERROR", message: res.error };
      }
      if (res.status === 404 || !res.data.ok) {
        return {
          ok: false,
          code: res.data.code ?? "MEDIA_UNAVAILABLE",
          message: res.data.message ?? "所选素材不可用或无权访问。",
        };
      }
      return { ok: true };
    }
    return persistentGateway.verifyArtifactAccess(tenantId, artifactIds);
  },
};
