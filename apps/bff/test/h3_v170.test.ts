import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createBlankStoryboard,
  planBatch,
  V170_CAPABILITIES,
  type CanvasGraph,
  type VideoNodeConfig,
} from "@deer-studio/core";
import { H3UpstreamClient } from "../src/h3UpstreamClient";
import { LiveDispatcher } from "../src/liveDispatcher";
import { createBffApp } from "../src/server";
import { SqliteStudioStore } from "../src/store";
import { moneyKeys } from "./moneyKeys";

const GATEWAY_KEY = "sk-test-v170-gw";
const BFF_TOKEN = "bff-live-token-0123456789";
const AUTH = { Authorization: `Bearer ${BFF_TOKEN}`, "Content-Type": "application/json" };
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const MP4_BYTES = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);

function videoGraph(opts: {
  tier?: VideoNodeConfig["requestedTier"];
  prompt?: string;
  firstFrameUrl?: string;
  lastFrameUrl?: string;
  refCount?: number;
}): CanvasGraph {
  const g = createBlankStoryboard("v1.7.0 测试项目");
  g.projectId = "proj_live";
  g.nodes.push({
    id: "n_vid",
    alias: "vid",
    kind: "video",
    title: "v1.7.0 镜头",
    position: { x: 400, y: 120 },
    config: {
      prompt: opts.prompt ?? "深夜雨巷拉面摊，蒸汽升腾，暖黄灯笼",
      requestedTier: opts.tier ?? "cinema",
      seconds: 5,
      ratio: "16:9",
      resolution: "1080p",
      inlineEnhance: "none",
      targetFps: 24,
      autoAntiBlur: true,
      lockFirstFrame: true,
      cleanAudioTail: true,
      grainStabilize: true,
    },
    updatedAt: 1,
  });
  const addImage = (id: string, handle: "firstFrame" | "lastFrame" | "reference", url: string) => {
    g.nodes.push({
      id,
      alias: id,
      kind: "image",
      title: id,
      position: { x: 100, y: 80 },
      config: { prompt: id, ratio: "16:9", size: "1K", isGrid: false },
      previewUrl: url,
      updatedAt: 1,
    });
    g.edges.push({ id: `e_${id}`, source: id, sourceHandle: "image", target: "n_vid", targetHandle: handle });
  };
  if (opts.firstFrameUrl) addImage("n_f0", "firstFrame", opts.firstFrameUrl);
  if (opts.lastFrameUrl) addImage("n_f1", "lastFrame", opts.lastFrameUrl);
  for (let i = 0; i < (opts.refCount ?? 0); i++) addImage(`n_ref_${i}`, "reference", `https://example.local/ref_${i}.png`);
  return g;
}

function imageGraph(): CanvasGraph {
  const g = createBlankStoryboard("live image");
  g.projectId = "proj_live";
  g.nodes.push({
    id: "n_img",
    alias: "img",
    kind: "image",
    title: "首帧",
    position: { x: 0, y: 0 },
    config: { prompt: "雨夜拉面摊首帧", ratio: "16:9", size: "1K", isGrid: false },
    updatedAt: 1,
  });
  return g;
}

describe("v1.7.0 routing (routes only, no prices)", () => {
  test("looped and ref unlock, single-frame I2V stays on cinema via F0-Pin, first+last frame goes to omni", () => {
    const plan = (graph: CanvasGraph) => planBatch({ graph, nodeIds: ["n_vid"], capabilities: V170_CAPABILITIES });

    const looped = plan(videoGraph({ tier: "looped" }));
    expect(looped.ok && looped.plan.items[0]!.resolvedModel).toBe("minimax-h3-looped");

    const ref = plan(videoGraph({ refCount: 2 }));
    expect(ref.ok && ref.plan.items[0]!.resolvedRoute).toBe("ref");

    const f0 = plan(videoGraph({ firstFrameUrl: "https://example.local/f0.png" }));
    expect(f0.ok).toBe(true);
    if (f0.ok) {
      expect(f0.plan.items[0]!.resolvedRoute).toBe("cinema");
      expect(f0.plan.items[0]!.routeChangeReason).toContain("F0-Pin");
    }

    const fl = plan(videoGraph({ firstFrameUrl: "https://example.local/f0.png", lastFrameUrl: "https://example.local/f1.png" }));
    expect(fl.ok && fl.plan.items[0]!.resolvedRoute).toBe("omni");

    const bad = plan(videoGraph({ tier: "ref", firstFrameUrl: "https://example.local/f0.png", refCount: 1 }));
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error.code).toBe("DISALLOWED_REF_PLUS_FL2VA");

    for (const p of [looped, ref, f0, fl]) {
      expect(moneyKeys(p)).toEqual([]);
    }
  });
});

