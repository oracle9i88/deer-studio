import React, { useEffect, useMemo, useRef, useState } from "react";
import { BRAND } from "@deer-studio/core";
import {
  AlertTriangle,
  FileJson,
  FolderArchive,
  FolderOpen,
  Share2,
  Upload,
  Wrench,
  X,
} from "lucide-react";
import { probeBrowserStorage } from "@/lib/db";
import {
  exportFileReliable,
  isNativeAndroid,
  listSavedNativeExports,
  readSavedNativeExportFile,
  shareSavedNativeExport,
  type ExportFileResult,
  type SavedLocalExportEntry,
} from "@/lib/nativeBridge";
import { findInvalidTimelineClips } from "@/lib/timelineClips";
import { useStudioStore } from "@/store/useStudioStore";

function describeNativeExportOutcome(res: ExportFileResult, isZip: boolean): {
  tone: "success" | "warning" | "error";
  text: string;
} {
  const kindLabel = isZip ? "工程包" : "结构清单";
  if (!res.ok) {
    return {
      tone: "error",
      text: `${kindLabel}生成失败：${res.error ?? res.localBackupError ?? "写入本机失败"}`,
    };
  }

  const backupLine = res.localBackupSaved
    ? `应用内可取回副本已保存（DeerStudio/${res.filename}）。`
    : `应用内副本未保存（${res.localBackupError ?? "写入失败"}，当前仅生成临时分享缓存）。`;

  if (res.method === "web-download") {
    return {
      tone: "success",
      text: isZip
        ? "已导出可离线续编的工程包（.deer.zip，含素材与 SHA-256 校验；非导出成片视频）。"
        : "已导出脱敏结构清单（.deer.json，剔除了密钥与临时链接；非视频文件）。",
    };
  }

  if (res.shareInvoked && !res.shareCancelled && !res.shareError) {
    return {
      tone: "success",
      text: `已唤起系统分享面板（是否送达请以目标接收应用为准）。${backupLine}（注：此为可续编${kindLabel}，非成片视频）`,
    };
  }

  if (res.shareCancelled) {
    return {
      tone: res.localBackupSaved ? "warning" : "error",
      text: `系统分享面板已返回（若未选择目标应用则尚未对外发出）。${backupLine}`,
    };
  }

  return {
    tone: res.localBackupSaved ? "warning" : "error",
    text: `未能唤起系统分享（${res.shareError ?? "无可用目标应用"}）。${backupLine}`,
  };
}

