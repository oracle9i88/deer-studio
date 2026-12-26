import { createBffApp } from "./server";
import { SqliteBffStore } from "./sqliteLedger";

const port = Number(process.env.PORT ?? "8787");
const host = process.env.HOST ?? "127.0.0.1";
const dbPath = process.env.DEER_BFF_DB_PATH ?? "./data/deer-studio-bff.sqlite";

const store = new SqliteBffStore(dbPath);
const app = createBffApp(store, { allowOfflineTestHelpers: true });

const server = Bun.serve({
  hostname: host,
  port,
  fetch: app.fetch,
});

console.log(
  `[deer-studio-bff] listening on http://${server.hostname}:${server.port} (mode=offline-mock, db=${dbPath})`,
);
