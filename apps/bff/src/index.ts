import { LOCAL_DEV_ACCESS_TOKEN, MIN_ACCESS_TOKEN_LENGTH, UNSYNCED_CAPABILITIES } from "@deer-studio/core";
import { H3UpstreamClient } from "./h3UpstreamClient";
import { createBffApp } from "./server";
import { SqliteStudioStore } from "./store";

function fail(message: string): never {
  console.error(`[deer-studio-bff] ${message}`);
  process.exit(1);
}

const port = Number(process.env.PORT ?? "8787");
const host = process.env.HOST ?? "127.0.0.1";
const dbPath = process.env.DEER_BFF_DB_PATH ?? "./data/deer-studio-bff.sqlite";
const artifactRootDir = process.env.DEER_ARTIFACT_DIR ?? "./data/artifacts";
const h3GatewayUrl = process.env.DEER_H3_GATEWAY_URL?.trim();
const accessToken = process.env.DEER_BFF_ACCESS_TOKEN?.trim() || undefined;
const allowedOrigins = process.env.DEER_BFF_ALLOWED_ORIGINS?.split(",")
  .map((o) => o.trim())
  .filter(Boolean);

// A real gateway always runs under production rules: no dev token, no test helpers, no chaos drills.
const mode = h3GatewayUrl || process.env.DEER_BFF_MODE === "production" ? "production" : "offline-mock";
if (mode === "production") {
  if (!accessToken || accessToken.length < MIN_ACCESS_TOKEN_LENGTH || accessToken === LOCAL_DEV_ACCESS_TOKEN) {
    fail(
      `DEER_BFF_ACCESS_TOKEN must be set to a private token of at least ${MIN_ACCESS_TOKEN_LENGTH} characters ` +
        "when DEER_H3_GATEWAY_URL is set or DEER_BFF_MODE=production.",
    );
  }
}
const autoCompleteMs = mode === "production" ? 0 : Number(process.env.DEER_BFF_AUTOCOMPLETE_MS ?? "850");

const store = new SqliteStudioStore(dbPath, { autoCompleteMs });

let h3Client: H3UpstreamClient | undefined;
let capabilitiesSynced = false;
if (h3GatewayUrl) {
  h3Client = new H3UpstreamClient({ baseUrl: h3GatewayUrl, apiKey: process.env.DEER_H3_GATEWAY_KEY });
  // Fail closed: no route is offered until the gateway's real capabilities have been read.
  store.setCapabilities(UNSYNCED_CAPABILITIES);
  const client = h3Client;
  const sync = async (attempt: number): Promise<void> => {
    try {
      const caps = await client.fetchCapabilities();
      store.setCapabilities(caps);
      capabilitiesSynced = true;
      console.log(`[deer-studio-bff] synced live H3 capabilities: version=${caps.version}, routes=${JSON.stringify(caps.routes)}`);
    } catch (err) {
      const delay = Math.min(60_000, 2_000 * 2 ** Math.min(attempt, 5));
      console.warn(
        `[deer-studio-bff] H3 capability sync failed (${err instanceof Error ? err.message : String(err)}); retrying in ${delay / 1000}s`,
      );
      setTimeout(() => void sync(attempt + 1), delay);
    }
  };
  void sync(0);
}

const app = createBffApp(store, {
  mode,
  accessToken,
  allowedOrigins: allowedOrigins && allowedOrigins.length > 0 ? allowedOrigins : undefined,
  allowOfflineTestHelpers: mode !== "production",
  h3Client,
  capabilitiesReady: () => capabilitiesSynced,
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
