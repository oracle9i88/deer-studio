import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { resolve } from "node:path";

const bffTarget = process.env.DEER_BFF_ORIGIN ?? "http://127.0.0.1:8787";

const customerBetaBuild = process.env.VITE_DEER_APP_FLAVOR === "customer-beta";

/**
 * Content-Security-Policy for built bundles (web preview + Android WebView).
 * Images and media may only load from the app itself, so an imported project can never make
 * the app display or fetch remote media. Fetches are limited to the app's own BFF, except in
 * the developer build, where the user may connect their own model provider: any https address,
 * or a model server on this machine. The customer-beta build has no such setting and stays on
 * 'self'. script-src is left alone on purpose: Capacitor's Android bridge may be injected
 * inline, and the dev server needs inline HMR scripts.
 */
const BUILD_CSP = [
  "img-src 'self' blob: data:",
  "media-src 'self' blob: data:",
  customerBetaBuild ? "connect-src 'self' https:" : "connect-src 'self' https: http://localhost:* http://127.0.0.1:*",
  "object-src 'none'",
  "base-uri 'self'",
].join("; ");

function buildCspPlugin(): Plugin {
  return {
    name: "deer-build-csp",
    apply: "build",
    transformIndexHtml() {
      return [
        {
          tag: "meta",
          attrs: { "http-equiv": "Content-Security-Policy", content: BUILD_CSP },
          injectTo: "head-prepend",
        },
      ];
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), buildCspPlugin()],
  resolve: {
    alias: {
      "@": resolve(import.meta.dirname, "src"),
    },
  },
  server: {
    host: "127.0.0.1",
    port: 5178,
    proxy: {
      "/api": {
        target: bffTarget,
        changeOrigin: false,
      },
    },
  },
  preview: {
    host: "127.0.0.1",
    port: 4178,
    proxy: {
      "/api": {
        target: bffTarget,
        changeOrigin: false,
      },
    },
  },
  build: {
    target: "es2022",
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("@xyflow/react")) return "flow-canvas";
          if (id.includes("jszip") || id.includes("dexie")) return "archive-utils";
          if (id.includes("node_modules/react") || id.includes("node_modules/react-dom")) return "react-vendor";
          return undefined;
        },
      },
    },
  },
});
