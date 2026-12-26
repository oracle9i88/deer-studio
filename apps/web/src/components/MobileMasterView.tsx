import React, { useState } from "react";
import type { EnhanceMode, MasterNodeConfig } from "@deer-studio/core";
import { Columns2, Scissors } from "lucide-react";
import { useStudioStore } from "@/store/useStudioStore";
import { DirectorSidebar } from "./DirectorSidebar";

/**
 * Dedicated Mobile Tab 4 ("精修与账单"): puts real clip enhancement, A/B compare,
 * and master merge controls upfront, with the ledger/debug drawer cleanly accessible as a sub-tab.
 */
export const MobileMasterView: React.FC = () => {
  const { graph, runs, updateNodeConfig, requestQuoteForNodes, openABCompare } = useStudioStore();
  const [subTab, setSubTab] = useState<"enhance" | "ledger">("enhance");

  const master = graph.nodes.find((n) => n.kind === "master");
  const masterCfg = master ? (master.config as MasterNodeConfig) : null;
  const videoNodes = graph.nodes.filter((n) => n.kind === "video");

  return (
    <div className="h-full w-full flex flex-col bg-[#0b0e0d]">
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
          onClick={() => setSubTab("ledger")}
          className={`flex-1 py-1.5 rounded-md text-[13px] font-medium cursor-pointer ${
            subTab === "ledger" ? "bg-[#1d2521] text-[#f1f4f2]" : "text-[#98a8a0]"
          }`}
        >
          任务与账本
        </button>
      </div>

      {subTab === "ledger" ? (
        <div className="flex-1 min-h-0">
          <DirectorSidebar forcedTab="ledger" />
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto p-4 space-y-5 pb-20">
          {master && masterCfg && (
            <div className="p-4 rounded-lg bg-[#121715] border border-[#242f2a] space-y-3">
              <h2 className="text-[16px] font-semibold text-[#f1f4f2]">
                SeedVR2-7B-Sharp 母带精修与合片
              </h2>
              <p className="text-[13px] text-[#98a8a0]">
                当前时间线共 {graph.timeline.clips.length} 段。精修与合片保留不可变原片，按叠化后输出成片时长独立计费。
              </p>
              <label className="block space-y-1">
                <span className="text-[13px] text-[#98a8a0]">选择精修规格</span>
                <select
                  value={masterCfg.enhanceMode}
                  onChange={(e) =>
                    updateNodeConfig(master.id, { enhanceMode: e.target.value as EnhanceMode })
                  }
                  className="w-full rounded-md bg-[#0e1210] border border-[#242f2a] px-3 py-2 text-[14px] text-[#f1f4f2]"
                >
                  <option value="none">仅叠化合片（0 支）</option>
                  <option value="1080p_master">1080p 7B-Sharp 锐化</option>
                  <option value="2k">2K 精修</option>
                  <option value="4k">4K 电影母带</option>
                </select>
              </label>

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => void requestQuoteForNodes([master.id])}
                  className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-md bg-[#df9e42] text-[#0b0e0d] text-[14px] font-semibold cursor-pointer"
                >
                  <Scissors className="w-4 h-4" />
                  <span>询价并执行</span>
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
          )}

          <div className="space-y-2.5">
            <h3 className="text-[14px] font-semibold text-[#f1f4f2]">单段视频原片与精修对比</h3>
            {videoNodes.map((v) => {
              const run = v.activeRunId
                ? runs.find((r) => r.runId === v.activeRunId)
                : runs.find((r) => r.nodeId === v.id && r.projectId === graph.projectId);
              const hasEnhRsv = Boolean(
                run && (run.op === "enhance" || run.reservations.some((r) => r.feeKind === "enhance")),
              );
              const enhFailed = Boolean(
                hasEnhRsv &&
                  run?.artifactIds.orig &&
                  !run?.artifactIds.enhanced &&
                  (run.reservations.some((r) => r.feeKind === "enhance" && r.phase === "released") ||
                    run.error?.includes("精修")),
              );
              const statusDesc =
                run?.artifactIds.enhanced || v.enhancedPreviewUrl
                  ? "已完成原片 + 精修双产物"
                  : enhFailed
                    ? "原片已保留，精修失败（可单独重试）"
                    : run?.artifactIds.orig
                      ? "未开启精修（当前仅原片）"
                      : "未生成（可查看示例）";
              return (
                <div
                  key={v.id}
                  className="p-3 rounded-lg bg-[#121715] border border-[#242f2a] flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="text-[14px] font-medium text-[#f1f4f2] truncate">{v.title}</div>
                    <div className="text-[12px] text-[#98a8a0]">{statusDesc}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => openABCompare(v.id)}
                    className="px-3 py-1.5 rounded-md bg-[#19201d] border border-[#34433c] text-[13px] text-[#f1f4f2] shrink-0 cursor-pointer"
                  >
                    打开对比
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
