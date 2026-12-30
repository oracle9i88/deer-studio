import { App as CapApp } from "@capacitor/app";
import { Clipboard } from "@capacitor/clipboard";
import { Capacitor } from "@capacitor/core";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import { StatusBar, Style } from "@capacitor/status-bar";
import { getDefaultRuntimeAppInfo, type RuntimeAppInfo } from "./appMode";

let cachedRuntimeInfo: RuntimeAppInfo | null = null;

export function isNativeAndroid(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === "android";
}

export async function getVerifiedRuntimeAppInfo(): Promise<RuntimeAppInfo> {
  if (cachedRuntimeInfo) return cachedRuntimeInfo;
  const fallback = getDefaultRuntimeAppInfo();
  if (!Capacitor.isNativePlatform()) {
    cachedRuntimeInfo = fallback;
    return fallback;
  }
  try {
    const nativeInfo = await CapApp.getInfo();
    const parsedBuild = Number.parseInt(nativeInfo.build, 10);
    cachedRuntimeInfo = {
      ...fallback,
      appName: nativeInfo.name || fallback.appName,
      appId: nativeInfo.id || fallback.appId,
      versionName: nativeInfo.version || fallback.versionName,
      versionCode: Number.isFinite(parsedBuild) ? parsedBuild : fallback.versionCode,
    };
    return cachedRuntimeInfo;
  } catch {
    cachedRuntimeInfo = fallback;
    return fallback;
  }
}

export async function initNativeShell(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try {
    await StatusBar.setOverlaysWebView({ overlay: false });
    await StatusBar.setStyle({ style: Style.Dark });
    await StatusBar.setBackgroundColor({ color: "#101513" });
  } catch {
    // Non-fatal on devices that do not support status bar theming
  }
}

export function registerNativeLifecycleHandlers(params: {
  onBackButton: () => void;
  onAppStateChange?: (isActive: boolean) => void;
}): () => void {
  if (!Capacitor.isNativePlatform()) return () => {};
  const handles: Array<{ remove: () => Promise<void> }> = [];

  void CapApp.addListener("backButton", () => {
    params.onBackButton();
  }).then((h) => handles.push(h));

  if (params.onAppStateChange) {
    void CapApp.addListener("appStateChange", ({ isActive }) => {
      params.onAppStateChange?.(isActive);
    }).then((h) => handles.push(h));
  }

  return () => {
    for (const h of handles) {
      void h.remove();
    }
  };
}

export async function exitNativeApp(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try {
    await CapApp.exitApp();
  } catch {
    // ignore
  }
}

export async function copyTextReliable(
  text: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (Capacitor.isNativePlatform()) {
    try {
      await Clipboard.write({ string: text });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : "系统剪贴板写入失败" };
    }
  }

  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return { ok: true };
    }
  } catch {
    // Fall through to execCommand fallback
  }

  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "true");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    if (ok) return { ok: true };
    return { ok: false, error: "当前浏览器拒绝写入剪贴板，请手动全选上方预览文本复制。" };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "复制失败" };
  }
}

export type ShareOutcome =
  | { status: "shared"; activityType?: string }
  | { status: "cancelled"; message: string }
  | { status: "unavailable"; message: string };

function isCancellationError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err ?? "")).toLowerCase();
  return (
    msg.includes("cancel") ||
    msg.includes("abort") ||
    msg.includes("dismiss") ||
    msg.includes("user denied")
  );
}

