import { describe, expect, test } from "bun:test";
import { createDemoClayStoryboard, sha256Hex, validateAndApplyPlanOps } from "@deer-studio/core";
import { makeContentAddressedAssetId } from "../src/lib/assetStore";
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
});
