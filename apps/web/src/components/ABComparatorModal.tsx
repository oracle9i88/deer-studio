import React, { useState } from "react";
import { AlertTriangle, Play, X, ZoomIn, ZoomOut } from "lucide-react";
import { useStudioStore } from "@/store/useStudioStore";

export const ABComparatorModal: React.FC = () => {
  const {
    openModal,
    setOpenModal,
    abTargetNodeId,
    abIsDemoFallback,
    graph,
    runs,
    resolvedAssetUrls,
    requestQuoteForNodes,
  } = useStudioStore();
  const [splitPct, setSplitPct] = useState(50);
  const [zoomed, setZoomed] = useState(false);

  if (openModal !== "ab" || !abTargetNodeId) return null;
  const node = graph.nodes.find((n) => n.id === abTargetNodeId);
  if (!node) return null;

  const activeRun = node.activeRunId
    ? runs.find((r) => r.runId === node.activeRunId)
    : runs.find((r) => r.nodeId === node.id && r.projectId === graph.projectId);

  // Codex truthfulness invariant: NEVER show fake demo enhanced image when actual enhance failed!
  const hasRealRun = Boolean(activeRun);
  const hasRealDualArtifacts = Boolean(activeRun?.artifactIds.orig && activeRun?.artifactIds.enhanced);
  const enhanceFailed = Boolean(activeRun && activeRun.artifactIds.orig && !activeRun.artifactIds.enhanced);

  const rawOrig = node.previewUrl;
  const rawEnh = node.enhancedPreviewUrl;
  const origUrl = (rawOrig && resolvedAssetUrls[rawOrig]) || rawOrig;
  const enhUrl = (rawEnh && resolvedAssetUrls[rawEnh]) || rawEnh;

  const isSampleDemo = !hasRealRun && Boolean(origUrl && enhUrl);
  const canCompare = hasRealDualArtifacts || (isSampleDemo && !abIsDemoFallback) || abIsDemoFallback;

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
              {isSampleDemo ? "（示例静帧）" : ""}
            </h2>
            <p className="text-[13px] text-[#98a8a0]">
              {enhanceFailed
                ? "本次运行仅保留了不可变原片，精修产物未生成（精修预占已独立释放）"
                : isSampleDemo
                  ? "示例对比：展示原片草稿与 SeedVR2-7B-Sharp 精修的同时间点静帧差异"
                  : "同任务同时间点配对静帧对比（左：不可变原片 / 右：SeedVR2-7B-Sharp 精修）"}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {canCompare && !enhanceFailed && (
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
          {enhanceFailed ? (
            <div className="space-y-4">
              <div className="p-3.5 rounded-lg bg-[#df9e42]/12 border border-[#df9e42]/50 text-[14px] text-[#f6c478] flex items-center justify-between gap-3 flex-wrap">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="w-5 h-5 shrink-0" />
                  <span>原片已保留，精修失败（已拒绝展示旧示例图以防误导）。</span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setOpenModal(null);
                    void requestQuoteForNodes([node.id], true);
                  }}
                  className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#df9e42] text-[#0b0e0d] text-[13px] font-semibold cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>重新询价并重试精修</span>
                </button>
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
          ) : origUrl && enhUrl ? (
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
                  {isSampleDemo ? "示例原片" : "原片（不可变）"}
                </div>
                <div className="absolute top-3 right-3 px-2.5 py-1 rounded bg-[#0b0e0d]/85 text-[13px] text-[#3ca374]">
                  {isSampleDemo ? "示例精修 (SeedVR2-7B-Sharp)" : "SeedVR2-7B-Sharp 精修"}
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
          ) : (
            <div className="p-6 text-center text-[14px] text-[#98a8a0]">
              当前节点尚未生成完整的原片与精修双产物。
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
