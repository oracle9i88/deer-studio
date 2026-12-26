import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createDemoClayStoryboard,
  UNIT_WEIGHTED_MS,
  type AcceptedBatch,
  type MasterNodeConfig,
  type ServerQuote,
  type VideoNodeConfig,
} from "@deer-studio/core";
import { createBffApp, OFFLINE_DEMO_TOKENS } from "../src/server";
import { CURRENT_SCHEMA_VERSION, SqliteBffStore } from "../src/sqliteLedger";

const ALPHA_AUTH = {
  Authorization: "Bearer sk-deer-alpha-demo",
  "Content-Type": "application/json",
};
const BETA_AUTH = {
  Authorization: "Bearer sk-deer-beta-demo",
  "Content-Type": "application/json",
};

async function jsonReq<T = any>(
  app: ReturnType<typeof createBffApp>,
  path: string,
  init: RequestInit = {},
): Promise<{ status: number; headers: Headers; body: T }> {
  const res = await app.request(path, init);
  const body = (await res.json()) as T;
  return { status: res.status, headers: res.headers, body };
}

describe("Deer Studio M1b Offline Whitelist BFF + SQLite WAL Ledger", () => {
  test("Enforces explicit route whitelist, strict CORS origins, Bearer auth, and SSRF provider whitelist", async () => {
    const store = new SqliteBffStore(":memory:");
    const app = createBffApp(store);

    const health = await jsonReq(app, "/api/health");
    expect(health.status).toBe(200);
    expect(health.body.mode).toBe("offline-mock");
    expect(health.body.storage).toBe("sqlite-wal");

    // Wildcard proxy routes MUST NOT exist
    for (const forbiddenPath of [
      "/v1/chat/completions",
      "/api/proxy/http://169.254.169.254/latest/meta-data",
      "/api/admin/keys",
    ]) {
      const r = await jsonReq(app, forbiddenPath, { method: "POST", headers: ALPHA_AUTH, body: "{}" });
      expect(r.status).toBe(404);
      expect(r.body.code).toBe("ROUTE_NOT_WHITELISTED");
    }

    // Disallowed CORS origin rejected with 403
    const badCors = await jsonReq(app, "/api/capabilities", {
      headers: { Origin: "https://evil.example" },
    });
    expect(badCors.status).toBe(403);
    expect(badCors.body.code).toBe("CORS_ORIGIN_FORBIDDEN");

    // Allowed CORS origin echoed explicitly (never '*')
    const okCors = await jsonReq(app, "/api/capabilities", {
      headers: { Origin: "http://127.0.0.1:4178" },
    });
    expect(okCors.status).toBe(200);
    expect(okCors.headers.get("access-control-allow-origin")).toBe("http://127.0.0.1:4178");

    // Missing/bad auth rejected
    const noAuth = await jsonReq(app, "/api/usage");
    expect(noAuth.status).toBe(401);

    // SSRF guard on BYOK provider verify
    const ssrf = await jsonReq(app, "/api/providers/verify", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({
        providerId: "default-deepseek-v4-pro",
        apiKey: "sk-test-valid-1234567890",
        customBaseUrl: "http://169.254.169.254/latest/meta-data",
      }),
    });
    expect(ssrf.status).toBe(403);
    expect(ssrf.body.code).toBe("PROVIDER_NOT_WHITELISTED");

    const unknownProv = await jsonReq(app, "/api/providers/verify", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({
        providerId: "unlisted-relay",
        apiKey: "sk-test-valid-1234567890",
      }),
    });
    expect(unknownProv.status).toBe(403);

    const validProv = await jsonReq(app, "/api/providers/verify", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({
        providerId: "default-deepseek-v4-pro",
        apiKey: "sk-test-valid-1234567890",
      }),
    });
    expect(validProv.status).toBe(200);
    expect(validProv.body.ok).toBe(true);
    expect(validProv.body.maskedPreview).not.toContain("1234567890");

    expect(Object.keys(OFFLINE_DEMO_TOKENS)).toEqual(["sk-deer-alpha-demo", "sk-deer-beta-demo"]);
    store.close();
  });

  test("Survives SQLite file close & reopen after drop_receipt_after_accept and recovers exact batch & balance via /api/jobs/resolve", async () => {
    const dir = mkdtempSync(join(tmpdir(), "deer-bff-test-"));
    const dbPath = join(dir, "bff.sqlite");
    const graph = createDemoClayStoryboard(1_700_000_000_000, "bff");
    const videoIds = graph.nodes.filter((n) => n.kind === "video").map((n) => n.id);
    const idemKey = "idem_drop_receipt_reload_001";

    try {
      const store1 = new SqliteBffStore(dbPath);
      const app1 = createBffApp(store1);

      const qRes = await jsonReq<{ ok: true; quote: ServerQuote }>(app1, "/api/quote", {
        method: "POST",
        headers: ALPHA_AUTH,
        body: JSON.stringify({ graph, nodeIds: videoIds }),
      });
      expect(qRes.status).toBe(200);
      expect(qRes.body.quote.totalWeightedMs).toBe(97_500); // 3.25 支

      const aprRes = await jsonReq(app1, "/api/approvals", {
        method: "POST",
        headers: ALPHA_AUTH,
        body: JSON.stringify({
          quoteId: qRes.body.quote.quoteId,
          executionIntentId: "intent_drop_reload_001",
        }),
      });
      expect(aprRes.status).toBe(200);

      const subRes = await jsonReq(app1, "/api/batches", {
        method: "POST",
        headers: ALPHA_AUTH,
        body: JSON.stringify({
          graph,
          approvalId: aprRes.body.approval.approvalId,
          quoteToken: qRes.body.quote.quoteToken,
          idempotencyKey: idemKey,
          executionIntentId: "intent_drop_reload_001",
          nodeIds: videoIds,
          chaosMode: "drop_receipt_after_accept",
        }),
      });
      expect(subRes.status).toBe(503);
      expect(subRes.body.error.code).toBe("RECEIPT_DROPPED_SIMULATED");

      // Simulate BFF restart / full reload: close DB file!
      store1.close();

      // Reopen SAME SQLite file in fresh store + app
      const store2 = new SqliteBffStore(dbPath);
      const app2 = createBffApp(store2);

      // Usage MUST reflect persisted 97,500 wms reservation (496.75 支, NEVER reverted to 500.00!)
      const usageAfterReload = await jsonReq(app2, "/api/usage", { headers: ALPHA_AUTH });
      expect(usageAfterReload.status).toBe(200);
      expect(usageAfterReload.body.usage.reservedWeightedMs).toBe(97_500);
      expect(usageAfterReload.body.usage.availableUnitsDisplay).toBe("496.75");

      // Tenant B trying to resolve Tenant A's idempotencyKey MUST NOT find it!
      const foreignResolve = await jsonReq(app2, "/api/jobs/resolve", {
        method: "POST",
        headers: BETA_AUTH,
        body: JSON.stringify({ op: "batch", idempotencyKey: idemKey }),
      });
      expect(foreignResolve.status).toBe(200);
      expect(foreignResolve.body.found).toBe(false);

      // Tenant A resolves by original idempotencyKey -> gets exact persisted batch & upstreamIds!
      const ownResolve = await jsonReq<{ ok: true; found: true; batch: AcceptedBatch }>(
        app2,
        "/api/jobs/resolve",
        {
          method: "POST",
          headers: ALPHA_AUTH,
          body: JSON.stringify({ op: "batch", idempotencyKey: idemKey }),
        },
      );
      expect(ownResolve.status).toBe(200);
      expect(ownResolve.body.found).toBe(true);
      expect(ownResolve.body.batch.jobs).toHaveLength(3);
      expect(ownResolve.body.batch.jobs.every((j) => j.upstreamId.startsWith("up_"))).toBe(true);

      // Advance batch -> settles 97,500 wms; available stays 496.75 支, reserved becomes 0!
      const adv = await jsonReq(app2, `/api/batches/${ownResolve.body.batch.batchId}/advance`, {
        method: "POST",
        headers: ALPHA_AUTH,
        body: JSON.stringify({}),
      });
      expect(adv.status).toBe(200);
      expect(adv.body.batch.jobs.every((j: any) => j.status === "succeeded")).toBe(true);

      const finalUsage = await jsonReq(app2, "/api/usage", { headers: ALPHA_AUTH });
      expect(finalUsage.body.usage.reservedWeightedMs).toBe(0);
      expect(finalUsage.body.usage.settledWeightedMs).toBe(97_500);
      expect(finalUsage.body.usage.availableUnitsDisplay).toBe("496.75");

      store2.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("Deduplicates concurrent multi-tab submissions sharing executionIntentId and rejects approval reuse, priceVersion drift & vertical 9:16 4K master", async () => {
    const store = new SqliteBffStore(":memory:");
    const app = createBffApp(store);
    const graph = createDemoClayStoryboard(1_700_000_000_000, "mt");
    const videoIds = graph.nodes.filter((n) => n.kind === "video").map((n) => n.id);
    const sharedIntent = "exec_shared_two_tabs_99";

    const q1 = await jsonReq(app, "/api/quote", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({ graph, nodeIds: videoIds }),
    });
    const q2 = await jsonReq(app, "/api/quote", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({ graph, nodeIds: videoIds }),
    });
    const apr1 = await jsonReq(app, "/api/approvals", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({ quoteId: q1.body.quote.quoteId, executionIntentId: sharedIntent }),
    });
    const apr2 = await jsonReq(app, "/api/approvals", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({ quoteId: q2.body.quote.quoteId, executionIntentId: sharedIntent }),
    });

    // Two tabs submit simultaneously with DIFFERENT idempotency keys but SAME executionIntentId!
    const [r1, r2] = await Promise.all([
      jsonReq(app, "/api/batches", {
        method: "POST",
        headers: ALPHA_AUTH,
        body: JSON.stringify({
          graph,
          approvalId: apr1.body.approval.approvalId,
          quoteToken: q1.body.quote.quoteToken,
          idempotencyKey: "idem_tab_1",
          executionIntentId: sharedIntent,
          nodeIds: videoIds,
        }),
      }),
      jsonReq(app, "/api/batches", {
        method: "POST",
        headers: ALPHA_AUTH,
        body: JSON.stringify({
          graph,
          approvalId: apr2.body.approval.approvalId,
          quoteToken: q2.body.quote.quoteToken,
          idempotencyKey: "idem_tab_2",
          executionIntentId: sharedIntent,
          nodeIds: videoIds,
        }),
      }),
    ]);

    expect(r1.status).toBe(201);
    expect(r2.status).toBe(201);
    expect(r1.body.batch.batchId).toBe(r2.body.batch.batchId);

    // Charged ONCE (97,500 wms), NEVER twice (195,000 wms)!
    const usage = await jsonReq(app, "/api/usage", { headers: ALPHA_AUTH });
    expect(usage.body.usage.reservedWeightedMs).toBe(97_500);
    expect(usage.body.usage.availableUnitsDisplay).toBe("496.75");

    // Reusing consumed approval with mismatched intent MUST fail 409 EXECUTION_INTENT_MISMATCH!
    const reuseMismatch = await jsonReq(app, "/api/batches", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({
        graph,
        approvalId: apr1.body.approval.approvalId,
        quoteToken: q1.body.quote.quoteToken,
        idempotencyKey: "idem_reuse_attempt_mismatch",
        executionIntentId: "exec_brand_new_intent",
        nodeIds: videoIds,
      }),
    });
    expect(reuseMismatch.status).toBe(409);
    expect(reuseMismatch.body.error.code).toBe("EXECUTION_INTENT_MISMATCH");

    // Reusing consumed approval with different node scope MUST fail 409 APPROVAL_ALREADY_CONSUMED!
    const reuseConsumed = await jsonReq(app, "/api/batches", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({
        graph,
        approvalId: apr1.body.approval.approvalId,
        quoteToken: q1.body.quote.quoteToken,
        idempotencyKey: "idem_reuse_attempt_scope",
        nodeIds: [videoIds[0]!],
      }),
    });
    expect(reuseConsumed.status).toBe(409);
    expect(reuseConsumed.body.error.code).toBe("APPROVAL_ALREADY_CONSUMED");

    // Missing approvalId / quoteToken rejected 400
    const noApproval = await jsonReq(app, "/api/batches", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({
        graph,
        idempotencyKey: "idem_no_apr",
        nodeIds: videoIds,
      }),
    });
    expect(noApproval.status).toBe(400);
    expect(noApproval.body.error.code).toBe("APPROVAL_REQUIRED");

    // Price version change rejected 409 even when weightedMs totals are identical!
    const q3 = await jsonReq(app, "/api/quote", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({ graph, nodeIds: [videoIds[0]!] }),
    });
    const apr3 = await jsonReq(app, "/api/approvals", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({ quoteId: q3.body.quote.quoteId, executionIntentId: "exec_pv_drift" }),
    });
    const nextCaps = store.getCapabilities();
    nextCaps.priceVersion = "2026-12-27-v2";
    store.setCapabilities(nextCaps);

    const driftRes = await jsonReq(app, "/api/batches", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({
        graph,
        approvalId: apr3.body.approval.approvalId,
        quoteToken: q3.body.quote.quoteToken,
        idempotencyKey: "idem_pv_drift",
        executionIntentId: "exec_pv_drift",
        nodeIds: [videoIds[0]!],
      }),
    });
    expect(driftRes.status).toBe(409);
    expect(driftRes.body.error.code).toBe("APPROVAL_INPUT_CHANGED");

    // Master 4K quote on vertical 9:16 video clip MUST be rejected 422!
    const verticalGraph = structuredClone(graph);
    const firstVid = verticalGraph.nodes.find((n) => n.kind === "video")!;
    (firstVid.config as VideoNodeConfig).ratio = "9:16";
    const masterNode = verticalGraph.nodes.find((n) => n.kind === "master")!;
    (masterNode.config as MasterNodeConfig).enhanceMode = "4k";
    const verticalMasterQuote = await jsonReq(app, "/api/quote", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({ graph: verticalGraph, nodeIds: [masterNode.id] }),
    });
    expect(verticalMasterQuote.status).toBe(422);
    expect(verticalMasterQuote.body.error.code).toBe("UNVERIFIED_ENHANCE_RATIO");

    store.close();
  });

  test("Enforces SQLite exclusive settled/released terminal ledger invariant & cross-tenant uniform 404 merge guard", async () => {
    const store = new SqliteBffStore(":memory:");
    const app = createBffApp(store);
    const graphA = createDemoClayStoryboard(1_700_000_000_000, "a");
    const graphB = createDemoClayStoryboard(1_700_000_000_000, "b");
    const enhancedVidA = graphA.nodes.find((n) => n.kind === "video" && (n.config as any).inlineEnhance === "4k")!;
    const firstVidB = graphB.nodes.find((n) => n.kind === "video")!;

    // Alpha submits 1 video with inline 4K enhance under enhance_fail_keep_orig
    const qA = await jsonReq(app, "/api/quote", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({ graph: graphA, nodeIds: [enhancedVidA.id] }),
    });
    const aprA = await jsonReq(app, "/api/approvals", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({ quoteId: qA.body.quote.quoteId, executionIntentId: "exec_enh_split" }),
    });
    const subA = await jsonReq<{ ok: true; batch: AcceptedBatch }>(app, "/api/batches", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({
        graph: graphA,
        approvalId: aprA.body.approval.approvalId,
        quoteToken: qA.body.quote.quoteToken,
        idempotencyKey: "idem_enh_split",
        executionIntentId: "exec_enh_split",
        nodeIds: [enhancedVidA.id],
        chaosMode: "enhance_fail_keep_orig",
      }),
    });
    expect(subA.status).toBe(201);

    const advA = await jsonReq<{ ok: true; batch: AcceptedBatch }>(
      app,
      `/api/batches/${subA.body.batch.batchId}/advance`,
      { method: "POST", headers: ALPHA_AUTH, body: "{}" },
    );
    expect(advA.status).toBe(200);
    const jobA = advA.body.batch.jobs[0]!;
    expect(jobA.artifactIds.orig).toBeTruthy();
    expect(jobA.artifactIds.enhanced).toBeUndefined();

    // Generate reservation (30,000 wms) settled; enhance reservation (7,500 wms) released!
    const usageA = await jsonReq(app, "/api/usage", { headers: ALPHA_AUTH });
    expect(usageA.body.usage.reservedWeightedMs).toBe(0);
    expect(usageA.body.usage.settledWeightedMs).toBe(UNIT_WEIGHTED_MS); // 1.00 支

    // Direct SQLite constraint proof: cannot release already-settled generate OR settle already-released enhance!
    const genRsv = jobA.reservations.find((r) => r.feeKind === "video_base")!;
    const enhRsv = jobA.reservations.find((r) => r.feeKind === "enhance")!;
    expect(() =>
      store.finalizeReservation({
        tenantId: "tenant_alpha",
        batchId: subA.body.batch.batchId,
        jobId: jobA.jobId,
        reservationId: genRsv.reservationId,
        feeKind: "video_base",
        weightedMs: genRsv.weightedMs,
        phase: "released",
        reason: "illegal duplicate release",
      }),
    ).toThrow();
    expect(() =>
      store.finalizeReservation({
        tenantId: "tenant_alpha",
        batchId: subA.body.batch.batchId,
        jobId: jobA.jobId,
        reservationId: enhRsv.reservationId,
        feeKind: "enhance",
        weightedMs: enhRsv.weightedMs,
        phase: "settled",
        reason: "illegal duplicate settle",
      }),
    ).toThrow();

    // Beta finishes its own batch producing artB
    const qB = await jsonReq(app, "/api/quote", {
      method: "POST",
      headers: BETA_AUTH,
      body: JSON.stringify({ graph: graphB, nodeIds: [firstVidB.id] }),
    });
    const aprB = await jsonReq(app, "/api/approvals", {
      method: "POST",
      headers: BETA_AUTH,
      body: JSON.stringify({ quoteId: qB.body.quote.quoteId, executionIntentId: "exec_beta_1" }),
    });
    const subB = await jsonReq<{ ok: true; batch: AcceptedBatch }>(app, "/api/batches", {
      method: "POST",
      headers: BETA_AUTH,
      body: JSON.stringify({
        graph: graphB,
        approvalId: aprB.body.approval.approvalId,
        quoteToken: qB.body.quote.quoteToken,
        idempotencyKey: "idem_beta_1",
        executionIntentId: "exec_beta_1",
        nodeIds: [firstVidB.id],
      }),
    });
    const advB = await jsonReq<{ ok: true; batch: AcceptedBatch }>(
      app,
      `/api/batches/${subB.body.batch.batchId}/advance`,
      { method: "POST", headers: BETA_AUTH, body: "{}" },
    );
    const artA = jobA.artifactIds.orig!;
    const artB = advB.body.batch.jobs[0]!.artifactIds.orig!;

    // Cross-tenant GET batch returns 404 (no leak)
    const crossGet = await jsonReq(app, `/api/batches/${subA.body.batch.batchId}`, {
      headers: BETA_AUTH,
    });
    expect(crossGet.status).toBe(404);

    // Same-tenant merge with full metadata (duplicate clip reuse 0-3s & 2-5s + xfade + audio) succeeds & deduplicates on replay!
    const audioId = "art_audio_alpha_bgm";
    store.registerOwnedArtifact({
      artifactId: audioId,
      tenantId: "tenant_alpha",
      mediaKind: "audio",
      label: "暖冬钢琴配乐",
      url: "/samples/ab_orig_draft.jpg",
    });

    const mergePayload = {
      projectId: graphA.projectId,
      idempotencyKey: "idem_merge_alpha_1",
      executionIntentId: "intent_merge_alpha_1",
      targetFps: 24,
      clips: [
        {
          clipId: "clip_a1",
          artifactId: artA,
          artifactVariant: "orig",
          trimStartSec: 0,
          trimEndSec: 3,
          transitionType: "xfade",
          transitionDurationSec: 0.5,
        },
        {
          clipId: "clip_a2",
          artifactId: artA,
          artifactVariant: "orig",
          trimStartSec: 2,
          trimEndSec: 5,
          transitionType: "cut",
          transitionDurationSec: 0,
        },
      ],
      audioTrack: {
        artifactId: audioId,
        label: "暖冬钢琴配乐",
        startSec: 0,
        endSec: 5.5,
        volume: 0.8,
      },
    };
    const okMerge1 = await jsonReq(app, "/api/merge/jobs", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify(mergePayload),
    });
    expect(okMerge1.status).toBe(201);
    expect(okMerge1.body.replayed).toBe(false);
    expect(okMerge1.body.job.clips).toHaveLength(2);
    expect(okMerge1.body.job.clips[0].clipId).toBe("clip_a1");
    expect(okMerge1.body.job.clips[0].trimEndSec).toBe(3);
    expect(okMerge1.body.job.clips[1].trimStartSec).toBe(2);
    expect(okMerge1.body.job.audioTrack.artifactId).toBe(audioId);

    // Same intent submitted a second time returns EXACT SAME mergeJobId (no duplicate merge!)
    const okMerge2 = await jsonReq(app, "/api/merge/jobs", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({ ...mergePayload, idempotencyKey: "idem_merge_alpha_2" }),
    });
    expect(okMerge2.status).toBe(200);
    expect(okMerge2.body.replayed).toBe(true);
    expect(okMerge2.body.job.mergeJobId).toBe(okMerge1.body.job.mergeJobId);

    // Recoverable via GET /api/merge/jobs/:id and POST /api/jobs/resolve { op: "merge" }
    const fetchedMerge = await jsonReq(app, `/api/merge/jobs/${okMerge1.body.job.mergeJobId}`, {
      headers: ALPHA_AUTH,
    });
    expect(fetchedMerge.status).toBe(200);
    expect(fetchedMerge.body.job.mergeJobId).toBe(okMerge1.body.job.mergeJobId);

    const resolvedMerge = await jsonReq(app, "/api/jobs/resolve", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({ op: "merge", idempotencyKey: "idem_merge_alpha_1" }),
    });
    expect(resolvedMerge.status).toBe(200);
    expect(resolvedMerge.body.found).toBe(true);
    expect(resolvedMerge.body.mergeJob.mergeJobId).toBe(okMerge1.body.job.mergeJobId);

    // Cross-tenant mixed merge returns IDENTICAL 404 MEDIA_UNAVAILABLE as missing artifact!
    const crossMerge = await jsonReq(app, "/api/merge/jobs", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({
        projectId: graphA.projectId,
        idempotencyKey: "idem_merge_cross",
        executionIntentId: "intent_merge_cross",
        clips: [
          { clipId: "c1", artifactId: artA, artifactVariant: "orig", trimStartSec: 0, trimEndSec: 5 },
          { clipId: "c2", artifactId: artB, artifactVariant: "orig", trimStartSec: 0, trimEndSec: 5 },
        ],
      }),
    });
    const missingMerge = await jsonReq(app, "/api/merge/jobs", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({
        projectId: graphA.projectId,
        idempotencyKey: "idem_merge_missing",
        executionIntentId: "intent_merge_missing",
        clips: [
          { clipId: "c1", artifactId: artA, artifactVariant: "orig", trimStartSec: 0, trimEndSec: 5 },
          { clipId: "c2", artifactId: "art_does_not_exist", artifactVariant: "orig", trimStartSec: 0, trimEndSec: 5 },
        ],
      }),
    });
    expect(crossMerge.status).toBe(404);
    expect(missingMerge.status).toBe(404);
    expect(crossMerge.body).toEqual(missingMerge.body);
    expect(crossMerge.body.code).toBe("MEDIA_UNAVAILABLE");

    store.close();
  });

  test("Codex M1b review contracts: same-key param conflict (5s->8s), approval intent mismatch, ledger amount conservation, standalone 0.25-unit enhance retry, real preview URLs & prod guard", async () => {
    const store = new SqliteBffStore(":memory:");
    const app = createBffApp(store);
    const graph5s = createDemoClayStoryboard(1_700_000_000_000, "codex");
    const videoIds = graph5s.nodes.filter((n) => n.kind === "video").map((n) => n.id);
    const enhVid = graph5s.nodes.find((n) => n.kind === "video" && (n.config as VideoNodeConfig).inlineEnhance === "4k")!;

    // 1. Approval intent A vs Submit intent B MUST reject 409 BEFORE consuming approval!
    const qIntent = await jsonReq(app, "/api/quote", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({ graph: graph5s, nodeIds: videoIds }),
    });
    const aprIntent = await jsonReq(app, "/api/approvals", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({ quoteId: qIntent.body.quote.quoteId, executionIntentId: "intent_A" }),
    });
    const badIntentSub = await jsonReq(app, "/api/batches", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({
        graph: graph5s,
        approvalId: aprIntent.body.approval.approvalId,
        quoteToken: qIntent.body.quote.quoteToken,
        idempotencyKey: "idem_intent_mismatch",
        executionIntentId: "intent_B",
        nodeIds: videoIds,
      }),
    });
    expect(badIntentSub.status).toBe(409);
    expect(badIntentSub.body.error.code).toBe("EXECUTION_INTENT_MISMATCH");

    // Approval was NOT consumed, so submitting with matching intent_A succeeds!
    const goodSub5s = await jsonReq<{ ok: true; batch: AcceptedBatch }>(app, "/api/batches", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({
        graph: graph5s,
        approvalId: aprIntent.body.approval.approvalId,
        quoteToken: qIntent.body.quote.quoteToken,
        idempotencyKey: "idem_same_key_5s_vs_8s",
        executionIntentId: "intent_A",
        nodeIds: videoIds,
        chaosMode: "enhance_fail_keep_orig",
      }),
    });
    expect(goodSub5s.status).toBe(201);
    expect(goodSub5s.body.batch.executionIntentId).toBe("intent_A");

    // 2. Same idempotencyKey + same projectId + same contentRevision + same nodeIds, BUT video 1 changed 5s -> 8s MUST return 409 IDEMPOTENCY_CONFLICT!
    const graph8s = structuredClone(graph5s);
    const v1 = graph8s.nodes.find((n) => n.id === videoIds[0])!;
    (v1.config as VideoNodeConfig).seconds = 8;
    const conflict8s = await jsonReq(app, "/api/batches", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({
        graph: graph8s,
        approvalId: aprIntent.body.approval.approvalId,
        quoteToken: qIntent.body.quote.quoteToken,
        idempotencyKey: "idem_same_key_5s_vs_8s",
        executionIntentId: "intent_A",
        nodeIds: videoIds,
      }),
    });
    expect(conflict8s.status).toBe(409);
    expect(conflict8s.body.error.code).toBe("IDEMPOTENCY_CONFLICT");

    // 3. Ledger amount conservation: settling 29,999 against a 30,000 reservation MUST throw & leave 0 residue!
    const firstJob = goodSub5s.body.batch.jobs[0]!;
    const firstRsv = firstJob.reservations[0]!;
    expect(firstRsv.weightedMs).toBe(30_000);
    expect(() =>
      store.finalizeReservation({
        tenantId: "tenant_alpha",
        batchId: goodSub5s.body.batch.batchId,
        jobId: firstJob.jobId,
        reservationId: firstRsv.reservationId,
        feeKind: firstRsv.feeKind,
        weightedMs: 29_999,
        phase: "settled",
        reason: "corrupted 1-unit short settle",
      }),
    ).toThrow(/LEDGER_CONSERVATION_AMOUNT_MISMATCH/);

    // Advance batch (enhance_fail_keep_orig): 3 origs succeed (3.00 支 settled), 1 enhance fails (0.25 支 released) -> balance 497.00 支!
    const adv = await jsonReq<{ ok: true; batch: AcceptedBatch }>(
      app,
      `/api/batches/${goodSub5s.body.batch.batchId}/advance`,
      { method: "POST", headers: ALPHA_AUTH, body: "{}" },
    );
    expect(adv.status).toBe(200);
    const enhJob = adv.body.batch.jobs.find((j) => j.nodeId === enhVid.id)!;
    const origArtifactId = enhJob.artifactIds.orig!;
    expect(origArtifactId).toBeTruthy();
    expect(enhJob.artifactIds.enhanced).toBeUndefined();
    // Real Web preview path verified!
    expect(enhJob.previewUrls?.orig).toBe("/samples/ab_orig_draft.jpg");

    const usageAfterFail = await jsonReq(app, "/api/usage", { headers: ALPHA_AUTH });
    expect(usageAfterFail.body.usage.reservedWeightedMs).toBe(0);
    expect(usageAfterFail.body.usage.settledWeightedMs).toBe(90_000); // 3.00 支
    expect(usageAfterFail.body.usage.availableUnitsDisplay).toBe("497.00");

    // 4. Standalone enhance-only retry on origArtifactId quotes EXACT 7,500 wms (0.25 支) & preserves origArtifactId!
    const enhanceSpecs = { [enhVid.id]: { sourceArtifactId: origArtifactId, enhanceMode: "4k" as const } };
    const qRetryEnh = await jsonReq<{ ok: true; quote: ServerQuote }>(app, "/api/quote", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({ graph: graph5s, nodeIds: [enhVid.id], enhanceSpecs }),
    });
    expect(qRetryEnh.status).toBe(200);
    expect(qRetryEnh.body.quote.totalWeightedMs).toBe(7_500);
    expect(qRetryEnh.body.quote.displayUnits).toBe("0.25");

    const aprRetryEnh = await jsonReq(app, "/api/approvals", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({ quoteId: qRetryEnh.body.quote.quoteId, executionIntentId: "intent_enh_retry_1" }),
    });
    const subRetryEnh = await jsonReq<{ ok: true; batch: AcceptedBatch }>(app, "/api/batches", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({
        graph: graph5s,
        approvalId: aprRetryEnh.body.approval.approvalId,
        quoteToken: qRetryEnh.body.quote.quoteToken,
        idempotencyKey: "idem_enh_retry_1",
        executionIntentId: "intent_enh_retry_1",
        nodeIds: [enhVid.id],
        enhanceSpecs,
      }),
    });
    expect(subRetryEnh.status).toBe(201);

    const advRetryEnh = await jsonReq<{ ok: true; batch: AcceptedBatch }>(
      app,
      `/api/batches/${subRetryEnh.body.batch.batchId}/advance`,
      { method: "POST", headers: ALPHA_AUTH, body: "{}" },
    );
    const retriedJob = advRetryEnh.body.batch.jobs[0]!;
    expect(retriedJob.artifactIds.orig).toBe(origArtifactId); // Original artifact ID UNCHANGED!
    expect(retriedJob.artifactIds.enhanced).toBeTruthy();
    expect(retriedJob.previewUrls?.enhanced).toBe("/samples/ab_enhanced_7b.jpg");

    const usageAfterRetry = await jsonReq(app, "/api/usage", { headers: ALPHA_AUTH });
    expect(usageAfterRetry.body.usage.availableUnitsDisplay).toBe("496.75"); // 497.00 - 0.25 = 496.75 (NEVER 495.75!)
    expect(usageAfterRetry.body.usage.settledWeightedMs).toBe(97_500);

    // 5. Production mode guard: rejects demo tokens (401) and disables /advance (404)
    const prodApp = createBffApp(store, {
      mode: "production",
      tokenTenantMap: { "sk-prod-only-token": "tenant_alpha" },
    });
    const demoInProd = await jsonReq(prodApp, "/api/usage", { headers: ALPHA_AUTH });
    expect(demoInProd.status).toBe(401);
    const advInProd = await jsonReq(prodApp, `/api/batches/${goodSub5s.body.batch.batchId}/advance`, {
      method: "POST",
      headers: { Authorization: "Bearer sk-prod-only-token", "Content-Type": "application/json" },
      body: "{}",
    });
    expect(advInProd.status).toBe(404);
    expect(advInProd.body.code).toBe("ROUTE_NOT_WHITELISTED");

    store.close();
  });

  test("Codex Round-4 P0-2 & P0-3: blocks pre-opened cross-tab overlapping quotes (in-flight AND just-completed) and prices standalone enhance strictly from immutable artifact duration/ratio", async () => {
    const store = new SqliteBffStore(":memory:");
    const app = createBffApp(store);
    const graph = createDemoClayStoryboard(1_700_000_000_000, "r4");
    const videoNodes = graph.nodes.filter((n) => n.kind === "video");
    const videoIds = videoNodes.map((n) => n.id);
    const firstVid = videoNodes[0]!;
    const enhVid = videoNodes.find((n) => (n.config as VideoNodeConfig).inlineEnhance === "4k")!;

    // --- P0-2: Tab A opens 3-clip quote & Tab B simultaneously pre-opens overlapping 1-clip quote ---
    const qTabA = await jsonReq<{ ok: true; quote: ServerQuote }>(app, "/api/quote", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({ graph, nodeIds: videoIds }),
    });
    const qTabB = await jsonReq<{ ok: true; quote: ServerQuote }>(app, "/api/quote", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({ graph, nodeIds: [firstVid.id] }),
    });
    const aprA = await jsonReq(app, "/api/approvals", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({ quoteId: qTabA.body.quote.quoteId, executionIntentId: "intent_tabA_3clips" }),
    });
    const aprB = await jsonReq(app, "/api/approvals", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({ quoteId: qTabB.body.quote.quoteId, executionIntentId: "intent_tabB_1clip" }),
    });

    // Tab A submits & drops receipt (now 1 batch, 3 running jobs, balance 496.75 支)
    const subA = await jsonReq(app, "/api/batches", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({
        graph,
        approvalId: aprA.body.approval.approvalId,
        quoteToken: qTabA.body.quote.quoteToken,
        idempotencyKey: "idem_tabA_3clips",
        executionIntentId: "intent_tabA_3clips",
        nodeIds: videoIds,
        chaosMode: "drop_receipt_after_accept",
      }),
    });
    expect(subA.status).toBe(503);

    // Tab B tries to submit its PRE-OPENED overlapping quote WHILE Tab A's job is still running -> REJECTED 409!
    const subBWhileRunning = await jsonReq(app, "/api/batches", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({
        graph,
        approvalId: aprB.body.approval.approvalId,
        quoteToken: qTabB.body.quote.quoteToken,
        idempotencyKey: "idem_tabB_1clip_while_running",
        executionIntentId: "intent_tabB_1clip",
        nodeIds: [firstVid.id],
      }),
    });
    expect(subBWhileRunning.status).toBe(409);
    expect(subBWhileRunning.body.error.code).toBe("OVERLAPPING_INFLIGHT_JOB");

    // Resolve & complete Tab A (use enhance_fail_keep_orig so we immediately chain into P0-3!)
    const resolvedA = await jsonReq<{ ok: true; found: true; batch: AcceptedBatch }>(app, "/api/jobs/resolve", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({ op: "batch", idempotencyKey: "idem_tabA_3clips" }),
    });
    const advA = await jsonReq<{ ok: true; batch: AcceptedBatch }>(
      app,
      `/api/batches/${resolvedA.body.batch.batchId}/advance`,
      { method: "POST", headers: ALPHA_AUTH, body: JSON.stringify({ chaosModeOverride: "enhance_fail_keep_orig" }) },
    );
    expect(advA.status).toBe(200);

    // EVEN AFTER Tab A finished, Tab B's pre-opened quote (`quoteCreatedAt <= batchA.createdAt`) MUST STILL BE REJECTED 409!
    const subBAfterFinish = await jsonReq(app, "/api/batches", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({
        graph,
        approvalId: aprB.body.approval.approvalId,
        quoteToken: qTabB.body.quote.quoteToken,
        idempotencyKey: "idem_tabB_1clip_after_finish",
        executionIntentId: "intent_tabB_1clip",
        nodeIds: [firstVid.id],
      }),
    });
    expect(subBAfterFinish.status).toBe(409);
    expect(subBAfterFinish.body.error.code).toBe("QUOTE_SUPERSEDED_BY_NEWER_EXECUTION");

    // Verify exact SQLite state: ONLY 1 batch, 3 jobs, balance = 497.00 支 (3.00 settled, 0.25 enhance released)!
    const usageMid = await jsonReq(app, "/api/usage", { headers: ALPHA_AUTH });
    expect(usageMid.body.usage.settledWeightedMs).toBe(90_000);
    expect(usageMid.body.usage.availableUnitsDisplay).toBe("497.00");

    // --- P0-3: Edit vid2 draft from 5s -> 8s WITHOUT regenerating -> standalone enhance on SAME 5s orig MUST bill 7,500 wms (0.25 支), NOT 12,000 wms (0.40 支)! ---
    const orig5sId = advA.body.batch.jobs.find((j) => j.nodeId === enhVid.id)!.artifactIds.orig!;
    const edited8sGraph = structuredClone(graph);
    const editedV2 = edited8sGraph.nodes.find((n) => n.id === enhVid.id)!;
    (editedV2.config as VideoNodeConfig).seconds = 8;
    edited8sGraph.contentRevision += 1;

    const specs5s = { [enhVid.id]: { sourceArtifactId: orig5sId, enhanceMode: "4k" as const } };
    const qEnhAfter8sEdit = await jsonReq<{ ok: true; quote: ServerQuote }>(app, "/api/quote", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({ graph: edited8sGraph, nodeIds: [enhVid.id], enhanceSpecs: specs5s }),
    });
    expect(qEnhAfter8sEdit.status).toBe(200);
    expect(qEnhAfter8sEdit.body.quote.totalWeightedMs).toBe(7_500);
    expect(qEnhAfter8sEdit.body.quote.displayUnits).toBe("0.25");

    const aprEnh = await jsonReq(app, "/api/approvals", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({ quoteId: qEnhAfter8sEdit.body.quote.quoteId, executionIntentId: "intent_enh_5s_locked" }),
    });
    const subEnh = await jsonReq<{ ok: true; batch: AcceptedBatch }>(app, "/api/batches", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({
        graph: edited8sGraph,
        approvalId: aprEnh.body.approval.approvalId,
        quoteToken: qEnhAfter8sEdit.body.quote.quoteToken,
        idempotencyKey: "idem_enh_5s_locked",
        executionIntentId: "intent_enh_5s_locked",
        nodeIds: [enhVid.id],
        enhanceSpecs: specs5s,
      }),
    });
    expect(subEnh.status).toBe(201);
    const advEnh = await jsonReq<{ ok: true; batch: AcceptedBatch }>(
      app,
      `/api/batches/${subEnh.body.batch.batchId}/advance`,
      { method: "POST", headers: ALPHA_AUTH, body: "{}" },
    );
    expect(advEnh.body.batch.jobs[0]!.artifactIds.orig).toBe(orig5sId);

    // Final settlement MUST be 90,000 + 7,500 = 97,500 wms (balance 496.75 支), NEVER 102,000 wms!
    const usageAfterLockedEnh = await jsonReq(app, "/api/usage", { headers: ALPHA_AUTH });
    expect(usageAfterLockedEnh.body.usage.settledWeightedMs).toBe(97_500);
    expect(usageAfterLockedEnh.body.usage.availableUnitsDisplay).toBe("496.75");

    // Now ACTUALLY regenerate an 8s original (without inline enhance) and enhance THAT new 8s artifact -> MUST bill exact 12,000 wms (0.40 支)!
    (editedV2.config as VideoNodeConfig).inlineEnhance = "none";
    edited8sGraph.contentRevision += 1;
    const qNew8s = await jsonReq<{ ok: true; quote: ServerQuote }>(app, "/api/quote", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({ graph: edited8sGraph, nodeIds: [enhVid.id] }),
    });
    const aprNew8s = await jsonReq(app, "/api/approvals", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({ quoteId: qNew8s.body.quote.quoteId, executionIntentId: "intent_regen_8s" }),
    });
    const subNew8s = await jsonReq<{ ok: true; batch: AcceptedBatch }>(app, "/api/batches", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({
        graph: edited8sGraph,
        approvalId: aprNew8s.body.approval.approvalId,
        quoteToken: qNew8s.body.quote.quoteToken,
        idempotencyKey: "idem_regen_8s",
        executionIntentId: "intent_regen_8s",
        nodeIds: [enhVid.id],
      }),
    });
    const advNew8s = await jsonReq<{ ok: true; batch: AcceptedBatch }>(
      app,
      `/api/batches/${subNew8s.body.batch.batchId}/advance`,
      { method: "POST", headers: ALPHA_AUTH, body: "{}" },
    );
    const orig8sId = advNew8s.body.batch.jobs[0]!.artifactIds.orig!;
    expect(orig8sId).not.toBe(orig5sId);

    const qEnh8sReal = await jsonReq<{ ok: true; quote: ServerQuote }>(app, "/api/quote", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({
        graph: edited8sGraph,
        nodeIds: [enhVid.id],
        enhanceSpecs: { [enhVid.id]: { sourceArtifactId: orig8sId, enhanceMode: "4k" } },
      }),
    });
    expect(qEnh8sReal.status).toBe(200);
    expect(qEnh8sReal.body.quote.totalWeightedMs).toBe(12_000);
    expect(qEnh8sReal.body.quote.displayUnits).toBe("0.40");

    store.close();
  });

  test("Codex Round-4 P1-1 & P1-2: upgrades legacy e9dce48 SQLite DB preserving in-flight 30,000 wms order & unifies master batch approval into persisted merge_jobs", async () => {
    const dir = mkdtempSync(join(tmpdir(), "deer-bff-upgrade-"));
    const dbPath = join(dir, "legacy_e9dce48.sqlite");
    const now = 1_700_000_000_000;

    try {
      // 1. Construct an AUTHENTIC legacy e9dce48 SQLite DB with 1 pending 30,000 wms batch & 1 legacy merge_jobs row!
      const legacyDb = new Database(dbPath, { create: true });
      legacyDb.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA foreign_keys = ON;
        CREATE TABLE tenants (
          tenant_id TEXT PRIMARY KEY,
          label TEXT NOT NULL,
          quota_weighted_ms INTEGER NOT NULL,
          reserved_weighted_ms INTEGER NOT NULL DEFAULT 0,
          settled_weighted_ms INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE quotes (
          quote_id TEXT PRIMARY KEY,
          quote_token TEXT NOT NULL UNIQUE,
          tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
          project_id TEXT NOT NULL,
          content_revision INTEGER NOT NULL,
          price_version TEXT NOT NULL,
          total_weighted_ms INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          payload_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE TABLE approvals (
          approval_id TEXT PRIMARY KEY,
          execution_intent_id TEXT NOT NULL,
          tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
          project_id TEXT NOT NULL,
          content_revision INTEGER NOT NULL,
          price_version TEXT NOT NULL,
          quote_id TEXT NOT NULL REFERENCES quotes(quote_id),
          quote_token TEXT NOT NULL,
          total_weighted_ms INTEGER NOT NULL,
          max_weighted_ms INTEGER NOT NULL,
          item_digests_json TEXT NOT NULL,
          item_routes_json TEXT NOT NULL,
          expires_at INTEGER NOT NULL,
          consumed INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL
        );
        CREATE TABLE batches (
          batch_id TEXT PRIMARY KEY,
          approval_id TEXT NOT NULL REFERENCES approvals(approval_id),
          execution_intent_id TEXT NOT NULL,
          tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
          project_id TEXT NOT NULL,
          idempotency_key TEXT NOT NULL,
          request_digest TEXT NOT NULL,
          price_version TEXT NOT NULL,
          chaos_mode TEXT NOT NULL DEFAULT 'normal',
          created_at INTEGER NOT NULL
        );
        CREATE TABLE jobs (
          job_id TEXT PRIMARY KEY,
          batch_id TEXT NOT NULL REFERENCES batches(batch_id),
          tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
          node_id TEXT NOT NULL,
          node_alias TEXT NOT NULL,
          op TEXT NOT NULL,
          resolved_route TEXT NOT NULL,
          resolved_model TEXT NOT NULL,
          upstream_id TEXT NOT NULL,
          status TEXT NOT NULL,
          reservations_json TEXT NOT NULL,
          artifact_ids_json TEXT NOT NULL DEFAULT '{}',
          preview_urls_json TEXT,
          error_text TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE idempotency_records (
          tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
          op TEXT NOT NULL,
          idempotency_key TEXT NOT NULL,
          request_digest TEXT NOT NULL,
          batch_id TEXT NOT NULL REFERENCES batches(batch_id),
          created_at INTEGER NOT NULL,
          PRIMARY KEY (tenant_id, op, idempotency_key)
        );
        CREATE TABLE execution_intent_records (
          tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
          execution_intent_id TEXT NOT NULL,
          request_digest TEXT NOT NULL,
          batch_id TEXT NOT NULL REFERENCES batches(batch_id),
          created_at INTEGER NOT NULL,
          PRIMARY KEY (tenant_id, execution_intent_id)
        );
        CREATE TABLE quota_ledger (
          entry_id TEXT PRIMARY KEY,
          tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
          batch_id TEXT NOT NULL,
          job_id TEXT NOT NULL,
          reservation_id TEXT NOT NULL,
          fee_kind TEXT NOT NULL,
          phase TEXT NOT NULL,
          weighted_ms INTEGER NOT NULL,
          reason TEXT NOT NULL,
          at INTEGER NOT NULL
        );
        CREATE TABLE artifact_owners (
          artifact_id TEXT PRIMARY KEY,
          tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
          media_kind TEXT NOT NULL,
          label TEXT NOT NULL,
          url TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE TABLE merge_jobs (
          merge_job_id TEXT PRIMARY KEY,
          tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
          project_id TEXT NOT NULL,
          status TEXT NOT NULL,
          clip_artifact_ids_json TEXT NOT NULL,
          audio_artifact_id TEXT,
          output_artifact_id TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
      `);

      legacyDb
        .prepare(`INSERT INTO tenants VALUES ('tenant_alpha', '旧库客户 A', ?, 30000, 0)`)
        .run(500 * UNIT_WEIGHTED_MS);
      legacyDb
        .prepare(`INSERT INTO quotes VALUES ('qt_legacy', 'qtok_legacy', 'tenant_alpha', 'proj_leg', 1, 'v1', 30000, ?, '{}', ?)`)
        .run(now + 600_000, now);
      legacyDb
        .prepare(`INSERT INTO approvals VALUES ('apr_legacy', 'intent_legacy', 'tenant_alpha', 'proj_leg', 1, 'v1', 'qt_legacy', 'qtok_legacy', 30000, 30000, '{}', '{}', ?, 1, ?)`)
        .run(now + 600_000, now);
      legacyDb
        .prepare(`INSERT INTO batches VALUES ('batch_legacy_1', 'apr_legacy', 'intent_legacy', 'tenant_alpha', 'proj_leg', 'idem_legacy_30k', 'dig_legacy', 'v1', 'normal', ?)`)
        .run(now);
      legacyDb
        .prepare(`INSERT INTO jobs VALUES ('job_legacy_1', 'batch_legacy_1', 'tenant_alpha', 'n_vid1', 'vid_1', 'video', 'omni', 'minimax-h3-omni', 'up_legacy_1', 'running', '[{"reservationId":"rsv_leg_1","feeKind":"video_base","weightedMs":30000,"phase":"reserved"}]', '{}', NULL, NULL, ?, ?)`)
        .run(now, now);
      legacyDb
        .prepare(`INSERT INTO idempotency_records VALUES ('tenant_alpha', 'batch', 'idem_legacy_30k', 'dig_legacy', 'batch_legacy_1', ?)`)
        .run(now);
      legacyDb
        .prepare(`INSERT INTO execution_intent_records VALUES ('tenant_alpha', 'intent_legacy', 'dig_legacy', 'batch_legacy_1', ?)`)
        .run(now);
      legacyDb
        .prepare(`INSERT INTO quota_ledger VALUES ('led_leg_1', 'tenant_alpha', 'batch_legacy_1', 'job_legacy_1', 'rsv_leg_1', 'video_base', 'reserved', 30000, '旧库在途预占', ?)`)
        .run(now);
      legacyDb
        .prepare(`INSERT INTO merge_jobs VALUES ('merge_legacy_1', 'tenant_alpha', 'proj_leg', 'succeeded', '["art_old_1","art_old_2"]', 'art_old_bgm', 'art_old_out', ?)`)
        .run(now);
      legacyDb.close();

      // 2. Open legacy DB with upgraded SqliteBffStore -> must migrate cleanly!
      const upgraded = new SqliteBffStore(dbPath);
      const app1 = createBffApp(upgraded);
      expect(upgraded.getSchemaVersion()).toBe(CURRENT_SCHEMA_VERSION);
      const firstInstanceId = upgraded.getLedgerInstanceId();
      expect(firstInstanceId).toMatch(/^bff_ledger_/);

      // Integrity check ok & old in-flight 30,000 wms order resolves by original idempotencyKey!
      const integrity = upgraded.db.query<{ integrity_check: string }, []>(`PRAGMA integrity_check`).get();
      expect(integrity?.integrity_check).toBe("ok");

      const legacyResolved = await jsonReq<{ ok: true; found: true; batch: AcceptedBatch }>(
        app1,
        "/api/jobs/resolve",
        {
          method: "POST",
          headers: ALPHA_AUTH,
          body: JSON.stringify({ op: "batch", idempotencyKey: "idem_legacy_30k" }),
        },
      );
      expect(legacyResolved.status).toBe(200);
      expect(legacyResolved.body.found).toBe(true);
      expect(legacyResolved.body.batch.batchId).toBe("batch_legacy_1");

      // Legacy merge row remains queryable with legacy=true and ZERO fabricated trim points!
      const legacyMerge = await jsonReq(app1, "/api/merge/jobs/merge_legacy_1", { headers: ALPHA_AUTH });
      expect(legacyMerge.status).toBe(200);
      expect(legacyMerge.body.job.legacy).toBe(true);
      expect(legacyMerge.body.job.clips).toEqual([]);
      expect(legacyMerge.body.job.legacyClipArtifactIds).toEqual(["art_old_1", "art_old_2"]);

      // 3. P1-2: On this migrated DB, generate 3 clips + duplicate clip with 0-3s & 2-5s trims + audio, then submit ONE master batch!
      const gMaster = createDemoClayStoryboard(now + 10_000, "p12");
      const vIds = gMaster.nodes.filter((n) => n.kind === "video").map((n) => n.id);
      const qV = await jsonReq<{ ok: true; quote: ServerQuote }>(app1, "/api/quote", {
        method: "POST",
        headers: ALPHA_AUTH,
        body: JSON.stringify({ graph: gMaster, nodeIds: vIds }),
      });
      const aprV = await jsonReq(app1, "/api/approvals", {
        method: "POST",
        headers: ALPHA_AUTH,
        body: JSON.stringify({ quoteId: qV.body.quote.quoteId, executionIntentId: "intent_p12_vids" }),
      });
      const subV = await jsonReq<{ ok: true; batch: AcceptedBatch }>(app1, "/api/batches", {
        method: "POST",
        headers: ALPHA_AUTH,
        body: JSON.stringify({
          graph: gMaster,
          approvalId: aprV.body.approval.approvalId,
          quoteToken: qV.body.quote.quoteToken,
          idempotencyKey: "idem_p12_vids",
          executionIntentId: "intent_p12_vids",
          nodeIds: vIds,
        }),
      });
      expect(subV.status).toBe(201);
      const advV = await jsonReq<{ ok: true; batch: AcceptedBatch }>(
        app1,
        `/api/batches/${subV.body.batch.batchId}/advance`,
        { method: "POST", headers: ALPHA_AUTH, body: "{}" },
      );

      // Build timeline with duplicate source clip (0-3s + 2-5s + 0.5s xfade) + audio track!
      const v1Job = advV.body.batch.jobs[0]!;
      const v1Orig = v1Job.artifactIds.orig!;
      gMaster.timeline.clips = [
        {
          clipId: "clip_reuse_1",
          sourceNodeId: v1Job.nodeId,
          artifactId: v1Orig,
          artifactVariant: "orig",
          label: "复用段 1",
          trimStartSec: 0,
          trimEndSec: 3,
          order: 0,
          transitionAfter: { type: "xfade", durationSec: 0.5 },
        },
        {
          clipId: "clip_reuse_2",
          sourceNodeId: v1Job.nodeId,
          artifactId: v1Orig,
          artifactVariant: "orig",
          label: "复用段 2",
          trimStartSec: 2,
          trimEndSec: 5,
          order: 1,
          transitionAfter: { type: "cut", durationSec: 0 },
        },
      ];
      gMaster.timeline.audioTrack = {
        trackId: "aud_p12",
        label: "暖冬八音盒配乐",
        startSec: 0,
        endSec: 5.5,
        volume: 0.75,
      };
      const masterNode = gMaster.nodes.find((n) => n.kind === "master")!;
      (masterNode.config as MasterNodeConfig).enhanceMode = "none";

      const qM = await jsonReq<{ ok: true; quote: ServerQuote }>(app1, "/api/quote", {
        method: "POST",
        headers: ALPHA_AUTH,
        body: JSON.stringify({ graph: gMaster, nodeIds: [masterNode.id] }),
      });
      expect(qM.status).toBe(200);
      const aprM = await jsonReq(app1, "/api/approvals", {
        method: "POST",
        headers: ALPHA_AUTH,
        body: JSON.stringify({ quoteId: qM.body.quote.quoteId, executionIntentId: "intent_p12_master" }),
      });
      const subM = await jsonReq<{ ok: true; batch: AcceptedBatch }>(app1, "/api/batches", {
        method: "POST",
        headers: ALPHA_AUTH,
        body: JSON.stringify({
          graph: gMaster,
          approvalId: aprM.body.approval.approvalId,
          quoteToken: qM.body.quote.quoteToken,
          idempotencyKey: "idem_p12_master",
          executionIntentId: "intent_p12_master",
          nodeIds: [masterNode.id],
        }),
      });
      expect(subM.status).toBe(201);
      const masterMergeJobId = subM.body.batch.jobs[0]!.mergeJobId!;
      expect(masterMergeJobId).toMatch(/^merge_/);

      await jsonReq(app1, `/api/batches/${subM.body.batch.batchId}/advance`, {
        method: "POST",
        headers: ALPHA_AUTH,
        body: "{}",
      });
      upgraded.close();

      // 4. Reopen migrated DB a SECOND time (idempotent startup + restart persistence check!)
      const reopened = new SqliteBffStore(dbPath);
      const app2 = createBffApp(reopened);
      expect(reopened.getLedgerInstanceId()).toBe(firstInstanceId);

      // Recover full timeline & unique mergeJobId by original idempotencyKey AFTER restart!
      const resolvedMergeAfterRestart = await jsonReq(app2, "/api/jobs/resolve", {
        method: "POST",
        headers: ALPHA_AUTH,
        body: JSON.stringify({ op: "merge", idempotencyKey: "idem_p12_master" }),
      });
      expect(resolvedMergeAfterRestart.status).toBe(200);
      expect(resolvedMergeAfterRestart.body.found).toBe(true);
      expect(resolvedMergeAfterRestart.body.mergeJob.mergeJobId).toBe(masterMergeJobId);
      expect(resolvedMergeAfterRestart.body.mergeJob.status).toBe("succeeded");
      expect(resolvedMergeAfterRestart.body.mergeJob.isOfflineSample).toBe(true);
      expect(resolvedMergeAfterRestart.body.mergeJob.clips).toHaveLength(2);
      expect(resolvedMergeAfterRestart.body.mergeJob.clips[0].trimEndSec).toBe(3);
      expect(resolvedMergeAfterRestart.body.mergeJob.clips[1].trimStartSec).toBe(2);
      expect(resolvedMergeAfterRestart.body.mergeJob.audioTrack.label).toBe("暖冬八音盒配乐");

      // 5. Reject unsupported future schema version without mutating file!
      reopened.db.exec(`PRAGMA user_version = 999;`);
      reopened.close();
      expect(() => new SqliteBffStore(dbPath)).toThrow(/UNSUPPORTED_SCHEMA_VERSION/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
