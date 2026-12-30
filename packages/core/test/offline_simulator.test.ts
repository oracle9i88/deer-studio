import { describe, expect, test } from "bun:test";
import { createDemoClayStoryboard, MockStudioGateway } from "../src";
import { moneyKeys } from "./moneyKeys";


describe("Offline simulator: one-click submit, idempotent recovery and no money state", () => {
  test("submits without any quote or approval, and the batch carries no money fields", () => {
    const gw = new MockStudioGateway();
    const graph = createDemoClayStoryboard(10_000);
    const res = gw.submitBatch({ graph, idempotencyKey: "idem_click_1", nodeIds: ["n_vid1", "n_vid3"], now: 10_000 });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.batch.jobs.map((j) => j.nodeId)).toEqual(["n_vid1", "n_vid3"]);
    expect(res.batch.jobs.every((j) => j.status === "queued" && j.upstreamId)).toBe(true);
    expect(moneyKeys(res.batch)).toEqual([]);
    expect(moneyKeys(gw.exportSnapshot())).toEqual([]);

    const done = gw.completeBatch(res.batch.batchId);
    expect(done?.jobs.every((j) => j.status === "succeeded" && j.artifactIds.orig)).toBe(true);
  });

  test("same key replays the same batch, a different input under that key is refused, and a second click on an in-flight node is refused", () => {
    const gw = new MockStudioGateway();
    const graph = createDemoClayStoryboard(10_000);
    const first = gw.submitBatch({ graph, idempotencyKey: "idem_a", nodeIds: ["n_vid1"], now: 10_000 });
    const replay = gw.submitBatch({ graph, idempotencyKey: "idem_a", nodeIds: ["n_vid1"], now: 20_000 });
    expect(first.ok && replay.ok).toBe(true);
    if (!first.ok || !replay.ok) return;
    expect(replay.batch.batchId).toBe(first.batch.batchId);

    const conflict = gw.submitBatch({ graph, idempotencyKey: "idem_a", nodeIds: ["n_vid3"], now: 20_000 });
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) expect(conflict.error.code).toBe("IDEMPOTENCY_CONFLICT");

    // A double click arrives with a fresh key while the first job is still queued.
    const overlap = gw.submitBatch({ graph, idempotencyKey: "idem_b", nodeIds: ["n_vid1"], now: 20_000 });
    expect(overlap.ok).toBe(false);
    if (!overlap.ok) {
      expect(overlap.error.code).toBe("OVERLAPPING_INFLIGHT_JOB");
      expect(overlap.error.existingBatchId).toBe(first.batch.batchId);
    }

    // Once it finished, regenerating the same node is allowed.
    gw.completeBatch(first.batch.batchId);
    const again = gw.submitBatch({ graph, idempotencyKey: "idem_c", nodeIds: ["n_vid1"], now: 30_000 });
    expect(again.ok).toBe(true);
    if (again.ok) expect(again.batch.batchId).not.toBe(first.batch.batchId);
  });

  test("a lost receipt is recovered by key, even after a reload from the persisted snapshot", () => {
    const gw = new MockStudioGateway();
    const graph = createDemoClayStoryboard(10_000);
    const dropped = gw.submitBatch({
      graph,
      idempotencyKey: "idem_lost",
      executionIntentId: "intent_shared",
      nodeIds: ["n_vid1"],
      now: 10_000,
      chaosMode: "drop_receipt_after_accept",
    });
    expect(dropped.ok).toBe(false);
    if (dropped.ok) return;
    expect(dropped.error.code).toBe("RECEIPT_DROPPED_SIMULATED");
    expect(dropped.error.existingBatchId).toBeTruthy();

    const reloaded = new MockStudioGateway();
    reloaded.importSnapshot(gw.exportSnapshot());
    expect(reloaded.instanceId).toBe(gw.instanceId);

    const resolved = reloaded.resolveByIdempotency({ op: "batch", idempotencyKey: "idem_lost" });
    expect(resolved.found).toBe(true);
    if (!resolved.found) return;
    expect(resolved.batch.batchId).toBe(dropped.error.existingBatchId!);

    // Another tab sharing the execution intent gets the same batch, not a second one.
    const otherTab = reloaded.submitBatch({
      graph,
      idempotencyKey: "idem_other_tab",
      executionIntentId: "intent_shared",
      nodeIds: ["n_vid1"],
      now: 11_000,
    });
    expect(otherTab.ok).toBe(true);
    if (otherTab.ok) expect(otherTab.batch.batchId).toBe(resolved.batch.batchId);

    expect(reloaded.resolveByIdempotency({ op: "batch", idempotencyKey: "never_sent" }).found).toBe(false);
  });

  test("partial failure keeps the successful jobs, and a failed enhancement keeps the original", () => {
    const gw = new MockStudioGateway();
    const graph = createDemoClayStoryboard(10_000);
    const res = gw.submitBatch({ graph, idempotencyKey: "idem_partial", nodeIds: ["n_vid1", "n_vid3"], now: 10_000 });
    if (!res.ok) throw new Error(res.error.message);
    const partial = gw.completeBatch(res.batch.batchId, "partial_batch_fail")!;
    expect(partial.jobs[0]!.status).toBe("succeeded");
    expect(partial.jobs[0]!.artifactIds.orig).toBeTruthy();
    expect(partial.jobs[1]!.status).toBe("failed");
    expect(partial.jobs[1]!.error).toBeTruthy();

    // n_vid2 has inline enhancement switched on in the demo.
    const enh = gw.submitBatch({ graph, idempotencyKey: "idem_enh", nodeIds: ["n_vid2"], now: 20_000 });
    if (!enh.ok) throw new Error(enh.error.message);
    expect(enh.batch.jobs[0]!.enhanceMode).not.toBe("none");
    const kept = gw.completeBatch(enh.batch.batchId, "enhance_fail_keep_orig")!;
    expect(kept.jobs[0]!.status).toBe("succeeded");
    expect(kept.jobs[0]!.artifactIds.orig).toBeTruthy();
    expect(kept.jobs[0]!.artifactIds.enhanced).toBeUndefined();
    expect(kept.jobs[0]!.error).toContain("精修");
  });

  test("standalone enhance needs a real original artifact and never regenerates it", () => {
    const gw = new MockStudioGateway();
    const graph = createDemoClayStoryboard(10_000);
    const missing = gw.submitBatch({
      graph,
      idempotencyKey: "idem_enh_missing",
      nodeIds: ["n_vid1"],
      enhanceSpecs: { n_vid1: { sourceArtifactId: "art_orig_nope", enhanceMode: "4k" } },
      now: 10_000,
    });
    expect(missing.ok).toBe(false);

    const gen = gw.submitBatch({ graph, idempotencyKey: "idem_gen", nodeIds: ["n_vid1"], now: 10_000 });
    if (!gen.ok) throw new Error(gen.error.message);
    const origId = gw.completeBatch(gen.batch.batchId)!.jobs[0]!.artifactIds.orig!;

    const enh = gw.submitBatch({
      graph,
      idempotencyKey: "idem_enh_ok",
      nodeIds: ["n_vid1"],
      enhanceSpecs: { n_vid1: { sourceArtifactId: origId, enhanceMode: "4k" } },
      now: 20_000,
    });
    if (!enh.ok) throw new Error(enh.error.message);
    expect(enh.batch.jobs[0]!.op).toBe("enhance");
    const done = gw.completeBatch(enh.batch.batchId)!;
    expect(done.jobs[0]!.artifactIds.orig).toBe(origId);
    expect(done.jobs[0]!.artifactIds.enhanced).toBeTruthy();
  });

  test("a version-1 snapshot (with tenants, quotes and fees) migrates into the single workspace", () => {
    const legacy = {
      version: 1,
      instanceId: "local_demo_legacy",
      tenants: [{ tenantId: "tenant_alpha", quotaWeightedMs: 15_000_000 }],
      quotes: [{ quoteId: "q1", totalWeightedMs: 30_000 }],
      approvals: [{ approvalId: "apr1" }],
      ledger: [{ entryId: "l1", weightedMs: 30_000, phase: "settled" }],
      batches: [
        {
          batchId: "bat_legacy",
          tenantId: "tenant_alpha",
          approvalId: "apr1",
          executionIntentId: "intent_legacy",
          projectId: "deer_demo_alpha",
          idempotencyKey: "idem_legacy",
          requestDigest: "d1",
          priceVersion: "2026-12-27.v1.7",
          createdAt: 1,
          jobs: [
            {
              jobId: "h3_video_1",
              upstreamId: "up_1",
              nodeId: "n_vid2",
              nodeAlias: "vid2",
              op: "video",
              status: "succeeded",
              resolvedRoute: "cinema",
              resolvedModel: "minimax-h3-cinema",
              reservations: [{ feeKind: "base" }, { feeKind: "enhance", phase: "settled" }],
              weightedMs: 37_500,
              artifactIds: { orig: "art_orig_1", enhanced: "art_enh_1" },
            },
          ],
        },
      ],
      idempotencyIndex: [{ key: "tenant_alpha::batch::idem_legacy", batchId: "bat_legacy", requestDigest: "d1" }],
      intentIndex: [{ key: "tenant_alpha::intent_legacy", batchId: "bat_legacy", requestDigest: "d1" }],
      artifactOwners: [
        { artifactId: "art_orig_1", tenantId: "tenant_alpha", mediaKind: "video", variant: "orig", durationSec: 5 },
      ],
    };
    const gw = new MockStudioGateway();
    gw.importSnapshot(legacy);
    expect(gw.instanceId).toBe("local_demo_legacy");
    const resolved = gw.resolveByIdempotency({ op: "batch", idempotencyKey: "idem_legacy" });
    expect(resolved.found).toBe(true);
    if (!resolved.found) return;
    expect(resolved.batch.jobs[0]!.enhanceMode).not.toBe("none");
    expect(resolved.batch.jobs[0]!.artifactIds.enhanced).toBe("art_enh_1");
    expect(moneyKeys(gw.exportSnapshot())).toEqual([]);
  });
});
