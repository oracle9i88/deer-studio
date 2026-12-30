import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { resolve } from "node:path";

const bffTarget = process.env.DEER_BFF_ORIGIN ?? "http://127.0.0.1:8787";

/**
 * Content-Security-Policy for built bundles (web preview + Android WebView).
 * It limits where images, media and fetches may load from, so an imported project can never
 * make the app contact a remote host. script-src is left alone on purpose: Capacitor's
 * Android bridge may be injected inline, and the dev server needs inline HMR scripts.
 */
const BUILD_CSP = [
  "img-src 'self' blob: data:",
  "media-src 'self' blob: data:",
  "connect-src 'self'",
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
