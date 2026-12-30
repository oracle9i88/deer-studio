/**
 * Pure backend-affinity & transport-mode state transitions.
 * Kept free of IndexedDB/DOM globals so both `gatewayClient.ts` and Bun unit tests
 * execute the exact same checks.
 */

export type BackendEnv = "sqlite-bff" | "local-demo" | "live-h3";
export type GatewayTransportMode = "sqlite-bff" | "bff-unreachable" | "local-demo" | "live-h3";

export interface BackendAffinityCheckInput {
  activeMode: GatewayTransportMode;
  activeInstanceId: string | null;
  expectedBackendEnv?: BackendEnv;
  expectedInstanceId?: string;
}

export type BackendAffinityDecision =
  | { allowed: true; target: BackendEnv }
  | { allowed: false; reason: string };

/**
 * Decides the transport mode when `/api/health` fails.
 * If this browser has EVER talked to the SQLite BFF OR has ANY BFF-bound job in IndexedDB,
 * it MUST enter `bff-unreachable` — NEVER silently switching to the offline `local-demo` store!
 */
export function resolveModeWhenHealthFails(params: {
  hasPreviousBffMeta: boolean;
  hasBffBoundRuns: boolean;
}): GatewayTransportMode {
  if (params.hasPreviousBffMeta || params.hasBffBoundRuns) {
    return "bff-unreachable";
  }
  return "local-demo";
}

/**
 * Guard before asking a backend whether it accepted a job.
 * ONLY the exact `(backendEnv, instanceId)` that originally accepted the job may give the
 * authoritative "never accepted" answer; any other backend would wrongly let it be resubmitted.
 */
export function evaluateBackendAffinityForReconcile(
  input: BackendAffinityCheckInput,
): BackendAffinityDecision {
  if (!input.expectedBackendEnv || !input.expectedInstanceId) {
    return {
      allowed: false,
      reason: "该历史记录缺少原任务后端绑定信息，无法安全判定未受理，已保持待核对状态。",
    };
  }

  if (input.expectedBackendEnv === "sqlite-bff") {
    if (input.activeMode !== "sqlite-bff" || !input.activeInstanceId) {
      return {
        allowed: false,
        reason: "原 BFF 任务后端当前不可达，已保持待核对状态（不会改由本地模拟后端判定未受理）。",
      };
    }
    if (input.activeInstanceId !== input.expectedInstanceId) {
      return {
        allowed: false,
        reason: `任务后端实例不匹配（原：${input.expectedInstanceId}，当前：${input.activeInstanceId}），已拒绝由其他后端给出未受理结论。`,
      };
    }
    return { allowed: true, target: "sqlite-bff" };
  }

  if (input.expectedBackendEnv === "live-h3") {
    if (
      input.activeMode !== "live-h3" ||
      !input.activeInstanceId ||
      input.activeInstanceId !== input.expectedInstanceId
    ) {
      return {
        allowed: false,
        reason: "原 MiniMax-H3 直连网关未连接或地址已变更，已保持待核对状态。",
      };
    }
    return { allowed: true, target: "live-h3" };
  }

  if (
    input.activeMode !== "local-demo" ||
    !input.activeInstanceId ||
    input.activeInstanceId !== input.expectedInstanceId
  ) {
    return {
      allowed: false,
      reason: "该记录属于独立的本地演示后端，当前后端不匹配，保持待核对状态。",
    };
  }
  return { allowed: true, target: "local-demo" };
}
