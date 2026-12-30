import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDemoClayStoryboard, type AcceptedBatch } from "@deer-studio/core";
import { createBffApp, MAX_BFF_BODY_BYTES } from "../src/server";
import { SqliteStudioStore } from "../src/store";
import { moneyKeys } from "./moneyKeys";

const AUTH = { Authorization: "Bearer deer-local-dev", "Content-Type": "application/json" };

type App = ReturnType<typeof createBffApp>;

async function call<T = any>(app: App, path: string, init: RequestInit = {}): Promise<{ status: number; body: T }> {
  const res = await app.request(path, init);
  return { status: res.status, body: (await res.json()) as T };
}

function submit(app: App, body: Record<string, unknown>) {
  return call<{ ok: boolean; batch: AcceptedBatch; replayed: boolean; error?: any }>(app, "/api/batches", {
    method: "POST",
    headers: AUTH,
    body: JSON.stringify(body),
  });
}

describe("Deer Studio BFF (offline, single user, free)", () => {
  test("only whitelisted routes exist: no quote, usage, ledger or tenant endpoints", async () => {
    const app = createBffApp(new SqliteStudioStore(":memory:"));
    for (const path of ["/api/quote", "/api/approvals", "/api/usage", "/api/ledger", "/api/tenants", "/api/proxy?url=https://evil.test"]) {
      for (const method of ["GET", "POST"]) {
        const res = await call(app, path, { method, headers: AUTH, body: method === "POST" ? "{}" : undefined });
        expect(res.status).toBe(404);
        expect(res.body.code).toBe("ROUTE_NOT_WHITELISTED");
      }
    }

    const health = await call(app, "/api/health");
    expect(health.status).toBe(200);
    expect(health.body.mode).toBe("offline-mock");
    expect(health.body.instanceId).toMatch(/^bff_/);
    expect(health.body.liveGateway).toBe(false);
    expect(moneyKeys(health.body)).toEqual([]);

    const caps = await call(app, "/api/capabilities");
    expect(caps.status).toBe(200);
    expect(moneyKeys(caps.body)).toEqual([]);
  });

  test("CORS allows only listed origins and every task route needs the access token", async () => {
    const app = createBffApp(new SqliteStudioStore(":memory:"), { allowedOrigins: ["http://localhost:4178"] });
    const blocked = await call(app, "/api/health", { headers: { Origin: "https://evil.example" } });
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe("CORS_ORIGIN_FORBIDDEN");

    const preflight = await app.request("/api/batches", { method: "OPTIONS", headers: { Origin: "http://localhost:4178" } });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe("http://localhost:4178");
    expect(preflight.headers.get("Access-Control-Allow-Origin")).not.toBe("*");

    for (const [path, method] of [
      ["/api/batches", "POST"],
      ["/api/batches/batch_x", "GET"],
      ["/api/jobs/resolve", "POST"],
      ["/api/merge/jobs", "GET"],
      ["/api/merge/jobs", "POST"],
    ] as const) {
      for (const auth of [undefined, "Bearer wrong-token", "Bearer ", "Basic deer-local-dev"]) {
        const res = await call(app, path, {
          method,
          headers: auth ? { Authorization: auth, "Content-Type": "application/json" } : { "Content-Type": "application/json" },
          body: method === "POST" ? "{}" : undefined,
        });
        expect(res.status).toBe(401);
        expect(res.body.code).toBe("UNAUTHORIZED");
      }
    }
  });

  test("one click submits directly; the same key replays, a changed input is refused, a double click is refused", async () => {
    const app = createBffApp(new SqliteStudioStore(":memory:"));
    const graph = createDemoClayStoryboard(10_000);

    const first = await submit(app, { graph, nodeIds: ["n_vid1", "n_vid3"], idempotencyKey: "idem_click_1" });
    expect(first.status).toBe(201);
    expect(first.body.replayed).toBe(false);
    expect(first.body.batch.jobs.map((j) => j.nodeId)).toEqual(["n_vid1", "n_vid3"]);
    expect(moneyKeys(first.body)).toEqual([]);

    const replay = await submit(app, { graph, nodeIds: ["n_vid3", "n_vid1"], idempotencyKey: "idem_click_1" });
    expect(replay.status).toBe(200);
    expect(replay.body.replayed).toBe(true);
    expect(replay.body.batch.batchId).toBe(first.body.batch.batchId);

    const changed = { ...graph, nodes: graph.nodes.map((n) => (n.id === "n_vid1" ? { ...n, config: { ...n.config, seconds: 8 } } : n)) };
    const conflict = await submit(app, { graph: changed, nodeIds: ["n_vid1", "n_vid3"], idempotencyKey: "idem_click_1" });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe("IDEMPOTENCY_CONFLICT");

    const doubleClick = await submit(app, { graph, nodeIds: ["n_vid1"], idempotencyKey: "idem_click_2" });
    expect(doubleClick.status).toBe(409);
    expect(doubleClick.body.error.code).toBe("OVERLAPPING_INFLIGHT_JOB");
    expect(doubleClick.body.error.existingBatchId).toBe(first.body.batch.batchId);

    // Two tabs sharing one execution intent end up on one batch.
    const tabA = await submit(app, { graph, nodeIds: ["n_vid2"], idempotencyKey: "idem_tab_a", executionIntentId: "intent_tabs" });
    const tabB = await submit(app, { graph, nodeIds: ["n_vid2"], idempotencyKey: "idem_tab_b", executionIntentId: "intent_tabs" });
    expect(tabA.status).toBe(201);
    expect(tabB.status).toBe(200);
    expect(tabB.body.batch.batchId).toBe(tabA.body.batch.batchId);

    // Once finished, the shot can be regenerated.
    await call(app, `/api/batches/${first.body.batch.batchId}/advance`, { method: "POST", headers: AUTH, body: "{}" });
    const regen = await submit(app, { graph, nodeIds: ["n_vid1"], idempotencyKey: "idem_click_3" });
    expect(regen.status).toBe(201);
  });

  test("a receipt lost after acceptance is recovered by key, also after the database is closed and reopened", async () => {
    const dir = mkdtempSync(join(tmpdir(), "deer-bff-recover-"));
    const dbPath = join(dir, "bff.sqlite");
    try {
      const store1 = new SqliteStudioStore(dbPath);
      const app1 = createBffApp(store1);
      const graph = createDemoClayStoryboard(10_000);
      const dropped = await submit(app1, {
        graph,
        nodeIds: ["n_vid1"],
        idempotencyKey: "idem_lost_receipt",
        chaosMode: "drop_receipt_after_accept",
      });
      expect(dropped.status).toBe(503);
      expect(dropped.body.error.code).toBe("RECEIPT_DROPPED_SIMULATED");
      const instanceId = store1.getInstanceId();
      store1.close();

      const store2 = new SqliteStudioStore(dbPath);
      const app2 = createBffApp(store2);
      expect(store2.getInstanceId()).toBe(instanceId);
      const resolved = await call(app2, "/api/jobs/resolve", {
        method: "POST",
        headers: AUTH,
        body: JSON.stringify({ op: "batch", idempotencyKey: "idem_lost_receipt" }),
      });
      expect(resolved.status).toBe(200);
      expect(resolved.body.found).toBe(true);
      expect(resolved.body.batch.batchId).toBe(dropped.body.error.existingBatchId);

      const missing = await call(app2, "/api/jobs/resolve", {
        method: "POST",
        headers: AUTH,
        body: JSON.stringify({ op: "batch", idempotencyKey: "idem_never_sent" }),
      });
      expect(missing.body.found).toBe(false);
      store2.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("partial failures keep the good shots and a failed enhancement keeps the original", async () => {
    const app = createBffApp(new SqliteStudioStore(":memory:"));
    const graph = createDemoClayStoryboard(10_000);
    const res = await submit(app, { graph, nodeIds: ["n_vid1", "n_vid3"], idempotencyKey: "idem_partial" });
    const partial = await call(app, `/api/batches/${res.body.batch.batchId}/advance`, {
      method: "POST",
      headers: AUTH,
      body: JSON.stringify({ chaosModeOverride: "partial_batch_fail" }),
    });
    const [ok, failed] = partial.body.batch.jobs;
    expect(ok.status).toBe("succeeded");
    expect(ok.artifactIds.orig).toBeTruthy();
    expect(failed.status).toBe("failed");

    const enh = await submit(app, { graph, nodeIds: ["n_vid2"], idempotencyKey: "idem_enh" });
    const kept = await call(app, `/api/batches/${enh.body.batch.batchId}/advance`, {
      method: "POST",
      headers: AUTH,
      body: JSON.stringify({ chaosModeOverride: "enhance_fail_keep_orig" }),
    });
    const job = kept.body.batch.jobs[0];
    expect(job.status).toBe("succeeded");
    expect(job.artifactIds.orig).toBeTruthy();
    expect(job.artifactIds.enhanced).toBeUndefined();
    expect(job.error).toContain("精修");
  });

  test("standalone enhance needs an artifact this BFF made and never regenerates the original", async () => {
    const app = createBffApp(new SqliteStudioStore(":memory:"));
    const graph = createDemoClayStoryboard(10_000);
    const unknown = await submit(app, {
      graph,
      nodeIds: ["n_vid1"],
      idempotencyKey: "idem_enh_unknown",
      enhanceSpecs: { n_vid1: { sourceArtifactId: "art_from_elsewhere", enhanceMode: "4k" } },
    });
    expect(unknown.status).toBeGreaterThanOrEqual(400);
    expect(["SOURCE_ARTIFACT_UNAVAILABLE", "MISSING_SOURCE_METADATA"]).toContain(unknown.body.error.code);

    const gen = await submit(app, { graph, nodeIds: ["n_vid1"], idempotencyKey: "idem_gen" });
    const done = await call(app, `/api/batches/${gen.body.batch.batchId}/advance`, { method: "POST", headers: AUTH, body: "{}" });
    const origId = done.body.batch.jobs[0].artifactIds.orig;

    const enh = await submit(app, {
      graph,
      nodeIds: ["n_vid1"],
      idempotencyKey: "idem_enh_ok",
      enhanceSpecs: { n_vid1: { sourceArtifactId: origId, enhanceMode: "4k" } },
    });
    expect(enh.status).toBe(201);
    expect(enh.body.batch.jobs[0]!.op).toBe("enhance");
    const enhDone = await call(app, `/api/batches/${enh.body.batch.batchId}/advance`, { method: "POST", headers: AUTH, body: "{}" });
    expect(enhDone.body.batch.jobs[0].artifactIds.orig).toBe(origId);
    expect(enhDone.body.batch.jobs[0].artifactIds.enhanced).toBeTruthy();
  });

  test("merge jobs are idempotent and only accept artifacts this BFF knows", async () => {
    const app = createBffApp(new SqliteStudioStore(":memory:"));
    const graph = createDemoClayStoryboard(10_000);
    const gen = await submit(app, { graph, nodeIds: ["n_vid1", "n_vid3"], idempotencyKey: "idem_for_merge" });
    const done = await call(app, `/api/batches/${gen.body.batch.batchId}/advance`, { method: "POST", headers: AUTH, body: "{}" });
    const clips = done.body.batch.jobs.map((j: any, i: number) => ({
      clipId: `clip_${i}`,
      artifactId: j.artifactIds.orig,
      artifactVariant: "orig",
      trimStartSec: 0,
      trimEndSec: 4,
    }));
    const body = { projectId: graph.projectId, idempotencyKey: "idem_merge_1", executionIntentId: "intent_merge_1", clips };

    const first = await call(app, "/api/merge/jobs", { method: "POST", headers: AUTH, body: JSON.stringify(body) });
    expect(first.status).toBe(201);
    const again = await call(app, "/api/merge/jobs", { method: "POST", headers: AUTH, body: JSON.stringify(body) });
    expect(again.status).toBe(200);
    expect(again.body.job.mergeJobId).toBe(first.body.job.mergeJobId);
    expect(moneyKeys(first.body)).toEqual([]);

    const foreign = await call(app, "/api/merge/jobs", {
      method: "POST",
      headers: AUTH,
      body: JSON.stringify({
        ...body,
        idempotencyKey: "idem_merge_2",
        executionIntentId: "intent_merge_2",
        clips: [{ ...clips[0], artifactId: "art_not_ours" }],
      }),
    });
    expect(foreign.status).toBe(404);

    const list = await call(app, "/api/merge/jobs", { headers: AUTH });
    expect(list.body.jobs).toHaveLength(1);
  });

  test("production mode refuses the dev token, disables test helpers and ignores chaos modes", async () => {
    expect(() => createBffApp(new SqliteStudioStore(":memory:"), { mode: "production" })).toThrow(/access token/);
    expect(() =>
      createBffApp(new SqliteStudioStore(":memory:"), { mode: "production", accessToken: "deer-local-dev" }),
    ).toThrow(/access token/);
    expect(() =>
      createBffApp(new SqliteStudioStore(":memory:"), { mode: "production", accessToken: "short" }),
    ).toThrow(/access token/);

    const token = "prod-token-0123456789abcdef";
    const app = createBffApp(new SqliteStudioStore(":memory:"), { mode: "production", accessToken: token });
    const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
    const dev = await call(app, "/api/merge/jobs", { headers: AUTH });
    expect(dev.status).toBe(401);

    const graph = createDemoClayStoryboard(10_000);
    const res = await call(app, "/api/batches", {
      method: "POST",
      headers,
      body: JSON.stringify({ graph, nodeIds: ["n_vid1"], idempotencyKey: "idem_prod", chaosMode: "drop_receipt_after_accept" }),
    });
    expect(res.status).toBe(201);
    const advance = await call(app, `/api/batches/${res.body.batch.batchId}/advance`, { method: "POST", headers, body: "{}" });
    expect(advance.status).toBe(404);
  });

  test("malformed graphs get a 400 and oversized bodies a 413", async () => {
    const app = createBffApp(new SqliteStudioStore(":memory:"));
    const demo = createDemoClayStoryboard(1000);
    for (const graph of [{}, { ...demo, nodes: "x" }, { ...demo, timeline: null }, { ...demo, nodes: [{ id: "n1", kind: "video" }] }]) {
      const res = await submit(app, { graph, nodeIds: ["n1"], idempotencyKey: "idem_bad_graph" });
      expect(res.status).toBe(400);
    }
    const missingKey = await submit(app, { graph: demo, nodeIds: ["n_vid1"] });
    expect(missingKey.status).toBe(400);

    const big = await call(app, "/api/batches", {
      method: "POST",
      headers: AUTH,
      body: JSON.stringify({ graph: {}, nodeIds: ["n1"], pad: "x".repeat(MAX_BFF_BODY_BYTES) }),
    });
    expect(big.status).toBe(413);
    expect(big.body.code).toBe("PAYLOAD_TOO_LARGE");
  });

  test("tokens named after Object.prototype members never authenticate", async () => {
    const app = createBffApp(new SqliteStudioStore(":memory:"));
    for (const token of ["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf"]) {
      const res = await call(app, "/api/merge/jobs", { headers: { Authorization: `Bearer ${token}` } });
      expect(res.status).toBe(401);
    }
  });
});
