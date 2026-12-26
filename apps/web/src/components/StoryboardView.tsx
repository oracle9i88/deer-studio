import React from "react";
import {
  compileCameraPrompt,
  formatUnits,
  type CameraNodeConfig,
  type ImageNodeConfig,
  type MasterNodeConfig,
  type ScriptNodeConfig,
  type VideoNodeConfig,
} from "@deer-studio/core";
import {
  CheckSquare,
  Columns2,
  Copy,
  Film,
  Grid2x2,
  Layers,
  Play,
  Plus,
  Scissors,
  Sparkles,
  Square,
  Trash2,
} from "lucide-react";
import { useStudioStore } from "@/store/useStudioStore";

export const StoryboardView: React.FC = () => {
  const {
    graph,
    runs,
    selectedNodeId,
    selectNode,
    toggleGridCell,
    expandGridNode,
    createVideoSeriesFromKeyframes,
    requestQuoteForNodes,
    openABCompare,
    duplicateTimelineClip,
    removeTimelineClip,
    addQuickNode,
  } = useStudioStore();

  const scriptNodes = graph.nodes.filter((n) => n.kind === "script");
  const cameraNodes = graph.nodes.filter((n) => n.kind === "camera");
  const gridNodes = graph.nodes.filter((n) => n.kind === "image" && (n.config as ImageNodeConfig).isGrid);
  const keyframeNodes = graph.nodes.filter((n) => n.kind === "image" && !(n.config as ImageNodeConfig).isGrid);
  const videoNodes = graph.nodes.filter((n) => n.kind === "video");
  const masterNodes = graph.nodes.filter((n) => n.kind === "master");

  const latestRunFor = (nodeId: string) => runs.find((r) => r.nodeId === nodeId && r.projectId === graph.projectId);

  const totalTimelineSec = graph.timeline.clips.reduce((acc, clip, idx) => {
    const dur = Math.max(0, clip.trimEndSec - clip.trimStartSec);
    const overlap =
      idx < graph.timeline.clips.length - 1 && clip.transitionAfter.type === "xfade"
        ? clip.transitionAfter.durationSec
        : 0;
    return acc + dur - overlap;
  }, 0);

  return (
    <div className="h-full overflow-y-auto px-4 md:px-6 py-5 space-y-8 max-w-[1160px] mx-auto">
      {/* Stage 1: Script & Camera Language */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#242f2a] pb-2.5">
          <h2 className="text-[16px] font-semibold text-[#f1f4f2]">
            剧本设定与摄影机语言
          </h2>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => addQuickNode("camera")}
              className="flex items-center gap-1 px-2.5 py-1 rounded-md text-[13px] text-[#98a8a0] hover:text-[#f1f4f2] hover:bg-[#19201d] transition-colors duration-150 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>新增机位</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {scriptNodes.map((node) => {
            const cfg = node.config as ScriptNodeConfig;
            const selected = selectedNodeId === node.id;
            return (
              <div
                key={node.id}
                onClick={() => selectNode(node.id)}
                className={`p-4 rounded-lg bg-[#121715] border transition-[border-color] duration-150 cursor-pointer ${
                  selected ? "border-[#df9e42]" : "border-[#242f2a] hover:border-[#34433c]"
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-2">
                  <h3 className="text-[14px] font-semibold text-[#f1f4f2]">{node.title}</h3>
                  <span className="text-[13px] text-[#98a8a0] tabular-nums">
                    {cfg.characters.length} 角色 · {cfg.shots.length} 镜
                  </span>
                </div>
                <p className="text-[14px] text-[#c5d0ca] leading-relaxed">{cfg.summary}</p>
                {cfg.characters.length > 0 && (
                  <div className="mt-3 pt-3 border-t border-[#242f2a] space-y-1.5">
                    {cfg.characters.map((ch) => (
                      <div key={ch.id} className="text-[13px] text-[#98a8a0]">
                        <span className="text-[#f1f4f2] font-medium">{ch.name}：</span>
                        {ch.visualTraits}
                      </div>
                    ))}
                  </div>
                )}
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
                className={`p-4 rounded-lg bg-[#121715] border transition-[border-color] duration-150 cursor-pointer ${
                  selected ? "border-[#df9e42]" : "border-[#242f2a] hover:border-[#34433c]"
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-2">
                  <h3 className="text-[14px] font-semibold text-[#f1f4f2]">{node.title}</h3>
                  <span className="text-[13px] text-[#df9e42]">点击右侧微调焦段与运镜</span>
                </div>
                <p className="text-[14px] text-[#f1f4f2] mb-2">{compiled.summaryZh}</p>
                <p className="text-[13px] text-[#98a8a0] bg-[#0b0e0d] rounded-md px-3 py-2 border border-[#242f2a]">
                  {compiled.promptEn}
                </p>
              </div>
            );
          })}
        </div>
      </section>

      {/* Stage 2: 2x2 Style-Lock Storyboard Grid */}
      {gridNodes.length > 0 && (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#242f2a] pb-2.5">
            <h2 className="text-[16px] font-semibold text-[#f1f4f2]">
              多宫格风格锁定与逐格重绘
            </h2>
            <span className="text-[13px] text-[#98a8a0]">
              先锁全片风格，再按勾选单格发起独立 1080p 重绘（不硬裁切）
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
                      {node.previewUrl ? (
                        <img
                          src={node.previewUrl}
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
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          requestQuoteForNodes([node.id]);
                        }}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#df9e42] text-[#0b0e0d] text-[13px] font-semibold hover:bg-[#eab05c] transition-colors duration-150 cursor-pointer"
                      >
                        <Play className="w-3.5 h-3.5" />
                        <span>询价生成宫格</span>
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          expandGridNode(node.id);
                        }}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#19201d] border border-[#34433c] text-[#f1f4f2] text-[13px] font-medium hover:bg-[#212a26] transition-colors duration-150 cursor-pointer"
                      >
                        <Grid2x2 className="w-3.5 h-3.5" />
                        <span>按所选格建重绘节点</span>
                      </button>
                    </div>
                    {run && (
                      <div className="text-[13px] text-[#98a8a0] tabular-nums">
                        最近运行：{run.status} · 报价 {formatUnits(run.quotedWeightedMs)} 支
                      </div>
                    )}
                  </div>

                  <div className="lg:col-span-7 space-y-2">
                    <div className="text-[14px] font-medium text-[#f1f4f2] mb-1">
                      勾选需要独立重绘的分镜格（保留格号与本镜描述）
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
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
              </div>
            );
          })}
        </section>
      )}

      {/* Stage 3: Independent High-Res Keyframes */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#242f2a] pb-2.5">
          <h2 className="text-[16px] font-semibold text-[#f1f4f2]">
            高清关键帧（{keyframeNodes.length} 帧）
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            {keyframeNodes.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => requestQuoteForNodes(keyframeNodes.map((n) => n.id))}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#19201d] border border-[#34433c] text-[#f1f4f2] text-[13px] font-medium hover:bg-[#212a26] transition-colors duration-150 cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5 text-[#df9e42]" />
                  <span>整批询价重绘</span>
                </button>
                <button
                  type="button"
                  onClick={() => createVideoSeriesFromKeyframes("continuous_fl2va")}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[13px] text-[#df9e42] hover:bg-[#df9e42]/10 transition-colors duration-150 cursor-pointer"
                >
                  <Film className="w-3.5 h-3.5" />
                  <span>串联连续首尾帧 (N→N-1)</span>
                </button>
                <button
                  type="button"
                  onClick={() => createVideoSeriesFromKeyframes("independent_shots")}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[13px] text-[#98a8a0] hover:text-[#f1f4f2] hover:bg-[#19201d] transition-colors duration-150 cursor-pointer"
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>生成独立镜头 (N→N)</span>
                </button>
              </>
            )}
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
                <div className="aspect-video bg-[#0b0e0d] border-b border-[#242f2a] relative">
                  {node.previewUrl ? (
                    <img src={node.previewUrl} alt={node.title} className="w-full h-full object-cover" />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-[#98a8a0] text-[13px]">
                      待重绘
                    </div>
                  )}
                </div>
                <div className="p-3 flex-1 flex flex-col justify-between gap-2">
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-[14px] font-semibold text-[#f1f4f2] truncate">{node.title}</h3>
                      <span className="text-[13px] text-[#98a8a0] tabular-nums shrink-0">{cfg.ratio}</span>
                    </div>
                    <p className="mt-1 text-[13px] text-[#98a8a0] line-clamp-2">{cfg.prompt}</p>
                  </div>
                  <div className="flex items-center justify-between pt-2 border-t border-[#242f2a]">
                    <span className="text-[13px] text-[#98a8a0]">
                      {run?.staleReason ? "已过期" : run ? run.status : "就绪"}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        requestQuoteForNodes([node.id]);
                      }}
                      className="text-[13px] font-medium text-[#df9e42] hover:underline cursor-pointer"
                    >
                      询价重绘
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Stage 4: Video Shots (with route escalation transparency & A/B compare) */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#242f2a] pb-2.5">
          <h2 className="text-[16px] font-semibold text-[#f1f4f2]">
            MiniMax-H3 视频片段（{videoNodes.length} 段）
          </h2>
          {videoNodes.length > 0 && (
            <button
              type="button"
              onClick={() => requestQuoteForNodes(videoNodes.map((n) => n.id))}
              className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#df9e42] text-[#0b0e0d] text-[13px] font-semibold hover:bg-[#eab05c] transition-colors duration-150 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              <span>整批询价并审批出片</span>
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {videoNodes.map((node) => {
            const cfg = node.config as VideoNodeConfig;
            const run = latestRunFor(node.id);
            const selected = selectedNodeId === node.id;
            const hasFl = graph.edges.some(
              (e) => e.target === node.id && (e.targetHandle === "firstFrame" || e.targetHandle === "lastFrame"),
            );
            return (
              <div
                key={node.id}
                onClick={() => selectNode(node.id)}
                className={`rounded-lg bg-[#121715] border overflow-hidden transition-[border-color] duration-150 cursor-pointer flex flex-col ${
                  selected ? "border-[#df9e42]" : "border-[#242f2a] hover:border-[#34433c]"
                }`}
              >
                <div className="aspect-video bg-[#0b0e0d] border-b border-[#242f2a]">
                  {node.previewUrl ? (
                    <img src={node.previewUrl} alt={node.title} className="w-full h-full object-cover" />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-[#98a8a0] text-[13px]">
                      待生成封面
                    </div>
                  )}
                </div>
                <div className="p-3.5 flex-1 flex flex-col justify-between gap-2.5">
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-[14px] font-semibold text-[#f1f4f2] truncate">{node.title}</h3>
                      <span className="text-[13px] text-[#98a8a0] tabular-nums shrink-0">
                        {cfg.seconds}s · {cfg.resolution}
                      </span>
                    </div>
                    <p className="text-[13px] text-[#98a8a0] line-clamp-2">{cfg.prompt}</p>
                    {hasFl && cfg.requestedTier !== "omni" && (
                      <p className="text-[13px] text-[#df9e42]">
                        已接首尾帧：询价时将自动切至 omni 全能路由
                      </p>
                    )}
                    {cfg.inlineEnhance !== "none" && (
                      <p className="text-[13px] text-[#3ca374]">
                        附加内联精修：{cfg.inlineEnhance.toUpperCase()}（保留原片不可变）
                      </p>
                    )}
                    {run?.staleReason && (
                      <p className="text-[13px] text-[#df9e42]">{run.staleReason}</p>
                    )}
                    {run?.error && (
                      <p className="text-[13px] text-[#d15b4b]">{run.error}</p>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-2.5 border-t border-[#242f2a]">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        requestQuoteForNodes([node.id]);
                      }}
                      className="text-[13px] font-semibold text-[#df9e42] hover:underline cursor-pointer"
                    >
                      询价执行
                    </button>
                    {node.enhancedPreviewUrl && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openABCompare(node.id);
                        }}
                        className="flex items-center gap-1 text-[13px] text-[#3ca374] hover:underline cursor-pointer"
                      >
                        <Columns2 className="w-3.5 h-3.5" />
                        <span>A/B 对比</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Stage 5: Master Timeline & SeedVR2 A/B */}
      <section className="space-y-3 pb-8">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#242f2a] pb-2.5">
          <h2 className="text-[16px] font-semibold text-[#f1f4f2]">
            时间线合片与 SeedVR2-7B-Sharp 母带精修
          </h2>
          <span className="text-[13px] text-[#98a8a0] tabular-nums">
            共 {graph.timeline.clips.length} 段 · 预计成片 {totalTimelineSec.toFixed(1)}s（{Math.round(totalTimelineSec * 24)} 帧 @ 24fps）
          </span>
        </div>

        <div className="rounded-lg bg-[#121715] border border-[#242f2a] p-4 space-y-4">
          <div className="space-y-2">
            {graph.timeline.clips.map((clip, idx) => (
              <div
                key={clip.clipId}
                className="flex flex-wrap items-center justify-between gap-3 py-2.5 px-3 rounded-md bg-[#0e1210] border border-[#242f2a]"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="text-[13px] text-[#98a8a0] tabular-nums w-5">{idx + 1}</span>
                  <div className="min-w-0">
                    <div className="text-[14px] font-medium text-[#f1f4f2] truncate">{clip.label}</div>
                    <div className="text-[13px] text-[#98a8a0] tabular-nums">
                      裁点 {clip.trimStartSec.toFixed(1)}s – {clip.trimEndSec.toFixed(1)}s · 版本{" "}
                      {clip.artifactVariant === "enhanced" ? "精修母带" : "不可变原片"}
                      {idx < graph.timeline.clips.length - 1
                        ? ` · 接续 ${clip.transitionAfter.type === "xfade" ? `叠化 ${clip.transitionAfter.durationSec}s` : "硬切"}`
                        : ""}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => duplicateTimelineClip(clip.clipId)}
                    title="同素材二次入剪并独立裁切"
                    className="flex items-center gap-1 px-2 py-1 rounded text-[13px] text-[#98a8a0] hover:text-[#f1f4f2] hover:bg-[#19201d] transition-colors duration-150 cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>复用裁段</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => removeTimelineClip(clip.clipId)}
                    aria-label="移出时间线"
                    className="p-1 rounded text-[#98a8a0] hover:text-[#d15b4b] transition-colors duration-150 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#242f2a]">
            <div className="text-[13px] text-[#98a8a0]">
              单音轨映射：{graph.timeline.audioTrack ? `${graph.timeline.audioTrack.label}（音量 ${Math.round(graph.timeline.audioTrack.volume * 100)}%）` : "保留原片人声/环境音（首版严格单轨映射，不静默丢轨）"}
            </div>
            <div className="flex items-center gap-2">
              {masterNodes[0] && (
                <>
                  <button
                    type="button"
                    onClick={() => openABCompare(masterNodes[0]!.id)}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#19201d] border border-[#34433c] text-[#f1f4f2] text-[13px] font-medium hover:bg-[#212a26] transition-colors duration-150 cursor-pointer"
                  >
                    <Columns2 className="w-3.5 h-3.5 text-[#3ca374]" />
                    <span>A/B 静帧对比</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => requestQuoteForNodes([masterNodes[0]!.id])}
                    className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#df9e42] text-[#0b0e0d] text-[13px] font-semibold hover:bg-[#eab05c] transition-colors duration-150 cursor-pointer"
                  >
                    <Scissors className="w-3.5 h-3.5" />
                    <span>
                      {(masterNodes[0]!.config as MasterNodeConfig).enhanceMode === "none"
                        ? "询价合片导出"
                        : "询价精修并合片"}
                    </span>
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
};
