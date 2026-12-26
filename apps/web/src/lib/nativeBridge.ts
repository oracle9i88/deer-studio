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

export async function exportFileReliable(params: {
  filename: string;
  bytes: Uint8Array;
  mimeType: string;
  shareTitle: string;
  shareText: string;
}): Promise<{
  ok: boolean;
  method: "native-share" | "native-saved" | "web-download";
  cancelled?: boolean;
  savedPath?: string;
  error?: string;
}> {
  if (Capacitor.isNativePlatform()) {
    const safeName = params.filename.replace(/[^a-zA-Z0-9._-]/g, "_");
    const base64Data = uint8ArrayToBase64(params.bytes);
    const cacheRelPath = `deer-exports/${safeName}`;

    try {
      await Filesystem.writeFile({
        path: cacheRelPath,
        data: base64Data,
        directory: Directory.Cache,
        recursive: true,
      });

      // Also keep a persistent copy inside app-private Documents/DeerStudio so user never loses exports
      try {
        await Filesystem.writeFile({
          path: `DeerStudio/${safeName}`,
          data: base64Data,
          directory: Directory.Data,
          recursive: true,
        });
      } catch {
        // non-fatal
      }

      const { uri } = await Filesystem.getUri({
        path: cacheRelPath,
        directory: Directory.Cache,
      });

      try {
        await Share.share({
          title: params.shareTitle,
          text: params.shareText,
          files: [uri],
          dialogTitle: params.shareTitle,
        });
        return { ok: true, method: "native-share", savedPath: safeName };
      } catch (shareErr) {
        if (isCancellationError(shareErr)) {
          return {
            ok: true,
            method: "native-saved",
            cancelled: true,
            savedPath: safeName,
          };
        }
        return {
          ok: true,
          method: "native-saved",
          savedPath: safeName,
          error: shareErr instanceof Error ? shareErr.message : "系统分享未完成",
        };
      }
    } catch (fsErr) {
      return {
        ok: false,
        method: "native-saved",
        error: fsErr instanceof Error ? fsErr.message : "写入本机缓存目录失败",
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
    return { ok: true, method: "web-download", savedPath: params.filename };
  } catch (e) {
    return {
      ok: false,
      method: "web-download",
      error: e instanceof Error ? e.message : "文件导出失败",
    };
  }
}
