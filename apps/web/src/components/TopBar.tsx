import React from "react";
import { BRAND } from "@deer-studio/core";
import {
  AlertTriangle,
  Archive,
  Film,
  GitBranch,
  MessageSquare,
  Plus,
  RefreshCw,
  SlidersHorizontal,
} from "lucide-react";
import { useStudioStore } from "@/store/useStudioStore";
import { DeerLogo } from "./DeerLogo";

export const TopBar: React.FC = () => {
  const {
    graph,
    projects,
    viewMode,
    setViewMode,
    usage,
    runs,
    setOpenModal,
    switchProject,
    createNewProject,
    reconcileUnknownRuns,
    h3Verified,
  } = useStudioStore();

  const unknownCount = runs.filter((r) => r.status === "unknown").length;

  return (
    <header className="h-[54px] shrink-0 border-b border-[#242f2a] bg-[#101513] px-3 md:px-5 flex items-center justify-between gap-3">
      {/* Left: Brand Wordmark + Project Switcher */}
      <div className="flex items-center gap-3 min-w-0">
        <div className="flex items-center gap-2.5 shrink-0">
          <DeerLogo size={26} />
          <div className="flex items-baseline gap-2">
            <span className="text-[16px] font-semibold tracking-[-0.02em] text-[#f1f4f2]">
              {BRAND.displayName}
            </span>
            <span className="hidden xl:inline text-[13px] text-[#98a8a0]">
              {BRAND.subtitle}
            </span>
          </div>
        </div>

        <div className="hidden sm:block h-4 w-px bg-[#242f2a]" aria-hidden="true" />

        <div className="hidden sm:flex items-center gap-1.5 min-w-0">
          <select
            aria-label="切换工程"
            value={graph.projectId}
            onChange={(e) => void switchProject(e.target.value)}
            className="max-w-[230px] truncate rounded-md bg-[#161d1a] border border-[#242f2a] px-2.5 py-1.5 text-[13px] text-[#f1f4f2] focus:outline-none focus:border-[#df9e42] transition-[border-color] duration-150"
          >
            {projects.map((p) => (
              <option key={p.projectId} value={p.projectId}>
                {p.title}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => void createNewProject()}
            title="新建空白样片工程"
            className="p-1.5 rounded-md text-[#98a8a0] hover:text-[#f1f4f2] hover:bg-[#1e2622] transition-colors duration-150 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Center: Connected Segmented View Toggle (Desktop) */}
      <div
        role="tablist"
        aria-label="工作区视图"
        className="hidden md:inline-flex shrink-0 items-center rounded-lg bg-[#0b0e0d] p-0.5 border border-[#242f2a]"
      >
        <button
          role="tab"
          type="button"
          aria-selected={viewMode === "storyboard"}
          onClick={() => setViewMode("storyboard")}
          className={`flex items-center gap-1.5 whitespace-nowrap px-3 py-1 rounded-md text-[13px] font-medium transition-colors duration-150 cursor-pointer ${
            viewMode === "storyboard"
              ? "bg-[#1d2521] text-[#f1f4f2]"
              : "text-[#98a8a0] hover:text-[#f1f4f2]"
          }`}
        >
          <Film className="w-3.5 h-3.5 shrink-0" />
          <span>分镜流</span>
        </button>
        <button
          role="tab"
          type="button"
          aria-selected={viewMode === "canvas"}
          onClick={() => setViewMode("canvas")}
          className={`flex items-center gap-1.5 whitespace-nowrap px-3 py-1 rounded-md text-[13px] font-medium transition-colors duration-150 cursor-pointer ${
            viewMode === "canvas"
              ? "bg-[#1d2521] text-[#f1f4f2]"
              : "text-[#98a8a0] hover:text-[#f1f4f2]"
          }`}
        >
          <GitBranch className="w-3.5 h-3.5 shrink-0" />
          <span>无限画布</span>
        </button>
      </div>

      {/* Right: Unknown Recovery Alert + Quota Readout + Controls */}
      <div className="flex items-center gap-2 shrink-0">
        {unknownCount > 0 && (
          <button
            type="button"
            onClick={() => void reconcileUnknownRuns()}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[#df9e42]/18 border border-[#df9e42]/60 text-[#f6c478] text-[13px] font-medium hover:bg-[#df9e42]/28 transition-colors duration-150 cursor-pointer"
          >
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span className="tabular-nums">待核对 {unknownCount}</span>
            <RefreshCw className="w-3.5 h-3.5 shrink-0" />
          </button>
        )}

        <button
          type="button"
          onClick={() => setOpenModal("engine")}
          className="flex items-center gap-2 px-2.5 py-1.5 rounded-md bg-[#161d1a] border border-[#242f2a] hover:border-[#34433c] text-[13px] transition-[border-color] duration-150 cursor-pointer"
          title="引擎配置与租户切换（密钥仅存内存）"
        >
          <span className="tabular-nums font-medium text-[#df9e42]">
            {usage.availableUnitsDisplay} 支
          </span>
          <span className="hidden lg:inline text-[#98a8a0]">
            {h3Verified ? "H3 已验证" : "本地模拟"}
          </span>
          <SlidersHorizontal className="w-3.5 h-3.5 text-[#98a8a0]" />
        </button>

        <button
          type="button"
          onClick={() => setOpenModal("export")}
          className="hidden sm:flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-[13px] text-[#98a8a0] hover:text-[#f1f4f2] hover:bg-[#19201d] transition-colors duration-150 cursor-pointer"
        >
          <Archive className="w-4 h-4" />
          <span className="hidden lg:inline">工程包</span>
        </button>

        <button
          type="button"
          onClick={() => setOpenModal("feedback")}
          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-[13px] text-[#98a8a0] hover:text-[#f1f4f2] hover:bg-[#19201d] transition-colors duration-150 cursor-pointer"
          aria-label="意见反馈"
        >
          <MessageSquare className="w-4 h-4" />
          <span className="hidden lg:inline">反馈</span>
        </button>
      </div>
    </header>
  );
};
