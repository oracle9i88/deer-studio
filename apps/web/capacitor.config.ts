import type { CapacitorConfig } from "@capacitor/cli";

/**
 * Fixed internal beta Android package configuration.
 * IMPORTANT: NEVER change `appId`, `server.androidScheme`, or `server.hostname` across
 * beta releases — keeping them permanently fixed guarantees IndexedDB and local app-private
 * storage survive cover-install upgrades without losing customer projects or feedback drafts.
 */
const config: CapacitorConfig = {
  appId: "studio.deer.app.beta",
  appName: "Deer Studio",
  webDir: "dist",
  server: {
    androidScheme: "https",
    hostname: "localhost",
  },
  android: {
    backgroundColor: "#0b0e0d",
    allowMixedContent: false,
    captureInput: true,
    webContentsDebuggingEnabled: false,
  },
  plugins: {
    StatusBar: {
      overlaysWebView: false,
      style: "DARK",
      backgroundColor: "#101513",
    },
  },
};

export default config;
