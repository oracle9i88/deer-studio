import React, { useState } from "react";
import { BRAND } from "@deer-studio/core";
import {
  AlertTriangle,
  Archive,
  ChevronDown,
  CopyPlus,
  Film,
  FolderPlus,
  GitBranch,
  MessageSquare,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import { isCustomerBetaMode } from "@/lib/appMode";
import { useStudioStore } from "@/store/useStudioStore";
import { DeerLogo } from "./DeerLogo";

export const TopBar: React.FC = () => {
  const {
    graph,
    projects,
    viewMode,
    setViewMode,
    setMobileTab,
    runs,
    setOpenModal,
    switchProject,
    createBlankProject,
    cloneDemoProject,
    reconcilePendingRuns,
    reconnectBackend,
    backendMode,
    backendInfo,
    llmConfig,
    llmVerified,
  } = useStudioStore();

  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const customerBeta = isCustomerBetaMode();
  const unknownCount = customerBeta ? 0 : runs.filter((r) => r.status === "unknown").length;
  const lastSeenLabel = backendInfo.lastReachableAt
    ? new Date(backendInfo.lastReachableAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })
    : null;

  return (
    <div className="shrink-0 pt-[env(safe-area-inset-top)] bg-[#101513]">
      <header className="h-[52px] border-b border-[#242f2a] bg-[#101513] px-2.5 sm:px-4 flex items-center justify-between gap-1.5 sm:gap-2">
        {/* Left: Compact Brand (logo-only on <420px; tapping logo on mobile returns to Home!) + Project Menu */}
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => setMobileTab("home")}
            aria-label="返回首页工作台"
            className="flex items-center gap-2 shrink-0 cursor-pointer text-left"
          >
            <DeerLogo size={26} />
            <div className="hidden min-[420px]:flex items-baseline gap-2">
              <span className="text-[16px] font-semibold tracking-[-0.02em] text-[#f1f4f2] whitespace-nowrap">
                {BRAND.displayName}
              </span>
              <span className="hidden xl:inline text-[13px] text-[#98a8a0] whitespace-nowrap">
                {BRAND.subtitle}
              </span>
            </div>
          </button>

          <div className="h-4 w-px bg-[#242f2a] shrink-0" aria-hidden="true" />

          {/* Unified Project Menu (available on BOTH Mobile 360px and Desktop!) */}
          <div className="relative min-w-0">
            <button
              type="button"
              onClick={() => setProjectMenuOpen((v) => !v)}
              aria-expanded={projectMenuOpen}
              aria-label="项目管理与切换"
              className="flex items-center gap-1 max-w-[128px] min-[400px]:max-w-[165px] sm:max-w-[240px] rounded-md bg-[#161d1a] border border-[#242f2a] hover:border-[#34433c] px-2 sm:px-2.5 py-1.5 text-[13px] text-[#f1f4f2] transition-[border-color] duration-150 cursor-pointer"
            >
              <span className="truncate">{graph.title}</span>
              <ChevronDown className="w-3.5 h-3.5 text-[#98a8a0] shrink-0" />
            </button>

            {projectMenuOpen && (
              <>
                <div
                  className="fixed inset-0 z-30"
                  onClick={() => setProjectMenuOpen(false)}
                />
                <div className="absolute left-0 mt-1.5 z-40 w-[270px] rounded-lg bg-[#141a17] border border-[#34433c] shadow-2xl overflow-hidden">
                  <div className="p-2 border-b border-[#242f2a] space-y-1">
                    <button
                      type="button"
                      onClick={() => {
                        setProjectMenuOpen(false);
                        void createBlankProject();
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-2 rounded-md text-[13px] text-[#f1f4f2] hover:bg-[#1e2723] cursor-pointer text-left"
                    >
                      <FolderPlus className="w-4 h-4 text-[#df9e42]" />
                      <span>新建空白工程</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setProjectMenuOpen(false);
                        void cloneDemoProject();
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-2 rounded-md text-[13px] text-[#c5d0ca] hover:bg-[#1e2723] cursor-pointer text-left"
                    >
                      <CopyPlus className="w-4 h-4 text-[#98a8a0]" />
                      <span>复制圣诞样片示例</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setProjectMenuOpen(false);
                        setOpenModal("export");
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-2 rounded-md text-[13px] text-[#c5d0ca] hover:bg-[#1e2723] cursor-pointer text-left"
                    >
                      <Archive className="w-4 h-4 text-[#98a8a0]" />
                      <span>工程包导出 / 离线导入</span>
                    </button>
                  </div>
                  <div className="max-h-[220px] overflow-y-auto p-2 space-y-1">
                    <div className="px-2 py-1 text-[12px] text-[#98a8a0]">
                      切换工程（{projects.length}）
                    </div>
                    {projects.map((p) => (
                      <button
                        key={p.projectId}
                        type="button"
                        onClick={() => {
                          setProjectMenuOpen(false);
                          void switchProject(p.projectId);
                        }}
                        className={`w-full px-2.5 py-1.5 rounded-md text-[13px] text-left truncate cursor-pointer ${
                          p.projectId === graph.projectId
                            ? "bg-[#1e2823] text-[#df9e42] font-medium"
                            : "text-[#c5d0ca] hover:bg-[#1a221f]"
                        }`}
                      >
                        {p.title}
                      </button>
                    ))}
                  </div>
                </div>
              </>
            )}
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

        {/* Right: Customer Beta Offline-Demo Pill OR Engine Status Pill + Actions */}
        <div className="flex items-center gap-1.5 shrink-0">
          {customerBeta ? (
            <button
              type="button"
              onClick={() => setOpenModal("about-beta")}
              className={`flex items-center gap-1 px-2 sm:px-2.5 py-1.5 rounded-md border text-[12px] sm:text-[13px] font-medium whitespace-nowrap transition-[border-color] duration-150 cursor-pointer ${
                backendMode === "live-h3"
                  ? "bg-[#13241c] border-[#2e5d47] hover:border-[#3ca374] text-[#7ee8ba]"
                  : "bg-[#1d1912] border-[#4a371c] hover:border-[#df9e42] text-[#f6c478]"
              }`}
              title={backendMode === "live-h3" ? "已直连 MiniMax-H3 实时算力" : "点击连接 H3 算力或查看离线样片说明"}
            >
              <Sparkles
                className={`w-3.5 h-3.5 shrink-0 ${
                  backendMode === "live-h3" ? "text-[#3ca374]" : "text-[#df9e42]"
                }`}
              />
              <span>{backendMode === "live-h3" ? "H3 v1.7.0 直连" : "样片体验 · 连算力"}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setOpenModal("engine")}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[#161d1a] border border-[#242f2a] hover:border-[#34433c] text-[13px] whitespace-nowrap transition-[border-color] duration-150 cursor-pointer"
              title="引擎配置：任务后端与自带模型 Key（密钥仅存内存）"
            >
              <span className="font-medium text-[#df9e42]">
                {backendMode === "bff-unreachable"
                  ? "任务后端离线"
                  : backendMode === "live-h3" || backendInfo.liveGateway
                    ? "实机 H3"
                    : backendMode === "sqlite-bff"
                      ? "SQLite BFF"
                      : "本地演示"}
              </span>
              <span className="hidden lg:inline text-[#98a8a0]">
                {backendMode === "bff-unreachable"
                  ? lastSeenLabel
                    ? `上次在线 ${lastSeenLabel}`
                    : "请检查 BFF"
                  : llmVerified
                    ? "模型 Key 已连通"
                    : llmConfig.apiKey
                      ? "模型 Key 已填写"
                      : "接入模型 Key"}
              </span>
              <SlidersHorizontal className="w-3.5 h-3.5 text-[#98a8a0]" />
            </button>
          )}

          <button
            type="button"
            onClick={() => setOpenModal("export")}
            className="hidden sm:flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-[13px] text-[#98a8a0] hover:text-[#f1f4f2] hover:bg-[#19201d] transition-colors duration-150 cursor-pointer whitespace-nowrap"
          >
            <Archive className="w-4 h-4" />
            <span className="hidden lg:inline">工程包</span>
          </button>

          <button
            type="button"
            onClick={() => setOpenModal("feedback")}
            className="flex items-center gap-1.5 px-2 py-1.5 rounded-md text-[13px] text-[#98a8a0] hover:text-[#f1f4f2] hover:bg-[#19201d] transition-colors duration-150 cursor-pointer"
            aria-label="意见反馈"
          >
            <MessageSquare className="w-4 h-4" />
            <span className="hidden lg:inline">反馈</span>
          </button>
        </div>
      </header>

      {/* Dedicated Full-Width Recovery / Backend Offline Strip (Dev/BFF mode only) */}
      {!customerBeta && backendMode === "bff-unreachable" && unknownCount === 0 && (
        <div
          role="status"
          className="bg-[#231910] border-b border-[#df9e42]/45 px-3 sm:px-5 py-2 flex flex-wrap items-center justify-between gap-2 text-[13px]"
        >
          <div className="flex items-center gap-2 text-[#f6c478] min-w-0">
            <AlertTriangle className="w-4 h-4 shrink-0 text-[#df9e42]" />
            <span>
              原 BFF 任务后端暂不可达（离线编辑不受影响，已阻止切回本地演示后端以防误判）
            </span>
          </div>
          <button
            type="button"
            onClick={() => void reconnectBackend()}
            className="flex items-center gap-1.5 px-3 py-1 rounded-md bg-[#df9e42] text-[#0b0e0d] font-semibold hover:bg-[#eab05c] transition-colors duration-150 cursor-pointer shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>重连任务后端</span>
          </button>
        </div>
      )}

      {unknownCount > 0 && (
        <div
          role="status"
          className="bg-[#261d10] border-b border-[#df9e42]/50 px-3 sm:px-5 py-2 flex flex-wrap items-center justify-between gap-2 text-[13px]"
        >
          <div className="flex items-center gap-2 text-[#f6c478] min-w-0">
            <AlertTriangle className="w-4 h-4 shrink-0 text-[#df9e42]" />
            <span className="tabular-nums">
              {backendMode === "bff-unreachable"
                ? `原任务后端暂不可达，保留 ${unknownCount} 条待核对任务（切勿换键重发）`
                : `存在 ${unknownCount} 条待核对任务（网关可能已受理，切勿换键重发）`}
            </span>
          </div>
          <button
            type="button"
            onClick={() => void reconcilePendingRuns(true)}
            className="flex items-center gap-1.5 px-3 py-1 rounded-md bg-[#df9e42] text-[#0b0e0d] font-semibold hover:bg-[#eab05c] transition-colors duration-150 cursor-pointer shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>待核对 {unknownCount} · 立即核对原单</span>
          </button>
        </div>
      )}
    </div>
  );
};