describe("Live MiniMax-H3 gateway through the BFF", () => {
  const workRoot = mkdtempSync(join(tmpdir(), "deer-live-test-"));
  let server: ReturnType<typeof Bun.serve>;
  let baseUrl = "";

  // Fake gateway state, reset before each test.
  let submitted: Array<Record<string, unknown>> = [];
  let imageRequests: Array<Record<string, unknown>> = [];
  let jobs = new Map<string, { status: string; error?: string; idempotencyKey?: string }>();
  let transientStatusFailures = 0;
  let videoBytes: Uint8Array<ArrayBuffer> = MP4_BYTES;

  beforeAll(() => {
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/v1/capabilities") {
          return Response.json({
            version: "1.7.0",
            routes: { fast: true, cinema: true, looped: true, ref: true, omni: true },
            v170_features: { enabled: true, early_blend_f0_pin: true, ref2va_multi_ref: true },
            enhance: { enabled: true, model_name: "SeedVR2-7B-Sharp", max_upload_mib: 50, verified_ratios: ["16:9"] },
          });
        }
        if (req.headers.get("authorization") !== `Bearer ${GATEWAY_KEY}`) {
          return Response.json({ detail: "unauthorized" }, { status: 401 });
        }
        if (req.method === "POST" && url.pathname === "/v1/images/generations") {
          imageRequests.push((await req.json()) as Record<string, unknown>);
          return new Response(PNG_BYTES, { headers: { "Content-Type": "image/png" } });
        }
        if (req.method === "POST" && url.pathname === "/v1/videos") {
          const body = (await req.json()) as Record<string, unknown>;
          submitted.push(body);
          const id = `h3v_live_${submitted.length}`;
          const fail = String(body.prompt ?? "").includes("TRIGGER_FAIL");
          jobs.set(id, {
            status: fail ? "failed" : "completed",
            error: fail ? "simulated upstream error" : undefined,
            idempotencyKey: String(body.idempotency_key),
          });
          return Response.json({ id, status: "queued" });
        }
        if (req.method === "POST" && url.pathname === "/v1/videos/resolve") {
          const { idempotency_key } = (await req.json()) as { idempotency_key: string };
          for (const [id, job] of jobs) {
            if (job.idempotencyKey === idempotency_key) return Response.json({ found: true, job: { id, status: job.status } });
          }
          return Response.json({ found: false });
        }
        const status = /^\/v1\/videos\/([^/]+)$/.exec(url.pathname);
        if (req.method === "GET" && status) {
          if (transientStatusFailures > 0) {
            transientStatusFailures -= 1;
            return Response.json({ detail: "busy" }, { status: 503 });
          }
          const job = jobs.get(status[1]!);
          if (!job) return Response.json({ detail: "not found" }, { status: 404 });
          return Response.json({ id: status[1], status: job.status, error: job.error ? { message: job.error } : undefined });
        }
        const content = /^\/v1\/videos\/([^/]+)\/content$/.exec(url.pathname);
        if (req.method === "GET" && content) {
          return new Response(videoBytes, { headers: { "Content-Type": "video/mp4" } });
        }
        return Response.json({ detail: "not found" }, { status: 404 });
      },
    });
    baseUrl = `http://127.0.0.1:${server.port}`;
  });

  beforeEach(() => {
    submitted = [];
    imageRequests = [];
    jobs = new Map();
    transientStatusFailures = 0;
    videoBytes = MP4_BYTES;
  });

  afterAll(() => {
    server.stop(true);
    rmSync(workRoot, { recursive: true, force: true });
  });

  function client(extra: Partial<ConstructorParameters<typeof H3UpstreamClient>[0]> = {}) {
    return new H3UpstreamClient({ baseUrl, apiKey: GATEWAY_KEY, pollIntervalMs: 20, requestTimeoutMs: 2_000, ...extra });
  }

  async function liveApp(name: string, extra: Partial<ConstructorParameters<typeof H3UpstreamClient>[0]> = {}) {
    const dir = mkdtempSync(join(workRoot, `${name}-`));
    const store = new SqliteStudioStore(join(dir, "bff.sqlite"));
    const h3Client = client(extra);
    store.setCapabilities(await h3Client.fetchCapabilities());
    const artifactRootDir = join(dir, "artifacts");
    const app = createBffApp(store, { h3Client, accessToken: BFF_TOKEN, artifactRootDir });
    return { dir, store, app, artifactRootDir, h3Client };
  }

  async function post(app: ReturnType<typeof createBffApp>, body: Record<string, unknown>) {
    const res = await app.request("/api/batches", { method: "POST", headers: AUTH, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as any };
  }

  test("refuses to run against a live gateway with the dev token or a short token", () => {
    const store = new SqliteStudioStore(":memory:");
    const h3Client = client();
    expect(() => createBffApp(store, { h3Client })).toThrow(/access token/);
    expect(() => createBffApp(store, { h3Client, accessToken: "deer-local-dev" })).toThrow(/access token/);
    expect(() => createBffApp(store, { h3Client, mode: "offline-mock", accessToken: "too-short" })).toThrow(/access token/);
    store.close();
  });

  test("holds new work with GATEWAY_NOT_READY until capabilities are synced", async () => {
    const store = new SqliteStudioStore(":memory:");
    let ready = false;
    const app = createBffApp(store, { h3Client: client(), accessToken: BFF_TOKEN, capabilitiesReady: () => ready, artifactRootDir: workRoot });
    const health = (await (await app.request("/api/health")).json()) as any;
    expect(health.mode).toBe("production");
    expect(health.liveGateway).toBe(true);
    expect(health.capabilitiesSynced).toBe(false);

    const res = await post(app, { graph: videoGraph({}), nodeIds: ["n_vid"], idempotencyKey: "idem_not_ready" });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("GATEWAY_NOT_READY");
    expect(submitted).toHaveLength(0);

    ready = true;
    store.setCapabilities(V170_CAPABILITIES);
    const ok = await post(app, { graph: videoGraph({}), nodeIds: ["n_vid"], idempotencyKey: "idem_ready" });
    expect(ok.status).toBe(201);
    await app.liveDispatcher!.idle();
    store.close();
  });

  test("generates an image, then sends it as an inline first frame, and serves both through signed URLs with Range", async () => {
    const { store, app } = await liveApp("e2e");

    const img = await post(app, { graph: imageGraph(), nodeIds: ["n_img"], idempotencyKey: "idem_img" });
    expect(img.status).toBe(201);
    await app.liveDispatcher!.idle();
    const imgBatch = store.getBatch(img.body.batch.batchId)!;
    expect(imgBatch.jobs[0]!.status).toBe("succeeded");
    expect(imageRequests).toHaveLength(1);
    const imgUrl = imgBatch.jobs[0]!.previewUrls!.orig!;
    expect(imgUrl).toMatch(/^\/api\/artifacts\/art_img_[A-Za-z0-9_]+\/content\?t=[0-9a-f]{32}$/);

    // An image that this BFF did not make cannot be sent upstream.
    const foreign = await post(app, {
      graph: videoGraph({ firstFrameUrl: "https://example.local/f0.png" }),
      nodeIds: ["n_vid"],
      idempotencyKey: "idem_foreign_frame",
    });
    expect(foreign.status).toBe(422);
    expect(foreign.body.error.code).toBe("INPUT_IMAGE_UNAVAILABLE");

    const vid = await post(app, {
      graph: videoGraph({ firstFrameUrl: imgUrl }),
      nodeIds: ["n_vid"],
      idempotencyKey: "idem_vid",
      chaosMode: "drop_receipt_after_accept",
    });
    expect(vid.status).toBe(201); // chaos modes are ignored in live mode
    await app.liveDispatcher!.idle();
    expect(submitted).toHaveLength(1);
    expect(submitted[0]!.first_frame).toBe(`data:image/png;base64,${Buffer.from(PNG_BYTES).toString("base64")}`);
    expect(submitted[0]!.model).toBe("minimax-h3-cinema");
    expect(submitted[0]!.idempotency_key).toBe(vid.body.batch.jobs[0].jobId);
    expect(JSON.stringify(submitted[0])).not.toContain("example.local");

    const vidBatch = store.getBatch(vid.body.batch.batchId)!;
    const job = vidBatch.jobs[0]!;
    expect(job.status).toBe("succeeded");
    expect(job.upstreamId).toBe("h3v_live_1");
    const vidUrl = job.previewUrls!.orig!;

    const full = await app.request(vidUrl);
    expect(full.status).toBe(200);
    expect(full.headers.get("content-type")).toBe("video/mp4");
    expect(full.headers.get("accept-ranges")).toBe("bytes");
    expect(new Uint8Array(await full.arrayBuffer())).toEqual(MP4_BYTES);

    const part = await app.request(vidUrl, { headers: { Range: "bytes=4-7" } });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe(`bytes 4-7/${MP4_BYTES.length}`);
    expect(new Uint8Array(await part.arrayBuffer())).toEqual(MP4_BYTES.slice(4, 8));

    const tail = await app.request(vidUrl, { headers: { Range: "bytes=-2" } });
    expect(tail.status).toBe(206);
    expect(new Uint8Array(await tail.arrayBuffer())).toEqual(MP4_BYTES.slice(-2));

    const beyond = await app.request(vidUrl, { headers: { Range: "bytes=999-" } });
    expect(beyond.status).toBe(416);

    const forged = await app.request(vidUrl.replace(/t=[0-9a-f]+/, "t=" + "0".repeat(32)));
    expect(forged.status).toBe(404);
    expect(((await forged.json()) as any).code).toBe("MEDIA_UNAVAILABLE");
    const unsigned = await app.request(vidUrl.split("?")[0]!);
    expect(unsigned.status).toBe(404);
    const withBearer = await app.request(vidUrl.split("?")[0]!, { headers: { Authorization: `Bearer ${BFF_TOKEN}` } });
    expect(withBearer.status).toBe(200);

    // A failed upstream generation fails the job with the gateway's reason.
    const bad = await post(app, { graph: videoGraph({ prompt: "TRIGGER_FAIL" }), nodeIds: ["n_vid"], idempotencyKey: "idem_fail" });
    await app.liveDispatcher!.idle();
    const badJob = store.getBatch(bad.body.batch.batchId)!.jobs[0]!;
    expect(badJob.status).toBe("failed");
    expect(badJob.error).toContain("simulated upstream error");

    // Live mode has no offline test helpers.
    const advance = await app.request(`/api/batches/${bad.body.batch.batchId}/advance`, { method: "POST", headers: AUTH, body: "{}" });
    expect(advance.status).toBe(404);
    store.close();
  });

  test("rides out transient status errors, and fails after too many in a row", async () => {
    const { store, app } = await liveApp("transient", { maxTransientPollErrors: 3 });
    transientStatusFailures = 2;
    const ok = await post(app, { graph: videoGraph({}), nodeIds: ["n_vid"], idempotencyKey: "idem_flaky" });
    await app.liveDispatcher!.idle();
    expect(store.getBatch(ok.body.batch.batchId)!.jobs[0]!.status).toBe("succeeded");

    transientStatusFailures = 10;
    const down = await post(app, { graph: videoGraph({}), nodeIds: ["n_vid"], idempotencyKey: "idem_down" });
    await app.liveDispatcher!.idle();
    const job = store.getBatch(down.body.batch.batchId)!.jobs[0]!;
    expect(job.status).toBe("failed");
    expect(job.error).toContain("consecutive failures");
    store.close();
  });

  test("refuses downloads over the size cap and leaves no partial file behind", async () => {
    const { store, app, artifactRootDir } = await liveApp("sizecap", { maxVideoBytes: 8 });
    videoBytes = new Uint8Array(64);
    const res = await post(app, { graph: videoGraph({}), nodeIds: ["n_vid"], idempotencyKey: "idem_big" });
    await app.liveDispatcher!.idle();
    const job = store.getBatch(res.body.batch.batchId)!.jobs[0]!;
    expect(job.status).toBe("failed");
    expect(job.error).toContain("limit");
    const files = existsSync(artifactRootDir) ? readdirSync(artifactRootDir) : [];
    expect(files).toEqual([]);
    store.close();
  });

  test("after a restart, accepted jobs resume without being submitted twice", async () => {
    const dir = mkdtempSync(join(workRoot, "restart-"));
    const dbPath = join(dir, "bff.sqlite");
    const artifactRootDir = join(dir, "artifacts");
    const h3Client = client();

    // Process 1 accepts three jobs, then dies at different points (no dispatcher runs them).
    const store1 = new SqliteStudioStore(dbPath);
    store1.setCapabilities(await h3Client.fetchCapabilities());
    const builder = new LiveDispatcher({ store: store1, h3Client, artifactRootDir, artifactUrl: (id) => `/api/artifacts/${id}/content` });
    const accept = (key: string, projectId: string) => {
      const graph = { ...videoGraph({}), projectId };
      const res = store1.submitBatch({ graph, idempotencyKey: key, nodeIds: ["n_vid"], executor: "live", buildLiveSpec: builder.specBuilderFor(graph) });
      if (!res.ok) throw new Error(res.error.message);
      return res.batch.jobs[0]!.jobId;
    };
    // A: submitted upstream and the remote id was saved.
    const jobA = accept("idem_restart_a", "proj_a");
    jobs.set("h3v_prior_a", { status: "completed", idempotencyKey: jobA });
    store1.markLiveJobRunning(jobA, "h3v_prior_a");
    // B: submitted upstream, but the process died before saving the remote id.
    const jobB = accept("idem_restart_b", "proj_b");
    jobs.set("h3v_prior_b", { status: "completed", idempotencyKey: jobB });
    // C: never reached the gateway.
    const jobC = accept("idem_restart_c", "proj_c");
    store1.close();

    // Process 2 starts and resumes everything on its own.
    const store2 = new SqliteStudioStore(dbPath);
    store2.setCapabilities(V170_CAPABILITIES);
    const app2 = createBffApp(store2, { h3Client, accessToken: BFF_TOKEN, artifactRootDir });
    await app2.liveDispatcher!.idle();

    const statusOf = (jobId: string) =>
      store2.resolveByIdempotency({ op: "batch", idempotencyKey: `idem_restart_${jobId === jobA ? "a" : jobId === jobB ? "b" : "c"}` });
    for (const [jobId, upstream] of [
      [jobA, "h3v_prior_a"],
      [jobB, "h3v_prior_b"],
      [jobC, "h3v_live_1"],
    ] as const) {
      const r = statusOf(jobId);
      expect(r.found).toBe(true);
      if (r.found && r.op === "batch") {
        expect(r.batch.jobs[0]!.status).toBe("succeeded");
        expect(r.batch.jobs[0]!.upstreamId).toBe(upstream);
      }
    }
    // Only C was submitted; A and B were picked up where they were.
    expect(submitted.map((s) => s.idempotency_key)).toEqual([jobC]);
    expect(readFileSync(join(artifactRootDir, `art_vid_${jobA}.mp4`))).toEqual(Buffer.from(MP4_BYTES));
    store2.close();
  });
});
