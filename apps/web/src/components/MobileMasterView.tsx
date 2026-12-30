import React, { useState } from "react";
import type { EnhanceMode, MasterNodeConfig } from "@deer-studio/core";
import { Archive, Columns2, MessageSquare, Play, Scissors } from "lucide-react";
import { isCustomerBetaMode } from "@/lib/appMode";
import { deriveNodeEnhanceStatus } from "@/lib/enhanceStatus";
import { buildStoryboardPlaybackPlan } from "@/lib/storyboardPlayback";
import { useStudioStore } from "@/store/useStudioStore";
import { DirectorSidebar } from "./DirectorSidebar";

/**
 * Dedicated Mobile Tab 4:
 * - In Customer Beta mode ("精修与导出"): focuses cleanly on local storyboard preview,
 *   saving portable project bundles (.deer.zip, explicitly NOT video export), A/B sample slider,
 *   and trial feedback — hiding dev/QA task-log jargon.
 * - In Dev/QA mode ("精修与任务记录"): uses shared `deriveNodeEnhanceStatus` matching `ABComparatorModal`.
 */
export const MobileMasterView: React.FC = () => {
  const { graph, resolvedAssetUrls, runs, backendInfo, updateNodeConfig, generateNodes, isSubmitting, openABCompare, setOpenModal } =
    useStudioStore();
  const customerBeta = isCustomerBetaMode();
  const [subTab, setSubTab] = useState<"enhance" | "runs">("enhance");

  const master = graph.nodes.find((n) => n.kind === "master");
  const masterCfg = master ? (master.config as MasterNodeConfig) : null;
  const videoNodes = graph.nodes.filter((n) => n.kind === "video");

  // Shared single source of truth with StoryboardView & StoryboardPlayerModal
  const totalSec = buildStoryboardPlaybackPlan(graph, resolvedAssetUrls).totalDurationSec;

  return (
    <div className="h-full w-full flex flex-col bg-[#0b0e0d]">
      {!customerBeta && (
        <div className="px-3.5 py-2.5 border-b border-[#242f2a] bg-[#101513] flex items-center gap-2">
          <button
            type="button"
            onClick={() => setSubTab("enhance")}
            className={`flex-1 py-1.5 rounded-md text-[13px] font-medium cursor-pointer ${
              subTab === "enhance" ? "bg-[#1d2521] text-[#f1f4f2]" : "text-[#98a8a0]"
            }`}
          >
            精修与合片
          </button>
          <button
            type="button"
            onClick={() => setSubTab("runs")}
            className={`flex-1 py-1.5 rounded-md text-[13px] font-medium cursor-pointer ${
              subTab === "runs" ? "bg-[#1d2521] text-[#f1f4f2]" : "text-[#98a8a0]"
            }`}
          >
            任务记录
          </button>
        </div>
      )}

      {!customerBeta && subTab === "runs" ? (
        <div className="flex-1 min-h-0">
          <DirectorSidebar forcedTab="runs" />
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto p-4 space-y-5 pb-20">
          {customerBeta ? (
            <div className="p-4 rounded-xl bg-[#121715] border border-[#2c3933] space-y-3.5">
              <div className="space-y-1">
                <h2 className="text-[16px] font-semibold text-[#f1f4f2]">
                  预览样片与交接工程包
                </h2>
                <p className="text-[13px] text-[#98a8a0] leading-relaxed">
                  当前时间线共 {graph.timeline.clips.length} 段（约 {totalSec.toFixed(1)}s）。当前试用版支持
                  <strong>本地播放样片节奏</strong>与<strong>保存可续编工程包 (.deer.zip)</strong>；真正的云端成片视频导出将在后续接入真实算力后开放。
                </p>
              </div>

              <div className="grid grid-cols-1 gap-2">
                <button
                  type="button"
                  onClick={() => setOpenModal("player")}
                  className="w-full flex items-center justify-center gap-1.5 py-2.5 rounded-lg bg-[#df9e42] text-[#0b0e0d] text-[14px] font-semibold cursor-pointer"
                >
                  <Play className="w-4 h-4" />
                  <span>播放本地分镜预览（{totalSec.toFixed(1)}s）</span>
                </button>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setOpenModal("export")}
                    className="flex items-center justify-center gap-1.5 py-2 rounded-lg bg-[#19201d] border border-[#34433c] text-[#f1f4f2] text-[13px] font-medium cursor-pointer"
                  >
                    <Archive className="w-4 h-4 text-[#df9e42]" />
                    <span>保存工程包</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setOpenModal("feedback")}
                    className="flex items-center justify-center gap-1.5 py-2 rounded-lg bg-[#19201d] border border-[#34433c] text-[#f1f4f2] text-[13px] font-medium cursor-pointer"
                  >
                    <MessageSquare className="w-4 h-4 text-[#3ca374]" />
                    <span>反馈试用体验</span>
                  </button>
                </div>
              </div>
            </div>
          ) : (
            master &&
            masterCfg && (
              <div className="p-4 rounded-lg bg-[#121715] border border-[#242f2a] space-y-3">
                <h2 className="text-[16px] font-semibold text-[#f1f4f2]">
                  SeedVR2-7B-Sharp 母带精修与合片
                </h2>
                <p className="text-[13px] text-[#98a8a0]">
                  当前时间线共 {graph.timeline.clips.length} 段。精修与合片保留不可变原片，按叠化后输出成片时长处理（离线联调输出标注样片预览）。
                </p>
                {backendInfo.liveCapabilities?.enhanceEnabled === false ? (
                  <div className="p-2.5 rounded-md bg-[#131a17] border border-[#242f2a] text-[12px] text-[#98a8a0]">
                    当前集群专注原生 1080p 电影直出（2K/4K 精修已下线）。
                  </div>
                ) : (
                  <label className="block space-y-1">
                    <span className="text-[13px] text-[#98a8a0]">选择精修规格</span>
                    <select
                      value={masterCfg.enhanceMode}
                      onChange={(e) =>
                        updateNodeConfig(master.id, { enhanceMode: e.target.value as EnhanceMode })
                      }
                      className="w-full rounded-md bg-[#0e1210] border border-[#242f2a] px-3 py-2 text-[14px] text-[#f1f4f2]"
                    >
                      <option value="none">仅叠化合片</option>
                      <option value="1080p_master">1080p 7B-Sharp 锐化</option>
                      <option value="2k">2K 精修</option>
                      <option value="4k">4K 电影母带</option>
                    </select>
                  </label>
                )}

                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={() => void generateNodes([master.id])}
                    className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-md bg-[#df9e42] text-[#0b0e0d] text-[14px] font-semibold disabled:opacity-60 cursor-pointer"
                  >
                    <Scissors className="w-4 h-4" />
                    <span>{isSubmitting ? "提交中…" : "执行合片"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openABCompare(master.id, true)}
                    className="flex items-center gap-1 px-3 py-2 rounded-md bg-[#19201d] border border-[#34433c] text-[#3ca374] text-[13px] font-medium cursor-pointer"
                  >
                    <Columns2 className="w-4 h-4" />
                    <span>示例对比</span>
                  </button>
                </div>
              </div>
            )
          )}

          <div className="space-y-2.5">
            <h3 className="text-[14px] font-semibold text-[#f1f4f2]">
              {customerBeta ? "各镜头画质示例对比（A/B 卷帘）" : "单段视频原片与精修对比"}
            </h3>
            {videoNodes.map((v) => {
              const info = deriveNodeEnhanceStatus({
                node: v,
                runs: customerBeta ? [] : runs,
                projectId: graph.projectId,
                forceDemoFallback: customerBeta && Boolean(v.enhancedPreviewUrl),
              });
              const toneClass = customerBeta
                ? "text-[#98a8a0]"
                : info.state === "running"
                  ? "text-[#a7ccf2]"
                  : info.state === "failed" || info.state === "pending_unknown"
                    ? "text-[#df9e42]"
                    : info.state === "completed"
                      ? "text-[#3ca374]"
                      : "text-[#98a8a0]";
              const subtitleText = customerBeta
                ? v.enhancedPreviewUrl
                  ? "内置样片 · 支持拖拽 A/B 画质对比"
                  : "内置样片 · 仅当前预览画面"
                : info.shortLabel;
              return (
                <div
                  key={v.id}
                  className="p-3 rounded-lg bg-[#121715] border border-[#242f2a] flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="text-[14px] font-medium text-[#f1f4f2] truncate">{v.title}</div>
                    <div className={`text-[12px] ${toneClass}`}>{subtitleText}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => openABCompare(v.id, customerBeta)}
                    className="px-3 py-1.5 rounded-md bg-[#19201d] border border-[#34433c] text-[#f1f4f2] text-[13px] shrink-0 cursor-pointer"
                  >
                    {customerBeta || info.state === "sample_demo" ? "查看示例" : "打开对比"}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
