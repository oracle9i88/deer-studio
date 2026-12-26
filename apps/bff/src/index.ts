import { createBffApp } from "./server";
import { SqliteBffStore } from "./sqliteLedger";

const port = Number(process.env.PORT ?? "8787");
const host = process.env.HOST ?? "127.0.0.1";
const dbPath = process.env.DEER_BFF_DB_PATH ?? "./data/deer-studio-bff.sqlite";
const mode = process.env.DEER_BFF_MODE === "production" ? "production" : "offline-mock";
const autoCompleteMs =
  mode === "production" ? 0 : Number(process.env.DEER_BFF_AUTOCOMPLETE_MS ?? "850");

const store = new SqliteBffStore(dbPath, { autoCompleteMs });
const app = createBffApp(store, {
  mode,
  allowOfflineTestHelpers: mode !== "production",
});

const server = Bun.serve({
  hostname: host,
  port,
  fetch: app.fetch,
});

console.log(
  `[deer-studio-bff] listening on http://${server.hostname}:${server.port} (mode=${mode}, autoCompleteMs=${autoCompleteMs}, db=${dbPath})`,
);
