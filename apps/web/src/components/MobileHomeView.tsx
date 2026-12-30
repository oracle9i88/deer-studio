import React, { useMemo, useState } from "react";
import {
  Archive,
  Bot,
  ChevronRight,
  CopyPlus,
  Download,
  Film,
  FolderPlus,
  GitBranch,
  MessageSquare,
  Play,
  Send,
  Sparkles,
} from "lucide-react";
import { getAllAgents, resolveAgentById } from "@/lib/agentStore";
import { buildStoryboardPlaybackPlan } from "@/lib/storyboardPlayback";
import { useStudioStore } from "@/store/useStudioStore";

export const MobileHomeView: React.FC = () => {
  const {
    graph,
    projects,
    customAgents,
    activeAgentId,
    backendMode,
    setActiveAgent,
    setMobileTab,
    setAgentSubTab,
    setOpenModal,
    runAgentPrompt,
    createBlankProject,
    cloneDemoProject,
    switchProject,
  } = useStudioStore();

  const [quickPrompt, setQuickPrompt] = useState("");
  const allAgents = useMemo(() => getAllAgents(customAgents), [customAgents]);
  const activeAgent = useMemo(
    () => resolveAgentById(customAgents, activeAgentId),
    [customAgents, activeAgentId],
  );
  const playbackPlan = useMemo(() => buildStoryboardPlaybackPlan(graph), [graph]);
  const videoCount = useMemo(
    () => graph.nodes.filter((n) => n.kind === "video").length,
    [graph.nodes],
  );

  const handleQuickLaunch = (e: React.FormEvent) => {
    e.preventDefault();
    const text = quickPrompt.trim();
    if (!text) return;
    runAgentPrompt(text, { agentId: activeAgent.id, navigateToChat: true });
    setQuickPrompt("");
  };

  const quickEntries = [
    {
      id: "storyboard",
      label: "分镜编排",
      sub: `${videoCount} 镜`,
      icon: Film,
      accent: "text-[#df9e42] bg-[#221b10] border-[#3d3018]",
      onClick: () => setMobileTab("storyboard"),
    },
    {
      id: "player",
      label: "样片连播",
      sub: `${playbackPlan.totalDurationSec}s`,
      icon: Play,
      accent: "text-[#6ee7b7] bg-[#12241c] border-[#264b3b]",
      onClick: () => setOpenModal("player"),
    },
    {
      id: "agent-import",
      label: "导入智能体",
      sub: customAgents.length > 0 ? `已导 ${customAgents.length}` : "外部扩展",
      icon: Download,
      accent: "text-[#df9e42] bg-[#1f1a12] border-[#4a371c]",
      onClick: () => setOpenModal("agent-import"),
    },
    {
      id: "new-project",
      label: "新建工程",
      sub: "空白开拍",
      icon: FolderPlus,
      accent: "text-[#c5d0ca] bg-[#161d1a] border-[#28352f]",
      onClick: () => {
        void createBlankProject().then(() => setMobileTab("storyboard"));
      },
    },
    {
      id: "canvas",
      label: "无限画布",
      sub: "节点连线",
      icon: GitBranch,
      accent: "text-[#c5d0ca] bg-[#161d1a] border-[#28352f]",
      onClick: () => setMobileTab("canvas"),
    },
    {
      id: "master",
      label: backendMode === "live-h3" ? "H3 算力" : "连接 H3",
      sub: backendMode === "live-h3" ? "v1.7.0 已连" : "真机出片",
      icon: Sparkles,
      accent:
        backendMode === "live-h3"
          ? "text-[#6ee7b7] bg-[#12241c] border-[#264b3b]"
          : "text-[#df9e42] bg-[#221b10] border-[#3d3018]",
      onClick: () => setOpenModal("about-beta"),
    },
    {
      id: "export",
      label: "导入工程",
      sub: ".deer.zip",
      icon: Archive,
      accent: "text-[#c5d0ca] bg-[#161d1a] border-[#28352f]",
      onClick: () => setOpenModal("export"),
    },
    {
      id: "feedback",
      label: "意见反馈",
      sub: "直达团队",
      icon: MessageSquare,
      accent: "text-[#c5d0ca] bg-[#161d1a] border-[#28352f]",
      onClick: () => setOpenModal("feedback"),
    },
  ] as const;

  return (
    <div className="h-full overflow-y-auto px-3.5 py-3.5 space-y-5 bg-[#0b0e0d]">
      {/* 1. Hero Quick-Start Composer: 1-tap idea -> active Super Agent proposal */}
      <section className="rounded-2xl bg-gradient-to-b from-[#171f1b] to-[#111614] border border-[#2b3832] p-3.5 space-y-3 shadow-lg">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#221b10] border border-[#4a371c] text-[12px] font-medium text-[#df9e42] shrink-0">
              <Bot className="w-3.5 h-3.5" />
              <span className="truncate max-w-[140px]">{activeAgent.name}</span>
            </span>
            <span className="text-[12px] text-[#8fa198] tabular-nums shrink-0">
              {activeAgent.defaults.ratio} · {activeAgent.defaults.seconds}s
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              setAgentSubTab("hub");
              setMobileTab("agents");
            }}
            className="text-[12px] text-[#df9e42] font-medium flex items-center gap-0.5 shrink-0 cursor-pointer"
          >
            <span>切换</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <form onSubmit={handleQuickLaunch} className="space-y-2.5">
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={quickPrompt}
              onChange={(e) => setQuickPrompt(e.target.value)}
              placeholder={activeAgent.inputPlaceholder}
              className="flex-1 min-w-0 rounded-xl bg-[#0c100e] border border-[#26322c] px-3 py-2.5 text-[14px] text-[#f1f4f2] placeholder:text-[#687971] focus:outline-none focus:border-[#df9e42]"
            />
            <button
              type="submit"
              disabled={!quickPrompt.trim()}
              aria-label="一句话开拍"
              className="px-3.5 py-2.5 rounded-xl bg-[#df9e42] disabled:opacity-45 text-[#0b0e0d] text-[13px] font-semibold flex items-center gap-1 shrink-0 cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" />
              <span>开拍</span>
            </button>
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
            {activeAgent.quickStarters.slice(0, 2).map((starter, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() =>
                  runAgentPrompt(starter, { agentId: activeAgent.id, navigateToChat: true })
                }
                className="shrink-0 max-w-[230px] truncate px-2.5 py-1 rounded-full bg-[#151c19] border border-[#25312b] text-[12px] text-[#b9c6bf] hover:border-[#df9e42]/60 cursor-pointer"
              >
                试一下：{starter}
              </button>
            ))}
          </div>
        </form>
      </section>

      {/* 2. Direct-Access Feature Grid (首页直达高频入口) */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between px-0.5">
          <h2 className="text-[14px] font-semibold text-[#f1f4f2]">首页直达</h2>
          <span className="text-[12px] text-[#84958c]">全部核心功能一步进入</span>
        </div>
        <div className="grid grid-cols-4 gap-2">
          {quickEntries.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={item.onClick}
                className="flex flex-col items-center justify-center gap-1.5 py-2.5 px-1.5 rounded-xl bg-[#121715] border border-[#212b26] active:scale-[0.98] transition-transform cursor-pointer min-w-0"
              >
                <span
                  className={`w-9 h-9 rounded-xl border flex items-center justify-center ${item.accent}`}
                >
                  <Icon className="w-[18px] h-[18px]" />
                </span>
                <span className="text-[12px] font-medium text-[#e9efec] truncate max-w-full">
                  {item.label}
                </span>
                <span className="text-[10px] text-[#83948b] truncate max-w-full leading-none">
                  {item.sub}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {/* 3. Super Agents Carousel + External Import Shortcut */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between px-0.5">
          <div className="flex items-center gap-2">
            <h2 className="text-[14px] font-semibold text-[#f1f4f2]">超级智能体</h2>
            <span className="text-[11px] px-1.5 py-0.5 rounded bg-[#18211d] text-[#98a8a0]">
              {allAgents.length} 个可用
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              setAgentSubTab("hub");
              setMobileTab("agents");
            }}
            className="text-[12px] text-[#df9e42] font-medium flex items-center gap-0.5 cursor-pointer"
          >
            <span>全部智能体</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex gap-2.5 overflow-x-auto no-scrollbar pb-1 -mx-0.5 px-0.5">
          {allAgents.slice(0, 6).map((agent) => {
            const isActive = agent.id === activeAgent.id;
            const isImported = agent.sourceChannel !== "builtin";
            return (
              <button
                key={agent.id}
                type="button"
                onClick={() => {
                  setActiveAgent(agent.id);
                  setAgentSubTab("chat");
                  setMobileTab("agents");
                }}
                className={`shrink-0 w-[186px] rounded-xl p-3 text-left border flex flex-col justify-between gap-2 cursor-pointer transition-colors ${
                  isActive
                    ? "bg-[#1a211d] border-[#df9e42]/70"
                    : "bg-[#121715] border-[#222c27] hover:border-[#34433c]"
                }`}
              >
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-1">
                    <span className="px-1.5 py-0.5 rounded text-[11px] font-medium bg-[#1d2622] text-[#df9e42]">
                      {agent.badge}
                    </span>
                    <span
                      className={`text-[10px] px-1.5 py-0.5 rounded ${
                        isImported
                          ? "bg-[#13261d] text-[#6ee7b7]"
                          : "bg-[#171e1b] text-[#87988f]"
                      }`}
                    >
                      {isImported ? "已导入" : agent.defaults.ratio}
                    </span>
                  </div>
                  <div className="text-[14px] font-semibold text-[#f1f4f2] truncate">
                    {agent.name}
                  </div>
                  <p className="text-[12px] text-[#94a49c] leading-snug line-clamp-2">
                    {agent.tagline}
                  </p>
                </div>
                <div className="text-[11px] text-[#df9e42] font-medium flex items-center gap-0.5">
                  <span>立即使用</span>
                  <ChevronRight className="w-3 h-3" />
                </div>
              </button>
            );
          })}

          {/* Inline External Import Card */}
          <button
            type="button"
            onClick={() => setOpenModal("agent-import")}
            className="shrink-0 w-[156px] rounded-xl p-3 text-left border border-dashed border-[#3b4d44] bg-[#101513] hover:border-[#df9e42]/70 flex flex-col items-start justify-center gap-2 cursor-pointer"
          >
            <span className="w-8 h-8 rounded-lg bg-[#1d1911] border border-[#4a371c] flex items-center justify-center text-[#df9e42]">
              <Download className="w-4 h-4" />
            </span>
            <div className="text-[13px] font-semibold text-[#f1f4f2]">导入外部智能体</div>
            <p className="text-[11px] text-[#8b9c93] leading-snug">
              粘贴 JSON / Markdown / 提示词一键扩展
            </p>
          </button>
        </div>
      </section>

      {/* 4. Recent Local Projects */}
      <section className="space-y-2.5 pb-2">
        <div className="flex items-center justify-between px-0.5">
          <h2 className="text-[14px] font-semibold text-[#f1f4f2]">
            最近工程（{projects.length}）
          </h2>
          <button
            type="button"
            onClick={() => {
              void cloneDemoProject().then(() => setMobileTab("storyboard"));
            }}
            className="flex items-center gap-1 text-[12px] text-[#98a8a0] hover:text-[#f1f4f2] cursor-pointer"
          >
            <CopyPlus className="w-3.5 h-3.5" />
            <span>复制圣诞样片</span>
          </button>
        </div>

        <div className="space-y-2">
          {projects.map((proj) => {
            const isCurrent = proj.projectId === graph.projectId;
            return (
              <button
                key={proj.projectId}
                type="button"
                onClick={() => {
                  if (isCurrent) {
                    setMobileTab("storyboard");
                  } else {
                    void switchProject(proj.projectId).then(() => setMobileTab("storyboard"));
                  }
                }}
                className={`w-full rounded-xl p-2.5 border flex items-center gap-3 text-left cursor-pointer transition-colors ${
                  isCurrent
                    ? "bg-[#151d19] border-[#35483f]"
                    : "bg-[#121715] border-[#212b26] hover:border-[#303f38]"
                }`}
              >
                <div className="w-16 h-11 rounded-lg bg-[#0d110f] border border-[#242f2a] overflow-hidden shrink-0 flex items-center justify-center">
                  {proj.coverUrl ? (
                    <img
                      src={proj.coverUrl}
                      alt={proj.title}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <Film className="w-4 h-4 text-[#6d7e75]" />
                  )}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[14px] font-medium text-[#f1f4f2] truncate">
                      {proj.title}
                    </span>
                    {isCurrent && (
                      <span className="px-1.5 py-0.5 rounded bg-[#221b10] text-[10px] font-medium text-[#df9e42] shrink-0">
                        当前
                      </span>
                    )}
                  </div>
                  <div className="text-[12px] text-[#86978e] mt-0.5">
                    {proj.shotCount} 个视频镜头 ·{" "}
                    {new Date(proj.updatedAt).toLocaleString("zh-CN", {
                      month: "2-digit",
                      day: "2-digit",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-[#6f8077] shrink-0" />
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
};