export async function shareTextReliable(params: {
  title: string;
  text: string;
  dialogTitle?: string;
}): Promise<ShareOutcome> {
  if (Capacitor.isNativePlatform()) {
    try {
      const can = await Share.canShare();
      if (!can.value) {
        return {
          status: "unavailable",
          message: "当前系统暂不支持直接分享，草稿已保留，请改用「复制文本」。",
        };
      }
      const res = await Share.share({
        title: params.title,
        text: params.text,
        dialogTitle: params.dialogTitle ?? params.title,
      });
      return { status: "shared", activityType: res.activityType };
    } catch (e) {
      if (isCancellationError(e)) {
        return {
          status: "cancelled",
          message: "您已取消系统分享，草稿完整保留，可稍后重试或改用「复制文本」。",
        };
      }
      return {
        status: "unavailable",
        message: `未找到可用的分享目标应用或分享失败（${e instanceof Error ? e.message : "未知原因"}），草稿已保留。`,
      };
    }
  }

  if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
    try {
      await navigator.share({ title: params.title, text: params.text });
      return { status: "shared" };
    } catch (e) {
      if (isCancellationError(e)) {
        return {
          status: "cancelled",
          message: "您已取消分享，草稿完整保留，可稍后重试或改用「复制文本」。",
        };
      }
      return {
        status: "unavailable",
        message: "当前浏览器无法调用系统分享，草稿已保留，请改用「复制文本」。",
      };
    }
  }

  return {
    status: "unavailable",
    message: "当前桌面/浏览器环境不支持系统分享，草稿已保留，请点击「复制文本」发送给我们。",
  };
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export interface SavedLocalExportEntry {
  filename: string;
  sizeBytes?: number;
  mtime?: number;
}

export interface ExportFileResult {
  ok: boolean;
  method: "native-share-invoked" | "native-local-only" | "web-download";
  filename: string;
  cacheWritten: boolean;
  localBackupSaved: boolean;
  localBackupPath?: string;
  localBackupError?: string;
  shareInvoked: boolean;
  shareCancelled: boolean;
  shareError?: string;
  error?: string;
}

const EXPORT_SHARE_CACHE_DIR = "deer-exports";

/** Removes previous share copies from the cache; a missing directory is not an error. */
async function purgeExportShareCache(): Promise<void> {
  try {
    await Filesystem.rmdir({
      path: EXPORT_SHARE_CACHE_DIR,
      directory: Directory.Cache,
      recursive: true,
    });
  } catch {
    // Nothing cached yet, or the cache was already cleared by the system.
  }
}

