import React, { useState } from "react";
import { BRAND } from "@deer-studio/core";
import { Send, X } from "lucide-react";
import { useStudioStore } from "@/store/useStudioStore";

const TAGS = ["画质体验", "手机操作", "审批与配额", "A/B 对比", "功能建议", "异常反馈"];

export const FeedbackModal: React.FC = () => {
  const { openModal, setOpenModal, pushToast } = useStudioStore();
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const [contact, setContact] = useState("");

  if (openModal !== "feedback") return null;

  const toggleTag = (t: string) =>
    setSelectedTags((prev) => (prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t]));

  // Codex P0-3: Transparent sanitized payload preview before send — zero keys, zero auto-webhook
  const sanitizedPayload = {
    app: BRAND.displayName,
    version: BRAND.appVersion,
    tags: selectedTags,
    message: message.trim().slice(0, 1000),
    contact: contact.trim().slice(0, 120),
    sanitizedErrorCode: null,
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedTags.length === 0 && !message.trim()) return;
    setOpenModal(null);
    setSelectedTags([]);
    setMessage("");
    setContact("");
    pushToast("success", "已记录脱敏反馈（M1a 本地离线模式，无自动外发 Webhook，零密钥上报）。");
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="脱敏意见反馈"
    >
      <div className="w-full max-w-[540px] rounded-xl bg-[#121715] border border-[#2c3933] shadow-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#242f2a] flex items-center justify-between gap-3">
          <h2 className="text-[16px] font-semibold text-[#f1f4f2]">提交脱敏反馈</h2>
          <button
            type="button"
            onClick={() => setOpenModal(null)}
            aria-label="关闭"
            className="p-1 rounded text-[#98a8a0] hover:text-[#f1f4f2] cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <div className="flex flex-wrap gap-2">
            {TAGS.map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => toggleTag(t)}
                className={`px-3 py-1 rounded-md border text-[13px] transition-colors duration-150 cursor-pointer ${
                  selectedTags.includes(t)
                    ? "bg-[#df9e42] border-[#df9e42] text-[#0b0e0d] font-semibold"
                    : "bg-[#0e1210] border-[#242f2a] text-[#c5d0ca]"
                }`}
              >
                {t}
              </button>
            ))}
          </div>

          <textarea
            rows={3}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="请描述您遇到的体验问题或改进建议（请勿在正文粘贴 API Key）…"
            className="w-full rounded-md bg-[#0e1210] border border-[#242f2a] p-3 text-[14px] text-[#f1f4f2] focus:outline-none focus:border-[#df9e42]"
          />

          <input
            type="text"
            value={contact}
            onChange={(e) => setContact(e.target.value)}
            placeholder="联系方式（选填）"
            className="w-full rounded-md bg-[#0e1210] border border-[#242f2a] px-3 py-2 text-[14px] text-[#f1f4f2] focus:outline-none focus:border-[#df9e42]"
          />

          <div className="space-y-1">
            <div className="text-[13px] text-[#98a8a0]">发送前载荷预览（仅含明确填写字段，不含任何密钥）：</div>
            <pre className="p-3 rounded-md bg-[#0b0e0d] border border-[#242f2a] text-[12px] text-[#98a8a0] overflow-x-auto">
              {JSON.stringify(sanitizedPayload, null, 2)}
            </pre>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setOpenModal(null)}
              className="px-4 py-2 rounded-md text-[14px] text-[#98a8a0] hover:text-[#f1f4f2] cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={selectedTags.length === 0 && !message.trim()}
              className="flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#df9e42] text-[#0b0e0d] text-[14px] font-semibold hover:bg-[#eab05c] disabled:opacity-45 cursor-pointer"
            >
              <Send className="w-4 h-4" />
              <span>确认提交</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
