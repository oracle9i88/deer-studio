import { H3UpstreamClient } from "./h3UpstreamClient";
import { createBffApp } from "./server";
import { SqliteBffStore } from "./sqliteLedger";

const port = Number(process.env.PORT ?? "8787");
const host = process.env.HOST ?? "127.0.0.1";
const dbPath = process.env.DEER_BFF_DB_PATH ?? "./data/deer-studio-bff.sqlite";
const artifactRootDir = process.env.DEER_ARTIFACT_DIR ?? "./data/artifacts";
const mode = process.env.DEER_BFF_MODE === "production" ? "production" : "offline-mock";
const h3GatewayUrl = process.env.DEER_H3_GATEWAY_URL?.trim();
const autoCompleteMs =
  mode === "production" || h3GatewayUrl ? 0 : Number(process.env.DEER_BFF_AUTOCOMPLETE_MS ?? "850");

let h3Client: H3UpstreamClient | undefined;
if (h3GatewayUrl) {
  let tenantApiKeys: Record<string, string> | undefined;
  if (process.env.DEER_H3_TENANT_KEYS_JSON) {
    tenantApiKeys = JSON.parse(process.env.DEER_H3_TENANT_KEYS_JSON) as Record<string, string>;
  }
  h3Client = new H3UpstreamClient({
    baseUrl: h3GatewayUrl,
    defaultApiKey: process.env.DEER_H3_GATEWAY_KEY,
    tenantApiKeys,
  });
}

const store = new SqliteBffStore(dbPath, { autoCompleteMs });
if (h3Client) {
  h3Client
    .fetchCapabilities()
    .then((caps) => {
      store.setCapabilities(caps);
      console.log(
        `[deer-studio-bff] synced live H3 capabilities: version=${caps.version}, routes=${JSON.stringify(caps.routes)}`,
      );
    })
    .catch((err) => {
      console.warn(`[deer-studio-bff] failed to sync live H3 capabilities: ${err instanceof Error ? err.message : String(err)}`);
    });
}

const app = createBffApp(store, {
  mode,
  allowOfflineTestHelpers: mode !== "production" && !h3Client,
  h3Client,
  artifactRootDir,
});

const server = Bun.serve({
  hostname: host,
  port,
  fetch: app.fetch,
});

console.log(
  `[deer-studio-bff] listening on http://${server.hostname}:${server.port} (mode=${mode}, liveH3=${Boolean(h3Client)}, autoCompleteMs=${autoCompleteMs}, db=${dbPath})`,
);
