/**
 * Brand configuration is intentionally decoupled from technical package/bundle identifiers
 * so formal store/trademark naming can be finalized without touching graph schemas.
 */
export const BRAND = {
  displayName: "Deer Studio",
  subtitle: "从分镜到成片",
  cnFallbackName: "镜次",
  workspaceId: "deer-studio",
  provisionalBundleId: "studio.deer.app.dev",
  manifestExt: ".deer.json",
  bundleExt: ".deer.zip",
  appVersion: "0.1.0-m1a",
} as const;
