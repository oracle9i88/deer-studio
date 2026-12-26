import React, { useState } from "react";
import type { VideoNodeConfig } from "@deer-studio/core";
import { AlertTriangle, Clock, Info, Sparkles, X, ZoomIn, ZoomOut } from "lucide-react";
import { useStudioStore } from "@/store/useStudioStore";

type EnhanceDisplayState =
  | "completed"
  | "failed"
  | "running"
  | "unrequested"
  | "sample_demo"
  | "empty";

export const ABComparatorModal: React.FC = () => {
  const {
    openModal,
    setOpenModal,
    abTargetNodeId,
    abIsDemoFallback,
    graph,
    runs,
    resolvedAssetUrls,
    requestStandaloneEnhanceQuote,
  } = useStudioStore();
  const [splitPct, setSplitPct] = useState(50);
  const [zoomed, setZoomed] = useState(false);

  if (openModal !== "ab" || !abTargetNodeId) return null;
  const node = graph.nodes.find((n) => n.id === abTargetNodeId);
  if (!node) return null;

  const nodeRuns = runs.filter((r) => r.nodeId === node.id && r.projectId === graph.projectId);
  const activeRun = node.activeRunId
    ? nodeRuns.find((r) => r.runId === node.activeRunId) ?? nodeRuns[0]
    : nodeRuns[0];
  const latestRunningEnhance = nodeRuns.find(
    (r) =>
      (r.op === "enhance" || r.reservations.some((res) => res.feeKind === "enhance")) &&
      (r.status === "submitting" || r.status === "running" || r.status === "unknown"),
  );

  const rawOrig = node.previewUrl;
  const rawEnh = node.enhancedPreviewUrl;
  const origUrl = (rawOrig && resolvedAssetUrls[rawOrig]) || rawOrig;
  const enhUrl = (rawEnh && resolvedAssetUrls[rawEnh]) || rawEnh;

  // Codex First-Batch B: Cleanly separate all 4 real enhance states (NEVER misreport unrequested enhance as failed!)
  const hasRealRun = Boolean(activeRun);
  const hasEnhanceRsv = Boolean(
    activeRun &&
      (activeRun.op === "enhance" || activeRun.reservations.some((r) => r.feeKind === "enhance")),
  );
  const enhanceRsv = activeRun?.reservations.find((r) => r.feeKind === "enhance");

  let displayState: EnhanceDisplayState = "empty";
  if (abIsDemoFallback && origUrl && enhUrl) {
    displayState = "sample_demo";
  } else if (latestRunningEnhance) {
    displayState = "running";
  } else if (hasRealRun && activeRun?.artifactIds.orig && activeRun?.artifactIds.enhanced && origUrl && enhUrl) {
    displayState = "completed";
  } else if (
    hasRealRun &&
    hasEnhanceRsv &&
    activeRun?.artifactIds.orig &&
    !activeRun?.artifactIds.enhanced &&
    (enhanceRsv?.phase === "released" || Boolean(activeRun.error?.includes("精修")))
  ) {
    displayState = "failed";
  } else if (hasRealRun && activeRun?.artifactIds.orig && !hasEnhanceRsv) {
    displayState = "unrequested";
  } else if (!hasRealRun && origUrl && enhUrl) {
    displayState = "sample_demo";
  }

  const canStandaloneEnhance =
    node.kind === "video" &&
    Boolean(activeRun?.artifactIds.orig) &&
    (displayState === "failed" || displayState === "unrequested");

  const videoCfg = node.kind === "video" ? (node.config as VideoNodeConfig) : null;
  const targetEnhanceMode =
    videoCfg && videoCfg.inlineEnhance !== "none" ? videoCfg.inlineEnhance : "4k";

  const subtitleByState: Record<EnhanceDisplayState, string> = {
    completed: "同任务同时间点配对静帧对比（左：不可变原片 / 右：SeedVR2-7B-Sharp 精修）",
    sample_demo: "示例对比：展示原片草稿与 SeedVR2-7B-Sharp 精修的同时间点静帧差异",
    running: "精修任务处理中（原片保持不可变，精修完成后自动解锁卷帘对比）",
    failed: "本次运行仅保留了不可变原片，精修产物未生成（精修预占已独立释放）",
    unrequested: "该镜头本次仅生成原片，未启用精修任务（未发生失败或退费）",
    empty: "当前节点尚未生成完整的原片与精修双产物。",
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/82 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="原片与精修 A/B 对比"
    >
      <div className="w-full max-w-[920px] rounded-xl bg-[#121715] border border-[#2c3933] overflow-hidden shadow-2xl">
        <div className="px-5 py-3.5 border-b border-[#242f2a] flex items-center justify-between gap-3">
          <div>
            <h2 className="text-[16px] font-semibold text-[#f1f4f2]">
              A/B 卷帘对比 · {node.title}
              {displayState === "sample_demo" ? "（示例静帧）" : ""}
            </h2>
            <p className="text-[13px] text-[#98a8a0]">{subtitleByState[displayState]}</p>
          </div>
          <div className="flex items-center gap-2">
            {(displayState === "completed" || displayState === "sample_demo") && (
              <button
                type="button"
                onClick={() => setZoomed((z) => !z)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#19201d] border border-[#34433c] text-[13px] text-[#f1f4f2] cursor-pointer"
              >
                {zoomed ? <ZoomOut className="w-4 h-4" /> : <ZoomIn className="w-4 h-4" />}
                <span>{zoomed ? "恢复 1×" : "局部放大 2×"}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setOpenModal(null)}
              aria-label="关闭"
              className="p-1.5 rounded text-[#98a8a0] hover:text-[#f1f4f2] cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="p-5 space-y-4">
          {displayState === "failed" && (
            <div className="space-y-4">
              <div className="p-3.5 rounded-lg bg-[#df9e42]/12 border border-[#df9e42]/50 text-[14px] text-[#f6c478] flex items-center justify-between gap-3 flex-wrap">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="w-5 h-5 shrink-0" />
                  <span>原片已保留，精修失败（已拒绝展示旧示例图以防误导）。</span>
                </div>
                {canStandaloneEnhance && (
                  <button
                    type="button"
                    onClick={() => {
                      setOpenModal(null);
                      void requestStandaloneEnhanceQuote(node.id, targetEnhanceMode);
                    }}
                    className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#df9e42] text-[#0b0e0d] text-[13px] font-semibold hover:bg-[#eab05c] cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>仅重试精修（保留原片）</span>
                  </button>
                )}
              </div>
              {origUrl && (
                <div className="relative aspect-video w-full overflow-hidden rounded-lg bg-[#0b0e0d] border border-[#242f2a]">
                  <img src={origUrl} alt="不可变原片" className="w-full h-full object-cover" />
                  <div className="absolute top-3 left-3 px-2.5 py-1 rounded bg-[#0b0e0d]/85 text-[13px] text-[#f1f4f2]">
                    原片（不可变 · {activeRun?.artifactIds.orig}）
                  </div>
                </div>
              )}
            </div>
          )}

          {displayState === "unrequested" && (
            <div className="space-y-4">
              <div className="p-3.5 rounded-lg bg-[#161d1a] border border-[#34433c] text-[14px] text-[#c5d0ca] flex items-center justify-between gap-3 flex-wrap">
                <div className="flex items-center gap-2">
                  <Info className="w-5 h-5 shrink-0 text-[#5294d8]" />
                  <span>未开启精修：该镜头目前仅含原片（{activeRun?.artifactIds.orig}）。</span>
                </div>
                {canStandaloneEnhance && (
                  <button
                    type="button"
                    onClick={() => {
                      setOpenModal(null);
                      void requestStandaloneEnhanceQuote(node.id, targetEnhanceMode);
                    }}
                    className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#df9e42] text-[#0b0e0d] text-[13px] font-semibold hover:bg-[#eab05c] cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>单独发起 {targetEnhanceMode.toUpperCase()} 精修询价</span>
                  </button>
                )}
              </div>
              {origUrl && (
                <div className="relative aspect-video w-full overflow-hidden rounded-lg bg-[#0b0e0d] border border-[#242f2a]">
                  <img src={origUrl} alt="不可变原片" className="w-full h-full object-cover" />
                  <div className="absolute top-3 left-3 px-2.5 py-1 rounded bg-[#0b0e0d]/85 text-[13px] text-[#f1f4f2]">
                    原片（不可变 · {activeRun?.artifactIds.orig}）
                  </div>
                </div>
              )}
            </div>
          )}

          {displayState === "running" && (
            <div className="space-y-4">
              <div className="p-3.5 rounded-lg bg-[#5294d8]/12 border border-[#5294d8]/50 text-[14px] text-[#a7ccf2] flex items-center gap-2">
                <Clock className="w-5 h-5 shrink-0" />
                <span>
                  精修任务正在{latestRunningEnhance?.status === "unknown" ? "待核对恢复" : "处理中"}
                  ，原片安全保留。
                </span>
              </div>
              {origUrl && (
                <div className="relative aspect-video w-full overflow-hidden rounded-lg bg-[#0b0e0d] border border-[#242f2a]">
                  <img src={origUrl} alt="不可变原片" className="w-full h-full object-cover" />
                  <div className="absolute top-3 left-3 px-2.5 py-1 rounded bg-[#0b0e0d]/85 text-[13px] text-[#f1f4f2]">
                    原片（不可变 · {activeRun?.artifactIds.orig ?? "本地原片"}）
                  </div>
                </div>
              )}
            </div>
          )}

          {(displayState === "completed" || displayState === "sample_demo") && origUrl && enhUrl && (
            <>
              <div className="relative aspect-video w-full overflow-hidden rounded-lg bg-[#0b0e0d] border border-[#242f2a] select-none">
                <img
                  src={enhUrl}
                  alt="SeedVR2-7B-Sharp 精修片"
                  className="w-full h-full object-cover transition-transform duration-200"
                  style={{ transform: zoomed ? "scale(2)" : "scale(1)" }}
                  draggable={false}
                />
                <div
                  className="absolute inset-0 overflow-hidden"
                  style={{ clipPath: `inset(0 ${100 - splitPct}% 0 0)` }}
                >
                  <img
                    src={origUrl}
                    alt="不可变原片"
                    className="w-full h-full object-cover transition-transform duration-200"
                    style={{ transform: zoomed ? "scale(2)" : "scale(1)" }}
                    draggable={false}
                  />
                </div>
                <div
                  className="absolute top-0 bottom-0 w-0.5 bg-[#df9e42] pointer-events-none"
                  style={{ left: `${splitPct}%` }}
                />
                <div className="absolute top-3 left-3 px-2.5 py-1 rounded bg-[#0b0e0d]/85 text-[13px] text-[#f1f4f2]">
                  {displayState === "sample_demo"
                    ? "示例原片"
                    : `原片（不可变 · ${activeRun?.artifactIds.orig ?? ""}）`}
                </div>
                <div className="absolute top-3 right-3 px-2.5 py-1 rounded bg-[#0b0e0d]/85 text-[13px] text-[#3ca374]">
                  {displayState === "sample_demo"
                    ? "示例精修 (SeedVR2-7B-Sharp)"
                    : `SeedVR2-7B-Sharp 精修 (${activeRun?.artifactIds.enhanced ?? ""})`}
                </div>
              </div>

              <div className="flex items-center gap-3">
                <span className="text-[13px] text-[#98a8a0] shrink-0">拖动卷帘</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={splitPct}
                  onChange={(e) => setSplitPct(Number(e.target.value))}
                  aria-label="调节 A/B 对比分割线位置"
                  className="flex-1 accent-[#df9e42] cursor-pointer"
                />
                <span className="text-[13px] text-[#f1f4f2] tabular-nums w-10 text-right">{splitPct}%</span>
              </div>
            </>
          )}

          {displayState === "empty" && (
            <div className="p-6 text-center text-[14px] text-[#98a8a0]">
              当前节点尚未生成完整的原片与精修双产物。
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
