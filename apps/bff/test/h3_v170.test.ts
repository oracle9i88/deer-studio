import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createBlankStoryboard,
  evaluateBatchQuote,
  V170_CAPABILITIES,
  type CanvasGraph,
  type VideoNodeConfig,
} from "@deer-studio/core";
import { H3UpstreamClient } from "../src/h3UpstreamClient";
import { createBffApp } from "../src/server";
import { SqliteBffStore } from "../src/sqliteLedger";

function makeV170Graph(opts: {
  tier?: VideoNodeConfig["requestedTier"];
  hasFirstFrame?: boolean;
  hasLastFrame?: boolean;
  refCount?: number;
  failTrigger?: boolean;
}): CanvasGraph {
  const g = createBlankStoryboard("v1.7.0 测试项目");
  const vidId = "n_vid_v170";
  g.nodes.push({
    id: vidId,
    alias: "vid_v170",
    kind: "video",
    title: "v1.7.0 镜头",
    position: { x: 400, y: 120 },
    config: {
      prompt: opts.failTrigger ? "TRIGGER_FAIL" : "深夜雨巷拉面摊，蒸汽升腾，暖黄灯笼",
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
    updatedAt: Date.now(),
  });

  if (opts.hasFirstFrame) {
    g.nodes.push({
      id: "n_img_f0",
      alias: "img_f0",
      kind: "image",
      title: "首帧",
      position: { x: 100, y: 80 },
      config: { prompt: "first frame", ratio: "16:9", size: "1K", isGrid: false },
      previewUrl: "https://example.local/f0.png",
      updatedAt: Date.now(),
    });
    g.edges.push({
      id: "e_f0",
      source: "n_img_f0",
      sourceHandle: "image",
      target: vidId,
      targetHandle: "firstFrame",
    });
  }
  if (opts.hasLastFrame) {
    g.nodes.push({
      id: "n_img_f1",
      alias: "img_f1",
      kind: "image",
      title: "尾帧",
      position: { x: 100, y: 200 },
      config: { prompt: "last frame", ratio: "16:9", size: "1K", isGrid: false },
      previewUrl: "https://example.local/f1.png",
      updatedAt: Date.now(),
    });
    g.edges.push({
      id: "e_f1",
      source: "n_img_f1",
      sourceHandle: "image",
      target: vidId,
      targetHandle: "lastFrame",
    });
  }
  for (let i = 0; i < (opts.refCount ?? 0); i++) {
    const rid = `n_ref_${i}`;
    g.nodes.push({
      id: rid,
      alias: `ref_${i}`,
      kind: "image",
      title: `参考图 ${i + 1}`,
      position: { x: 100, y: 300 + i * 80 },
      config: { prompt: "ref", ratio: "16:9", size: "1K", isGrid: false },
      previewUrl: `https://example.local/ref_${i}.png`,
      updatedAt: Date.now(),
    });
    g.edges.push({
      id: `e_ref_${i}`,
      source: rid,
      sourceHandle: "image",
      target: vidId,
      targetHandle: "reference",
    });
  }
  return g;
}

describe("Deer Studio v1.7.0 Looped-H3 TP4 Routing & Live Gateway Integration", () => {
  const workRoot = mkdtempSync(join(tmpdir(), "deer-v170-test-"));
  const submittedPayloads: Array<Record<string, unknown>> = [];
  const remoteJobs = new Map<string, { status: string; fail: boolean }>();
  let mockGatewayServer: ReturnType<typeof Bun.serve>;
  let gatewayBaseUrl = "";

  beforeAll(() => {
    mockGatewayServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (req.method === "GET" && url.pathname === "/v1/capabilities") {
          return Response.json({
            version: "1.7.0",
            price_version: "2026-12-28.v1.7.0",
            routes: { fast: true, cinema: true, looped: true, ref: true, omni: true },
            v170_features: {
              enabled: true,
              clean_audio_kv_tail: true,
              early_blend_f0_pin: true,
              ref2va_multi_ref: true,
              signage_text_r1_guard: true,
              grain_stabilize: true,
            },
            enhance: {
              enabled: true,
              model_name: "SeedVR2-7B-Sharp",
              max_upload_mib: 50,
              verified_ratios: ["16:9"],
            },
          });
        }
        if (req.method === "POST" && url.pathname === "/v1/videos") {
          const auth = req.headers.get("authorization");
          if (auth !== "Bearer sk-test-v170-gw") {
            return Response.json({ detail: "unauthorized" }, { status: 401 });
          }
          const body = (await req.json()) as Record<string, unknown>;
          submittedPayloads.push(body);
          const id = `h3v_live_${submittedPayloads.length}`;
          const fail = String(body.prompt ?? "").includes("TRIGGER_FAIL");
          remoteJobs.set(id, { status: fail ? "failed" : "completed", fail });
          return Response.json({ id, status: "queued", idempotency_key: body.idempotency_key });
        }
        const mStatus = /^\/v1\/videos\/([^/]+)$/.exec(url.pathname);
        if (req.method === "GET" && mStatus) {
          const job = remoteJobs.get(mStatus[1]!);
          if (!job) return Response.json({ detail: "not found" }, { status: 404 });
          return Response.json({
            id: mStatus[1],
            status: job.status,
            error: job.fail ? { message: "simulated upstream error" } : undefined,
          });
        }
        const mContent = /^\/v1\/videos\/([^/]+)\/content$/.exec(url.pathname);
        if (req.method === "GET" && mContent) {
          return new Response(new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]), {
            status: 200,
            headers: { "Content-Type": "video/mp4" },
          });
        }
        return Response.json({ detail: "not found" }, { status: 404 });
      },
    });
    gatewayBaseUrl = `http://127.0.0.1:${mockGatewayServer.port}`;
  });

  afterAll(() => {
    mockGatewayServer.stop(true);
    rmSync(workRoot, { recursive: true, force: true });
  });

  test("v1.7.0 pricing unlocks looped (2.2x), ref (2.0x), and single-frame I2V F0-Pin without 6.0x omni escalation", () => {
    // 1. Looped R=3 tier: 5s * 2200 = 11,000 wms
    const qLooped = evaluateBatchQuote({
      graph: makeV170Graph({ tier: "looped" }),
      nodeIds: ["n_vid_v170"],
      tenantId: "tenant_alpha",
      capabilities: V170_CAPABILITIES,
    });
    expect(qLooped.ok).toBe(true);
    if (qLooped.ok) {
      expect(qLooped.quote.items[0]!.resolvedRoute).toBe("looped");
      expect(qLooped.quote.items[0]!.resolvedModel).toBe("minimax-h3-looped");
      expect(qLooped.quote.totalWeightedMs).toBe(11_000);
    }

    // 2. Multi-ref Ref2VA unlocked: 5s * 2000 = 10,000 wms
    const qRef = evaluateBatchQuote({
      graph: makeV170Graph({ tier: "cinema", refCount: 2 }),
      nodeIds: ["n_vid_v170"],
      tenantId: "tenant_alpha",
      capabilities: V170_CAPABILITIES,
    });
    expect(qRef.ok).toBe(true);
    if (qRef.ok) {
      expect(qRef.quote.items[0]!.resolvedRoute).toBe("ref");
      expect(qRef.quote.items[0]!.resolvedModel).toBe("minimax-h3-ref");
      expect(qRef.quote.totalWeightedMs).toBe(10_000);
    }

    // 3. Single-frame I2V with v1.7.0 Early-Blend F0-Pin stays on cinema (9,000 wms, NOT 30,000 wms omni!)
    const qF0 = evaluateBatchQuote({
      graph: makeV170Graph({ tier: "cinema", hasFirstFrame: true }),
      nodeIds: ["n_vid_v170"],
      tenantId: "tenant_alpha",
      capabilities: V170_CAPABILITIES,
    });
    expect(qF0.ok).toBe(true);
    if (qF0.ok) {
      expect(qF0.quote.items[0]!.resolvedRoute).toBe("cinema");
      expect(qF0.quote.totalWeightedMs).toBe(9_000);
      expect(qF0.quote.items[0]!.routeChangeReason).toContain("F0-Pin");
    }

    // 4. First + Last frame STILL escalates to omni (30,000 wms)
    const qFl = evaluateBatchQuote({
      graph: makeV170Graph({ tier: "cinema", hasFirstFrame: true, hasLastFrame: true }),
      nodeIds: ["n_vid_v170"],
      tenantId: "tenant_alpha",
      capabilities: V170_CAPABILITIES,
    });
    expect(qFl.ok).toBe(true);
    if (qFl.ok) {
      expect(qFl.quote.items[0]!.resolvedRoute).toBe("omni");
      expect(qFl.quote.totalWeightedMs).toBe(30_000);
    }

    // 5. Ref + firstFrame STILL disallowed
    const qBad = evaluateBatchQuote({
      graph: makeV170Graph({ tier: "ref", hasFirstFrame: true, refCount: 1 }),
      nodeIds: ["n_vid_v170"],
      tenantId: "tenant_alpha",
      capabilities: V170_CAPABILITIES,
    });
    expect(qBad.ok).toBe(false);
    if (!qBad.ok) expect(qBad.error.code).toBe("DISALLOWED_REF_PLUS_FL2VA");
  });

  test("Live H3UpstreamClient syncs capabilities, settles real MP4 with tenant isolation, and releases on upstream failure", async () => {
    const store = new SqliteBffStore(join(workRoot, "live.sqlite"), { autoCompleteMs: 0 });
    const h3Client = new H3UpstreamClient({
      baseUrl: gatewayBaseUrl,
      defaultApiKey: "sk-test-v170-gw",
      pollIntervalMs: 50,
    });
    const syncedCaps = await h3Client.fetchCapabilities();
    store.setCapabilities(syncedCaps);
    expect(syncedCaps.routes.looped).toBe(true);
    expect(syncedCaps.routes.ref).toBe(true);
    expect(syncedCaps.v170Features?.earlyBlendF0Pin).toBe(true);

    const app = createBffApp(store, {
      mode: "offline-mock",
      h3Client,
      artifactRootDir: join(workRoot, "artifacts"),
    });
    const authA = { Authorization: "Bearer sk-deer-alpha-demo", "Content-Type": "application/json" };
    const authB = { Authorization: "Bearer sk-deer-beta-demo", "Content-Type": "application/json" };

    // 1. Live success path (Ref2VA 2 refs = 10,000 wms)
    const graphOk = makeV170Graph({ tier: "cinema", refCount: 2 });
    const qRes = await (
      await app.request("/api/quote", {
        method: "POST",
        headers: authA,
        body: JSON.stringify({ graph: graphOk, nodeIds: ["n_vid_v170"] }),
      })
    ).json();
    expect(qRes.ok).toBe(true);
    expect(qRes.quote.totalWeightedMs).toBe(10_000);

    const aRes = await (
      await app.request("/api/approvals", {
        method: "POST",
        headers: authA,
        body: JSON.stringify({ quoteId: qRes.quote.quoteId, executionIntentId: "intent_live_ok" }),
      })
    ).json();
    const sRes = await (
      await app.request("/api/batches", {
        method: "POST",
        headers: authA,
        body: JSON.stringify({
          graph: graphOk,
          approvalId: aRes.approval.approvalId,
          quoteToken: qRes.quote.quoteToken,
          idempotencyKey: "idem_live_ok_1",
          executionIntentId: "intent_live_ok",
          nodeIds: ["n_vid_v170"],
        }),
      })
    ).json();
    expect(sRes.ok).toBe(true);

    // Wait for async live settlement
    let settledBatch: any = null;
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 50));
      const bRes = await (await app.request(`/api/batches/${sRes.batch.batchId}`, { headers: authA })).json();
      if (bRes.batch.jobs[0].status === "succeeded") {
        settledBatch = bRes.batch;
        break;
      }
    }
    expect(settledBatch).not.toBeNull();
    expect(submittedPayloads[0]!.model).toBe("minimax-h3-ref");
    expect(submittedPayloads[0]!.clean_audio_tail).toBe(true);
    expect(submittedPayloads[0]!.reference_images).toEqual([
      "https://example.local/ref_0.png",
      "https://example.local/ref_1.png",
    ]);

    const previewUrl = settledBatch.jobs[0].previewUrls.orig as string;
    expect(previewUrl).toContain("/api/artifacts/");
    // Owner tenant downloads MP4 cleanly (200)
    const dlA = await app.request(previewUrl, { headers: authA });
    expect(dlA.status).toBe(200);
    expect(dlA.headers.get("content-type")).toBe("video/mp4");
    expect((await dlA.arrayBuffer()).byteLength).toBe(8);
    // Other tenant gets uniform 404!
    const dlB = await app.request(previewUrl, { headers: authB });
    expect(dlB.status).toBe(404);

    // 2. Live upstream failure path releases 100% of reservation!
    const usageBeforeFail = store.getTenantUsage("tenant_alpha")!;
    const graphFail = makeV170Graph({ tier: "looped", failTrigger: true });
    const qf = await (
      await app.request("/api/quote", {
        method: "POST",
        headers: authA,
        body: JSON.stringify({ graph: graphFail, nodeIds: ["n_vid_v170"] }),
      })
    ).json();
    const af = await (
      await app.request("/api/approvals", {
        method: "POST",
        headers: authA,
        body: JSON.stringify({ quoteId: qf.quote.quoteId, executionIntentId: "intent_live_fail" }),
      })
    ).json();
    const sf = await (
      await app.request("/api/batches", {
        method: "POST",
        headers: authA,
        body: JSON.stringify({
          graph: graphFail,
          approvalId: af.approval.approvalId,
          quoteToken: qf.quote.quoteToken,
          idempotencyKey: "idem_live_fail_1",
          executionIntentId: "intent_live_fail",
          nodeIds: ["n_vid_v170"],
        }),
      })
    ).json();
    expect(sf.ok).toBe(true);

    let failedBatch: any = null;
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 50));
      const bRes = await (await app.request(`/api/batches/${sf.batch.batchId}`, { headers: authA })).json();
      if (bRes.batch.jobs[0].status === "failed") {
        failedBatch = bRes.batch;
        break;
      }
    }
    expect(failedBatch).not.toBeNull();
    const usageAfterFail = store.getTenantUsage("tenant_alpha")!;
    expect(usageAfterFail.reservedWeightedMs).toBe(0);
    expect(usageAfterFail.availableWeightedMs).toBe(usageBeforeFail.availableWeightedMs);
    store.db.close();
  });
});
