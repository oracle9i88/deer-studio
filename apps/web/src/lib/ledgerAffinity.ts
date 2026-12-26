/**
 * Pure P0-1 Ledger Affinity & Transport Mode state transitions.
 * Kept free of IndexedDB/DOM globals so both `gatewayClient.ts` and Bun unit tests
 * execute the exact same authoritative invariant checks.
 */

export type LedgerEnv = "sqlite-bff" | "local-demo";
export type GatewayTransportMode = "sqlite-bff" | "bff-unreachable" | "local-demo";

export interface LedgerAffinityCheckInput {
  activeMode: GatewayTransportMode;
  activeLedgerInstanceId: string | null;
  expectedLedgerEnv?: LedgerEnv;
  expectedLedgerInstanceId?: string;
}

export type LedgerAffinityDecision =
  | { allowed: true; target: LedgerEnv }
  | { allowed: false; reason: string };

/**
 * Decides the transport mode when `/api/health` fails.
 * If this browser has EVER talked to SQLite BFF OR has ANY BFF-bound order in IndexedDB,
 * it MUST enter `bff-unreachable` — NEVER silently switching to `local-demo`!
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
 * Authoritative guard before querying a ledger for an order's acceptance state.
 * ONLY the exact `(ledgerEnv, ledgerInstanceId)` that originally owned the order
 * may return an authoritative `{ found: false }` ("未受理/未扣费") answer!
 */
export function evaluateLedgerAffinityForReconcile(
  input: LedgerAffinityCheckInput,
): LedgerAffinityDecision {
  if (!input.expectedLedgerEnv || !input.expectedLedgerInstanceId) {
    return {
      allowed: false,
      reason: "该历史记录缺少原账本实例绑定信息，无法安全判定未受理，已保持待核对状态。",
    };
  }

  if (input.expectedLedgerEnv === "sqlite-bff") {
    if (input.activeMode !== "sqlite-bff" || !input.activeLedgerInstanceId) {
      return {
        allowed: false,
        reason: "原 SQLite 账本当前不可达，已保持待核对状态（绝不会切换到本地模拟账本判定未扣费）。",
      };
    }
    if (input.activeLedgerInstanceId !== input.expectedLedgerInstanceId) {
      return {
        allowed: false,
        reason: `账本实例不匹配（原：${input.expectedLedgerInstanceId}，当前：${input.activeLedgerInstanceId}），已拒绝由其他账本给出未受理结论。`,
      };
    }
    return { allowed: true, target: "sqlite-bff" };
  }

  if (
    input.activeMode !== "local-demo" ||
    !input.activeLedgerInstanceId ||
    input.activeLedgerInstanceId !== input.expectedLedgerInstanceId
  ) {
    return {
      allowed: false,
      reason: "该记录属于独立的本地演示账本，当前账本不匹配，保持待核对状态。",
    };
  }
  return { allowed: true, target: "local-demo" };
}
