import React, { useMemo, useRef, useState } from "react";
import {
  AGENT_RECIPE_LABELS,
  AGENT_WORKFLOW_RECIPES,
  SAMPLE_EXTERNAL_AGENT_MARKDOWN,
  parseExternalAgentImport,
  type AgentPack,
  type AgentWorkflowRecipe,
  type AspectRatio,
} from "@deer-studio/core";
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardPaste,
  Download,
  FileUp,
  Plus,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { useStudioStore } from "@/store/useStudioStore";

const FORMAT_LABELS: Record<string, string> = {
  "deer-json": "Deer Studio 标准包 (.deer-agent.json)",
  "generic-json": "通用第三方 AI 智能体 JSON（已自动兼容映射）",
  markdown: "Markdown 智能体卡片",
  "plain-text": "纯文本角色提示词（已自动封装为智能体）",
};

export const AgentImportModal: React.FC = () => {
  const {
    openModal,
    setOpenModal,
    importCustomAgents,
    setMobileTab,
    setAgentSubTab,
    pushToast,
  } = useStudioStore();

  const [mode, setMode] = useState<"import" | "create">("import");
  const [rawText, setRawText] = useState("");
  const [sourceChannel, setSourceChannel] = useState<"file" | "paste">("paste");
  const [busy, setBusy] = useState(false);

  // Manual create fields
  const [customName, setCustomName] = useState("");
  const [customTagline, setCustomTagline] = useState("");
  const [customRecipe, setCustomRecipe] = useState<AgentWorkflowRecipe>("single_shot_keyframe");
  const [customRatio, setCustomRatio] = useState<AspectRatio>("9:16");
  const [customPrompt, setCustomPrompt] = useState("");
  const [customStarter, setCustomStarter] = useState("");

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const preview = useMemo(() => {
    if (!rawText.trim()) return null;
    return parseExternalAgentImport(rawText, { sourceChannel });
  }, [rawText, sourceChannel]);

  if (openModal !== "agent-import") return null;

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      setSourceChannel("file");
      setRawText(text);
    } catch {
      pushToast("error", "无法读取该文件内容，请确认文件格式为 JSON / Markdown / TXT。");
    }
  };

  const handlePasteClipboard = async () => {
    try {
      const text = await navigator.clipboard?.readText?.();
      if (text && text.trim()) {
        setSourceChannel("paste");
        setRawText(text);
        pushToast("info", "已从剪贴板读取内容并完成解析预览。");
      } else {
        pushToast("warning", "剪贴板为空，可直接在下方输入框长按粘贴。");
      }
    } catch {
      pushToast("info", "系统限制自动读取剪贴板，请直接点击下方输入框长按粘贴。");
    }
  };

  const handleConfirmImport = async () => {
    if (!preview || !preview.ok || preview.agents.length === 0) return;
    setBusy(true);
    try {
      // Re-parse with fresh timestamp so IDs are unique on save
      const fresh = parseExternalAgentImport(rawText, { now: Date.now(), sourceChannel });
      if (!fresh.ok || fresh.agents.length === 0) {
        pushToast("error", fresh.error ?? "导入校验失败。");
        return;
      }
      const count = await importCustomAgents(fresh.agents);
      setRawText("");
      setOpenModal(null);
      setAgentSubTab("hub");
      setMobileTab("agents");
      pushToast(
        "success",
        `已成功导入 ${count} 个外部智能体（已选为当前默认并持久化到本机）。`,
      );
    } finally {
      setBusy(false);
    }
  };

  const handleCreateCustom = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = customName.trim();
    const prompt = customPrompt.trim();
    if (!name || !prompt) {
      pushToast("warning", "请至少填写智能体名称与角色设定提示词。");
      return;
    }
    setBusy(true);
    try {
      const now = Date.now();
      const customAgent: AgentPack = {
        schemaVersion: 1,
        id: `ext_custom_${now.toString(36)}`,
        name: name.slice(0, 32),
        tagline: (customTagline.trim() || prompt.slice(0, 40)).slice(0, 72),
        category: "custom",
        badge: "自建",
        description: (customTagline.trim() || prompt.slice(0, 140)).slice(0, 400),
        systemPrompt: prompt.slice(0, 3000),
        inputPlaceholder: `向「${name.slice(0, 16)}」输入你的画面想法…`,
        quickStarters: [
          customStarter.trim() || `用「${name.slice(0, 16)}」规划一段 5 秒关键分镜`,
        ],
        workflowRecipe: customRecipe,
        defaults: {
          ratio: customRatio,
          seconds: 5,
          tier: "cinema",
          enhanceMode: "none",
          antiBlur: true,
        },
        author: "我的自建",
        sourceChannel: "custom",
        createdAt: now,
        updatedAt: now,
      };
      await importCustomAgents([customAgent]);
      setCustomName("");
      setCustomTagline("");
      setCustomPrompt("");
      setCustomStarter("");
      setOpenModal(null);
      setAgentSubTab("hub");
      setMobileTab("agents");
      pushToast("success", `已创建并保存自定义智能体「${customAgent.name}」。`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="导入或新建智能体"
    >
      <div className="w-full sm:max-w-[560px] max-h-[90dvh] rounded-t-2xl sm:rounded-xl bg-[#121715] border border-[#2c3933] shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="shrink-0 px-4 py-3.5 border-b border-[#242f2a] flex items-center justify-between gap-2">
          <div>
            <h2 className="text-[16px] font-semibold text-[#f1f4f2]">扩展我的智能体</h2>
            <p className="text-[12px] text-[#8fa198]">
              从其他渠道导入或自建专属分镜导演，仅存本机
            </p>
          </div>
          <button
            type="button"
            onClick={() => setOpenModal(null)}
            aria-label="关闭"
            className="p-1.5 rounded text-[#98a8a0] hover:text-[#f1f4f2] cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Mode Switcher */}
        <div className="shrink-0 px-4 pt-3 pb-2 border-b border-[#1e2823] flex items-center gap-2">
          <button
            type="button"
            onClick={() => setMode("import")}
            className={`flex-1 py-2 rounded-lg text-[13px] font-medium flex items-center justify-center gap-1.5 border cursor-pointer ${
              mode === "import"
                ? "bg-[#221b10] border-[#df9e42] text-[#df9e42]"
                : "bg-[#151c19] border-[#242f2a] text-[#98a8a0]"
            }`}
          >
            <Download className="w-4 h-4" />
            <span>外部渠道导入</span>
          </button>
          <button
            type="button"
            onClick={() => setMode("create")}
            className={`flex-1 py-2 rounded-lg text-[13px] font-medium flex items-center justify-center gap-1.5 border cursor-pointer ${
              mode === "create"
                ? "bg-[#221b10] border-[#df9e42] text-[#df9e42]"
                : "bg-[#151c19] border-[#242f2a] text-[#98a8a0]"
            }`}
          >
            <Plus className="w-4 h-4" />
            <span>手动新建智能体</span>
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3.5 pb-[max(1rem,env(safe-area-inset-bottom))]">
          {/* Security guarantee strip */}
          <div className="flex items-start gap-2 rounded-lg bg-[#122019] border border-[#264435] px-3 py-2 text-[12px] text-[#9ad9bc]">
            <ShieldCheck className="w-4 h-4 text-[#3ca374] shrink-0 mt-0.5" />
            <span>
              安全声明：外部智能体仅导入角色提示词与镜头偏好（纯声明式规则），自动过滤密钥与外链，绝不执行脚本，也不会自动发起生成。
            </span>
          </div>

          {mode === "import" ? (
            <>
              {/* Quick channel triggers */}
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json,.md,.markdown,.txt,application/json,text/plain,text/markdown"
                  onChange={handleFileChange}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#171f1b] border border-[#2d3b34] text-[12px] font-medium text-[#f1f4f2] cursor-pointer"
                >
                  <FileUp className="w-3.5 h-3.5 text-[#df9e42]" />
                  <span>选择本地文件</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handlePasteClipboard()}
                  className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#171f1b] border border-[#2d3b34] text-[12px] font-medium text-[#f1f4f2] cursor-pointer"
                >
                  <ClipboardPaste className="w-3.5 h-3.5 text-[#df9e42]" />
                  <span>粘贴剪贴板</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSourceChannel("paste");
                    setRawText(SAMPLE_EXTERNAL_AGENT_MARKDOWN);
                  }}
                  className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#1c1811] border border-[#44341b] text-[12px] font-medium text-[#df9e42] cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>填入社区示例体验</span>
                </button>
              </div>

              <label className="block space-y-1.5">
                <span className="text-[12px] text-[#98a8a0]">
                  支持格式：<code className="text-[#c5d0ca]">.deer-agent.json</code> / 通用第三方智能体 JSON / Markdown 卡片 / 直接复制的提示词正文
                </span>
                <textarea
                  rows={6}
                  value={rawText}
                  onChange={(e) => {
                    setSourceChannel("paste");
                    setRawText(e.target.value);
                  }}
                  placeholder="把从微信群、小红书、Notion、GitHub 或其他 AI 平台复制的智能体配置 / 提示词粘贴到这里…"
                  className="w-full rounded-xl bg-[#0c100e] border border-[#26322c] p-3 text-[13px] text-[#f1f4f2] placeholder:text-[#687971] focus:outline-none focus:border-[#df9e42] font-mono leading-relaxed"
                />
              </label>

              {/* Live Parsed Preview */}
              {preview && (
                <div
                  className={`rounded-xl border p-3 space-y-2 ${
                    preview.ok
                      ? "bg-[#131d18] border-[#2e5744]"
                      : "bg-[#221412] border-[#5c2c25]"
                  }`}
                >
                  {preview.ok ? (
                    <>
                      <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[#6ee7b7]">
                        <CheckCircle2 className="w-4 h-4 shrink-0" />
                        <span>
                          校验通过 · 将导入 {preview.agents.length} 个智能体（
                          {FORMAT_LABELS[preview.detectedFormat] ?? preview.detectedFormat}）
                        </span>
                      </div>

                      {preview.warnings.length > 0 && (
                        <div className="rounded-lg bg-[#251d11] border border-[#523d1c] p-2 text-[12px] text-[#f6d198] space-y-0.5">
                          {preview.warnings.map((w, i) => (
                            <div key={i} className="flex items-start gap-1.5">
                              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                              <span>{w}</span>
                            </div>
                          ))}
                        </div>
                      )}

                      <div className="space-y-2">
                        {preview.agents.map((a) => (
                          <div
                            key={a.id}
                            className="rounded-lg bg-[#0d1210] border border-[#23312a] p-2.5 space-y-1"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[14px] font-semibold text-[#f1f4f2]">
                                {a.name}
                              </span>
                              <span className="text-[11px] text-[#df9e42] tabular-nums">
                                {a.defaults.ratio} · {a.defaults.seconds}s
                              </span>
                            </div>
                            <div className="text-[12px] text-[#9eb0a7]">{a.tagline}</div>
                            <div className="text-[11px] text-[#7c8f85]">
                              工作流映射：{AGENT_RECIPE_LABELS[a.workflowRecipe]}
                            </div>
                          </div>
                        ))}
                      </div>
                    </>
                  ) : (
                    <div className="flex items-start gap-2 text-[13px] text-[#f5b4aa]">
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>{preview.error}</span>
                    </div>
                  )}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-1">
                {rawText.trim() && (
                  <button
                    type="button"
                    onClick={() => setRawText("")}
                    className="px-3 py-2 rounded-lg text-[13px] text-[#98a8a0] hover:text-[#f1f4f2] cursor-pointer"
                  >
                    清空
                  </button>
                )}
                <button
                  type="button"
                  disabled={!preview?.ok || busy}
                  onClick={() => void handleConfirmImport()}
                  className="px-4 py-2.5 rounded-lg bg-[#df9e42] disabled:opacity-45 text-[#0b0e0d] text-[13px] font-semibold cursor-pointer"
                >
                  {busy ? "正在保存…" : "确认导入到我的智能体"}
                </button>
              </div>
            </>
          ) : (
            /* Manual Create Custom Agent Form */
            <form onSubmit={(e) => void handleCreateCustom(e)} className="space-y-3">
              <label className="block space-y-1">
                <span className="text-[12px] text-[#98a8a0]">智能体名称 *</span>
                <input
                  type="text"
                  value={customName}
                  onChange={(e) => setCustomName(e.target.value)}
                  placeholder="例如：国风悬疑竖屏导演"
                  maxLength={32}
                  className="w-full rounded-lg bg-[#0c100e] border border-[#26322c] px-3 py-2 text-[14px] text-[#f1f4f2] focus:outline-none focus:border-[#df9e42]"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-[12px] text-[#98a8a0]">一句话定位</span>
                <input
                  type="text"
                  value={customTagline}
                  onChange={(e) => setCustomTagline(e.target.value)}
                  placeholder="例如：强钩子开场 + 人物眼神特写"
                  maxLength={72}
                  className="w-full rounded-lg bg-[#0c100e] border border-[#26322c] px-3 py-2 text-[14px] text-[#f1f4f2] focus:outline-none focus:border-[#df9e42]"
                />
              </label>

              <div className="grid grid-cols-2 gap-2.5">
                <label className="block space-y-1">
                  <span className="text-[12px] text-[#98a8a0]">默认画幅</span>
                  <select
                    value={customRatio}
                    onChange={(e) => setCustomRatio(e.target.value as AspectRatio)}
                    className="w-full rounded-lg bg-[#0c100e] border border-[#26322c] px-2.5 py-2 text-[13px] text-[#f1f4f2] focus:outline-none focus:border-[#df9e42]"
                  >
                    <option value="9:16">9:16 竖屏</option>
                    <option value="16:9">16:9 横屏</option>
                    <option value="1:1">1:1 方屏</option>
                    <option value="4:3">4:3 复古</option>
                    <option value="21:9">21:9 电影宽银幕</option>
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="text-[12px] text-[#98a8a0]">分镜生成套路</span>
                  <select
                    value={customRecipe}
                    onChange={(e) => setCustomRecipe(e.target.value as AgentWorkflowRecipe)}
                    className="w-full rounded-lg bg-[#0c100e] border border-[#26322c] px-2.5 py-2 text-[13px] text-[#f1f4f2] focus:outline-none focus:border-[#df9e42]"
                  >
                    {AGENT_WORKFLOW_RECIPES.map((r) => (
                      <option key={r} value={r}>
                        {AGENT_RECIPE_LABELS[r]}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <label className="block space-y-1">
                <span className="text-[12px] text-[#98a8a0]">角色设定 / 提示词规则 *</span>
                <textarea
                  rows={4}
                  value={customPrompt}
                  onChange={(e) => setCustomPrompt(e.target.value)}
                  placeholder="描述它的擅长风格、镜头语言要求、运镜偏好与避坑规则…"
                  className="w-full rounded-lg bg-[#0c100e] border border-[#26322c] p-2.5 text-[13px] text-[#f1f4f2] focus:outline-none focus:border-[#df9e42]"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-[12px] text-[#98a8a0]">快捷示例词（可选）</span>
                <input
                  type="text"
                  value={customStarter}
                  onChange={(e) => setCustomStarter(e.target.value)}
                  placeholder="例如：雨夜长廊，红灯笼摇晃中主角缓缓转身"
                  maxLength={160}
                  className="w-full rounded-lg bg-[#0c100e] border border-[#26322c] px-3 py-2 text-[13px] text-[#f1f4f2] focus:outline-none focus:border-[#df9e42]"
                />
              </label>

              <div className="flex justify-end pt-1">
                <button
                  type="submit"
                  disabled={!customName.trim() || !customPrompt.trim() || busy}
                  className="px-4 py-2.5 rounded-lg bg-[#df9e42] disabled:opacity-45 text-[#0b0e0d] text-[13px] font-semibold cursor-pointer"
                >
                  {busy ? "正在创建…" : "创建并保存智能体"}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