export const ExportImportModal: React.FC = () => {
  const {
    openModal,
    setOpenModal,
    graph,
    exportManifest,
    exportBundleZip,
    importFromFile,
    repairTimelineClips,
    pushToast,
  } = useStudioStore();
  const [storageInfo, setStorageInfo] = useState<{ usageMiB: number; quotaMiB: number; persisted: boolean } | null>(
    null,
  );
  const [savedBackups, setSavedBackups] = useState<SavedLocalExportEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const invalidClips = useMemo(
    () => findInvalidTimelineClips(graph.timeline.clips),
    [graph.timeline.clips],
  );

  const refreshSavedBackups = async () => {
    const list = await listSavedNativeExports();
    setSavedBackups(list);
  };

  useEffect(() => {
    if (openModal === "export") {
      setStatusMsg(null);
      void probeBrowserStorage().then(setStorageInfo);
      void refreshSavedBackups();
    }
  }, [openModal]);

  if (openModal !== "export") return null;

  const handleExportManifest = async () => {
    if (invalidClips.length > 0) {
      const msg = `导出前发现 ${invalidClips.length} 处异常裁点（如第 ${invalidClips[0]!.clipIndex} 段：${invalidClips[0]!.reason}），请先点击「一键修正异常裁点」。`;
      setStatusMsg(msg);
      pushToast("warning", msg);
      return;
    }
    setBusy(true);
    try {
      const json = exportManifest();
      const bytes = new TextEncoder().encode(json);
      const filename = `${graph.projectId}${BRAND.manifestExt}`;
      const res = await exportFileReliable({
        filename,
        bytes,
        mimeType: "application/json",
        shareTitle: `Deer Studio 工程清单 (${graph.title})`,
        shareText: "这是一份 Deer Studio 脱敏结构清单（.deer.json），用于继续编辑，非视频文件。",
      });
      const outcome = describeNativeExportOutcome(res, false);
      setStatusMsg(outcome.text);
      pushToast(outcome.tone, outcome.text);
      await refreshSavedBackups();
    } finally {
      setBusy(false);
    }
  };

  const handleExportZip = async () => {
    if (invalidClips.length > 0) {
      const msg = `导出前发现 ${invalidClips.length} 处异常裁点（如第 ${invalidClips[0]!.clipIndex} 段：${invalidClips[0]!.reason}），请先点击「一键修正异常裁点」。`;
      setStatusMsg(msg);
      pushToast("warning", msg);
      return;
    }
    setBusy(true);
    try {
      const { bytes, missingRefs } = await exportBundleZip();
      const filename = `${graph.projectId}${BRAND.bundleExt}`;
      const res = await exportFileReliable({
        filename,
        bytes,
        mimeType: "application/zip",
        shareTitle: `Deer Studio 工程包 (${graph.title})`,
        shareText:
          "这是一份可离线导入续编的 Deer Studio 工程包（.deer.zip），包含分镜、剪辑裁点与样图，并非成片视频。",
      });
      if (res.ok && missingRefs.length > 0) {
        const msg = `已生成工程包（${filename}），但有 ${missingRefs.length} 份引用素材在本地缺失（${missingRefs.join(", ")}），此包非完整包。`;
        setStatusMsg(msg);
        pushToast("warning", msg);
      } else {
        const outcome = describeNativeExportOutcome(res, true);
        setStatusMsg(outcome.text);
        pushToast(outcome.tone, outcome.text);
      }
      await refreshSavedBackups();
    } finally {
      setBusy(false);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true);
    try {
      const res = await importFromFile(file);
      setStatusMsg(res.message);
      pushToast(res.ok ? "success" : "error", res.message);
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const handleImportSavedBackup = async (filename: string) => {
    setBusy(true);
    try {
      const file = await readSavedNativeExportFile(filename);
      if (!file) {
        const msg = `未能读取应用内副本（${filename}），文件可能已不存在。`;
        setStatusMsg(msg);
        pushToast("error", msg);
        return;
      }
      const res = await importFromFile(file);
      setStatusMsg(res.message);
      pushToast(res.ok ? "success" : "error", res.message);
    } finally {
      setBusy(false);
    }
  };

  const handleReshareSavedBackup = async (filename: string) => {
    setBusy(true);
    try {
      const res = await shareSavedNativeExport(filename);
      const msg = res.ok
        ? `已唤起系统分享面板发送应用内副本（${filename}），是否送达请以目标接收应用为准。`
        : res.cancelled
          ? `系统分享面板已返回（${filename} 仍保留在应用内副本列表中）。`
          : `再次分享失败：${res.error ?? "无可用目标应用"}`;
      setStatusMsg(msg);
      pushToast(res.ok ? "success" : "warning", msg);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="工程导出与离线导入"
    >
      <div className="w-full sm:max-w-[560px] max-h-[92dvh] rounded-t-2xl sm:rounded-xl bg-[#121715] border border-[#2c3933] shadow-2xl flex flex-col overflow-hidden">
        <div className="px-5 py-4 border-b border-[#242f2a] flex items-center justify-between gap-3 shrink-0">
          <h2 className="text-[16px] font-semibold text-[#f1f4f2]">工程包导出与离线导入</h2>
          <button
            type="button"
            onClick={() => setOpenModal(null)}
            aria-label="关闭"
            className="p-1 rounded text-[#98a8a0] hover:text-[#f1f4f2] cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto flex-1">
          <div className="p-3.5 rounded-lg bg-[#0e1210] border border-[#242f2a] text-[13px] text-[#98a8a0] space-y-1">
            <div>
              当前工程：<span className="text-[#f1f4f2] font-medium">{graph.title}</span>
            </div>
            <div className="tabular-nums">
              节点 {graph.nodes.length} 个 · 时间线片段 {graph.timeline.clips.length} 段（保留同素材复用与独立裁点）
            </div>
            <div className="text-[#df9e42]">
              说明：这里导出的是供自己或同事继续编辑的<strong>工程包文件</strong>，并非导出成片视频（.mp4）。
            </div>
            {storageInfo && (
              <div className="tabular-nums">
                本机存储：已用 {storageInfo.usageMiB} MiB / 浏览器可用空间约 {storageInfo.quotaMiB} MiB
              </div>
            )}
          </div>

          {/* Codex Round-6 Pre-Export Timeline Guard & One-Tap Repair */}
          {invalidClips.length > 0 && (
            <div className="p-3.5 rounded-lg bg-[#261412] border border-[#d15b4b]/60 text-[13px] text-[#f5c0b8] space-y-2.5">
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#f08b7d]" />
                <div className="space-y-1">
                  <div className="font-semibold">检测到 {invalidClips.length} 处异常裁点，已暂停导出以防交接失败</div>
                  <ul className="space-y-0.5 text-[12px]">
                    {invalidClips.map((iss) => (
                      <li key={iss.clipId}>
                        · 第 {iss.clipIndex} 段「{iss.label}」：{iss.reason}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void repairTimelineClips()}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#df9e42] text-[#0b0e0d] text-[13px] font-semibold hover:bg-[#eab05c] cursor-pointer"
              >
                <Wrench className="w-3.5 h-3.5" />
                <span>一键修正异常裁点（不改其他片段）</span>
              </button>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              disabled={busy || invalidClips.length > 0}
              onClick={() => void handleExportManifest()}
              className="p-4 rounded-lg bg-[#161d1a] border border-[#242f2a] hover:border-[#34433c] disabled:opacity-45 text-left space-y-1.5 transition-[border-color] duration-150 cursor-pointer"
            >
              <div className="flex items-center gap-2 text-[14px] font-semibold text-[#f1f4f2]">
                <FileJson className="w-4 h-4 text-[#df9e42]" />
                <span>保存结构清单 (.deer.json)</span>
              </div>
              <p className="text-[13px] text-[#98a8a0]">
                轻量文本工程结构，不含大体积图片；
                {isNativeAndroid() ? "支持应用内保留副本并唤起系统分享。" : "导入缺素材时明确列出缺失项。"}
              </p>
            </button>

            <button
              type="button"
              disabled={busy || invalidClips.length > 0}
              onClick={() => void handleExportZip()}
              className="p-4 rounded-lg bg-[#161d1a] border border-[#df9e42]/60 hover:border-[#df9e42] disabled:opacity-45 text-left space-y-1.5 transition-[border-color] duration-150 cursor-pointer"
            >
              <div className="flex items-center gap-2 text-[14px] font-semibold text-[#f1f4f2]">
                <FolderArchive className="w-4 h-4 text-[#df9e42]" />
                <span>保存完整工程包 (.deer.zip)</span>
              </div>
              <p className="text-[13px] text-[#98a8a0]">
                含分镜描述、剪辑裁点与本地素材原字节（SHA-256 校验），
                {isNativeAndroid() ? "自动保存应用内副本并唤起系统分享。" : "支持完全离线往返。"}
              </p>
            </button>
          </div>

          <div className="pt-3 border-t border-[#242f2a] space-y-2.5">
            <div className="text-[14px] font-semibold text-[#f1f4f2]">离线导入工程（默认作为新工程打开）</div>
            <p className="text-[13px] text-[#98a8a0]">
              导入时严格校验节点/连线/裁段引用、拦截 `..` 路径穿越并校验 SHA-256，所有素材写入本地素材库，绝不覆盖旧工程。
            </p>
            <input
              ref={fileRef}
              type="file"
              accept=".zip,.json,application/zip,application/x-zip-compressed,application/json,*/*"
              onChange={(e) => void handleFileChange(e)}
              className="hidden"
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => fileRef.current?.click()}
              className="flex items-center gap-2 px-4 py-2 rounded-md bg-[#19201d] border border-[#34433c] text-[14px] text-[#f1f4f2] hover:bg-[#212a26] cursor-pointer"
            >
              <Upload className="w-4 h-4 text-[#df9e42]" />
              <span>选择 .deer.json 或 .deer.zip 导入</span>
            </button>
            {statusMsg && (
              <div className="p-3 rounded-md bg-[#0e1210] border border-[#242f2a] text-[13px] text-[#c5d0ca] leading-relaxed">
                {statusMsg}
              </div>
            )}
          </div>

          {/* Native Android App-Private Saved Export Backups (Re-Share or Direct Re-Import!) */}
          {savedBackups.length > 0 && (
            <div className="pt-3 border-t border-[#242f2a] space-y-2">
              <div className="text-[13px] font-semibold text-[#f1f4f2]">
                应用内已保存的工程包副本（{savedBackups.length} 份 · 可随时再次分享或导入）
              </div>
              <div className="space-y-1.5">
                {savedBackups.map((item) => (
                  <div
                    key={item.filename}
                    className="p-2.5 rounded-md bg-[#0e1210] border border-[#242f2a] flex flex-wrap items-center justify-between gap-2 text-[12px]"
                  >
                    <span className="text-[#c5d0ca] truncate max-w-[230px]">{item.filename}</span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleReshareSavedBackup(item.filename)}
                        className="inline-flex items-center gap-1 text-[#df9e42] hover:underline cursor-pointer"
                      >
                        <Share2 className="w-3.5 h-3.5" />
                        <span>再次分享</span>
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleImportSavedBackup(item.filename)}
                        className="inline-flex items-center gap-1 text-[#7ee8ba] hover:underline cursor-pointer"
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                        <span>导入为新工程</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="px-5 py-3 border-t border-[#242f2a] flex justify-end bg-[#0e1210] shrink-0 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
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
