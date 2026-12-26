import type { CanvasNode } from "@deer-studio/core";
import type { StoredRunRow } from "./db";

export type NodeEnhanceDisplayState =
  | "pending_unknown"
  | "running"
  | "completed"
  | "failed"
  | "unrequested"
  | "sample_demo"
  | "empty";

export interface NodeEnhanceStatusInfo {
  state: NodeEnhanceDisplayState;
  activeRun?: StoredRunRow;
  latestRunningRun?: StoredRunRow;
  origArtifactId?: string;
  enhancedArtifactId?: string;
  /** Concise status string for MobileMasterView & Storyboard cards. */
  shortLabel: string;
  /** Detailed explanation for ABComparatorModal header. */
  detailSubtitle: string;
}

/**
 * Single source of truth for enhance status across MobileMasterView, ABComparatorModal,
 * and StoryboardView (fixes Codex P2 status mismatch!).
 * Priority order:
 * 1. Explicit sample-demo preview button (`forceDemoFallback`)
 * 2. Any unresolved `unknown` run on this node
 * 3. Any active `submitting` / `running` run on this node (NEVER masked by an older failed run!)
 * 4. Real succeeded run with BOTH `orig` & `enhanced` artifacts
 * 5. Real run where enhance was requested and failed (`orig` preserved, enhance fee released)
 * 6. Real run where enhance was never requested (`orig` only)
 * 7. Zero real runs + bundled demo previews -> explicitly labeled `sample_demo` (NEVER "已完成")!
 */
export function deriveNodeEnhanceStatus(params: {
  node: CanvasNode;
  runs: StoredRunRow[];
  projectId: string;
  forceDemoFallback?: boolean;
}): NodeEnhanceStatusInfo {
  const { node, runs, projectId, forceDemoFallback } = params;
  const nodeRuns = runs
    .filter((r) => r.nodeId === node.id && r.projectId === projectId)
    .sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt);

  const hasDemoPair = Boolean(node.previewUrl && node.enhancedPreviewUrl);
  if (forceDemoFallback && hasDemoPair) {
    return {
      state: "sample_demo",
      shortLabel: "示例样片（尚未执行生成）",
      detailSubtitle: "示例对比：展示原片草稿与 SeedVR2-7B-Sharp 精修的同时间点静帧差异",
    };
  }

  const activeRun = node.activeRunId
    ? nodeRuns.find((r) => r.runId === node.activeRunId) ?? nodeRuns[0]
    : nodeRuns[0];
  const origArtifactId =
    activeRun?.artifactIds.orig ?? nodeRuns.find((r) => Boolean(r.artifactIds.orig))?.artifactIds.orig;
  const enhancedArtifactId = activeRun?.artifactIds.enhanced;

  const pendingUnknown = nodeRuns.find((r) => r.status === "unknown");
  if (pendingUnknown) {
    return {
      state: "pending_unknown",
      activeRun,
      latestRunningRun: pendingUnknown,
      origArtifactId,
      enhancedArtifactId,
      shortLabel: "待核对恢复原单（原片保留）",
      detailSubtitle: "存在未决待核对任务，请先向原账本核对恢复原单，严禁换键重发",
    };
  }

  const activeRunning = nodeRuns.find((r) => r.status === "submitting" || r.status === "running");
  if (activeRunning) {
    const isEnhanceJob =
      activeRunning.op === "enhance" ||
      activeRunning.reservations.some((res) => res.feeKind === "enhance");
    return {
      state: "running",
      activeRun,
      latestRunningRun: activeRunning,
      origArtifactId,
      enhancedArtifactId,
      shortLabel: isEnhanceJob ? "精修处理中（原片安全保留）" : "任务执行中…",
      detailSubtitle: isEnhanceJob
        ? "精修任务处理中（原片保持不可变，精修完成后自动解锁卷帘对比）"
        : "视频任务生成处理中，完成后自动更新预览",
    };
  }

  if (nodeRuns.length === 0) {
    if (hasDemoPair) {
      return {
        state: "sample_demo",
        shortLabel: "示例样片（尚未执行生成）",
        detailSubtitle: "示例对比：展示原片草稿与 SeedVR2-7B-Sharp 精修的同时间点静帧差异",
      };
    }
    return {
      state: "empty",
      shortLabel: "尚未生成（仅草稿预览）",
      detailSubtitle: "当前节点尚未执行真实生成任务。",
    };
  }

  if (activeRun?.artifactIds.orig && activeRun?.artifactIds.enhanced && node.previewUrl && node.enhancedPreviewUrl) {
    return {
      state: "completed",
      activeRun,
      origArtifactId: activeRun.artifactIds.orig,
      enhancedArtifactId: activeRun.artifactIds.enhanced,
      shortLabel: "已完成原片 + 精修双产物",
      detailSubtitle: "同任务同时间点配对静帧对比（左：不可变原片 / 右：SeedVR2-7B-Sharp 精修）",
    };
  }

  const latestAttempt = nodeRuns[0];
  const latestRequestedEnhance = Boolean(
    latestAttempt &&
      (latestAttempt.op === "enhance" ||
        latestAttempt.reservations.some((r) => r.feeKind === "enhance")),
  );
  const latestEnhanceFailed = Boolean(
    latestRequestedEnhance &&
      origArtifactId &&
      !latestAttempt?.artifactIds.enhanced &&
      (latestAttempt?.reservations.some((r) => r.feeKind === "enhance" && r.phase === "released") ||
        Boolean(latestAttempt?.error?.includes("精修")) ||
        latestAttempt?.status === "failed"),
  );

  if (latestEnhanceFailed) {
    return {
      state: "failed",
      activeRun: latestAttempt ?? activeRun,
      origArtifactId,
      shortLabel: "原片已保留，精修失败（可单独重试）",
      detailSubtitle: "本次运行仅保留了不可变原片，精修产物未生成（精修预占已独立释放）",
    };
  }

  if (origArtifactId) {
    return {
      state: "unrequested",
      activeRun,
      origArtifactId,
      shortLabel: "未开启精修（当前仅原片）",
      detailSubtitle: "该镜头本次仅生成原片，未启用精修任务（未发生失败或退费）",
    };
  }

  return {
    state: "empty",
    activeRun,
    shortLabel: "尚无可用原片产物",
    detailSubtitle: "当前节点尚未生成完整的原片与精修双产物。",
  };
}
