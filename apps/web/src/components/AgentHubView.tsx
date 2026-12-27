import React, { useMemo, useState } from "react";
import {
  AGENT_CATEGORY_LABELS,
  AGENT_RECIPE_LABELS,
  serializeAgentPackJson,
  type AgentCategory,
  type AgentPack,
} from "@deer-studio/core";
import {
  Bot,
  ChevronDown,
  ChevronUp,
  Download,
  MessageSquareText,
  Play,
  Share2,
  Sparkles,
  Trash2,
} from "lucide-react";
import { getAllAgents, resolveAgentById } from "@/lib/agentStore";
import { copyTextReliable, shareTextReliable } from "@/lib/nativeBridge";
import { useStudioStore } from "@/store/useStudioStore";
import { DirectorSidebar } from "./DirectorSidebar";

type FilterKey = "all" | "imported" | AgentCategory;

export const AgentHubView: React.FC = () => {
  const {
    customAgents,
    activeAgentId,
    agentSubTab,
    setAgentSubTab,
    setActiveAgent,
    setOpenModal,
    deleteCustomAgent,
    runAgentPrompt,
    pushToast,
  } = useStudioStore();

  const [filter, setFilter] = useState<FilterKey>("all");
  const [expandedPromptId, setExpandedPromptId] = useState<string | null>(null);

  const allAgents = useMemo(() => getAllAgents(customAgents), [customAgents]);
  const activeAgent = useMemo(
    () => resolveAgentById(customAgents, activeAgentId),
    [customAgents, activeAgentId],
  );

  const visibleAgents = useMemo(() => {
    if (filter === "all") return allAgents;
    if (filter === "imported") return customAgents;
    return allAgents.filter((a) => a.category === filter);
  }, [allAgents, customAgents, filter]);

  const handleShareAgent = async (agent: AgentPack) => {
    const json = serializeAgentPackJson(agent);
    const shareOutcome = await shareTextReliable({
      title: `Deer Studio 智能体 · ${agent.name}`,
      text: json,
      dialogTitle: `分享智能体「${agent.name}」`,
    });
    if (shareOutcome.status === "shared") {
      pushToast("success", `已调起系统分享「${agent.name}」(.deer-agent.json)。`);
      return;
    }
    if (shareOutcome.status === "cancelled") {
      pushToast("info", "已取消分享。");
      return;
    }
    // Fallback to clipboard copy on desktop/browser without Web Share API
    const copied = await copyTextReliable(json);
    if (copied.ok) {
      pushToast("success", `已复制智能体「${agent.name}」JSON，对方可直接粘贴导入。`);
    } else {
      pushToast("warning", "无法自动分享或复制，请在桌面浏览器重试。");
    }
  };

  const filterChips: Array<{ id: FilterKey; label: string }> = [
    { id: "all", label: `全部 (${allAgents.length})` },
    { id: "imported", label: `我的导入 (${customAgents.length})` },
    { id: "storyboard", label: AGENT_CATEGORY_LABELS.storyboard },
    { id: "character", label: AGENT_CATEGORY_LABELS.character },
    { id: "mv", label: AGENT_CATEGORY_LABELS.mv },
    { id: "commercial", label: AGENT_CATEGORY_LABELS.commercial },
    { id: "polish", label: AGENT_CATEGORY_LABELS.polish },
  ];

  return (
    <div className="h-full flex flex-col bg-[#0b0e0d] min-w-0 overflow-hidden">
      {/* Sticky Sub-Header: Switch between Agent Hub and Proposal Chat + Import Button */}
      <div className="shrink-0 px-3.5 py-2.5 border-b border-[#242f2a] bg-[#101513] flex items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label="超级智能体视图切换"
          className="inline-flex items-center rounded-lg bg-[#0b0e0d] p-0.5 border border-[#242f2a]"
        >
          <button
            role="tab"
            type="button"
            aria-selected={agentSubTab === "hub"}
            onClick={() => setAgentSubTab("hub")}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[12px] font-medium cursor-pointer transition-colors ${
              agentSubTab === "hub"
                ? "bg-[#1d2622] text-[#f1f4f2]"
                : "text-[#98a8a0] hover:text-[#f1f4f2]"
            }`}
          >
            <Bot className="w-3.5 h-3.5 text-[#df9e42]" />
            <span>智能体广场</span>
          </button>
          <button
            role="tab"
            type="button"
            aria-selected={agentSubTab === "chat"}
            onClick={() => setAgentSubTab("chat")}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[12px] font-medium cursor-pointer transition-colors ${
              agentSubTab === "chat"
                ? "bg-[#1d2622] text-[#f1f4f2]"
                : "text-[#98a8a0] hover:text-[#f1f4f2]"
            }`}
          >
            <MessageSquareText className="w-3.5 h-3.5 text-[#df9e42]" />
            <span>提案对话</span>
          </button>
        </div>

        <button
          type="button"
          onClick={() => setOpenModal("agent-import")}
          className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#221b10] border border-[#4a371c] hover:border-[#df9e42] text-[12px] font-semibold text-[#df9e42] cursor-pointer shrink-0"
        >
          <Download className="w-3.5 h-3.5" />
          <span>导入 / 自建</span>
        </button>
      </div>

      {/* VIEW A: SUPER AGENT DIRECTORY */}
      {agentSubTab === "hub" ? (
        <div className="flex-1 min-h-0 overflow-y-auto px-3.5 py-3 space-y-3.5">
          {/* External Acquisition Banner */}
          <div className="rounded-xl bg-gradient-to-r from-[#17211c] to-[#131816] border border-[#2a3b33] p-3 flex items-center justify-between gap-3">
            <div className="min-w-0 space-y-0.5">
              <div className="text-[13px] font-semibold text-[#f1f4f2]">
                支持外部渠道获取并一键导入智能体
              </div>
              <p className="text-[12px] text-[#95a69d] leading-snug">
                从社区、微信、Notion 或第三方平台复制 JSON / Markdown / 提示词即可导入，仅声明规则不执行代码。
              </p>
            </div>
            <button
              type="button"
              onClick={() => setOpenModal("agent-import")}
              className="px-3 py-2 rounded-lg bg-[#df9e42] text-[#0b0e0d] text-[12px] font-semibold shrink-0 cursor-pointer"
            >
              立即导入
            </button>
          </div>

          {/* Category Filter Chips */}
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
            {filterChips.map((chip) => (
              <button
                key={chip.id}
                type="button"
                onClick={() => setFilter(chip.id)}
                className={`shrink-0 px-2.5 py-1 rounded-full text-[12px] font-medium border cursor-pointer transition-colors ${
                  filter === chip.id
                    ? "bg-[#221b10] border-[#df9e42] text-[#df9e42]"
                    : "bg-[#121715] border-[#242f2a] text-[#98a8a0]"
                }`}
              >
                {chip.label}
              </button>
            ))}
          </div>

          {/* Empty state for "我的导入" */}
          {visibleAgents.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[#304038] bg-[#101513] p-6 text-center space-y-2.5">
              <Sparkles className="w-6 h-6 text-[#df9e42] mx-auto" />
              <div className="text-[14px] font-medium text-[#f1f4f2]">还没有导入外部智能体</div>
              <p className="text-[12px] text-[#8d9e95]">
                点击下方按钮，可用内置社区示例 1 秒试玩导入，或粘贴自己的角色提示词。
              </p>
              <button
                type="button"
                onClick={() => setOpenModal("agent-import")}
                className="px-4 py-2 rounded-lg bg-[#df9e42] text-[#0b0e0d] text-[13px] font-semibold cursor-pointer"
              >
                导入外部智能体
              </button>
            </div>
          ) : (
            <div className="space-y-3 pb-3">
              {visibleAgents.map((agent) => {
                const isActive = agent.id === activeAgent.id;
                const isImported = agent.sourceChannel !== "builtin";
                const promptExpanded = expandedPromptId === agent.id;
                return (
                  <article
                    key={agent.id}
                    className={`rounded-xl border p-3.5 space-y-2.5 ${
                      isActive
                        ? "bg-[#151d19] border-[#df9e42]/65"
                        : "bg-[#121715] border-[#232d28]"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center flex-wrap gap-1.5">
                          <span className="px-1.5 py-0.5 rounded bg-[#1d2622] text-[11px] font-medium text-[#df9e42]">
                            {agent.badge}
                          </span>
                          <h3 className="text-[15px] font-semibold text-[#f1f4f2]">
                            {agent.name}
                          </h3>
                          <span
                            className={`text-[10px] px-1.5 py-0.5 rounded ${
                              isImported
                                ? "bg-[#13261d] text-[#6ee7b7]"
                                : "bg-[#19201d] text-[#8a9b92]"
                            }`}
                          >
                            {isImported ? "外部导入" : "官方内置"}
                          </span>
                        </div>
                        <p className="text-[12px] text-[#b4c2bb]">{agent.tagline}</p>
                      </div>
                      <span className="text-[11px] tabular-nums text-[#8a9b92] shrink-0">
                        {agent.defaults.ratio} · {agent.defaults.seconds}s
                      </span>
                    </div>

                    <p className="text-[12px] text-[#8e9f96] leading-relaxed">
                      {agent.description}
                    </p>

                    <div className="flex items-center justify-between gap-2 text-[11px] text-[#7f9087]">
                      <span>工作流：{AGENT_RECIPE_LABELS[agent.workflowRecipe]}</span>
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedPromptId(promptExpanded ? null : agent.id)
                        }
                        className="flex items-center gap-0.5 text-[#98a8a0] hover:text-[#f1f4f2] cursor-pointer shrink-0"
                      >
                        <span>{promptExpanded ? "收起设定" : "查看设定"}</span>
                        {promptExpanded ? (
                          <ChevronUp className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>

                    {promptExpanded && (
                      <div className="rounded-lg bg-[#0d110f] border border-[#222d27] p-2.5 text-[12px] text-[#b9c7c0] leading-relaxed whitespace-pre-wrap">
                        {agent.systemPrompt}
                      </div>
                    )}

                    {/* 1-Tap Quick Starter */}
                    <div className="flex flex-wrap gap-1.5">
                      {agent.quickStarters.slice(0, 2).map((starter, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() =>
                            runAgentPrompt(starter, { agentId: agent.id, navigateToChat: true })
                          }
                          className="max-w-full truncate px-2.5 py-1 rounded-md bg-[#171f1b] border border-[#28352f] text-[12px] text-[#c5d0ca] hover:border-[#df9e42]/60 cursor-pointer"
                        >
                          ▶ {starter}
                        </button>
                      ))}
                    </div>

                    {/* Action Row */}
                    <div className="pt-1 flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setActiveAgent(agent.id);
                          setAgentSubTab("chat");
                        }}
                        className="flex-1 flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-[#df9e42] text-[#0b0e0d] text-[13px] font-semibold cursor-pointer"
                      >
                        <Play className="w-3.5 h-3.5" />
                        <span>{isActive ? "继续使用" : "使用此智能体"}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleShareAgent(agent)}
                        aria-label={`分享或导出智能体 ${agent.name}`}
                        className="px-2.5 py-2 rounded-lg bg-[#171f1b] border border-[#2b3832] text-[#c5d0ca] hover:text-[#f1f4f2] text-[12px] flex items-center gap-1 cursor-pointer"
                      >
                        <Share2 className="w-3.5 h-3.5" />
                        <span>分享</span>
                      </button>
                      {isImported && (
                        <button
                          type="button"
                          onClick={() => void deleteCustomAgent(agent.id)}
                          aria-label={`删除自定义智能体 ${agent.name}`}
                          className="p-2 rounded-lg bg-[#1c1413] border border-[#442622] text-[#e68a7d] cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        /* VIEW B: ACTIVE AGENT DIRECTOR CHAT */
        <div className="flex-1 min-h-0 overflow-hidden">
          <DirectorSidebar forcedTab="director" />
        </div>
      )}
    </div>
  );
};
