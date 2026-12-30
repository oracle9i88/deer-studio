import React from "react";
import {
  compileCameraPrompt,
  type CameraNodeConfig,
  type ImageNodeConfig,
  type MasterNodeConfig,
  type ScriptNodeConfig,
  type VideoNodeConfig,
} from "@deer-studio/core";
import {
  AlertTriangle,
  Archive,
  CheckSquare,
  Columns2,
  Copy,
  Edit3,
  Film,
  Grid2x2,
  Layers,
  Minus,
  Music,
  Play,
  Plus,
  RotateCcw,
  Scissors,
  Square,
  Trash2,
  Undo2,
} from "lucide-react";
import { isCustomerBetaMode } from "@/lib/appMode";
import { isVideoMediaUrl } from "@/lib/assetStore";
import { deriveNodeEnhanceStatus } from "@/lib/enhanceStatus";
import { buildStoryboardPlaybackPlan } from "@/lib/storyboardPlayback";
import { useStudioStore } from "@/store/useStudioStore";

export const StoryboardView: React.FC = () => {
  const {
    graph,
    resolvedAssetUrls,
    runs,
    backendMode,
    selectedNodeId,
    lastCreatedBatchNodeIds,
    selectNode,
    openNodeEditor,
    setOpenModal,
    toggleGridCell,
    expandGridNode,
    createVideoSeriesFromKeyframes,
    syncVideoNodesToTimeline,
    generateNodes,
    isSubmitting,
    reconcilePendingRuns,
    openABCompare,
    duplicateTimelineClip,
    updateTimelineClip,
    removeTimelineClip,
    undoRemoveTimelineClip,
    lastRemovedTimelineClip,
    setAudioTrack,
    addQuickNode,
  } = useStudioStore();

  const imgSrc = (raw?: string) => (raw && resolvedAssetUrls[raw]) || raw;
  const customerBeta = isCustomerBetaMode();

  const scriptNodes = graph.nodes.filter((n) => n.kind === "script");
  const cameraNodes = graph.nodes.filter((n) => n.kind === "camera");
  const gridNodes = graph.nodes.filter((n) => n.kind === "image" && (n.config as ImageNodeConfig).isGrid);
  const keyframeNodes = graph.nodes.filter((n) => n.kind === "image" && !(n.config as ImageNodeConfig).isGrid);
  const videoNodes = graph.nodes.filter((n) => n.kind === "video");
  const masterNodes = graph.nodes.filter((n) => n.kind === "master");

  const latestRunFor = (nodeId: string) =>
    runs.find((r) => r.nodeId === nodeId && r.projectId === graph.projectId);

  const failedVideoIds = videoNodes
    .filter((n) => latestRunFor(n.id)?.status === "failed")
    .map((n) => n.id);
  const activeNewBatchIds = lastCreatedBatchNodeIds.filter((id) =>
    videoNodes.some((v) => v.id === id),
  );

  // Codex Round-6: Single source of truth for timeline duration shared with StoryboardPlayerModal!
  const playbackPlan = buildStoryboardPlaybackPlan(graph, resolvedAssetUrls);
  const totalTimelineSec = playbackPlan.totalDurationSec;
  const canUndoRemovedClip =
    lastRemovedTimelineClip !== null && lastRemovedTimelineClip.projectId === graph.projectId;
  const videoNodeMap = new Map(videoNodes.map((v) => [v.id, v]));

  return (
    <div className="h-full overflow-y-auto px-3.5 md:px-6 py-4 md:py-5 space-y-6 md:space-y-8 max-w-[1160px] mx-auto pb-28 md:pb-10">
      {/* Customer Beta First-Screen Action Strip: Play Preview + Edit + Save Bundle (zero dev jargon) */}
      {customerBeta && (
        <section className="p-3.5 sm:p-4 rounded-xl bg-[#121a17] border border-[#2c4237] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[14px] font-semibold text-[#f1f4f2]">
                内置样片分镜试用 · 全程离线
              </span>
              <span className="text-[12px] text-[#7ee8ba] tabular-nums">
                当前时间线 {graph.timeline.clips.length} 段 · {totalTimelineSec.toFixed(1)}s
              </span>
            </div>
            <p className="text-[12px] sm:text-[13px] text-[#98a8a0]">
              点任意镜头改描述、在下方裁短或复用片段，立即点击播放预览节奏；改文字仅更新描述，样片画面保持示例。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setOpenModal("player")}
              className="flex-1 sm:flex-initial flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-[#df9e42] text-[#0b0e0d] text-[13px] font-semibold hover:bg-[#eab05c] cursor-pointer"
            >
              <Play className="w-4 h-4" />
              <span>播放分镜预览</span>
            </button>
            <button
              type="button"
              onClick={() => setOpenModal("export")}
              className="flex-1 sm:flex-initial flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#19201d] border border-[#34433c] text-[#f1f4f2] text-[13px] font-medium hover:bg-[#222c27] cursor-pointer"
            >
              <Archive className="w-4 h-4 text-[#df9e42]" />
              <span>保存工程包</span>
            </button>
          </div>
        </section>
      )}

      {/* Stage 1 (Visual First for Mobile!): Video Shots & Keyframes preview right at top */}
      {videoNodes.length > 0 && (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#242f2a] pb-2.5">
            <h2 className="text-[16px] font-semibold text-[#f1f4f2]">
              {customerBeta
                ? `分镜镜头（${videoNodes.length} 段 · 点击编辑描述）`
                : `MiniMax-H3 视频镜头（${videoNodes.length} 段）`}
            </h2>
            <div className="flex flex-wrap items-center gap-2">
              {!customerBeta && failedVideoIds.length > 0 && (
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => void generateNodes(failedVideoIds)}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#df9e42] text-[#0b0e0d] text-[13px] font-semibold hover:bg-[#eab05c] disabled:opacity-60 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>仅重试失败的 {failedVideoIds.length} 段</span>
                </button>
              )}

              {activeNewBatchIds.length > 0 && (
                <>
                  {!customerBeta && (
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={() => void generateNodes(activeNewBatchIds)}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#df9e42] text-[#0b0e0d] text-[13px] font-semibold hover:bg-[#eab05c] disabled:opacity-60 cursor-pointer"
                    >
                      <Play className="w-3.5 h-3.5" />
                      <span>生成本次新建（{activeNewBatchIds.length} 段）</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => syncVideoNodesToTimeline(activeNewBatchIds, "append")}
                    className="px-2.5 py-1.5 rounded-md bg-[#19201d] border border-[#34433c] text-[13px] text-[#f1f4f2] cursor-pointer"
                  >
                    追加到时间线
                  </button>
                  <button
                    type="button"
                    onClick={() => syncVideoNodesToTimeline(activeNewBatchIds, "replace")}
                    className="px-2.5 py-1.5 rounded-md text-[13px] text-[#98a8a0] hover:text-[#f1f4f2] cursor-pointer"
                  >
                    替换时间线
                  </button>
                </>
              )}

              {customerBeta ? (
                <button
                  type="button"
                  onClick={() => setOpenModal("player")}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#19201d] border border-[#34433c] text-[#f1f4f2] text-[13px] font-medium hover:bg-[#222c27] cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5 text-[#df9e42]" />
                  <span>预览全片节奏 ({totalTimelineSec.toFixed(1)}s)</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => void generateNodes(videoNodes.map((n) => n.id))}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[13px] font-semibold transition-colors duration-150 disabled:opacity-60 cursor-pointer ${
                    failedVideoIds.length === 0 && activeNewBatchIds.length === 0
                      ? "bg-[#df9e42] text-[#0b0e0d] hover:bg-[#eab05c]"
                      : "bg-[#19201d] border border-[#34433c] text-[#f1f4f2] hover:bg-[#212a26]"
                  }`}
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>
                    {activeNewBatchIds.length > 0 || failedVideoIds.length > 0
                      ? `全部重做（${videoNodes.length} 段）`
                      : `整批生成（${videoNodes.length} 段）`}
                  </span>
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {videoNodes.map((node) => {
              const cfg = node.config as VideoNodeConfig;
              const run = latestRunFor(node.id);
              const selected = selectedNodeId === node.id;
              const hasFl = graph.edges.some(
                (e) =>
                  e.target === node.id &&
                  (e.targetHandle === "firstFrame" || e.targetHandle === "lastFrame"),
              );
              const enhStatus = deriveNodeEnhanceStatus({
                node,
                runs,
                projectId: graph.projectId,
              });
              const enhanceFailed = enhStatus.state === "failed";
              const isPendingRun =
                enhStatus.state === "pending_unknown" || enhStatus.state === "running";
              const canCompare =
                enhStatus.state === "completed" ||
                enhStatus.state === "sample_demo" ||
                enhStatus.state === "running" ||
                enhStatus.state === "unrequested";

              return (
                <div
                  key={node.id}
                  onClick={() => selectNode(node.id)}
                  className={`rounded-lg bg-[#121715] border overflow-hidden transition-[border-color] duration-150 cursor-pointer flex flex-col ${
                    selected ? "border-[#df9e42]" : "border-[#242f2a] hover:border-[#34433c]"
                  }`}
                >
                  <div className="aspect-video bg-[#0b0e0d] border-b border-[#242f2a]">
                    {imgSrc(node.previewUrl) ? (
                      isVideoMediaUrl(node.previewUrl) ? (
                        <video
                          src={imgSrc(node.previewUrl)}
                          controls
                          playsInline
                          className="w-full h-full object-cover"
                          onClick={(e) => e.stopPropagation()}
                        />
                      ) : (
                        <img
                          src={imgSrc(node.previewUrl)}
                          alt={node.title}
                          className="w-full h-full object-cover"
                        />
                      )
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-[#98a8a0] text-[13px]">
                        待生成封面
                      </div>
                    )}
                  </div>
                  <div className="p-3.5 flex-1 flex flex-col justify-between gap-2.5">
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-[14px] font-semibold text-[#f1f4f2] truncate">
                          {node.title}
                        </h3>
                        <span className="text-[13px] text-[#98a8a0] tabular-nums shrink-0">
                          {cfg.seconds}s · {cfg.ratio}
                        </span>
                      </div>
                      <p className="text-[13px] text-[#98a8a0] line-clamp-2">{cfg.prompt}</p>
                      {!customerBeta && hasFl && cfg.requestedTier !== "omni" && (
                        <p className="text-[13px] text-[#df9e42]">
                          已接首尾帧：生成时将切换 omni 路由
                        </p>
                      )}
                      {!customerBeta && cfg.inlineEnhance !== "none" && !enhanceFailed && (
                        <p className="text-[13px] text-[#3ca374]">
                          内联精修：{cfg.inlineEnhance.toUpperCase()}（保留原片）
                        </p>
                      )}
                      {!customerBeta && enhanceFailed && (
                        <p className="text-[13px] text-[#df9e42] flex items-center gap-1">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                          <span>原片已保留，精修失败（费用已退）</span>
                        </p>
                      )}
                      {!customerBeta && run?.staleReason && (
                        <p className="text-[13px] text-[#df9e42]">{run.staleReason}</p>
                      )}
                      {!customerBeta && run?.error && !enhanceFailed && (
                        <p className="text-[13px] text-[#d15b4b]">{run.error}</p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-[#242f2a]">
                      <div className="flex items-center gap-3">
                        {customerBeta && backendMode !== "live-h3" ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              openNodeEditor(node.id);
                            }}
                            className="flex items-center gap-1 text-[13px] font-semibold text-[#df9e42] hover:underline cursor-pointer"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            <span>编辑描述与参数</span>
                          </button>
                        ) : isPendingRun ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void reconcilePendingRuns(true);
                            }}
                            className="text-[13px] font-semibold text-[#df9e42] hover:underline cursor-pointer"
                          >
                            {run?.status === "unknown" ? "待核对 · 找回原单" : "执行中 · 核对状态"}
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void generateNodes([node.id]);
                            }}
                            disabled={isSubmitting}
                            className="text-[13px] font-semibold text-[#df9e42] hover:underline disabled:opacity-60 cursor-pointer"
                          >
                            {run ? "重新生成" : "生成"}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            syncVideoNodesToTimeline([node.id], "append");
                          }}
                          className="flex items-center gap-0.5 text-[12px] text-[#98a8a0] hover:text-[#f1f4f2] cursor-pointer"
                          title="将此镜头追加到下方时间线"
                        >
                          <Plus className="w-3.5 h-3.5 text-[#df9e42]" />
                          <span>加入时间线</span>
                        </button>
                      </div>
                      {(canCompare || enhanceFailed) && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openABCompare(node.id);
                          }}
                          className={`flex items-center gap-1 text-[13px] hover:underline cursor-pointer ${
                            enhanceFailed
                              ? "text-[#df9e42]"
                              : enhStatus.state === "running"
                                ? "text-[#a7ccf2]"
                                : "text-[#3ca374]"
                          }`}
                        >
                          <Columns2 className="w-3.5 h-3.5" />
                          <span>
                            {enhanceFailed
                              ? "查看原片/重试"
                              : enhStatus.state === "running"
                                ? "精修中"
                                : enhStatus.state === "unrequested"
                                  ? "查看原片/精修"
                                  : enhStatus.state === "sample_demo"
                                    ? "示例对比"
                                    : "A/B 对比"}
                          </span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Stage 2: 2x2 Style-Lock Storyboard Grid */}
      {gridNodes.length > 0 && (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#242f2a] pb-2.5">
            <h2 className="text-[16px] font-semibold text-[#f1f4f2]">
              多宫格风格锁定与逐格重绘
            </h2>
            <span className="text-[13px] text-[#98a8a0]">
              勾选单格发起独立 1080p 重绘（不硬裁切）
            </span>
          </div>

          {gridNodes.map((node) => {
            const cfg = node.config as ImageNodeConfig;
            const run = latestRunFor(node.id);
            const selected = selectedNodeId === node.id;
            return (
              <div
                key={node.id}
                onClick={() => selectNode(node.id)}
                className={`p-4 rounded-lg bg-[#121715] border transition-[border-color] duration-150 ${
                  selected ? "border-[#df9e42]" : "border-[#242f2a]"
                }`}
              >
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                  <div className="lg:col-span-5 space-y-2.5">
                    <div className="aspect-video rounded-md overflow-hidden bg-[#0b0e0d] border border-[#242f2a]">
                      {imgSrc(node.previewUrl) ? (
                        <img
                          src={imgSrc(node.previewUrl)}
                          alt={node.title}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-[#98a8a0] text-[13px]">
                          待生成 2×2 预览图
                        </div>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {!customerBeta && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void generateNodes([node.id]);
                          }}
                          disabled={isSubmitting}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#df9e42] text-[#0b0e0d] text-[13px] font-semibold hover:bg-[#eab05c] disabled:opacity-60 cursor-pointer"
                        >
                          <Play className="w-3.5 h-3.5" />
                          <span>生成宫格</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          expandGridNode(node.id);
                        }}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#19201d] border border-[#34433c] text-[#f1f4f2] text-[13px] font-medium hover:bg-[#212a26] cursor-pointer"
                      >
                        <Grid2x2 className="w-3.5 h-3.5" />
                        <span>按所选格建重绘节点</span>
                      </button>
                    </div>
                    {run && (
                      <div className="text-[13px] text-[#98a8a0] tabular-nums">
                        最近运行：{run.status} · {run.resolvedModel}
                      </div>
                    )}
                  </div>

                  <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {(cfg.gridCells ?? []).map((cell) => (
                      <button
                        key={cell.cellIndex}
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleGridCell(node.id, cell.cellIndex);
                        }}
                        className={`text-left p-3 rounded-md border transition-colors duration-150 cursor-pointer ${
                          cell.selected
                            ? "bg-[#19201d] border-[#df9e42]/60"
                            : "bg-[#0e1210] border-[#242f2a] opacity-70"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 mb-1">
                          <span className="text-[13px] font-semibold text-[#f1f4f2]">
                            {cell.title}
                          </span>
                          {cell.selected ? (
                            <CheckSquare className="w-4 h-4 text-[#df9e42] shrink-0" />
                          ) : (
                            <Square className="w-4 h-4 text-[#98a8a0] shrink-0" />
                          )}
                        </div>
                        <p className="text-[13px] text-[#98a8a0] line-clamp-2">{cell.prompt}</p>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            );
          })}
        </section>
      )}

      {/* Stage 3: Independent High-Res Keyframes */}
      {keyframeNodes.length > 0 && (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#242f2a] pb-2.5">
            <h2 className="text-[16px] font-semibold text-[#f1f4f2]">
              高清关键帧（{keyframeNodes.length} 帧）
            </h2>
            <div className="flex flex-wrap items-center gap-2">
              {!customerBeta && (
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => void generateNodes(keyframeNodes.map((n) => n.id))}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#19201d] border border-[#34433c] text-[#f1f4f2] text-[13px] font-medium hover:bg-[#212a26] disabled:opacity-60 cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5 text-[#df9e42]" />
                  <span>整批重绘</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => createVideoSeriesFromKeyframes("continuous_fl2va")}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[13px] text-[#df9e42] hover:bg-[#df9e42]/10 cursor-pointer"
              >
                <Film className="w-3.5 h-3.5" />
                <span>串联首尾帧 (N→N-1)</span>
              </button>
              <button
                type="button"
                onClick={() => createVideoSeriesFromKeyframes("independent_shots")}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[13px] text-[#98a8a0] hover:text-[#f1f4f2] hover:bg-[#19201d] cursor-pointer"
              >
                <Layers className="w-3.5 h-3.5" />
                <span>生成独立镜头 (N→N)</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {keyframeNodes.map((node) => {
              const cfg = node.config as ImageNodeConfig;
              const run = latestRunFor(node.id);
              const selected = selectedNodeId === node.id;
              return (
                <div
                  key={node.id}
                  onClick={() => selectNode(node.id)}
                  className={`rounded-lg bg-[#121715] border overflow-hidden transition-[border-color] duration-150 cursor-pointer flex flex-col ${
                    selected ? "border-[#df9e42]" : "border-[#242f2a] hover:border-[#34433c]"
                  }`}
                >
                  <div className="aspect-video bg-[#0b0e0d] border-b border-[#242f2a]">
                    {imgSrc(node.previewUrl) ? (
                      <img
                        src={imgSrc(node.previewUrl)}
                        alt={node.title}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-[#98a8a0] text-[13px]">
                        待重绘
                      </div>
                    )}
                  </div>
                  <div className="p-3 flex-1 flex flex-col justify-between gap-2">
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-[14px] font-semibold text-[#f1f4f2] truncate">
                          {node.title}
                        </h3>
                        <span className="text-[13px] text-[#98a8a0] tabular-nums shrink-0">
                          {cfg.ratio}
                        </span>
                      </div>
                      <p className="mt-1 text-[13px] text-[#98a8a0] line-clamp-2">{cfg.prompt}</p>
                    </div>
                    <div className="flex items-center justify-between pt-2 border-t border-[#242f2a]">
                      <span className="text-[13px] text-[#98a8a0]">
                        {customerBeta
                          ? "样图就绪"
                          : run?.staleReason
                            ? "草稿已改，待重绘"
                            : run
                              ? run.status
                              : "就绪"}
                      </span>
                      {customerBeta ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openNodeEditor(node.id);
                          }}
                          className="text-[13px] font-medium text-[#df9e42] hover:underline cursor-pointer"
                        >
                          编辑描述
                        </button>
                      ) : run && (run.status === "unknown" || run.status === "submitting" || run.status === "running") ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void reconcilePendingRuns(true);
                          }}
                          className="text-[13px] font-medium text-[#df9e42] hover:underline cursor-pointer"
                        >
                          {run.status === "unknown" ? "待核对 · 找回原单" : "执行中…"}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void generateNodes([node.id]);
                          }}
                          disabled={isSubmitting}
                          className="text-[13px] font-medium text-[#df9e42] hover:underline disabled:opacity-60 cursor-pointer"
                        >
                          重绘
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Stage 4: Collapsible Script & Camera Language (keeps Mobile 390px first screen visual!) */}
      <section className="space-y-3">
        <details open className="group rounded-lg bg-[#121715] border border-[#242f2a]">
          <summary className="px-4 py-3 cursor-pointer flex items-center justify-between gap-2 select-none">
            <span className="text-[15px] font-semibold text-[#f1f4f2]">
              剧本设定与摄影机语言（点击展开/收起）
            </span>
            <button
              type="button"
              onClick={(e) => {
                e.preventDefault();
                addQuickNode("camera");
              }}
              className="flex items-center gap-1 px-2 py-1 rounded text-[13px] text-[#df9e42] hover:bg-[#19201d] cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>新增机位</span>
            </button>
          </summary>

          <div className="px-4 pb-4 pt-2 border-t border-[#242f2a] grid grid-cols-1 lg:grid-cols-2 gap-4">
            {scriptNodes.map((node) => {
              const cfg = node.config as ScriptNodeConfig;
              const selected = selectedNodeId === node.id;
              return (
                <div
                  key={node.id}
                  onClick={() => selectNode(node.id)}
                  className={`p-3.5 rounded-md bg-[#0e1210] border transition-[border-color] duration-150 cursor-pointer ${
                    selected ? "border-[#df9e42]" : "border-[#242f2a]"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <h3 className="text-[14px] font-semibold text-[#f1f4f2]">{node.title}</h3>
                    <span className="text-[13px] text-[#98a8a0] tabular-nums">
                      {cfg.characters.length} 角色 · {cfg.shots.length} 镜
                    </span>
                  </div>
                  <p className="text-[13px] text-[#c5d0ca] leading-relaxed">{cfg.summary}</p>
                </div>
              );
            })}

            {cameraNodes.map((node) => {
              const cfg = node.config as CameraNodeConfig;
              const compiled = compileCameraPrompt(cfg);
              const selected = selectedNodeId === node.id;
              return (
                <div
                  key={node.id}
                  onClick={() => selectNode(node.id)}
                  className={`p-3.5 rounded-md bg-[#0e1210] border transition-[border-color] duration-150 cursor-pointer ${
                    selected ? "border-[#df9e42]" : "border-[#242f2a]"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <h3 className="text-[14px] font-semibold text-[#f1f4f2]">{node.title}</h3>
                    <span className="text-[13px] text-[#df9e42]">点击编辑参数</span>
                  </div>
                  <p className="text-[13px] text-[#f1f4f2] mb-1.5">{compiled.summaryZh}</p>
                  <p className="text-[12px] text-[#98a8a0] line-clamp-2">{compiled.promptEn}</p>
                </div>
              );
            })}
          </div>
        </details>
      </section>

      {/* Stage 5: Master Timeline with Inline Trim, Thumb Steppers & Local Preview Player */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#242f2a] pb-2.5">
          <h2 className="text-[16px] font-semibold text-[#f1f4f2]">
            {customerBeta ? "时间线剪辑与本地样片预览" : "时间线合片与 SeedVR2-7B-Sharp 母带精修"}
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[13px] text-[#98a8a0] tabular-nums">
              {graph.timeline.clips.length} 段 · 预览输出 {totalTimelineSec.toFixed(1)}s（
              {Math.round(totalTimelineSec * 24)} 帧 @ 24fps）
            </span>
            {canUndoRemovedClip && lastRemovedTimelineClip && (
              <button
                type="button"
                onClick={undoRemoveTimelineClip}
                className="flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#261d10] border border-[#df9e42]/60 text-[#f6c478] text-[12px] font-medium hover:bg-[#332714] cursor-pointer"
              >
                <Undo2 className="w-3 h-3" />
                <span>撤销删除</span>
              </button>
            )}
            {graph.timeline.clips.length > 0 && (
              <button
                type="button"
                onClick={() => setOpenModal("player")}
                className="flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#df9e42]/18 border border-[#df9e42]/60 text-[#f6c478] text-[12px] font-medium hover:bg-[#df9e42]/28 cursor-pointer"
              >
                <Play className="w-3 h-3" />
                <span>播放预览</span>
              </button>
            )}
          </div>
        </div>

        <div className="rounded-lg bg-[#121715] border border-[#242f2a] p-4 space-y-4">
          {graph.timeline.clips.length === 0 ? (
            <div className="space-y-3 py-1">
              <p className="text-[13px] text-[#98a8a0]">
                当前时间线为空。您可以一键恢复已有镜头，或点击上方任意视频卡片的「+ 加入时间线」。
              </p>
              <div className="flex flex-wrap items-center gap-2">
                {videoNodes.length > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      syncVideoNodesToTimeline(
                        videoNodes.map((n) => n.id),
                        "replace",
                      )
                    }
                    className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#df9e42] text-[#0b0e0d] text-[13px] font-semibold hover:bg-[#eab05c] cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>一键恢复全部镜头到时间线（{videoNodes.length} 段）</span>
                  </button>
                )}
                {canUndoRemovedClip && (
                  <button
                    type="button"
                    onClick={undoRemoveTimelineClip}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#19201d] border border-[#34433c] text-[#f1f4f2] text-[13px] font-medium cursor-pointer"
                  >
                    <Undo2 className="w-3.5 h-3.5 text-[#df9e42]" />
                    <span>撤销上次删除</span>
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              {graph.timeline.clips.map((clip, idx) => {
                const srcNode = videoNodeMap.get(clip.sourceNodeId);
                const srcSec = srcNode ? (srcNode.config as VideoNodeConfig).seconds : undefined;
                const usedSec = Math.max(0, Number((clip.trimEndSec - clip.trimStartSec).toFixed(1)));
                const segInfo = playbackPlan.segments[idx];
                const effectiveXfade = segInfo?.transitionDurationSec ?? 0;
                const xfadeClamped =
                  idx < graph.timeline.clips.length - 1 &&
                  clip.transitionAfter.type === "xfade" &&
                  effectiveXfade < clip.transitionAfter.durationSec;

                return (
                  <div
                    key={clip.clipId}
                    className="flex flex-wrap items-center justify-between gap-3 py-2.5 px-3 rounded-md bg-[#0e1210] border border-[#242f2a]"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="text-[13px] text-[#98a8a0] tabular-nums w-5">{idx + 1}</span>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[14px] font-medium text-[#f1f4f2] truncate">
                            {clip.label}
                          </span>
                          <span className="text-[11px] text-[#98a8a0] tabular-nums">
                            {srcSec !== undefined ? `素材时长 ${srcSec}s · ` : ""}本次使用 {usedSec.toFixed(1)}s
                          </span>
                          {srcSec !== undefined && clip.trimStartSec === 0 && srcSec !== clip.trimEndSec && (
                            <button
                              type="button"
                              onClick={() =>
                                updateTimelineClip(clip.clipId, {
                                  trimStartSec: 0,
                                  trimEndSec: srcSec,
                                })
                              }
                              className="text-[11px] text-[#df9e42] hover:underline cursor-pointer"
                            >
                              对齐至 {srcSec}s
                            </button>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 mt-1 text-[12px] text-[#98a8a0] tabular-nums">
                          <label className="inline-flex items-center gap-1">
                            <span>入点</span>
                            <input
                              type="number"
                              step={0.5}
                              min={0}
                              max={Math.max(0, clip.trimEndSec - 0.5)}
                              value={clip.trimStartSec}
                              onChange={(e) =>
                                updateTimelineClip(clip.clipId, {
                                  trimStartSec: Math.max(0, Number(e.target.value)),
                                })
                              }
                              className="w-14 rounded bg-[#161d1a] border border-[#242f2a] px-1.5 py-0.5 text-[#f1f4f2]"
                            />
                          </label>
                          <label className="inline-flex items-center gap-1">
                            <span>出点</span>
                            <button
                              type="button"
                              aria-label="缩短 0.5 秒"
                              onClick={() =>
                                updateTimelineClip(clip.clipId, {
                                  trimEndSec: Number(
                                    Math.max(clip.trimStartSec + 0.5, clip.trimEndSec - 0.5).toFixed(1),
                                  ),
                                })
                              }
                              className="p-1 rounded bg-[#161d1a] border border-[#242f2a] text-[#c5d0ca] hover:text-[#f1f4f2] cursor-pointer"
                            >
                              <Minus className="w-3 h-3" />
                            </button>
                            <input
                              type="number"
                              step={0.5}
                              min={clip.trimStartSec + 0.5}
                              max={30}
                              value={clip.trimEndSec}
                              onChange={(e) =>
                                updateTimelineClip(clip.clipId, {
                                  trimEndSec: Math.max(clip.trimStartSec + 0.5, Number(e.target.value)),
                                })
                              }
                              className="w-14 rounded bg-[#161d1a] border border-[#242f2a] px-1.5 py-0.5 text-[#f1f4f2]"
                            />
                            <button
                              type="button"
                              aria-label="延长 0.5 秒"
                              onClick={() =>
                                updateTimelineClip(clip.clipId, {
                                  trimEndSec: Number(Math.min(30, clip.trimEndSec + 0.5).toFixed(1)),
                                })
                              }
                              className="p-1 rounded bg-[#161d1a] border border-[#242f2a] text-[#c5d0ca] hover:text-[#f1f4f2] cursor-pointer"
                            >
                              <Plus className="w-3 h-3" />
                            </button>
                          </label>
                          <select
                            aria-label="采用产物版本"
                            value={clip.artifactVariant}
                            onChange={(e) =>
                              updateTimelineClip(clip.clipId, {
                                artifactVariant: e.target.value === "enhanced" ? "enhanced" : "orig",
                              })
                            }
                            className="rounded bg-[#161d1a] border border-[#242f2a] px-1.5 py-0.5 text-[#f1f4f2]"
                          >
                            <option value="orig">原片</option>
                            <option value="enhanced">精修版</option>
                          </select>
                          {idx < graph.timeline.clips.length - 1 && (
                            <select
                              aria-label="转场方式"
                              value={`${clip.transitionAfter.type}:${clip.transitionAfter.durationSec}`}
                              onChange={(e) => {
                                const [t, d] = e.target.value.split(":");
                                updateTimelineClip(clip.clipId, {
                                  transitionAfter: {
                                    type: t === "xfade" ? "xfade" : "cut",
                                    durationSec: Number(d ?? 0),
                                  },
                                });
                              }}
                              className="rounded bg-[#161d1a] border border-[#242f2a] px-1.5 py-0.5 text-[#f1f4f2]"
                            >
                              <option value="xfade:0.5">叠化 0.5s</option>
                              <option value="xfade:1">叠化 1.0s</option>
                              <option value="cut:0">硬切 0s</option>
                            </select>
                          )}
                          {xfadeClamped && (
                            <span className="text-[11px] text-[#df9e42]">
                              短片段叠化自动限至 {effectiveXfade.toFixed(2)}s
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => duplicateTimelineClip(clip.clipId)}
                        title="同素材二次入剪并独立裁切"
                        className="flex items-center gap-1 px-2 py-1 rounded text-[13px] text-[#98a8a0] hover:text-[#f1f4f2] hover:bg-[#19201d] cursor-pointer"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        <span>复用裁段</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => removeTimelineClip(clip.clipId)}
                        aria-label="移出时间线"
                        className="p-1 rounded text-[#98a8a0] hover:text-[#d15b4b] cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Single Audio Track Mapping Control */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#242f2a]">
            <div className="flex flex-wrap items-center gap-2.5 text-[13px] text-[#98a8a0]">
              <Music className="w-4 h-4 text-[#df9e42]" />
              {graph.timeline.audioTrack ? (
                <>
                  <span className="text-[#f1f4f2]">{graph.timeline.audioTrack.label}</span>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={Math.round(graph.timeline.audioTrack.volume * 100)}
                    onChange={(e) =>
                      setAudioTrack({
                        ...graph.timeline.audioTrack!,
                        volume: Number(e.target.value) / 100,
                      })
                    }
                    className="w-24 accent-[#df9e42]"
                    aria-label="单音轨音量"
                  />
                  <span className="tabular-nums">
                    {Math.round(graph.timeline.audioTrack.volume * 100)}%
                  </span>
                  <button
                    type="button"
                    onClick={() => setAudioTrack(null)}
                    className="text-[#d15b4b] hover:underline cursor-pointer"
                  >
                    移除配乐
                  </button>
                </>
              ) : (
                <>
                  <span>当前使用视频原声（单轨映射）</span>
                  <button
                    type="button"
                    onClick={() =>
                      setAudioTrack({
                        trackId: `aud_${Date.now().toString(36)}`,
                        label: "圣诞八音盒配乐 (BGM · 14s)",
                        startSec: 0,
                        endSec: 14,
                        volume: 0.75,
                      })
                    }
                    className="text-[#df9e42] hover:underline cursor-pointer"
                  >
                    挂载示例单轨配乐
                  </button>
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {customerBeta ? (
                <>
                  <button
                    type="button"
                    onClick={() => setOpenModal("player")}
                    className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#df9e42] text-[#0b0e0d] text-[13px] font-semibold hover:bg-[#eab05c] cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>播放样片预览</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setOpenModal("export")}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#19201d] border border-[#34433c] text-[#f1f4f2] text-[13px] font-medium hover:bg-[#212a26] cursor-pointer"
                  >
                    <Archive className="w-3.5 h-3.5 text-[#df9e42]" />
                    <span>保存工程包（非视频）</span>
                  </button>
                </>
              ) : (
                masterNodes[0] && (
                  <>
                    <button
                      type="button"
                      onClick={() => openABCompare(masterNodes[0]!.id, true)}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#19201d] border border-[#34433c] text-[#f1f4f2] text-[13px] font-medium hover:bg-[#212a26] cursor-pointer"
                    >
                      <Columns2 className="w-3.5 h-3.5 text-[#3ca374]" />
                      <span>示例 A/B 对比</span>
                    </button>
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={() => void generateNodes([masterNodes[0]!.id])}
                      className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#df9e42] text-[#0b0e0d] text-[13px] font-semibold hover:bg-[#eab05c] disabled:opacity-60 cursor-pointer"
                    >
                      <Scissors className="w-3.5 h-3.5" />
                      <span>
                        {(masterNodes[0]!.config as MasterNodeConfig).enhanceMode === "none"
                          ? "合片导出"
                          : "精修并合片"}
                      </span>
                    </button>
                  </>
                )
              )}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
};
