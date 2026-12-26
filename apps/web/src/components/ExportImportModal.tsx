import React, { useEffect, useRef, useState } from "react";
import { BRAND } from "@deer-studio/core";
import { FileJson, FolderArchive, Upload, X } from "lucide-react";
import { probeBrowserStorage } from "@/lib/db";
import { exportFileReliable, isNativeAndroid } from "@/lib/nativeBridge";
import { useStudioStore } from "@/store/useStudioStore";

export const ExportImportModal: React.FC = () => {
  const { openModal, setOpenModal, graph, exportManifest, exportBundleZip, importFromFile, pushToast } =
    useStudioStore();
  const [storageInfo, setStorageInfo] = useState<{ usageMiB: number; quotaMiB: number; persisted: boolean } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (openModal === "export") {
      setStatusMsg(null);
      void probeBrowserStorage().then(setStorageInfo);
    }
  }, [openModal]);

  if (openModal !== "export") return null;

  const handleExportManifest = async () => {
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
      if (!res.ok) {
        const msg = `导出结构清单失败：${res.error ?? "未知错误"}`;
        setStatusMsg(msg);
        pushToast("error", msg);
        return;
      }
      const msg =
        res.method === "native-share"
          ? `已生成工程清单（${filename}）并唤起系统分享，供同事继续编辑（非视频文件）。`
          : res.method === "native-saved"
            ? `已将工程清单（${filename}）保存在应用本地目录（未完成外部分享，可重试）。`
            : "已导出脱敏结构清单（剔除了密钥、审批凭据与临时签名链接，非视频文件）。";
      setStatusMsg(msg);
      pushToast(res.cancelled ? "warning" : "success", msg);
    } finally {
      setBusy(false);
    }
  };

  const handleExportZip = async () => {
    setBusy(true);
    try {
      const { bytes, missingRefs } = await exportBundleZip();
      const filename = `${graph.projectId}${BRAND.bundleExt}`;
      const res = await exportFileReliable({
        filename,
        bytes,
        mimeType: "application/zip",
        shareTitle: `Deer Studio 工程包 (${graph.title})`,
        shareText: "这是一份可离线导入续编的 Deer Studio 工程包（.deer.zip），包含分镜、剪辑裁点与样图，并非成片视频。",
      });
      if (!res.ok) {
        const msg = `打包导出失败：${res.error ?? "未知错误"}`;
        setStatusMsg(msg);
        pushToast("error", msg);
        return;
      }
      if (missingRefs.length > 0) {
        const msg = `已导出工程包（${filename}），但有 ${missingRefs.length} 份引用素材在本地缺失（${missingRefs.join(", ")}），此包非完整包。`;
        setStatusMsg(msg);
        pushToast("warning", msg);
      } else if (res.method === "native-share") {
        const msg = `已生成工程包（${filename}，含 SHA-256 校验）并打开系统分享。注：此为可续编工程包，不是导出成片视频。`;
        setStatusMsg(msg);
        pushToast("success", msg);
      } else if (res.method === "native-saved") {
        const msg = `工程包（${filename}）已保存在本机应用目录；系统分享未完成，可随时重新点击分享发给同事。`;
        setStatusMsg(msg);
        pushToast("warning", msg);
      } else {
        const msg = "已导出可离线续编的工程包（.deer.zip，含全部素材与 SHA-256 校验；非导出成片视频）。";
        setStatusMsg(msg);
        pushToast("success", msg);
      }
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

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="工程导出与离线导入"
    >
      <div className="w-full max-w-[560px] rounded-xl bg-[#121715] border border-[#2c3933] shadow-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#242f2a] flex items-center justify-between gap-3">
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

        <div className="p-5 space-y-4">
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
                本机存储：已用 {storageInfo.usageMiB} MiB / 估算配额 {storageInfo.quotaMiB} MiB
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleExportManifest()}
              className="p-4 rounded-lg bg-[#161d1a] border border-[#242f2a] hover:border-[#34433c] text-left space-y-1.5 transition-[border-color] duration-150 cursor-pointer"
            >
              <div className="flex items-center gap-2 text-[14px] font-semibold text-[#f1f4f2]">
                <FileJson className="w-4 h-4 text-[#df9e42]" />
                <span>保存结构清单 (.deer.json)</span>
              </div>
              <p className="text-[13px] text-[#98a8a0]">
                轻量文本工程结构，不含大体积图片；{isNativeAndroid() ? "支持系统分享给同事。" : "导入缺素材时明确列出缺失项。"}
              </p>
            </button>

            <button
              type="button"
              disabled={busy}
              onClick={() => void handleExportZip()}
              className="p-4 rounded-lg bg-[#161d1a] border border-[#df9e42]/60 hover:border-[#df9e42] text-left space-y-1.5 transition-[border-color] duration-150 cursor-pointer"
            >
              <div className="flex items-center gap-2 text-[14px] font-semibold text-[#f1f4f2]">
                <FolderArchive className="w-4 h-4 text-[#df9e42]" />
                <span>保存完整工程包 (.deer.zip)</span>
              </div>
              <p className="text-[13px] text-[#98a8a0]">
                含分镜描述、剪辑裁点与本地素材原字节（SHA-256 校验），{isNativeAndroid() ? "可经系统分享保存或发给同事续编。" : "支持完全离线往返。"}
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
              <div className="p-3 rounded-md bg-[#0e1210] border border-[#242f2a] text-[13px] text-[#c5d0ca]">
                {statusMsg}
              </div>
            )}
          </div>
        </div>

        <div className="px-5 py-3 border-t border-[#242f2a] flex justify-end bg-[#0e1210]">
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
