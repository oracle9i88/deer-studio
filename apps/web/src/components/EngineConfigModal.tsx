import React, { useState } from "react";
import { inspectApiKeySafely } from "@deer-studio/core";
import { CheckCircle2, KeyRound, LogOut, ShieldAlert, X } from "lucide-react";
import { useStudioStore } from "@/store/useStudioStore";

const REGISTERED_LLM_PROVIDERS = [
  { id: "default-deepseek-v4-pro", label: "DeepSeek-V4-Pro（已登记白名单集群）" },
  { id: "default-deepseek-flash", label: "DeepSeek-V4.1-Flash（已登记白名单集群）" },
  { id: "default-kimi-k31", label: "Kimi-K3.1-Pro（夜间超长文白名单集群）" },
];

export const EngineConfigModal: React.FC = () => {
  const {
    openModal,
    setOpenModal,
    tenantId,
    switchTenant,
    logoutAndClearMemory,
    h3KeyMemory,
    llmKeyMemory,
    llmProviderId,
    h3Verified,
    llmVerified,
    setMemoryCredentials,
    pushToast,
  } = useStudioStore();

  const [h3Input, setH3Input] = useState(h3KeyMemory);
  const [llmInput, setLlmInput] = useState(llmKeyMemory);
  const [h3Alert, setH3Alert] = useState<string | null>(null);
  const [llmAlert, setLlmAlert] = useState<string | null>(null);

  if (openModal !== "engine") return null;

  const h3Check = inspectApiKeySafely(h3Input);
  const llmCheck = inspectApiKeySafely(llmInput);

  const verifyH3 = () => {
    if (!h3Check.cleaned) {
      setH3Alert("请填入 MiniMax-H3 内测 Key（支持单独只填 H3 Key 直接手动出图出片）。");
      return;
    }
    if (h3Check.cleaned.length < 8) {
      setH3Alert("密钥长度过短，请核对是否漏复制字符。");
      return;
    }
    setMemoryCredentials({ h3Key: h3Check.cleaned, h3Verified: true });
    setH3Input(h3Check.cleaned);
    setH3Alert(null);
    pushToast("success", "H3 Key 已保存在浏览器内存（M1a 离线模拟模式，未向生产集群发起真实扣费）。");
  };

  const verifyLlm = () => {
    if (!llmCheck.cleaned) {
      setLlmAlert("对话模型为可选项；不填也可直接使用左侧全部生图/视频功能。");
      return;
    }
    setMemoryCredentials({ llmKey: llmCheck.cleaned, llmVerified: true });
    setLlmInput(llmCheck.cleaned);
    setLlmAlert(null);
    pushToast("success", "文本模型 Key 已存入内存（仅用于已登记服务商白名单）。");
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="引擎配置与身份隔离"
    >
      <div className="w-full max-w-[600px] max-h-[88vh] flex flex-col rounded-xl bg-[#121715] border border-[#2c3933] shadow-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#242f2a] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-[#df9e42]" />
            <h2 className="text-[16px] font-semibold text-[#f1f4f2]">
              引擎配置与本地内存隔离
            </h2>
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
          {/* Privacy & Memory-Only Disclosure */}
          <div className="p-3.5 rounded-lg bg-[#161d1a] border border-[#242f2a] text-[13px] text-[#c5d0ca] leading-relaxed">
            <strong className="text-[#f1f4f2]">密钥边界说明：</strong>
            Web 端密钥默认<strong>仅保存在当前标签页内存</strong>，绝不写入服务端磁盘或浏览器持久化存储；切换客户身份或退出会立即清空内存密钥、中止在途请求并隔离本地工程索引。无需同时填两个 Key 即可开始使用。
          </div>

          {/* M1a Multi-Tenant Switcher */}
          <div className="space-y-2">
            <div className="text-[14px] font-semibold text-[#f1f4f2]">M1a 多租户隔离切换（演练切号清空内存）</div>
            <div className="grid grid-cols-2 gap-2.5">
              {[
                { id: "tenant_alpha", label: "内测客户 A（500 支）" },
                { id: "tenant_beta", label: "内测客户 B（30 支）" },
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => void switchTenant(t.id)}
                  className={`px-3 py-2.5 rounded-md border text-[13px] font-medium text-left transition-colors duration-150 cursor-pointer ${
                    tenantId === t.id
                      ? "bg-[#1b2420] border-[#df9e42] text-[#f1f4f2]"
                      : "bg-[#0e1210] border-[#242f2a] text-[#98a8a0] hover:text-[#f1f4f2]"
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          {/* Visual Compute: MiniMax-H3 (Primary, can work standalone!) */}
          <div className="space-y-2.5 pt-3 border-t border-[#242f2a]">
            <div className="flex items-center justify-between">
              <h3 className="text-[14px] font-semibold text-[#f1f4f2]">
                视觉算力：MiniMax-H3（生图 + 视频 + 4K 精修一密通）
              </h3>
              {h3Verified && (
                <span className="flex items-center gap-1 text-[13px] text-[#3ca374]">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>内存已载入</span>
                </span>
              )}
            </div>
            <div className="flex gap-2">
              <input
                type="password"
                value={h3Input}
                onChange={(e) => setH3Input(e.target.value)}
                placeholder="粘贴您的 MiniMax-H3 内测 Key（自动去除首尾空格与 Bearer）"
                className="flex-1 min-w-0 rounded-md bg-[#0e1210] border border-[#242f2a] px-3 py-2 text-[14px] text-[#f1f4f2] focus:outline-none focus:border-[#df9e42]"
              />
              <button
                type="button"
                onClick={verifyH3}
                className="px-4 py-2 rounded-md bg-[#df9e42] text-[#0b0e0d] text-[13px] font-semibold hover:bg-[#eab05c] cursor-pointer shrink-0"
              >
                独立校验
              </button>
            </div>
            {h3Alert && <div className="text-[13px] text-[#d15b4b]">{h3Alert}</div>}
            {h3Input && h3Check.confusableHints.length > 0 && (
              <div className="p-2.5 rounded-md bg-[#df9e42]/10 border border-[#df9e42]/40 text-[13px] text-[#f6c478] space-y-1">
                <div className="flex items-center gap-1.5 font-medium">
                  <ShieldAlert className="w-4 h-4 shrink-0" />
                  <span>遮罩核对提示（不会自动改动您的密钥）：</span>
                </div>
                {h3Check.confusableHints.slice(0, 3).map((h, i) => (
                  <div key={i} className="tabular-nums">
                    · {h.maskedContext} — {h.suggestion}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Optional LLM Provider (Registered Whitelist Only) */}
          <div className="space-y-2.5 pt-3 border-t border-[#242f2a]">
            <div className="flex items-center justify-between">
              <h3 className="text-[14px] font-semibold text-[#f1f4f2]">
                导演对话模型（可选 · 首版仅开放已登记服务商白名单）
              </h3>
              {llmVerified && (
                <span className="flex items-center gap-1 text-[13px] text-[#3ca374]">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>内存已载入</span>
                </span>
              )}
            </div>
            <select
              value={llmProviderId}
              onChange={(e) => setMemoryCredentials({ llmProviderId: e.target.value })}
              className="w-full rounded-md bg-[#0e1210] border border-[#242f2a] px-3 py-2 text-[14px] text-[#f1f4f2]"
            >
              {REGISTERED_LLM_PROVIDERS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
            <div className="flex gap-2">
              <input
                type="password"
                value={llmInput}
                onChange={(e) => setLlmInput(e.target.value)}
                placeholder="粘贴 DeepSeek / Kimi 内测 Key（选填）"
                className="flex-1 min-w-0 rounded-md bg-[#0e1210] border border-[#242f2a] px-3 py-2 text-[14px] text-[#f1f4f2] focus:outline-none focus:border-[#df9e42]"
              />
              <button
                type="button"
                onClick={verifyLlm}
                className="px-4 py-2 rounded-md bg-[#19201d] border border-[#34433c] text-[#f1f4f2] text-[13px] font-medium hover:bg-[#212a26] cursor-pointer shrink-0"
              >
                独立校验
              </button>
            </div>
            {llmAlert && <div className="text-[13px] text-[#98a8a0]">{llmAlert}</div>}
            {llmInput && llmCheck.confusableHints.length > 0 && (
              <div className="text-[13px] text-[#f6c478]">
                易混字符提醒：{llmCheck.confusableHints[0]!.suggestion}（不自动改写或轮试）。
              </div>
            )}
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-[#242f2a] flex items-center justify-between gap-3 bg-[#0e1210]">
          <button
            type="button"
            onClick={logoutAndClearMemory}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[13px] text-[#d15b4b] hover:bg-[#d15b4b]/10 cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            <span>清空内存密钥并退出</span>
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
