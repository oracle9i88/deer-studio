import { BRAND } from "@deer-studio/core";
import { Capacitor } from "@capacitor/core";

export type AppFlavor = "customer-beta" | "dev-offline";

export interface RuntimeAppInfo {
  appName: string;
  versionName: string;
  versionCode: number;
  appId: string;
  platform: "android" | "ios" | "web";
  isNative: boolean;
  flavor: AppFlavor;
}

/**
 * Resolves whether the app runs in Customer Trial Beta mode (hides dev/QA controls,
 * virtual balances, tenant switcher, API key inputs, fault injection, and 127.0.0.1 BFF probes)
 * vs Dev/QA offline integration mode.
 */
export function resolveAppFlavor(options?: {
  envFlavor?: string;
  search?: string;
  isNative?: boolean;
}): AppFlavor {
  const envFlavor =
    options?.envFlavor ??
    (typeof import.meta !== "undefined"
      ? (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_DEER_APP_FLAVOR
      : undefined);

  if (envFlavor === "customer-beta") return "customer-beta";
  if (envFlavor === "dev-offline") return "dev-offline";

  const search =
    options?.search ?? (typeof window !== "undefined" ? window.location.search : "");
  if (search) {
    try {
      const q = new URLSearchParams(search).get("flavor");
      if (q === "customer-beta") return "customer-beta";
      if (q === "dev-offline") return "dev-offline";
    } catch {
      // ignore invalid query string
    }
  }

  const native =
    options?.isNative ??
    (typeof Capacitor !== "undefined" && typeof Capacitor.isNativePlatform === "function"
      ? Capacitor.isNativePlatform()
      : false);
  if (native) return "customer-beta";

  return "dev-offline";
}

export function isCustomerBetaMode(): boolean {
  return resolveAppFlavor() === "customer-beta";
}

export function getDefaultRuntimeAppInfo(): RuntimeAppInfo {
  const isNative =
    typeof Capacitor !== "undefined" && typeof Capacitor.isNativePlatform === "function"
      ? Capacitor.isNativePlatform()
      : false;
  const rawPlatform =
    typeof Capacitor !== "undefined" && typeof Capacitor.getPlatform === "function"
      ? Capacitor.getPlatform()
      : "web";
  const platform: RuntimeAppInfo["platform"] =
    rawPlatform === "android" || rawPlatform === "ios" ? rawPlatform : "web";

  const flavor = resolveAppFlavor({ isNative });
  return {
    appName: BRAND.displayName,
    versionName: BRAND.appVersion,
    versionCode: BRAND.androidVersionCode,
    appId: flavor === "customer-beta" ? BRAND.androidBetaAppId : BRAND.provisionalBundleId,
    platform,
    isNative,
    flavor,
  };
}
