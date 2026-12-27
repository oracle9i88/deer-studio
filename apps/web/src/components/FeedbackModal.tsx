import React, { useEffect, useMemo, useRef, useState } from "react";
import { Check, Copy, Save, Share2, Trash2, X } from "lucide-react";
import { getDefaultRuntimeAppInfo, type RuntimeAppInfo } from "@/lib/appMode";
import {
  appendFeedbackHistory,
  clearFeedbackDraft,
  FEEDBACK_TAGS,
  formatFeedbackShareText,
  loadFeedbackDraft,
  loadFeedbackHistory,
  saveFeedbackDraft,
  type FeedbackDraft,
  type FeedbackEntryRecord,
} from "@/lib/feedback";
import {
  copyTextReliable,
  getVerifiedRuntimeAppInfo,
  shareTextReliable,
} from "@/lib/nativeBridge";
import { useStudioStore } from "@/store/useStudioStore";

const TAB_LABELS: Record<string, string> = {
  home: "首页工作台",
  agents: "超级智能体",
  storyboard: "分镜流",
  canvas: "无限画布",
  master: "精修与导出",
};

export const FeedbackModal: React.FC = () => {
  const { openModal, setOpenModal, pushToast, mobileTab, viewMode, graph, selectedNodeId } =
    useStudioStore();

  const [appInfo, setAppInfo] = useState<RuntimeAppInfo>(() => getDefaultRuntimeAppInfo());
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const [contact, setContact] = useState("");
  const [draftSavedAt, setDraftSavedAt] = useState<number>(0);
  const [history, setHistory] = useState<FeedbackEntryRecord[]>([]);
  const [statusBanner, setStatusBanner] = useState<{
    tone: "info" | "success" | "warning";
    text: string;
  } | null>(null);
  const [busyAction, setBusyAction] = useState<"save" | "copy" | "share" | null>(null);
  const hydratedRef = useRef(false);
  const latestDraftRef = useRef<FeedbackDraft>({
    tags: [],
    message: "",
    contact: "",
    updatedAt: 0,
  });

  // Keep latest draft in ref for zero-loss immediate unmount / back-button flush
  useEffect(() => {
    latestDraftRef.current = {
      tags: selectedTags,
      message,
      contact,
      updatedAt: Date.now(),
    };
  }, [selectedTags, message, contact]);

  // Load persisted IndexedDB draft + local history + real Android version/build on open
  useEffect(() => {
    if (openModal !== "feedback") {
      if (hydratedRef.current) {
        const snap = latestDraftRef.current;
        if (snap.tags.length > 0 || snap.message.length > 0 || snap.contact.length > 0) {
          void saveFeedbackDraft(snap);
        }
      }
      hydratedRef.current = false;
      return;
    }
    setStatusBanner(null);
    void Promise.all([
      getVerifiedRuntimeAppInfo(),
      loadFeedbackDraft(),
      loadFeedbackHistory(),
    ]).then(([info, draft, hist]) => {
      setAppInfo(info);
      setSelectedTags(draft.tags);
      setMessage(draft.message);
      setContact(draft.contact);
      setDraftSavedAt(draft.updatedAt);
      setHistory(hist);
      latestDraftRef.current = draft;
      hydratedRef.current = true;
    });
  }, [openModal]);

  // Immediate IndexedDB write (no fragile debounce loss on quick Android Back / close!)
  useEffect(() => {
    if (openModal !== "feedback" || !hydratedRef.current) return;
    const now = Date.now();
    const draft: FeedbackDraft = {
      tags: selectedTags,
      message,
      contact,
      updatedAt: now,
    };
    void saveFeedbackDraft(draft).then((ok) => {
      if (ok) setDraftSavedAt(now);
    });
  }, [openModal, selectedTags, message, contact]);

  const pageLabel = useMemo(() => {
    const isNarrow = typeof window !== "undefined" && window.innerWidth < 768;
    if (isNarrow) return TAB_LABELS[mobileTab] ?? mobileTab;
    return viewMode === "canvas" ? "无限画布" : "分镜流";
  }, [mobileTab, viewMode]);

  const selectedShotTitle = useMemo(
    () => graph.nodes.find((n) => n.id === selectedNodeId)?.title ?? null,
    [graph.nodes, selectedNodeId],
  );

  const formattedText = useMemo(
    () =>
      formatFeedbackShareText({
        draft: { tags: selectedTags, message, contact, updatedAt: draftSavedAt },
        appInfo,
        context: { pageLabel, selectedShotTitle },
      }),
    [selectedTags, message, contact, draftSavedAt, appInfo, pageLabel, selectedShotTitle],
  );

  if (openModal !== "feedback") return null;

  const hasContent = selectedTags.length > 0 || message.trim().length > 0;

  const toggleTag = (t: string) =>
    setSelectedTags((prev) => (prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t]));

  const persistCurrentDraftNow = async (): Promise<boolean> => {
    const now = Date.now();
    const ok = await saveFeedbackDraft({
      tags: selectedTags,
      message,
      contact,
      updatedAt: now,
    });
    if (ok) setDraftSavedAt(now);
    return ok;
  };

  const recordToHistory = async (action: FeedbackEntryRecord["lastAction"]) => {
    const next = await appendFeedbackHistory({
      versionName: appInfo.versionName,
      versionCode: appInfo.versionCode,
      platform: appInfo.platform,
      pageLabel,
      tags: [...selectedTags],
      message: message.trim(),
      contact: contact.trim(),
      formattedText,
      lastAction: action,
    });
    setHistory(next);
  };

  const handleSaveDraft = async () => {
    if (!hasContent) return;
    setBusyAction("save");
    try {
      const ok = await persistCurrentDraftNow();
      if (!ok) {
        setStatusBanner({ tone: "warning", text: "本机存储写入失败，请手动复制下方预览文本。" });
        return;
      }
      await recordToHistory("saved");
      setStatusBanner({
        tone: "info",
        text: "已保存到本机草稿与反馈记录（仅存本机，尚未对外发送；可随时复制或系统分享）。",
      });
      pushToast("info", "反馈草稿已保存在本机，随时可复制或分享发送。");
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopyText = async () => {
    if (!hasContent) return;
    setBusyAction("copy");
    try {
      await persistCurrentDraftNow();
      const res = await copyTextReliable(formattedText);
      if (!res.ok) {
        setStatusBanner({
          tone: "warning",
          text: `复制未成功（${res.error}）。草稿已完整保留，可长按下方预览文本手动复制。`,
        });
        pushToast("warning", "复制失败，草稿已保留在本地。");
        return;
      }
      await recordToHistory("copied");
      setStatusBanner({
        tone: "success",
        text: "已复制反馈文本到剪贴板，请直接粘贴发送给项目团队（草稿仍保留，防止遗失）。",
      });
      pushToast("success", "已复制反馈文本，可直接粘贴发给我们。");
    } finally {
      setBusyAction(null);
    }
  };

  const handleSystemShare = async () => {
    if (!hasContent) return;
    setBusyAction("share");
    try {
      await persistCurrentDraftNow();
      const outcome = await shareTextReliable({
        title: `${appInfo.appName} 试用反馈 (${appInfo.versionName})`,
        text: formattedText,
        dialogTitle: "选择微信、邮件或备忘录发送反馈",
      });

      if (outcome.status === "cancelled") {
        // Codex acceptance rule: NEVER claim delivered when user cancels Share; KEEP draft intact!
        setStatusBanner({ tone: "warning", text: outcome.message });
        pushToast("warning", "已取消分享，草稿已保留在本地。");
        return;
      }
      if (outcome.status === "unavailable") {
        setStatusBanner({ tone: "warning", text: outcome.message });
        pushToast("warning", "无法唤起系统分享，草稿已保留，可改用「复制文本」。");
        return;
      }

      // Share sheet returned without cancellation — record honestly in local history, keep draft editable until user clears
      await recordToHistory("shared");
      setStatusBanner({
        tone: "success",
        text: "已打开系统分享面板（请在目标应用中确认发送）；本条已存入本地记录，草稿仍保留防误丢。",
      });
      pushToast("success", "已唤起系统分享，本条已存入本地记录。");
    } finally {
      setBusyAction(null);
    }
  };

  const handleClearDraft = async () => {
    setSelectedTags([]);
    setMessage("");
    setContact("");
    setDraftSavedAt(0);
    await clearFeedbackDraft();
    setStatusBanner({ tone: "info", text: "已清空当前草稿（历史记录仍保留在下方）。" });
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="试用意见反馈"
    >
      <div className="w-full sm:max-w-[580px] max-h-[92dvh] rounded-t-2xl sm:rounded-xl bg-[#121715] border border-[#2c3933] shadow-2xl flex flex-col overflow-hidden">
        <div className="px-4 sm:px-5 py-3.5 border-b border-[#242f2a] flex items-center justify-between gap-3 shrink-0">
          <div>
            <h2 className="text-[16px] font-semibold text-[#f1f4f2]">反馈使用体验</h2>
            <p className="text-[12px] text-[#98a8a0]">
              版本 {appInfo.versionName} (build {appInfo.versionCode}) · 仅整理您填写的文字，绝不自动附带工程或密钥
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

        <div className="p-4 sm:p-5 space-y-4 overflow-y-auto flex-1">
          {/* Tags */}
          <div className="flex flex-wrap gap-2">
            {FEEDBACK_TAGS.map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => toggleTag(t)}
                className={`px-3 py-1.5 rounded-md border text-[13px] transition-colors duration-150 cursor-pointer ${
                  selectedTags.includes(t)
                    ? "bg-[#df9e42] border-[#df9e42] text-[#0b0e0d] font-semibold"
                    : "bg-[#0e1210] border-[#242f2a] text-[#c5d0ca]"
                }`}
              >
                {t}
              </button>
            ))}
          </div>

          {/* Message */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[12px] text-[#98a8a0]">
              <span>卡在哪一步、当时想点什么、实际看到了什么？</span>
              {draftSavedAt > 0 && (
                <span className="text-[#3ca374] inline-flex items-center gap-1">
                  <Check className="w-3 h-3" />
                  草稿已自动保存
                </span>
              )}
            </div>
            <textarea
              rows={4}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="例如：在手机上改第 2 段描述并剪短到 3 秒后，觉得播放按钮位置不错，希望下次能直接调转场时长…"
              className="w-full rounded-md bg-[#0e1210] border border-[#242f2a] p-3 text-[14px] text-[#f1f4f2] placeholder:text-[#6f7f77] focus:outline-none focus:border-[#df9e42]"
            />
          </div>

          <input
            type="text"
            value={contact}
            onChange={(e) => setContact(e.target.value)}
            placeholder="称呼或微信/邮箱（选填，方便回访）"
            className="w-full rounded-md bg-[#0e1210] border border-[#242f2a] px-3 py-2 text-[14px] text-[#f1f4f2] placeholder:text-[#6f7f77] focus:outline-none focus:border-[#df9e42]"
          />

          {/* Honest Action Result Banner */}
          {statusBanner && (
            <div
              role="status"
              className={`p-3 rounded-lg border text-[13px] leading-relaxed ${
                statusBanner.tone === "success"
                  ? "bg-[#12241c] border-[#3ca374]/50 text-[#b7ebd3]"
                  : statusBanner.tone === "warning"
                    ? "bg-[#261d10] border-[#df9e42]/55 text-[#f6d198]"
                    : "bg-[#141a17] border-[#34433c] text-[#d5ded9]"
              }`}
            >
              {statusBanner.text}
            </div>
          )}

          {/* Transparent Copy/Share Text Preview */}
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[12px] text-[#98a8a0]">
              <span>即将复制 / 分享的完整内容预览：</span>
              {hasContent && (
                <button
                  type="button"
                  onClick={() => void handleClearDraft()}
                  className="inline-flex items-center gap-1 text-[#98a8a0] hover:text-[#d15b4b] cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>清空草稿</span>
                </button>
              )}
            </div>
            <pre className="p-3 rounded-md bg-[#0b0e0d] border border-[#242f2a] text-[12px] text-[#c5d0ca] whitespace-pre-wrap break-words select-all">
              {formattedText}
            </pre>
          </div>

          {/* Local Saved Feedback History */}
          {history.length > 0 && (
            <details className="rounded-lg bg-[#0e1210] border border-[#242f2a] px-3.5 py-2.5 text-[13px]">
              <summary className="cursor-pointer text-[#c5d0ca] font-medium">
                本机已保存的反馈记录（{history.length} 条）
              </summary>
              <div className="mt-2.5 space-y-2 border-t border-[#1e2723] pt-2.5">
                {history.slice(0, 6).map((item) => (
                  <div
                    key={item.id}
                    className="p-2.5 rounded bg-[#141a17] border border-[#242f2a] space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2 text-[12px] text-[#98a8a0]">
                      <span>
                        {new Date(item.createdAt).toLocaleString("zh-CN", {
                          month: "2-digit",
                          day: "2-digit",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}{" "}
                        · {item.pageLabel}
                      </span>
                      <span>
                        {item.lastAction === "shared"
                          ? "已唤起分享"
                          : item.lastAction === "copied"
                            ? "已复制"
                            : "已存本地"}
                      </span>
                    </div>
                    <p className="text-[13px] text-[#f1f4f2] line-clamp-2">
                      {item.message || item.tags.join("、")}
                    </p>
                    <div className="flex items-center gap-2 pt-0.5">
                      <button
                        type="button"
                        onClick={() =>
                          void copyTextReliable(item.formattedText).then((r) =>
                            pushToast(
                              r.ok ? "success" : "warning",
                              r.ok ? "已复制该条反馈文本。" : r.error,
                            ),
                          )
                        }
                        className="text-[12px] text-[#df9e42] hover:underline cursor-pointer"
                      >
                        复制本条
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void shareTextReliable({
                            title: `${appInfo.appName} 试用反馈 (${item.versionName})`,
                            text: item.formattedText,
                          }).then((o) =>
                            pushToast(
                              o.status === "shared" ? "success" : "warning",
                              o.status === "shared" ? "已唤起系统分享。" : o.message,
                            ),
                          )
                        }
                        className="text-[12px] text-[#98a8a0] hover:text-[#f1f4f2] hover:underline cursor-pointer"
                      >
                        再次分享
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </details>
          )}
        </div>

        {/* Bottom Honest Action Bar */}
        <div className="px-4 sm:px-5 py-3 border-t border-[#242f2a] bg-[#0e1210] flex flex-wrap items-center justify-end gap-2 shrink-0 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <button
            type="button"
            disabled={!hasContent || busyAction !== null}
            onClick={() => void handleSaveDraft()}
            className="flex items-center gap-1.5 px-3 py-2 rounded-md bg-[#161d1a] border border-[#2c3933] text-[#f1f4f2] text-[13px] font-medium hover:bg-[#1d2622] disabled:opacity-40 cursor-pointer"
          >
            <Save className="w-4 h-4 text-[#98a8a0]" />
            <span>保存本机</span>
          </button>

          <button
            type="button"
            disabled={!hasContent || busyAction !== null}
            onClick={() => void handleCopyText()}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-[#19201d] border border-[#34433c] text-[#f1f4f2] text-[13px] font-medium hover:bg-[#232d28] disabled:opacity-40 cursor-pointer"
          >
            <Copy className="w-4 h-4 text-[#df9e42]" />
            <span>复制文本</span>
          </button>

          <button
            type="button"
            disabled={!hasContent || busyAction !== null}
            onClick={() => void handleSystemShare()}
            className="flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#df9e42] text-[#0b0e0d] text-[13px] font-semibold hover:bg-[#eab05c] disabled:opacity-40 cursor-pointer"
          >
            <Share2 className="w-4 h-4" />
            <span>系统分享</span>
          </button>
        </div>
      </div>
    </div>
  );
};
