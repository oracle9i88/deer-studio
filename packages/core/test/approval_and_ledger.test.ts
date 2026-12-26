import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { createDemoClayStoryboard, MockStudioGateway, UNIT_WEIGHTED_MS } from "../src";

describe("Mandatory approval, idempotent receipt recovery, exclusive ledger and tenant isolation", () => {
  test("Rejects missing approval, tampered input, stale contentRevision, wrong tenant, and expired quote", () => {
    const gw = new MockStudioGateway();
    const graph = createDemoClayStoryboard(10_000);

    const qRes = gw.createQuote({ graph, nodeIds: ["n_vid1"], tenantId: "tenant_alpha", now: 10_000, ttlMs: 60_000 });
    expect(qRes.ok).toBe(true);
    if (!qRes.ok) return;

    // 1. Quote-only without approvalId -> 403 APPROVAL_REQUIRED
    const noApr = gw.submitBatch({
      graph,
      tenantId: "tenant_alpha",
      approvalId: "",
      quoteToken: qRes.quote.quoteToken,
      idempotencyKey: "idem_1",
      nodeIds: ["n_vid1"],
      now: 10_500,
    });
    expect(noApr.ok).toBe(false);
    if (!noApr.ok) expect(noApr.error.code).toBe("APPROVAL_REQUIRED");

    const aprRes = gw.approveQuote({ quoteId: qRes.quote.quoteId, tenantId: "tenant_alpha", now: 10_500 });
    expect(aprRes.ok).toBe(true);
    if (!aprRes.ok) return;

    // 2. Wrong tenant -> 403 APPROVAL_TENANT_MISMATCH
    const wrongTenant = gw.submitBatch({
      graph,
      tenantId: "tenant_beta",
      approvalId: aprRes.approval.approvalId,
      quoteToken: qRes.quote.quoteToken,
      idempotencyKey: "idem_2",
      nodeIds: ["n_vid1"],
      now: 11_000,
    });
    expect(wrongTenant.ok).toBe(false);
    if (!wrongTenant.ok) expect(wrongTenant.error.code).toBe("APPROVAL_TENANT_MISMATCH");

    // 3. Expired approval -> 410 APPROVAL_EXPIRED
    const expired = gw.submitBatch({
      graph,
      tenantId: "tenant_alpha",
      approvalId: aprRes.approval.approvalId,
      quoteToken: qRes.quote.quoteToken,
      idempotencyKey: "idem_3",
      nodeIds: ["n_vid1"],
      now: 80_000,
    });
    expect(expired.ok).toBe(false);
    if (!expired.ok) expect(expired.error.code).toBe("APPROVAL_EXPIRED");

    // 4. Changed input (editing upstream kf_02 preview) -> 409 APPROVAL_INPUT_CHANGED
    const mutated = structuredClone(graph);
    mutated.nodes.find((n) => n.id === "n_kf2")!.previewUrl = "/samples/shot_04_candle_finale.jpg";
    const changed = gw.submitBatch({
      graph: mutated,
      tenantId: "tenant_alpha",
      approvalId: aprRes.approval.approvalId,
      quoteToken: qRes.quote.quoteToken,
      idempotencyKey: "idem_4",
      nodeIds: ["n_vid1"],
      now: 11_500,
    });
    expect(changed.ok).toBe(false);
    if (!changed.ok) expect(changed.error.code).toBe("APPROVAL_INPUT_CHANGED");
  });

  test("Multi-tab duplicate approval submission with different idempotency keys creates ONLY ONE batch & reservation", () => {
    const gw = new MockStudioGateway();
    const graph = createDemoClayStoryboard(10_000);
    const q = gw.createQuote({ graph, nodeIds: ["n_vid1"], tenantId: "tenant_alpha", now: 10_000 });
    expect(q.ok).toBe(true);
    if (!q.ok) return;
    const apr = gw.approveQuote({ quoteId: q.quote.quoteId, tenantId: "tenant_alpha", now: 10_100 });
    expect(apr.ok).toBe(true);
    if (!apr.ok) return;

    const tab1 = gw.submitBatch({
      graph,
      tenantId: "tenant_alpha",
      approvalId: apr.approval.approvalId,
      quoteToken: q.quote.quoteToken,
      idempotencyKey: "tab_1_key",
      nodeIds: ["n_vid1"],
      now: 10_200,
    });
    const tab2 = gw.submitBatch({
      graph,
      tenantId: "tenant_alpha",
      approvalId: apr.approval.approvalId,
      quoteToken: q.quote.quoteToken,
      idempotencyKey: "tab_2_key",
      nodeIds: ["n_vid1"],
      now: 10_205,
    });
    expect(tab1.ok && tab2.ok).toBe(true);
    if (!tab1.ok || !tab2.ok) return;
    expect(tab1.batch.batchId).toBe(tab2.batch.batchId);
    expect(gw.getTenantUsage("tenant_alpha").reservedWeightedMs).toBe(30_000); // Reserved ONCE
  });

  test("Receipt lost after accept: resolves original batch even AFTER quote expiry with zero extra reservation", () => {
    const gw = new MockStudioGateway();
    const graph = createDemoClayStoryboard(10_000);
    const q = gw.createQuote({ graph, nodeIds: ["n_vid1"], tenantId: "tenant_alpha", now: 10_000, ttlMs: 5_000 });
    expect(q.ok).toBe(true);
    if (!q.ok) return;
    const apr = gw.approveQuote({ quoteId: q.quote.quoteId, tenantId: "tenant_alpha", now: 10_100 });
    expect(apr.ok).toBe(true);
    if (!apr.ok) return;

    // Network drops right after gateway commits batch & reservation
    const dropped = gw.submitBatch({
      graph,
      tenantId: "tenant_alpha",
      approvalId: apr.approval.approvalId,
      quoteToken: q.quote.quoteToken,
      idempotencyKey: "intent_lost_receipt",
      nodeIds: ["n_vid1"],
      now: 10_200,
      chaosMode: "drop_receipt_after_accept",
    });
    expect(dropped.ok).toBe(false);
    if (!dropped.ok) expect(dropped.error.code).toBe("RECEIPT_DROPPED_SIMULATED");
    expect(gw.getTenantUsage("tenant_alpha").reservedWeightedMs).toBe(30_000);

    // 10 minutes later (quote expired!), client resolves via whitelist resolveByIdempotency
    const resolved = gw.resolveByIdempotency({
      tenantId: "tenant_alpha",
      op: "batch",
      idempotencyKey: "intent_lost_receipt",
    });
    expect(resolved.found).toBe(true);
    if (!resolved.found) return;
    expect(resolved.batch.jobs[0]!.upstreamId).toBeTruthy();

    // Retrying with same idempotencyKey + SAME payload returns same batch even after expiry
    const retrySame = gw.submitBatch({
      graph,
      tenantId: "tenant_alpha",
      approvalId: apr.approval.approvalId,
      quoteToken: q.quote.quoteToken,
      idempotencyKey: "intent_lost_receipt",
      nodeIds: ["n_vid1"],
      now: 900_000,
    });
    expect(retrySame.ok).toBe(true);
    if (retrySame.ok) expect(retrySame.batch.batchId).toBe(resolved.batch.batchId);
    expect(gw.getTenantUsage("tenant_alpha").reservedWeightedMs).toBe(30_000); // Zero double reserve

    // Same idempotencyKey with DIFFERENT input rejected with 409 IDEMPOTENCY_CONFLICT
    const retryDiff = gw.submitBatch({
      graph,
      tenantId: "tenant_alpha",
      approvalId: apr.approval.approvalId,
      quoteToken: q.quote.quoteToken,
      idempotencyKey: "intent_lost_receipt",
      nodeIds: ["n_vid3"],
      now: 900_000,
    });
    expect(retryDiff.ok).toBe(false);
    if (!retryDiff.ok) expect(retryDiff.error.code).toBe("IDEMPOTENCY_CONFLICT");
  });

  test("Partial failure & enhance-fail-keep-orig split settlement + exclusive terminal ledger invariant", () => {
    const gw = new MockStudioGateway();
    const graph = createDemoClayStoryboard(10_000);
    // n_vid2 has inlineEnhance: "4k" (base 30,000 + enhance 7,500 = 37,500)
    const q = gw.createQuote({ graph, nodeIds: ["n_vid2"], tenantId: "tenant_alpha", now: 10_000 });
    expect(q.ok).toBe(true);
    if (!q.ok) return;
    expect(q.quote.totalWeightedMs).toBe(37_500);
    const apr = gw.approveQuote({ quoteId: q.quote.quoteId, tenantId: "tenant_alpha", now: 10_100 });
    expect(apr.ok).toBe(true);
    if (!apr.ok) return;

    const sub = gw.submitBatch({
      graph,
      tenantId: "tenant_alpha",
      approvalId: apr.approval.approvalId,
      quoteToken: q.quote.quoteToken,
      idempotencyKey: "enh_split_test",
      nodeIds: ["n_vid2"],
      now: 10_200,
    });
    expect(sub.ok).toBe(true);
    if (!sub.ok) return;

    const done = gw.completeBatch(sub.batch.batchId, "enhance_fail_keep_orig", 12_000)!;
    const job = done.jobs[0]!;
    expect(job.artifactIds.orig).toBeTruthy();
    expect(job.artifactIds.enhanced).toBeUndefined();
    expect(gw.getTenantUsage("tenant_alpha").settledWeightedMs).toBe(30_000);
    expect(gw.getTenantUsage("tenant_alpha").reservedWeightedMs).toBe(0);

    // Late conflicting callbacks MUST be blocked (settled XOR released)
    const baseRes = job.reservations.find((r) => r.feeKind === "video_base")!;
    const enhRes = job.reservations.find((r) => r.feeKind === "enhance")!;
    const lateRelease = gw.transitionReservation("tenant_alpha", job.jobId, baseRes, "released", 15_000);
    const lateSettle = gw.transitionReservation("tenant_alpha", job.jobId, enhRes, "settled", 15_000);
    expect(lateRelease.applied).toBe(false);
    expect(lateSettle.applied).toBe(false);
    expect(gw.getTenantUsage("tenant_alpha").settledWeightedMs).toBe(30_000);
  });

  test("SQLite partial unique index enforces exclusive settled/released terminal outcome", () => {
    const db = new Database(":memory:");
    db.exec(`
      CREATE TABLE quota_ledger (
        entry_id INTEGER PRIMARY KEY AUTOINCREMENT,
        reservation_id TEXT NOT NULL,
        phase TEXT NOT NULL CHECK (phase IN ('reserved', 'settled', 'released')),
        weighted_ms INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX one_outcome_per_reservation
      ON quota_ledger(reservation_id)
      WHERE phase IN ('settled', 'released');
    `);
    db.run("INSERT INTO quota_ledger(reservation_id, phase, weighted_ms) VALUES (?, ?, ?)", ["r1", "reserved", 30_000]);
    db.run("INSERT INTO quota_ledger(reservation_id, phase, weighted_ms) VALUES (?, ?, ?)", ["r1", "settled", 30_000]);
    expect(() =>
      db.run("INSERT INTO quota_ledger(reservation_id, phase, weighted_ms) VALUES (?, ?, ?)", ["r1", "released", 30_000]),
    ).toThrow();
    db.close();
  });

  test("Cross-tenant merge artifact check rejects mixed tenant artifacts with uniform error", () => {
    const gw = new MockStudioGateway();
    const gA = createDemoClayStoryboard(10_000);
    const gB = createDemoClayStoryboard(10_000);

    const qA = gw.createQuote({ graph: gA, nodeIds: ["n_kf1"], tenantId: "tenant_alpha", now: 10_000 });
    const qB = gw.createQuote({ graph: gB, nodeIds: ["n_kf1"], tenantId: "tenant_beta", now: 10_000 });
    expect(qA.ok && qB.ok).toBe(true);
    if (!qA.ok || !qB.ok) return;

    const aA = gw.approveQuote({ quoteId: qA.quote.quoteId, tenantId: "tenant_alpha", now: 10_100 });
    const aB = gw.approveQuote({ quoteId: qB.quote.quoteId, tenantId: "tenant_beta", now: 10_100 });
    if (!aA.ok || !aB.ok) return;

    const sA = gw.submitBatch({
      graph: gA,
      tenantId: "tenant_alpha",
      approvalId: aA.approval.approvalId,
      quoteToken: qA.quote.quoteToken,
      idempotencyKey: "a_1",
      nodeIds: ["n_kf1"],
      now: 10_200,
    });
    const sB = gw.submitBatch({
      graph: gB,
      tenantId: "tenant_beta",
      approvalId: aB.approval.approvalId,
      quoteToken: qB.quote.quoteToken,
      idempotencyKey: "b_1",
      nodeIds: ["n_kf1"],
      now: 10_200,
    });
    if (!sA.ok || !sB.ok) return;
    const dA = gw.completeBatch(sA.batch.batchId)!;
    const dB = gw.completeBatch(sB.batch.batchId)!;

    const artA = dA.jobs[0]!.artifactIds.orig!;
    const artB = dB.jobs[0]!.artifactIds.orig!;

    expect(gw.verifyArtifactAccess("tenant_alpha", [artA]).ok).toBe(true);
    const mixed = gw.verifyArtifactAccess("tenant_alpha", [artA, artB]);
    expect(mixed.ok).toBe(false);
    if (!mixed.ok) expect(mixed.code).toBe("MEDIA_UNAVAILABLE");

    // Nonexistent artifact returns the exact same error code (anti-enumeration)
    const missing = gw.verifyArtifactAccess("tenant_alpha", ["art_does_not_exist"]);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.code).toBe("MEDIA_UNAVAILABLE");

    // Sanity check remaining tenant_beta balance (30 支 - 0.10 支 ref image = 29.90 支)
    expect(gw.getTenantUsage("tenant_beta").availableWeightedMs).toBe(30 * UNIT_WEIGHTED_MS - 3_000);
  });

  test("Rejects changed priceVersion even at identical amount, deduplicates cross-tab same executionIntentId, and survives snapshot reload", () => {
    const gw1 = new MockStudioGateway();
    const graph = createDemoClayStoryboard(10_000);

    // 1. PriceVersion change with same amount MUST reject new submission (Codex Round-2 P0 #2!)
    const qOld = gw1.createQuote({ graph, nodeIds: ["n_vid1"], tenantId: "tenant_alpha", now: 10_000 });
    expect(qOld.ok).toBe(true);
    if (!qOld.ok) return;
    const aprOld = gw1.approveQuote({ quoteId: qOld.quote.quoteId, tenantId: "tenant_alpha", now: 10_100 });
    if (!aprOld.ok) return;
    gw1.capabilities.priceVersion = "2026-12-27.v1.8-revised";
    const rejectedPv = gw1.submitBatch({
      graph,
      tenantId: "tenant_alpha",
      approvalId: aprOld.approval.approvalId,
      quoteToken: qOld.quote.quoteToken,
      idempotencyKey: "pv_change_key",
      nodeIds: ["n_vid1"],
      now: 10_200,
    });
    expect(rejectedPv.ok).toBe(false);
    if (!rejectedPv.ok) expect(rejectedPv.error.code).toBe("APPROVAL_INPUT_CHANGED");

    // 2. Two tabs with SEPARATE quotes/approvals sharing the SAME executionIntentId produce ONLY ONE batch!
    const qTab1 = gw1.createQuote({ graph, nodeIds: ["n_vid1"], tenantId: "tenant_alpha", now: 11_000 });
    const qTab2 = gw1.createQuote({ graph, nodeIds: ["n_vid1"], tenantId: "tenant_alpha", now: 11_005 });
    if (!qTab1.ok || !qTab2.ok) return;
    const sharedIntent = "intent_shared_between_tabs";
    const aTab1 = gw1.approveQuote({ quoteId: qTab1.quote.quoteId, tenantId: "tenant_alpha", executionIntentId: sharedIntent, now: 11_010 });
    const aTab2 = gw1.approveQuote({ quoteId: qTab2.quote.quoteId, tenantId: "tenant_alpha", executionIntentId: sharedIntent, now: 11_015 });
    if (!aTab1.ok || !aTab2.ok) return;

    const r1 = gw1.submitBatch({
      graph,
      tenantId: "tenant_alpha",
      approvalId: aTab1.approval.approvalId,
      quoteToken: qTab1.quote.quoteToken,
      idempotencyKey: "idem_tab_a",
      executionIntentId: sharedIntent,
      nodeIds: ["n_vid1"],
      now: 11_020,
      chaosMode: "drop_receipt_after_accept",
    });
    expect(r1.ok).toBe(false); // Receipt dropped AFTER accept!

    // Simulate full browser reload into a brand-new gateway instance from persisted snapshot!
    const snap = gw1.exportSnapshot();
    const gwReloaded = new MockStudioGateway();
    gwReloaded.capabilities.priceVersion = gw1.capabilities.priceVersion;
    gwReloaded.importSnapshot(snap);

    // Tab 2 submits with its OWN approvalId & idempotencyKey but SAME executionIntentId -> returns Tab 1's batch with ZERO extra reserve!
    const r2 = gwReloaded.submitBatch({
      graph,
      tenantId: "tenant_alpha",
      approvalId: aTab2.approval.approvalId,
      quoteToken: qTab2.quote.quoteToken,
      idempotencyKey: "idem_tab_b",
      executionIntentId: sharedIntent,
      nodeIds: ["n_vid1"],
      now: 11_030,
    });
    expect(r2.ok).toBe(true);
    expect(gwReloaded.getTenantUsage("tenant_alpha").reservedWeightedMs).toBe(30_000); // Reserved ONCE across reload + 2 tabs!

    // Resolve by Tab 1's lost-receipt key STILL finds the exact same batch even after reload!
    const resolved = gwReloaded.resolveByIdempotency({
      tenantId: "tenant_alpha",
      op: "batch",
      idempotencyKey: "idem_tab_a",
    });
    expect(resolved.found).toBe(true);
    if (resolved.found && r2.ok) {
      expect(resolved.batch.batchId).toBe(r2.batch.batchId);
    }
  });
});
