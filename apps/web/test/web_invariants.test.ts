import { describe, expect, test } from "bun:test";
import { createDemoClayStoryboard, sha256Hex, validateAndApplyPlanOps } from "@deer-studio/core";
import { makeContentAddressedAssetId } from "../src/lib/assetStore";
import type { StoredRunRow } from "../src/lib/db";
import { deriveNodeEnhanceStatus } from "../src/lib/enhanceStatus";
import {
  evaluateLedgerAffinityForReconcile,
  resolveModeWhenHealthFails,
} from "../src/lib/ledgerAffinity";
import { applySemanticUndoDelta, computeProposalUndoDelta } from "../src/lib/projectTx";

describe("Deer Studio Web Invariants (Content-Addressed Assets & Semantic Proposal Undo)", () => {
  test("Two bundles reusing the same artifactId with different image bytes map to distinct immutable content-addressed keys", async () => {
    const bytesA = new TextEncoder().encode("bundle-A-first-shot-original-jpeg-bytes");
    const bytesB = new TextEncoder().encode("bundle-B-first-shot-modified-jpeg-bytes");
    const shaA = await sha256Hex(bytesA);
    const shaB = await sha256Hex(bytesB);
    expect(shaA).not.toBe(shaB);

    const keyA = makeContentAddressedAssetId("tenant_alpha", shaA);
    const keyB = makeContentAddressedAssetId("tenant_alpha", shaB);
    const keyBetaSameBytes = makeContentAddressedAssetId("tenant_beta", shaA);

    expect(keyA).not.toBe(keyB);
    expect(keyA).not.toBe(keyBetaSameBytes);
    expect(keyA).toBe(`cas_tenant_alpha_${shaA}`);
  });

  test("Semantic proposal undo reverses ONLY the proposal while preserving subsequent manual timeline clips & monotonically incrementing revision", () => {
    const g1 = createDemoClayStoryboard(1_700_000_000_000, "undo");
    expect(g1.contentRevision).toBe(1);
    expect(g1.timeline.clips).toHaveLength(3);

    // 1. Apply director proposal (r1 -> r2): adds 1 new keyframe & 1 new video + connecting edge
    const applied = validateAndApplyPlanOps(
      g1,
      {
        baseRevision: g1.contentRevision,
        ops: [
          { op: "create", alias: "kf_prop", kind: "image", title: "提案关键帧", ratio: "16:9", prompt: "test" },
          { op: "create", alias: "vid_prop", kind: "video", title: "提案视频", seconds: 5, ratio: "16:9", tier: "fast", prompt: "test" },
          { op: "connect", from: "kf_prop", to: "vid_prop", port: "firstFrame" },
        ],
      },
      1_700_000_001_000,
    );
    expect(applied.ok).toBe(true);
    const g2 = applied.nextGraph!;
    expect(g2.contentRevision).toBe(2);
    const delta = computeProposalUndoDelta(g1, g2);
    expect(delta.addedNodeIds).toHaveLength(2);
    expect(delta.addedEdgeIds).toHaveLength(1);

    // 2. User manually adds a 4th timeline clip AND attaches audio track (r2 -> r3)
    const g3 = structuredClone(g2);
    const firstClip = g3.timeline.clips[0]!;
    g3.timeline.clips.push({
      ...structuredClone(firstClip),
      clipId: "clip_manual_4th",
      label: "手工复用第 4 段",
      trimStartSec: 1,
      trimEndSec: 4,
      order: 3,
      transitionAfter: { type: "cut", durationSec: 0 },
    });
    g3.timeline.audioTrack = {
      trackId: "aud_manual_1",
      label: "手工挂载配乐",
      startSec: 0,
      endSec: 14,
      volume: 0.8,
    };
    g3.revision += 1;
    g3.contentRevision += 1;
    expect(g3.contentRevision).toBe(3);
    expect(g3.timeline.clips).toHaveLength(4);

    // 3. Semantic undo MUST remove ONLY proposal nodes/edges, KEEP manual 4th clip + audioTrack, and increment r3 -> r4!
    const g4 = applySemanticUndoDelta(g3, delta, 1_700_000_002_000);
    expect(g4.contentRevision).toBe(4); // Strictly monotonic (NEVER rolled back to r1!)
    expect(g4.revision).toBe(g3.revision + 1);
    expect(g4.nodes.some((n) => n.alias === "kf_prop" || n.alias === "vid_prop")).toBe(false);
    expect(g4.nodes.length).toBe(g1.nodes.length);
    expect(g4.timeline.clips).toHaveLength(4); // Manual 4th clip preserved!
    expect(g4.timeline.clips.some((c) => c.clipId === "clip_manual_4th")).toBe(true);
    expect(g4.timeline.audioTrack?.trackId).toBe("aud_manual_1"); // Manual audio preserved!
  });

  test("Codex P2: Shared enhance status helper cleanly separates sample_demo, running, failed, pending_unknown, unrequested, and completed", () => {
    const g = createDemoClayStoryboard(1_700_000_000_000, "p2");
    const vid2 = g.nodes.find((n) => n.kind === "video" && n.enhancedPreviewUrl)!;
    const vid1 = g.nodes.find((n) => n.kind === "video" && !n.enhancedPreviewUrl)!;

    // 1. Fresh project (0 runs): vid2 with demo previewUrl + enhancedPreviewUrl MUST be `sample_demo`, NEVER `completed`!
    const freshV2 = deriveNodeEnhanceStatus({ node: vid2, runs: [], projectId: g.projectId });
    expect(freshV2.state).toBe("sample_demo");
    expect(freshV2.shortLabel).toContain("示例");

    // 2. Real failed enhance followed by an active running standalone enhance retry:
    //    MUST report `running` (NEVER stale `failed`!) while keeping original artifactId visible!
    const failedRun: StoredRunRow = {
      runId: "run_failed_1",
      projectId: g.projectId,
      nodeId: vid2.id,
      nodeAlias: vid2.alias,
      op: "video",
      intentId: "intent_1",
      idempotencyKey: "idem_1",
      tenantId: "tenant_alpha",
      inputDigest: "d1",
      inputRevision: 1,
      resolvedRoute: "omni",
      resolvedModel: "minimax-h3-omni",
      quotedWeightedMs: 37_500,
      reservations: [
        { reservationId: "r1", feeKind: "video_base", weightedMs: 30_000, phase: "settled" },
        { reservationId: "r2", feeKind: "enhance", weightedMs: 7_500, phase: "released" },
      ],
      status: "succeeded",
      progress: 100,
      artifactIds: { orig: "art_orig_5s_v2" },
      error: "原片生成成功并已保留；精修阶段失败，精修费用已单独释放退回。",
      createdAt: 1000,
      updatedAt: 1000,
    };
    vid2.activeRunId = failedRun.runId;
    vid2.enhancedPreviewUrl = undefined;

    const failedState = deriveNodeEnhanceStatus({ node: vid2, runs: [failedRun], projectId: g.projectId });
    expect(failedState.state).toBe("failed");
    expect(failedState.origArtifactId).toBe("art_orig_5s_v2");

    const runningRetry: StoredRunRow = {
      ...failedRun,
      runId: "run_retry_2",
      op: "enhance",
      intentId: "intent_2",
      idempotencyKey: "idem_2",
      quotedWeightedMs: 7_500,
      reservations: [{ reservationId: "r3", feeKind: "enhance", weightedMs: 7_500, phase: "reserved" }],
      status: "running",
      progress: 45,
      artifactIds: { orig: "art_orig_5s_v2" },
      error: undefined,
      createdAt: 2000,
      updatedAt: 2000,
    };
    const runningState = deriveNodeEnhanceStatus({
      node: vid2,
      runs: [failedRun, runningRetry],
      projectId: g.projectId,
    });
    expect(runningState.state).toBe("running");
    expect(runningState.origArtifactId).toBe("art_orig_5s_v2");
    expect(runningState.shortLabel).toContain("处理中");

    // 3. Unrequested enhance (vid1 succeeded with orig only) -> `unrequested`, NEVER `failed`!
    const origOnlyRun: StoredRunRow = {
      ...failedRun,
      runId: "run_v1_orig",
      nodeId: vid1.id,
      nodeAlias: vid1.alias,
      reservations: [{ reservationId: "r4", feeKind: "video_base", weightedMs: 30_000, phase: "settled" }],
      artifactIds: { orig: "art_orig_v1" },
      error: undefined,
    };
    vid1.activeRunId = origOnlyRun.runId;
    const unreqState = deriveNodeEnhanceStatus({ node: vid1, runs: [origOnlyRun], projectId: g.projectId });
    expect(unreqState.state).toBe("unrequested");
  });

  test("Codex P0-1: Strict ledger affinity blocks silent fallback to local-demo and rejects reconciliation from wrong/unreachable/unknown ledgers", () => {
    // 1. Health failure AFTER BFF was used or with BFF-bound runs MUST enter `bff-unreachable`, NEVER `local-demo`!
    expect(resolveModeWhenHealthFails({ hasPreviousBffMeta: true, hasBffBoundRuns: false })).toBe(
      "bff-unreachable",
    );
    expect(resolveModeWhenHealthFails({ hasPreviousBffMeta: false, hasBffBoundRuns: true })).toBe(
      "bff-unreachable",
    );
    expect(resolveModeWhenHealthFails({ hasPreviousBffMeta: false, hasBffBoundRuns: false })).toBe(
      "local-demo",
    );

    // 2. Missing origin metadata (legacy row without ledgerInstanceId) MUST be refused (keep unknown)!
    const legacyRefused = evaluateLedgerAffinityForReconcile({
      activeMode: "sqlite-bff",
      activeLedgerInstanceId: "bff_ledger_1",
      expectedLedgerEnv: undefined,
      expectedLedgerInstanceId: undefined,
    });
    expect(legacyRefused.allowed).toBe(false);

    // 3. BFF unreachable -> refused (NEVER let local-demo claim "未扣费"!)
    const offlineRefused = evaluateLedgerAffinityForReconcile({
      activeMode: "bff-unreachable",
      activeLedgerInstanceId: null,
      expectedLedgerEnv: "sqlite-bff",
      expectedLedgerInstanceId: "bff_ledger_1",
    });
    expect(offlineRefused.allowed).toBe(false);

    // 4. Local-demo active while order belongs to SQLite BFF -> refused!
    const crossEnvRefused = evaluateLedgerAffinityForReconcile({
      activeMode: "local-demo",
      activeLedgerInstanceId: "demo_ledger_1",
      expectedLedgerEnv: "sqlite-bff",
      expectedLedgerInstanceId: "bff_ledger_1",
    });
    expect(crossEnvRefused.allowed).toBe(false);

    // 5. Different SQLite DB file (different ledgerInstanceId) -> refused!
    const differentDbRefused = evaluateLedgerAffinityForReconcile({
      activeMode: "sqlite-bff",
      activeLedgerInstanceId: "bff_ledger_NEW_EMPTY",
      expectedLedgerEnv: "sqlite-bff",
      expectedLedgerInstanceId: "bff_ledger_ORIGINAL",
    });
    expect(differentDbRefused.allowed).toBe(false);

    // 6. Exact same `(sqlite-bff, bff_ledger_ORIGINAL)` -> allowed!
    const exactMatch = evaluateLedgerAffinityForReconcile({
      activeMode: "sqlite-bff",
      activeLedgerInstanceId: "bff_ledger_ORIGINAL",
      expectedLedgerEnv: "sqlite-bff",
      expectedLedgerInstanceId: "bff_ledger_ORIGINAL",
    });
    expect(exactMatch).toEqual({ allowed: true, target: "sqlite-bff" });
  });
});