export async function exportFileReliable(params: {
  filename: string;
  bytes: Uint8Array;
  mimeType: string;
  shareTitle: string;
  shareText: string;
}): Promise<ExportFileResult> {
  if (Capacitor.isNativePlatform()) {
    const safeName = params.filename.replace(/[^a-zA-Z0-9._-]/g, "_");
    const base64Data = uint8ArrayToBase64(params.bytes);
    const cacheRelPath = `${EXPORT_SHARE_CACHE_DIR}/${safeName}`;
    const dataRelPath = `DeerStudio/${safeName}`;

    let cacheWritten = false;
    let localBackupSaved = false;
    let localBackupError: string | undefined;

    // 1. Write durable app-private backup first and report its actual outcome honestly!
    try {
      await Filesystem.writeFile({
        path: dataRelPath,
        data: base64Data,
        directory: Directory.Data,
        recursive: true,
      });
      localBackupSaved = true;
    } catch (e) {
      localBackupError = e instanceof Error ? e.message : "应用内持久目录写入失败";
    }

    // 2. Write cache file for Android FileProvider share. Earlier share copies are only
    // needed while their share sheet is open, so drop them first instead of letting every
    // past export pile up in the cache (the durable copy lives in Directory.Data).
    await purgeExportShareCache();
    let shareUri: string | null = null;
    try {
      await Filesystem.writeFile({
        path: cacheRelPath,
        data: base64Data,
        directory: Directory.Cache,
        recursive: true,
      });
      cacheWritten = true;
      const res = await Filesystem.getUri({
        path: cacheRelPath,
        directory: Directory.Cache,
      });
      shareUri = res.uri;
    } catch (e) {
      if (!localBackupSaved) {
        return {
          ok: false,
          method: "native-local-only",
          filename: safeName,
          cacheWritten: false,
          localBackupSaved: false,
          localBackupError,
          shareInvoked: false,
          shareCancelled: false,
          error: e instanceof Error ? e.message : "写入本机导出缓存失败",
        };
      }
      // Fall back to sharing from Directory.Data directly (supported by file_paths.xml <files-path>)
      try {
        const res = await Filesystem.getUri({
          path: dataRelPath,
          directory: Directory.Data,
        });
        shareUri = res.uri;
      } catch {
        shareUri = null;
      }
    }

    if (!shareUri) {
      return {
        ok: localBackupSaved,
        method: "native-local-only",
        filename: safeName,
        cacheWritten,
        localBackupSaved,
        localBackupPath: localBackupSaved ? dataRelPath : undefined,
        localBackupError,
        shareInvoked: false,
        shareCancelled: false,
        shareError: "无法获取系统分享文件 URI",
      };
    }

    try {
      await Share.share({
        title: params.shareTitle,
        text: params.shareText,
        files: [shareUri],
        dialogTitle: params.shareTitle,
      });
      // Honest Android semantics: OS Share sheet returned; external app delivery cannot be proven by OS return value
      return {
        ok: true,
        method: "native-share-invoked",
        filename: safeName,
        cacheWritten,
        localBackupSaved,
        localBackupPath: localBackupSaved ? dataRelPath : undefined,
        localBackupError,
        shareInvoked: true,
        shareCancelled: false,
      };
    } catch (shareErr) {
      const cancelled = isCancellationError(shareErr);
      return {
        ok: localBackupSaved || cacheWritten,
        method: "native-local-only",
        filename: safeName,
        cacheWritten,
        localBackupSaved,
        localBackupPath: localBackupSaved ? dataRelPath : undefined,
        localBackupError,
        shareInvoked: true,
        shareCancelled: cancelled,
        shareError: cancelled
          ? undefined
          : shareErr instanceof Error
            ? shareErr.message
            : "未能完成系统分享调用",
      };
    }
  }

  // Standard Web download
  try {
    const copy = new Uint8Array(params.bytes.byteLength);
    copy.set(params.bytes);
    const blob = new Blob([copy], { type: params.mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = params.filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2500);
    return {
      ok: true,
      method: "web-download",
      filename: params.filename,
      cacheWritten: false,
      localBackupSaved: false,
      shareInvoked: false,
      shareCancelled: false,
    };
  } catch (e) {
    return {
      ok: false,
      method: "web-download",
      filename: params.filename,
      cacheWritten: false,
      localBackupSaved: false,
      shareInvoked: false,
      shareCancelled: false,
      error: e instanceof Error ? e.message : "文件导出失败",
    };
  }
}

export async function listSavedNativeExports(): Promise<SavedLocalExportEntry[]> {
  if (!Capacitor.isNativePlatform()) return [];
  try {
    const res = await Filesystem.readdir({
      path: "DeerStudio",
      directory: Directory.Data,
    });
    return res.files
      .filter((f) => f.name.endsWith(".deer.zip") || f.name.endsWith(".deer.json"))
      .map((f) => ({
        filename: f.name,
        sizeBytes: f.size,
        mtime: f.mtime,
      }))
      .sort((a, b) => (b.mtime ?? 0) - (a.mtime ?? 0))
      .slice(0, 10);
  } catch {
    return [];
  }
}

export async function shareSavedNativeExport(
  filename: string,
): Promise<{ ok: boolean; cancelled: boolean; error?: string }> {
  if (!Capacitor.isNativePlatform()) {
    return { ok: false, cancelled: false, error: "仅原生 Android 支持本地副本再次分享。" };
  }
  try {
    const { uri } = await Filesystem.getUri({
      path: `DeerStudio/${filename}`,
      directory: Directory.Data,
    });
    await Share.share({
      title: `Deer Studio 工程包 (${filename})`,
      text: "可离线导入续编的 Deer Studio 工程包文件（非成片视频）。",
      files: [uri],
      dialogTitle: "选择文件管理器或其他应用接收工程包",
    });
    return { ok: true, cancelled: false };
  } catch (e) {
    return {
      ok: false,
      cancelled: isCancellationError(e),
      error: e instanceof Error ? e.message : "分享面板返回或取消",
    };
  }
}

export async function readSavedNativeExportFile(filename: string): Promise<File | null> {
  if (!Capacitor.isNativePlatform()) return null;
  try {
    const res = await Filesystem.readFile({
      path: `DeerStudio/${filename}`,
      directory: Directory.Data,
    });
    if (typeof res.data !== "string") return null;
    const bytes = base64ToUint8Array(res.data);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const mime = filename.endsWith(".json") ? "application/json" : "application/zip";
    return new File([copy], filename, { type: mime });
  } catch {
    return null;
  }
}
