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
  androidBetaAppId: "studio.deer.app.beta",
  manifestExt: ".deer.json",
  bundleExt: ".deer.zip",
  agentExt: ".deer-agent.json",
  appVersion: "0.2.0-beta.4",
  androidVersionCode: 20005,
} as const;
