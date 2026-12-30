import {
  LOCAL_DEV_ACCESS_TOKEN,
  type AcceptedBatch,
  type CanvasGraph,
  type ChaosMode,
  type StandaloneEnhanceSpec,
  type SubmitBatchError,
} from "@deer-studio/core";
import { isCustomerBetaMode } from "./appMode";
import {
  evaluateBackendAffinityForReconcile,
  resolveModeWhenHealthFails,
  type BackendEnv,
  type GatewayTransportMode,
} from "./backendAffinity";
import { studioDb } from "./db";
import {
  clearSavedLiveH3Config,
  connectLiveH3,
  getBatchDirectH3,
  loadSavedLiveH3Config,
  resolveByIdempotencyDirectH3,
  saveLiveH3Config,
  setActiveLiveH3Session,
  submitBatchDirectH3,
  type LiveH3Capabilities,
  type LiveH3ConnectionResult,
} from "./liveH3Direct";
import { persistentGateway, subscribeGatewaySync } from "./persistentGateway";

export type { BackendEnv, GatewayTransportMode, LiveH3Capabilities };

export interface ActiveBackendInfo {
  mode: GatewayTransportMode;
  env: BackendEnv;
  instanceId: string | null;
  lastKnownBffInstanceId: string | null;
  lastReachableAt: number | null;
  /** True when the BFF or direct client runs jobs on a real H3 gateway. */
  liveGateway?: boolean;
  liveBaseUrl?: string;
  liveTenantName?: string;
  liveCapabilities?: LiveH3Capabilities;
  error?: string;
}

const BFF_SYNC_CHANNEL = "deer_studio_bff_sync_v1";
const META_LAST_BFF_KEY = "last_bff_backend_v1";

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

// BFF access token held in memory only. An offline BFF accepts the local dev token;
// a BFF connected to a real gateway needs the token its operator configured.
let bffAccessToken = "";

export function setBffAccessToken(token: string): void {
  bffAccessToken = token.trim();
}

let activeBackend: ActiveBackendInfo = {
  mode: "local-demo",
  env: "local-demo",
  instanceId: null,
  lastKnownBffInstanceId: null,
  lastReachableAt: null,
};

async function readLastBffMeta(): Promise<{ instanceId: string; lastSeenAt: number } | null> {
  try {
    const row = await studioDb.meta.get(META_LAST_BFF_KEY);
    if (row && row.value && typeof (row.value as { instanceId?: unknown }).instanceId === "string") {
      return row.value as { instanceId: string; lastSeenAt: number };
    }
  } catch {
    // ignore
  }
  return null;
}

async function writeLastBffMeta(instanceId: string, now = Date.now()): Promise<void> {
  try {
    await studioDb.meta.put({
      key: META_LAST_BFF_KEY,
      value: { instanceId, lastSeenAt: now },
      updatedAt: now,
    });
  } catch {
    // ignore
  }
}

async function hasAnyBffBoundRuns(): Promise<boolean> {
  try {
    const all = await studioDb.runs.toArray();
    return all.some((r) => r.backendEnv === "sqlite-bff");
  } catch {
    return false;
  }
}

async function probeBffHealthOnce(timeoutMs = 1500): Promise<
  { ok: true; instanceId: string; liveGateway: boolean } | { ok: false; error: string }
