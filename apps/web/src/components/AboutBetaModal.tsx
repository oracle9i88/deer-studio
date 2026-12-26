import React, { useEffect, useState } from "react";
import { Archive, CheckCircle2, MessageSquare, ShieldCheck, X } from "lucide-react";
import { getDefaultRuntimeAppInfo, type RuntimeAppInfo } from "@/lib/appMode";
import { getVerifiedRuntimeAppInfo } from "@/lib/nativeBridge";
import { useStudioStore } from "@/store/useStudioStore";

/**
 * Clean customer-facing About / Trial Mode info modal used ONLY in Customer Beta mode.
 * Replaces EngineConfigModal so trial customers never see API keys, tenant switchers, or fault drills.
 */
export const AboutBetaModal: React.FC = () => {
  const { openModal, setOpenModal } = useStudioStore();
  const [info, setInfo] = useState<RuntimeAppInfo>(() => getDefaultRuntimeAppInfo());

  useEffect(() => {
    if (openModal === "about-beta") {
      void getVerifiedRuntimeAppInfo().then(setInfo);
    }
  }, [openModal]);

  if (openModal !== "about-beta") return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="关于样片体验版"
    >
      <div className="w-full sm:max-w-[460px] rounded-t-2xl sm:rounded-xl bg-[#121715] border border-[#2c3933] shadow-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#242f2a] flex items-center justify-between">
          <div>
            <h2 className="text-[16px] font-semibold text-[#f1f4f2]">
              {info.appName} · 样片体验版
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

        <div className="p-5 space-y-3.5 text-[13px] text-[#c5d0ca] leading-relaxed">
          <div className="p-3.5 rounded-lg bg-[#14201a] border border-[#2e4c3e] space-y-1.5">
            <div className="flex items-center gap-2 text-[#6ee7b7] font-semibold">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>当前为免费离线样片体验 · 不产生任何费用</span>
            </div>
            <p className="text-[#c5d0ca]">
              无需电脑、局域网、账号或 API 密钥，开启飞行模式也可完整试用分镜编辑、时间线裁切、本地样片播放和工程包往返。
            </p>
          </div>

          <div className="p-3.5 rounded-lg bg-[#0e1210] border border-[#242f2a] space-y-1.5">
            <div className="flex items-center gap-2 text-[#f1f4f2] font-medium">
              <ShieldCheck className="w-4 h-4 text-[#df9e42] shrink-0" />
              <span>数据完全保存在您的手机本地</span>
            </div>
            <p className="text-[#98a8a0]">
              改镜头描述仅更新文字与剪辑参数，样片画面保持示例静帧；后续覆盖安装新版会自动保留您的全部工程与草稿。
            </p>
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
              className="flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-lg bg-[#df9e42] text-[#0b0e0d] font-semibold cursor-pointer"
            >
              <MessageSquare className="w-4 h-4" />
              <span>提交试用反馈</span>
            </button>
          </div>
        </div>

        <div className="px-5 py-3 border-t border-[#242f2a] bg-[#0e1210] flex justify-end pb-[max(0.75rem,env(safe-area-inset-bottom))]">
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
