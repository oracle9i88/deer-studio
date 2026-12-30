import React, { useEffect, useState } from "react";
import { inspectApiKeySafely } from "@deer-studio/core";
import { Archive, CheckCircle2, KeyRound, MessageSquare, PlugZap, ShieldAlert, ShieldCheck, Unplug, X } from "lucide-react";
import { getDefaultRuntimeAppInfo, type RuntimeAppInfo } from "@/lib/appMode";
import { DEFAULT_LIVE_H3_URL, loadSavedLiveH3Config } from "@/lib/liveH3Direct";
import { getVerifiedRuntimeAppInfo } from "@/lib/nativeBridge";
import { useStudioStore } from "@/store/useStudioStore";

/**
 * Clean customer-facing Live H3 Connection + About modal used in Customer Beta APK.
 * Lets customers either enjoy offline trial mode (zero network / Airplane Mode) OR
 * enter their MiniMax-H3 API Key to generate real 1080p cinema videos on the live v1.7.0 cluster.
 */
export const AboutBetaModal: React.FC = () => {
  const {
    openModal,
    setOpenModal,
    backendMode,
    backendInfo,
    connectLiveH3Engine,
    disconnectLiveH3Engine,
  } = useStudioStore();
  const [info, setInfo] = useState<RuntimeAppInfo>(() => getDefaultRuntimeAppInfo());
  const [urlInput, setUrlInput] = useState(
    () => backendInfo.liveBaseUrl || loadSavedLiveH3Config()?.baseUrl || DEFAULT_LIVE_H3_URL,
  );
  const [keyInput, setKeyInput] = useState(() => loadSavedLiveH3Config()?.apiKey || "");
  const [busy, setBusy] = useState(false);
  const [alert, setAlert] = useState<{ tone: "error" | "success"; text: string } | null>(null);

  useEffect(() => {
    if (openModal === "about-beta") {
      void getVerifiedRuntimeAppInfo().then(setInfo);
      const saved = loadSavedLiveH3Config();
      if (saved) {
        setUrlInput(saved.baseUrl);
        setKeyInput(saved.apiKey);
      }
      setAlert(null);
    }
  }, [openModal]);

  if (openModal !== "about-beta") return null;

  const isLive = backendMode === "live-h3";
  const keyCheck = inspectApiKeySafely(keyInput);
  const caps = backendInfo.liveCapabilities;

  const handleConnect = async () => {
    setBusy(true);
    setAlert(null);
    const res = await connectLiveH3Engine(urlInput, keyCheck.cleaned);
    setBusy(false);
    if (res.ok) {
      setKeyInput(keyCheck.cleaned);
      setAlert({ tone: "success", text: res.message });
    } else {
      setAlert({ tone: "error", text: res.message });
    }
  };

  const handleDisconnect = async () => {
    setBusy(true);
    await disconnectLiveH3Engine();
    setKeyInput("");
    setAlert(null);
    setBusy(false);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="算力连接与版本"
    >
      <div className="w-full sm:max-w-[480px] max-h-[90vh] flex flex-col rounded-t-2xl sm:rounded-xl bg-[#121715] border border-[#2c3933] shadow-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#242f2a] flex items-center justify-between shrink-0">
          <div>
            <h2 className="text-[16px] font-semibold text-[#f1f4f2]">
              {info.appName} · MiniMax-H3 算力连接
            </h2>
            <p className="text-[12px] text-[#98a8a0]">
              版本 {info.versionName}（build {info.versionCode}）· {info.appId}
            </p>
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

        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-[13px] text-[#c5d0ca] leading-relaxed">
          {isLive ? (
            <div className="p-3.5 rounded-lg bg-[#14201a] border border-[#2e5d47] space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-[#6ee7b7] font-semibold">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>已直连 MiniMax-H3 v{caps?.version ?? "1.7.0"} 实机算力</span>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleDisconnect()}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#261614] border border-[#5c2c26] text-[12px] text-[#f0a599] cursor-pointer"
                >
                  <Unplug className="w-3.5 h-3.5" />
                  <span>断开并清除 Key</span>
                </button>
              </div>
              <p className="text-[#c5d0ca]">
                当前认证：{backendInfo.liveTenantName ?? "已认证"} · 原生 1080p 有声电影直出
                {caps?.dualTp4Pool ? "（双 TP4 并发池）" : ""}
                {caps?.enhanceEnabled === false ? " · 2K/4K 精修已下线" : ""}。
              </p>
            </div>
          ) : (
            <div className="p-3.5 rounded-lg bg-[#161d1a] border border-[#242f2a] space-y-1">
              <div className="flex items-center gap-2 text-[#df9e42] font-semibold">
                <ShieldCheck className="w-4 h-4 shrink-0" />
                <span>当前为离线样片体验模式（飞行模式可用）</span>
              </div>
              <p className="text-[#98a8a0]">
                填入您的 MiniMax-H3 API Key 即可切换为真实出片，支持 `fast` / `cinema` / `looped` / `ref` 多图锁角色与文生图。
              </p>
            </div>
          )}

          {/* Direct H3 Gateway Connection Form */}
          <div className="p-3.5 rounded-lg bg-[#0e1210] border border-[#242f2a] space-y-3">
            <div className="flex items-center gap-1.5 text-[14px] font-semibold text-[#f1f4f2]">
              <KeyRound className="w-4 h-4 text-[#df9e42]" />
              <span>连接自有 MiniMax-H3 v1.7.0 网关</span>
            </div>

            <label className="block space-y-1">
              <span className="text-[12px] text-[#98a8a0]">网关地址（默认已填线上正式入口）</span>
              <input
                type="url"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder={DEFAULT_LIVE_H3_URL}
                className="w-full rounded-md bg-[#121715] border border-[#242f2a] px-3 py-2 text-[13px] text-[#f1f4f2] focus:outline-none focus:border-[#df9e42]"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-[12px] text-[#98a8a0]">MiniMax-H3 API Key（仅存本机，绝不随工程包或反馈上传）</span>
              <input
                type="password"
                autoComplete="off"
                value={keyInput}
                onChange={(e) => setKeyInput(e.target.value)}
                placeholder="粘贴您的 sk-h3-... 密钥"
                className="w-full rounded-md bg-[#121715] border border-[#242f2a] px-3 py-2 text-[13px] text-[#f1f4f2] focus:outline-none focus:border-[#df9e42]"
              />
            </label>

            {keyInput && keyCheck.confusableHints.length > 0 && (
              <div className="p-2 rounded bg-[#df9e42]/10 border border-[#df9e42]/40 text-[12px] text-[#f6c478] flex items-start gap-1.5">
                <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                <span>易混字符提醒：{keyCheck.confusableHints[0]!.suggestion}</span>
              </div>
            )}

            {alert && (
              <div
                className={`text-[12px] ${
                  alert.tone === "success" ? "text-[#6ee7b7]" : "text-[#f0a599]"
                }`}
              >
                {alert.text}
              </div>
            )}

            <button
              type="button"
              disabled={busy}
              onClick={() => void handleConnect()}
              className="w-full flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-lg bg-[#df9e42] text-[#0b0e0d] text-[14px] font-semibold hover:bg-[#eab05c] disabled:opacity-60 cursor-pointer"
            >
              <PlugZap className="w-4 h-4" />
              <span>{busy ? "正在连接校验…" : isLive ? "重新校验并更新连接" : "连接并启用真实出片"}</span>
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => setOpenModal("export")}
              className="flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-lg bg-[#161d1a] border border-[#2c3933] text-[#f1f4f2] font-medium cursor-pointer"
            >
              <Archive className="w-4 h-4 text-[#df9e42]" />
              <span>工程包导入导出</span>
            </button>
            <button
              type="button"
              onClick={() => setOpenModal("feedback")}
              className="flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-lg bg-[#161d1a] border border-[#2c3933] text-[#f1f4f2] font-medium cursor-pointer"
            >
              <MessageSquare className="w-4 h-4 text-[#3ca374]" />
              <span>提交试用反馈</span>
            </button>
          </div>
        </div>

        <div className="px-5 py-3 border-t border-[#242f2a] bg-[#0e1210] flex justify-end pb-[max(0.75rem,env(safe-area-inset-bottom))] shrink-0">
          <button
            type="button"
            onClick={() => setOpenModal(null)}
            className="px-4 py-1.5 rounded-md text-[14px] text-[#98a8a0] hover:text-[#f1f4f2] cursor-pointer"
          >
            关闭
          </button>
        </div>
      </div>
    </div>
  );
};
