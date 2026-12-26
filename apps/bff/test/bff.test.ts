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
import { SqliteBffStore } from "../src/sqliteLedger";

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

    // Reusing consumed approval with brand-new intent & idempotencyKey MUST fail 409!
    const reuse = await jsonReq(app, "/api/batches", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({
        graph,
        approvalId: apr1.body.approval.approvalId,
        quoteToken: q1.body.quote.quoteToken,
        idempotencyKey: "idem_reuse_attempt",
        executionIntentId: "exec_brand_new_intent",
        nodeIds: videoIds,
      }),
    });
    expect(reuse.status).toBe(409);
    expect(reuse.body.error.code).toBe("APPROVAL_ALREADY_CONSUMED");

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

    // Same-tenant merge succeeds
    const okMerge = await jsonReq(app, "/api/merge/jobs", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({
        projectId: graphA.projectId,
        clips: [{ artifactId: artA, trimStartSec: 0, trimEndSec: 5 }],
      }),
    });
    expect(okMerge.status).toBe(201);
    expect(okMerge.body.job.outputArtifactId).toBeTruthy();

    // Cross-tenant mixed merge returns IDENTICAL 404 MEDIA_UNAVAILABLE as missing artifact!
    const crossMerge = await jsonReq(app, "/api/merge/jobs", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({
        projectId: graphA.projectId,
        clips: [
          { artifactId: artA, trimStartSec: 0, trimEndSec: 5 },
          { artifactId: artB, trimStartSec: 0, trimEndSec: 5 },
        ],
      }),
    });
    const missingMerge = await jsonReq(app, "/api/merge/jobs", {
      method: "POST",
      headers: ALPHA_AUTH,
      body: JSON.stringify({
        projectId: graphA.projectId,
        clips: [
          { artifactId: artA, trimStartSec: 0, trimEndSec: 5 },
          { artifactId: "art_does_not_exist", trimStartSec: 0, trimEndSec: 5 },
        ],
      }),
    });
    expect(crossMerge.status).toBe(404);
    expect(missingMerge.status).toBe(404);
    expect(crossMerge.body).toEqual(missingMerge.body);
    expect(crossMerge.body.code).toBe("MEDIA_UNAVAILABLE");

    store.close();
  });
});