> {
  try {
    const res = await fetch("/api/health", { signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
    if (!res.ok) {
      return { ok: false, error: `健康检查返回 HTTP ${res.status}` };
    }
    const data = (await res.json()) as {
      ok?: boolean;
      service?: string;
      instanceId?: string;
      liveGateway?: boolean;
    };
    if (data.ok && data.service === "deer-studio-bff" && data.instanceId) {
      return { ok: true, instanceId: data.instanceId, liveGateway: data.liveGateway === true };
    }
    return { ok: false, error: "健康检查响应缺少任务后端实例标识" };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "无法连接到本地 SQLite BFF" };
  }
}

/**
 * Probes `/api/health`. If this browser has EVER connected to the SQLite BFF OR has ANY BFF-bound
 * job in IndexedDB, a failed health check transitions strictly to `bff-unreachable` —
 * NEVER silently switching to the isolated `local-demo` store!
 */
export async function detectGatewayTransport(): Promise<ActiveBackendInfo> {
  const now = Date.now();

  // If the user previously saved a direct live H3 connection, try restoring it first.
  // In Airplane Mode / offline this fails fast and falls back cleanly to local-demo.
  const savedLive = loadSavedLiveH3Config();
  if (savedLive) {
    const liveRes = await connectLiveH3(savedLive.baseUrl, savedLive.apiKey);
    if (liveRes.ok) {
      setActiveLiveH3Session({ baseUrl: liveRes.baseUrl, apiKey: savedLive.apiKey }, liveRes.capabilities);
      activeBackend = {
        mode: "live-h3",
        env: "live-h3",
        instanceId: liveRes.instanceId,
        lastKnownBffInstanceId: null,
        lastReachableAt: now,
        liveGateway: true,
        liveBaseUrl: liveRes.baseUrl,
        liveTenantName: liveRes.tenantName,
        liveCapabilities: liveRes.capabilities,
      };
      return { ...activeBackend };
    }
  }

  // Customer Beta APK / offline trial flavor NEVER probes 127.0.0.1 / /api/health!
  // Starts immediately in isolated local-demo mode so Airplane Mode works with 0 network calls.
  if (isCustomerBetaMode()) {
    const demoId = await persistentGateway.getInstanceId();
    activeBackend = {
      mode: "local-demo",
      env: "local-demo",
      instanceId: demoId,
      lastKnownBffInstanceId: null,
      lastReachableAt: now,
    };
    return { ...activeBackend };
  }

  const probe = await probeBffHealthOnce(1600);
  if (probe.ok) {
    await writeLastBffMeta(probe.instanceId, now);
    activeBackend = {
      mode: "sqlite-bff",
      env: "sqlite-bff",
      instanceId: probe.instanceId,
      lastKnownBffInstanceId: probe.instanceId,
      lastReachableAt: now,
      liveGateway: probe.liveGateway,
    };
    return { ...activeBackend };
  }

  const [lastBff, hasBffRuns] = await Promise.all([readLastBffMeta(), hasAnyBffBoundRuns()]);
  const fallbackMode = resolveModeWhenHealthFails({
    hasPreviousBffMeta: Boolean(lastBff),
    hasBffBoundRuns: hasBffRuns,
  });
  if (fallbackMode === "bff-unreachable") {
    activeBackend = {
      mode: "bff-unreachable",
      env: "sqlite-bff",
      instanceId: null,
      lastKnownBffInstanceId: lastBff?.instanceId ?? null,
      lastReachableAt: lastBff?.lastSeenAt ?? null,
      error: probe.error,
    };
    return { ...activeBackend };
  }

  // Standalone offline static demo mode (never connected to BFF, zero BFF jobs)
  const demoId = await persistentGateway.getInstanceId();
  activeBackend = {
    mode: "local-demo",
    env: "local-demo",
    instanceId: demoId,
    lastKnownBffInstanceId: null,
    lastReachableAt: now,
  };
  return { ...activeBackend };
}

export function getActiveBackendInfo(): ActiveBackendInfo {
  return { ...activeBackend };
}

export function activateLiveH3Backend(res: LiveH3ConnectionResult, apiKey: string, persist = true): ActiveBackendInfo {
  setActiveLiveH3Session({ baseUrl: res.baseUrl, apiKey }, res.capabilities);
  if (persist) saveLiveH3Config({ baseUrl: res.baseUrl, apiKey });
  activeBackend = {
    mode: "live-h3",
    env: "live-h3",
    instanceId: res.instanceId,
    lastKnownBffInstanceId: activeBackend.lastKnownBffInstanceId,
    lastReachableAt: Date.now(),
    liveGateway: true,
    liveBaseUrl: res.baseUrl,
    liveTenantName: res.tenantName,
    liveCapabilities: res.capabilities,
  };
  return { ...activeBackend };
}

export async function deactivateLiveH3Backend(): Promise<ActiveBackendInfo> {
  setActiveLiveH3Session(null);
  clearSavedLiveH3Config();
  return detectGatewayTransport();
}

const UNAUTHORIZED_MESSAGE = "BFF 拒绝了访问令牌：请在「引擎配置」里填写该 BFF 的访问令牌（DEER_BFF_ACCESS_TOKEN）。";

async function safeBffJsonFetch<T>(
  path: string,
  init: RequestInit = {},
): Promise<{ ok: true; status: number; data: T } | { ok: false; status: number; error: string }> {
  try {
    const res = await fetch(path, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${bffAccessToken || LOCAL_DEV_ACCESS_TOKEN}`,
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
  /**
   * Submits a batch for generation. Distinguishes:
   * - `{ ok: true, batch }` (accepted & receipt received)
   * - `{ ok: false, uncertainReceipt: true, error }` (network drop, truncated body or 5xx AFTER submit:
   *   the caller MUST keep the jobs as `unknown` and recover them with the same idempotency key)
   * - `{ ok: false, uncertainReceipt: false, error }` (authoritative refusal; nothing was accepted)
   */
  async submitBatch(params: {
    graph: CanvasGraph;
    executionIntentId: string;
    idempotencyKey: string;
    nodeIds: string[];
    enhanceSpecs?: Record<string, StandaloneEnhanceSpec>;
    chaosMode: ChaosMode;
  }): Promise<{ ok: true; batch: AcceptedBatch } | { ok: false; uncertainReceipt: boolean; error: SubmitBatchError }> {
    if (activeBackend.env === "live-h3") {
      return submitBatchDirectH3({
        graph: params.graph,
        executionIntentId: params.executionIntentId,
        idempotencyKey: params.idempotencyKey,
        nodeIds: params.nodeIds,
      });
    }

    if (activeBackend.env === "sqlite-bff") {
      if (activeBackend.mode === "bff-unreachable") {
        return {
          ok: false,
          uncertainReceipt: false,
          error: { status: 503, code: "BFF_UNREACHABLE", message: "BFF 任务后端暂不可达，已拦截提交；请先重新连接。" },
        };
      }

      const sub = await safeBffJsonFetch<
        { ok: true; batch: AcceptedBatch } | { ok: false; error?: SubmitBatchError; code?: string; message?: string }
      >("/api/batches", {
        method: "POST",
        body: JSON.stringify({
          graph: params.graph,
          idempotencyKey: params.idempotencyKey,
          executionIntentId: params.executionIntentId,
          nodeIds: params.nodeIds,
          enhanceSpecs: params.enhanceSpecs,
          chaosMode: params.chaosMode,
        }),
      });
      notifyStudioTabs();

      // Real HTTP disconnect, body truncation, invalid JSON, or 5xx -> UNCERTAIN RECEIPT!
      if (!sub.ok || sub.status >= 500) {
        if (!sub.ok) {
          activeBackend = { ...activeBackend, mode: "bff-unreachable", instanceId: null, error: sub.error };
        }
        const serverErr = sub.ok && !sub.data.ok ? sub.data.error : undefined;
        return {
          ok: false,
          uncertainReceipt: true,
          error: serverErr ?? {
            status: 503,
            code: "RECEIPT_DROPPED_SIMULATED",
            message: !sub.ok
              ? `提交响应中断或正文损坏（${sub.error}）：BFF 可能已受理，已转入待核对状态，切勿换键重发。`
              : `服务端返回 HTTP ${sub.status}：受理状态待确认，已转入待核对状态，切勿换键重发。`,
          },
        };
      }

      if (!sub.data.ok) {
        if (sub.status === 401) {
          return {
            ok: false,
            uncertainReceipt: false,
            error: { status: 403, code: "UNAUTHORIZED", message: UNAUTHORIZED_MESSAGE },
          };
        }
        return {
          ok: false,
          uncertainReceipt: false,
          error: sub.data.error ?? {
            status: 400,
            code: "INVALID_NODE_OP",
            message: sub.data.message ?? "批次提交被服务端拒绝。",
          },
        };
      }
      return { ok: true, batch: sub.data.batch };
    }

    const localRes = await persistentGateway.submitBatch(params);
    if (!localRes.ok) {
      return {
        ok: false,
        uncertainReceipt: localRes.error.code === "RECEIPT_DROPPED_SIMULATED",
        error: localRes.error,
      };
    }
    return localRes;
  },

  /**
   * Strict backend-affinity reconciliation:
   * ONLY the exact `(backendEnv, instanceId)` that originally accepted the job may return
   * an authoritative `{ ok: true, found: false }`. If unreachable, mismatched, or missing origin
   * metadata -> returns `{ ok: false, backendMismatch: true }` so the caller keeps `unknown`.
   */
  async resolveByIdempotency(params: {
    op: "batch";
    idempotencyKey: string;
    expectedBackendEnv?: BackendEnv;
    expectedInstanceId?: string;
  }): Promise<
    | { ok: true; found: true; batch: AcceptedBatch }
    | { ok: true; found: false }
    | { ok: false; backendMismatch?: boolean; error: string }
  > {
    if (params.expectedBackendEnv === "sqlite-bff") {
      // Always re-probe if currently unreachable or instance not yet confirmed!
      if (activeBackend.mode !== "sqlite-bff" || !activeBackend.instanceId) {
        await detectGatewayTransport();
      }
    }

    const affinity = evaluateBackendAffinityForReconcile({
      activeMode: activeBackend.mode,
      activeInstanceId: activeBackend.instanceId,
      expectedBackendEnv: params.expectedBackendEnv,
      expectedInstanceId: params.expectedInstanceId,
    });
    if (!affinity.allowed) {
      return { ok: false, backendMismatch: true, error: affinity.reason };
    }

    if (affinity.target === "live-h3") {
      return resolveByIdempotencyDirectH3(params.idempotencyKey);
    }

    if (affinity.target === "sqlite-bff") {
      const res = await safeBffJsonFetch<
        | { ok: true; found: true; batch: AcceptedBatch }
        | { ok: true; found: false }
        | { ok: false; message?: string }
      >("/api/jobs/resolve", {
        method: "POST",
        body: JSON.stringify({ op: params.op, idempotencyKey: params.idempotencyKey }),
      });
      if (!res.ok || res.status >= 500 || !res.data.ok) {
        return {
          ok: false,
          error: !res.ok
            ? res.error
            : res.status === 401
              ? UNAUTHORIZED_MESSAGE
              : "message" in res.data && res.data.message
                ? res.data.message
                : `BFF 返回 HTTP ${res.status}`,
        };
      }
      return res.data.found ? { ok: true, found: true, batch: res.data.batch } : { ok: true, found: false };
    }

    return persistentGateway.resolveByIdempotency({ op: params.op, idempotencyKey: params.idempotencyKey });
  },

  async getBatch(
    batchId: string,
  ): Promise<{ ok: true; batch: AcceptedBatch } | { ok: false; transient: boolean; error: string }> {
    if (activeBackend.env === "live-h3") {
      const b = getBatchDirectH3(batchId);
      return b ? { ok: true, batch: b } : { ok: false, transient: false, error: "实时任务记录已结束或页面已刷新" };
    }
    if (activeBackend.env === "sqlite-bff") {
      if (activeBackend.mode === "bff-unreachable") {
        const refreshed = await detectGatewayTransport();
        if (refreshed.mode !== "sqlite-bff") {
          return { ok: false, transient: true, error: "BFF 任务后端暂不可达" };
        }
      }
      const res = await safeBffJsonFetch<{ ok: boolean; batch?: AcceptedBatch; message?: string }>(
        `/api/batches/${encodeURIComponent(batchId)}`,
      );
      if (!res.ok || res.status >= 500 || res.status === 401) {
        return {
          ok: false,
          transient: true,
          error: !res.ok ? res.error : res.status === 401 ? UNAUTHORIZED_MESSAGE : `状态轮询返回 HTTP ${res.status}`,
        };
      }
      if (res.status === 200 && res.data.ok && res.data.batch) {
        return { ok: true, batch: res.data.batch };
      }
      return { ok: false, transient: false, error: res.data.message ?? "批次不存在" };
    }
    const batch = await persistentGateway.getBatch(batchId);
    return batch ? { ok: true, batch } : { ok: false, transient: false, error: "批次不存在" };
  },
};
