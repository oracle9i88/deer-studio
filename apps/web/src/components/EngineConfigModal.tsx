import React, { useState } from "react";
import { inspectApiKeySafely } from "@deer-studio/core";
import { CheckCircle2, KeyRound, LogOut, PlugZap, Server, ShieldAlert, X } from "lucide-react";
import {
  CUSTOM_PROVIDER_ID,
  findLlmPreset,
  LLM_PROVIDER_PRESETS,
  testLlmConnection,
  validateLlmBaseUrl,
} from "@/lib/llmProviders";
import { useStudioStore } from "@/store/useStudioStore";

const inputClass =
  "w-full min-w-0 rounded-md bg-[#0e1210] border border-[#242f2a] px-3 py-2 text-[14px] text-[#f1f4f2] focus:outline-none focus:border-[#df9e42]";

/**
 * Mounted conditionally ONLY when openModal === "engine" and keyed by `session:${sessionEpoch}`
 * in App.tsx so closing or clearing the session completely destroys all local form drafts.
 * Everything here is held in memory only: nothing is written to localStorage or IndexedDB.
 */
export const EngineConfigModal: React.FC = () => {
  const {
    setOpenModal,
    sessionEpoch,
    logoutAndClearMemory,
    backendMode,
    backendInfo,
    reconnectBackend,
    bffTokenMemory,
    llmConfig,
    llmVerified,
    setMemoryCredentials,
    pushToast,
  } = useStudioStore();

  const [tokenInput, setTokenInput] = useState(bffTokenMemory);
  const [providerId, setProviderId] = useState(llmConfig.providerId);
  const [baseUrl, setBaseUrl] = useState(llmConfig.baseUrl);
  const [model, setModel] = useState(llmConfig.model);
  const [keyInput, setKeyInput] = useState(llmConfig.apiKey);
  const [llmAlert, setLlmAlert] = useState<{ tone: "error" | "info" | "success"; text: string } | null>(null);
  const [testing, setTesting] = useState(false);

  const preset = findLlmPreset(providerId);
  const keyCheck = inspectApiKeySafely(keyInput);
  const tokenCheck = inspectApiKeySafely(tokenInput);

  const backendLabel =
    backendMode === "bff-unreachable"
      ? "BFF 任务后端暂不可达"
      : backendMode === "sqlite-bff"
        ? backendInfo.liveGateway
          ? "已连接 BFF · 实机 MiniMax-H3 网关"
          : "已连接 BFF · 离线模拟执行"
        : "本地演示后端（浏览器内模拟，不联网）";

  const saveToken = () => {
    setMemoryCredentials({ bffToken: tokenCheck.cleaned, expectedEpoch: sessionEpoch });
    setTokenInput(tokenCheck.cleaned);
    pushToast(
      "success",
      tokenCheck.cleaned ? "BFF 访问令牌已存入当前会话内存。" : "已清除 BFF 访问令牌（离线 BFF 无需令牌）。",
    );
  };

  const pickProvider = (id: string) => {
    setProviderId(id);
    const next = findLlmPreset(id);
    if (id !== CUSTOM_PROVIDER_ID) setBaseUrl(next.baseUrl);
    setLlmAlert(null);
  };

  /** Validates the form and stores it in memory; returns the stored config or null. */
  const saveLlm = () => {
    const url = validateLlmBaseUrl(baseUrl);
    if (!url.ok) {
      setLlmAlert({ tone: "error", text: url.reason });
      return null;
    }
    if (!model.trim()) {
      setLlmAlert({ tone: "error", text: `请填写模型名称（例如 ${preset.modelPlaceholder}）。` });
      return null;
    }
    const next = { providerId, baseUrl: url.url, model: model.trim(), apiKey: keyCheck.cleaned };
    setMemoryCredentials({ llm: next, expectedEpoch: sessionEpoch });
    setBaseUrl(url.url);
    setKeyInput(keyCheck.cleaned);
    return next;
  };

  const handleSaveLlm = () => {
    if (saveLlm()) {
      setLlmAlert({ tone: "info", text: "已存入当前会话内存。可点「测试连接」确认 Key 可用。" });
    }
  };

  const handleTest = async () => {
    const cfg = saveLlm();
    if (!cfg) return;
    const myEpoch = sessionEpoch;
    setTesting(true);
    setLlmAlert({ tone: "info", text: "正在从浏览器直连服务商…" });
    const res = await testLlmConnection(cfg);
    setTesting(false);
    if (res.ok) {
      setMemoryCredentials({ llmVerified: true, expectedEpoch: myEpoch });
      setLlmAlert({
        tone: "success",
        text: res.modelCount > 0 ? `连接成功，服务商返回 ${res.modelCount} 个可用模型。` : "连接成功。",
      });
    } else {
      setLlmAlert({ tone: "error", text: res.reason });
    }
  };

  const handleClearAndLogout = () => {
    setTokenInput("");
    setKeyInput("");
    setLlmAlert(null);
    logoutAndClearMemory();
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="引擎配置"
    >
      <div className="w-full max-w-[600px] max-h-[88vh] flex flex-col rounded-xl bg-[#121715] border border-[#2c3933] shadow-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#242f2a] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-[#df9e42]" />
            <h2 className="text-[16px] font-semibold text-[#f1f4f2]">引擎配置</h2>
          </div>
          <button
            type="button"
            onClick={() => setOpenModal(null)}
            aria-label="关闭"
            className="p-1 rounded text-[#98a8a0] hover:text-[#f1f4f2] cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          <div className="p-3.5 rounded-lg bg-[#161d1a] border border-[#242f2a] text-[13px] text-[#c5d0ca] leading-relaxed">
            <strong className="text-[#f1f4f2]">Deer Studio 本身免费。</strong>
            大模型的 token 由你在自己选择的服务商处购买；这里可以接入任意 OpenAI 兼容的服务。
            令牌和 Key 只保存在本页内存里，不写入浏览器存储，关闭页面或点「清空」即销毁。
          </div>

          {/* Task backend */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-[14px] font-semibold text-[#f1f4f2]">
                <Server className="w-4 h-4 text-[#98a8a0]" />
                <span>任务后端（生图 / 视频 / 精修）</span>
              </h3>
              <button
                type="button"
                onClick={() => void reconnectBackend()}
                className="text-[13px] text-[#df9e42] hover:underline cursor-pointer shrink-0"
              >
                重新检测
              </button>
            </div>
            <div className="text-[13px] text-[#c5d0ca]">
              {backendLabel}
              {backendInfo.instanceId ? (
                <span className="text-[#98a8a0] tabular-nums"> · 实例 {backendInfo.instanceId}</span>
              ) : null}
            </div>
            <label className="block space-y-1">
              <span className="text-[13px] text-[#98a8a0]">
                BFF 访问令牌（BFF 接入实机网关时必填，即其 DEER_BFF_ACCESS_TOKEN；离线 BFF 可留空）
              </span>
              <div className="flex gap-2">
                <input
                  type="password"
                  autoComplete="off"
                  value={tokenInput}
                  onChange={(e) => setTokenInput(e.target.value)}
                  placeholder="仅存内存"
                  className={inputClass}
                />
                <button
                  type="button"
                  onClick={saveToken}
                  className="px-4 py-2 rounded-md bg-[#19201d] border border-[#34433c] text-[#f1f4f2] text-[13px] font-medium hover:bg-[#212a26] cursor-pointer shrink-0"
                >
                  保存
                </button>
              </div>
            </label>
            {tokenInput && tokenCheck.confusableHints.length > 0 && (
              <div className="text-[13px] text-[#f6c478]">
                易混字符提醒：{tokenCheck.confusableHints[0]!.suggestion}（不会自动改写）。
              </div>
            )}
          </div>

          {/* Bring-your-own LLM */}
          <div className="space-y-2.5 pt-3 border-t border-[#242f2a]">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[14px] font-semibold text-[#f1f4f2]">大模型 Key（自带，可选）</h3>
              {llmVerified && (
                <span className="flex items-center gap-1 text-[13px] text-[#3ca374] shrink-0">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>已连通</span>
                </span>
              )}
            </div>
            <p className="text-[12px] text-[#98a8a0] leading-relaxed">
              当前版本的导演提案仍在本机按规则生成，还没有调用在线模型；这里保存的配置供接入在线模型时使用。
              Key 由浏览器直接发给你填写的服务地址，不经过 Deer Studio 的 BFF。
            </p>
            <label className="block space-y-1">
              <span className="text-[13px] text-[#98a8a0]">服务商</span>
              <select value={providerId} onChange={(e) => pickProvider(e.target.value)} className={inputClass}>
                {LLM_PROVIDER_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-[13px] text-[#98a8a0]">服务地址（OpenAI 兼容 Base URL）</span>
              <input
                type="url"
                autoComplete="off"
                spellCheck={false}
                value={baseUrl}
                onChange={(e) => {
                  setBaseUrl(e.target.value);
                  if (providerId !== CUSTOM_PROVIDER_ID) setProviderId(CUSTOM_PROVIDER_ID);
                }}
                placeholder="https://your-provider.example/v1"
                className={inputClass}
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[13px] text-[#98a8a0]">模型名称</span>
              <input
                type="text"
                autoComplete="off"
                spellCheck={false}
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder={preset.modelPlaceholder}
                className={inputClass}
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[13px] text-[#98a8a0]">API Key</span>
              <input
                type="password"
                autoComplete="off"
                value={keyInput}
                onChange={(e) => setKeyInput(e.target.value)}
                placeholder="仅存内存"
                className={inputClass}
              />
            </label>
            {keyInput && keyCheck.confusableHints.length > 0 && (
              <div className="p-2.5 rounded-md bg-[#df9e42]/10 border border-[#df9e42]/40 text-[13px] text-[#f6c478] space-y-1">
                <div className="flex items-center gap-1.5 font-medium">
                  <ShieldAlert className="w-4 h-4 shrink-0" />
                  <span>遮罩核对提示（绝不自动改写你的 Key）：</span>
                </div>
                {keyCheck.confusableHints.slice(0, 3).map((h, i) => (
                  <div key={i} className="tabular-nums">
                    · {h.maskedContext} — {h.suggestion}
                  </div>
                ))}
              </div>
            )}
            <div className="flex gap-2">
              <button
                type="button"
                onClick={handleSaveLlm}
                className="flex-1 px-4 py-2 rounded-md bg-[#df9e42] text-[#0b0e0d] text-[13px] font-semibold hover:bg-[#eab05c] cursor-pointer"
              >
                保存到内存
              </button>
              <button
                type="button"
                disabled={testing}
                onClick={() => void handleTest()}
                className="flex items-center justify-center gap-1.5 px-4 py-2 rounded-md bg-[#19201d] border border-[#34433c] text-[#f1f4f2] text-[13px] font-medium hover:bg-[#212a26] disabled:opacity-60 disabled:cursor-wait cursor-pointer"
              >
                <PlugZap className="w-4 h-4" />
                <span>{testing ? "测试中…" : "测试连接"}</span>
              </button>
            </div>
            {llmAlert && (
              <div
                className={`text-[13px] ${
                  llmAlert.tone === "error"
                    ? "text-[#d15b4b]"
                    : llmAlert.tone === "success"
                      ? "text-[#3ca374]"
                      : "text-[#98a8a0]"
                }`}
              >
                {llmAlert.text}
              </div>
            )}
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-[#242f2a] flex items-center justify-between gap-3 bg-[#0e1210]">
          <button
            type="button"
            onClick={handleClearAndLogout}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[13px] text-[#d15b4b] hover:bg-[#d15b4b]/10 cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            <span>清空内存中的令牌与 Key</span>
          </button>
          <button
            type="button"
            onClick={() => setOpenModal(null)}
            className="px-4 py-1.5 rounded-md bg-[#19201d] border border-[#34433c] text-[14px] text-[#f1f4f2] cursor-pointer"
          >
            完成
          </button>
        </div>
      </div>
    </div>
  );
};
