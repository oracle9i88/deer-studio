import { describe, expect, test } from "bun:test";
import {
  computeNodeInputDigest,
  createDemoClayStoryboard,
  evaluateBatchQuote,
  formatUnits,
  GRAPH_SCHEMA_VERSION,
  UNIT_WEIGHTED_MS,
  type CanvasGraph,
} from "../src";

function makeBlankGraph(nodes: CanvasGraph["nodes"], edges: CanvasGraph["edges"] = []): CanvasGraph {
  return {
    schemaVersion: GRAPH_SCHEMA_VERSION,
    projectId: "deer_test",
    title: "Test",
    revision: 1,
    contentRevision: 1,
    layoutRevision: 1,
    viewport: { x: 0, y: 0, zoom: 1 },
    nodes,
    edges,
    timeline: { clips: [], audioTrack: null },
    createdAt: 1000,
    updatedAt: 1000,
  };
}

describe("Integer weightedMs pricing and routing (Codex Round-1 & Round-2 invariants)", () => {
  test("6 x 5s fast equals exact 30,000 weightedMs (1.00 支), undo 1 equals exact 25,000", () => {
    const nodes: CanvasGraph["nodes"] = Array.from({ length: 6 }, (_, i) => ({
      id: `v${i}`,
      alias: `v${i}`,
      kind: "video",
      title: `Fast ${i}`,
      position: { x: i * 100, y: 0 },
      updatedAt: 1000,
      config: {
        prompt: "sunset",
        requestedTier: "fast",
        seconds: 5,
        ratio: "16:9",
        resolution: "1080p",
        inlineEnhance: "none",
        targetFps: 24,
        autoAntiBlur: true,
      },
    }));
    const graph = makeBlankGraph(nodes);

    const q6 = evaluateBatchQuote({ graph, nodeIds: nodes.map((n) => n.id), tenantId: "tenant_alpha" });
    expect(q6.ok).toBe(true);
    if (!q6.ok) return;
    expect(q6.quote.totalWeightedMs).toBe(30_000);
    expect(q6.quote.totalWeightedMs).toBe(UNIT_WEIGHTED_MS);
    expect(q6.quote.displayUnits).toBe("1.00");

    // Removing 1 item must yield exact 25,000 weightedMs (never derived from rounded 0.17)
    const q5 = evaluateBatchQuote({ graph, nodeIds: nodes.slice(0, 5).map((n) => n.id), tenantId: "tenant_alpha" });
    expect(q5.ok).toBe(true);
    if (!q5.ok) return;
    expect(q5.quote.totalWeightedMs).toBe(25_000);
    expect(formatUnits(q5.quote.totalWeightedMs, 2)).toBe("0.83");
  });

  test("Server routing resolves fast/cinema + firstFrame/sourceAudio to omni with explicit routeChangeReason", () => {
    const g = makeBlankGraph(
      [
        {
          id: "img1",
          alias: "img1",
          kind: "image",
          title: "KF1",
          position: { x: 0, y: 0 },
          updatedAt: 1,
          config: { prompt: "a", ratio: "16:9", size: "1K", isGrid: false },
        },
        {
          id: "aud1",
          alias: "aud1",
          kind: "asset",
          title: "BGM",
          position: { x: 0, y: 100 },
          updatedAt: 1,
          config: { mediaKind: "audio", fileName: "bgm.mp3" },
        },
        {
          id: "v_fast_fl",
          alias: "v_fast_fl",
          kind: "video",
          title: "Fast+FL",
          position: { x: 300, y: 0 },
          updatedAt: 1,
          config: {
            prompt: "p",
            requestedTier: "fast",
            seconds: 5,
            ratio: "16:9",
            resolution: "1080p",
            inlineEnhance: "none",
            targetFps: 24,
            autoAntiBlur: true,
          },
        },
        {
          id: "v_cinema_fl_4k",
          alias: "v_cinema_fl_4k",
          kind: "video",
          title: "Cinema+FL+4K",
          position: { x: 300, y: 200 },
          updatedAt: 1,
          config: {
            prompt: "p",
            requestedTier: "cinema",
            seconds: 5,
            ratio: "16:9",
            resolution: "1080p",
            inlineEnhance: "4k",
            targetFps: 24,
            autoAntiBlur: true,
          },
        },
        {
          id: "v_fast_audio",
          alias: "v_fast_audio",
          kind: "video",
          title: "Fast+Audio",
          position: { x: 300, y: 400 },
          updatedAt: 1,
          config: {
            prompt: "p",
            requestedTier: "fast",
            seconds: 5,
            ratio: "16:9",
            resolution: "1080p",
            inlineEnhance: "none",
            targetFps: 24,
            autoAntiBlur: true,
          },
        },
      ],
      [
        { id: "e1", source: "img1", sourceHandle: "image", target: "v_fast_fl", targetHandle: "firstFrame" },
        { id: "e2", source: "img1", sourceHandle: "image", target: "v_cinema_fl_4k", targetHandle: "firstFrame" },
        { id: "e3", source: "aud1", sourceHandle: "audio", target: "v_fast_audio", targetHandle: "sourceAudio" },
      ],
    );

    const res = evaluateBatchQuote({
      graph: g,
      nodeIds: ["v_fast_fl", "v_cinema_fl_4k", "v_fast_audio"],
      tenantId: "tenant_alpha",
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const [i1, i2, i3] = res.quote.items;
    expect(i1!.resolvedRoute).toBe("omni");
    expect(i1!.routeChanged).toBe(true);
    expect(i1!.totalWeightedMs).toBe(30_000); // 1.00 支

    expect(i2!.resolvedRoute).toBe("omni");
    expect(i2!.baseWeightedMs).toBe(30_000);
    expect(i2!.enhanceWeightedMs).toBe(7_500);
    expect(i2!.totalWeightedMs).toBe(37_500); // 1.25 支 exact
    expect(i2!.feeBreakdown.length).toBe(2);

    expect(i3!.resolvedRoute).toBe("omni");
    expect(i3!.totalWeightedMs).toBe(30_000);
  });

  test("Disallows combining reference images and firstFrame until ref capability is declared", () => {
    const g = makeBlankGraph(
      [
        {
          id: "img1",
          alias: "img1",
          kind: "image",
          title: "Ref",
          position: { x: 0, y: 0 },
          updatedAt: 1,
          config: { prompt: "a", ratio: "16:9", size: "1K", isGrid: false },
        },
        {
          id: "v1",
          alias: "v1",
          kind: "video",
          title: "Combo",
          position: { x: 200, y: 0 },
          updatedAt: 1,
          config: {
            prompt: "p",
            requestedTier: "omni",
            seconds: 5,
            ratio: "16:9",
            resolution: "1080p",
            inlineEnhance: "none",
            targetFps: 24,
            autoAntiBlur: true,
          },
        },
      ],
      [
        { id: "e1", source: "img1", sourceHandle: "image", target: "v1", targetHandle: "firstFrame" },
        { id: "e2", source: "img1", sourceHandle: "image", target: "v1", targetHandle: "reference" },
      ],
    );

    const res = evaluateBatchQuote({ graph: g, nodeIds: ["v1"], tenantId: "tenant_alpha" });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("DISALLOWED_REF_PLUS_FL2VA");
  });

  test("Blocks unverified vertical 9:16 SeedVR2 enhance until v2.1.0 is verified", () => {
    const g = makeBlankGraph([
      {
        id: "v_vert",
        alias: "v_vert",
        kind: "video",
        title: "Vertical",
        position: { x: 0, y: 0 },
        updatedAt: 1,
        config: {
          prompt: "p",
          requestedTier: "fast",
          seconds: 5,
          ratio: "9:16",
          resolution: "1080p",
          inlineEnhance: "2k",
          targetFps: 24,
          autoAntiBlur: true,
        },
      },
    ]);
    const res = evaluateBatchQuote({ graph: g, nodeIds: ["v_vert"], tenantId: "tenant_alpha" });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("UNVERIFIED_ENHANCE_RATIO");
  });

  test("Demo 4-frame storyboard exact quote matches 3.45 支 (103,500 wms) when inline enhance is off", () => {
    const demo = createDemoClayStoryboard(1000);
    // Turn off inline enhance on n_vid2 to verify exact 0.05 + 0.40 + 3.00 = 3.45 支
    const v2 = demo.nodes.find((n) => n.id === "n_vid2")!;
    (v2.config as { inlineEnhance: string }).inlineEnhance = "none";

    const res = evaluateBatchQuote({
      graph: demo,
      nodeIds: ["n_grid", "n_kf1", "n_kf2", "n_kf3", "n_kf4", "n_vid1", "n_vid2", "n_vid3"],
      tenantId: "tenant_alpha",
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.quote.totalWeightedMs).toBe(103_500);
    expect(res.quote.displayUnits).toBe("3.45");
  });

  test("Moving node x/y coordinates never changes inputDigest", () => {
    const demo = createDemoClayStoryboard(1000);
    const v1 = demo.nodes.find((n) => n.id === "n_vid1")!;
    const d1 = computeNodeInputDigest(demo, v1);
    v1.position = { x: 9999, y: -420 };
    const d2 = computeNodeInputDigest(demo, v1);
    expect(d1).toBe(d2);
  });

  test("Master quote derives actual source aspect ratios, blocks vertical 9:16 4K, blocks empty timeline, and bills rendered 14s output (21,000 wms)", () => {
    // 1. Default 16:9 3x5s with two 0.5s xfades = 14.0s rendered output (336 frames) -> 4K enhance = 21,000 wms = 0.70 支
    const demo16 = createDemoClayStoryboard(1000);
    (demo16.nodes.find((n) => n.id === "n_master")!.config as { enhanceMode: string }).enhanceMode = "4k";
    const q16 = evaluateBatchQuote({ graph: demo16, nodeIds: ["n_master"], tenantId: "tenant_alpha" });
    expect(q16.ok).toBe(true);
    if (q16.ok) {
      expect(q16.quote.totalWeightedMs).toBe(21_000);
      expect(q16.quote.displayUnits).toBe("0.70");
      expect(q16.quote.items[0]!.durationNote?.inputTotalSec).toBe(15);
      expect(q16.quote.items[0]!.durationNote?.outputRenderedSec).toBe(14);
      expect(q16.quote.items[0]!.durationNote?.outputFrames).toBe(336);
    }

    // 2. All 3 source videos changed to 9:16 -> Master 4K enhance MUST be rejected (fixes P0 #6!)
    const demoVert = createDemoClayStoryboard(1000);
    for (const n of demoVert.nodes) {
      if (n.kind === "video") (n.config as { ratio: string; inlineEnhance: string }).ratio = "9:16";
    }
    (demoVert.nodes.find((n) => n.id === "n_master")!.config as { enhanceMode: string }).enhanceMode = "4k";
    const qVert = evaluateBatchQuote({ graph: demoVert, nodeIds: ["n_master"], tenantId: "tenant_alpha" });
    expect(qVert.ok).toBe(false);
    if (!qVert.ok) expect(qVert.error.code).toBe("UNVERIFIED_ENHANCE_RATIO");

    // 3. Empty timeline MUST be rejected cleanly
    const demoEmpty = createDemoClayStoryboard(1000);
    demoEmpty.timeline.clips = [];
    const qEmpty = evaluateBatchQuote({ graph: demoEmpty, nodeIds: ["n_master"], tenantId: "tenant_alpha" });
    expect(qEmpty.ok).toBe(false);
    if (!qEmpty.ok) expect(qEmpty.error.code).toBe("EMPTY_TIMELINE");
  });

  test("Rejects out-of-bounds clip trims, two-sided crossfade overflow, and missing enhanced artifact variant; quotes standalone enhance at exact 7,500 wms (0.25 支)", () => {
    // 1. Out-of-bounds trimEndSec (10s > 5s source) rejected
    const gTrim = createDemoClayStoryboard(1000);
    gTrim.timeline.clips[0]!.trimEndSec = 10;
    const qTrim = evaluateBatchQuote({ graph: gTrim, nodeIds: ["n_master"], tenantId: "tenant_alpha" });
    expect(qTrim.ok).toBe(false);
    if (!qTrim.ok) expect(qTrim.error.code).toBe("INVALID_TIMELINE_CLIP");

    // 2. Crossfade 1.0s into a 0.5s tail clip rejected (two-sided headroom check!)
    const gXf = createDemoClayStoryboard(1000);
    gXf.timeline.clips[1]!.transitionAfter = { type: "xfade", durationSec: 1.0 };
    gXf.timeline.clips[2]!.trimStartSec = 0;
    gXf.timeline.clips[2]!.trimEndSec = 0.5;
    const qXf = evaluateBatchQuote({ graph: gXf, nodeIds: ["n_master"], tenantId: "tenant_alpha" });
    expect(qXf.ok).toBe(false);
    if (!qXf.ok) expect(qXf.error.code).toBe("INVALID_TRANSITION_OVERLAP");

    // 3. Clip requesting 'enhanced' variant when node has NO enhanced artifact rejected
    const gNoEnh = createDemoClayStoryboard(1000);
    const vid2 = gNoEnh.nodes.find((n) => n.id === "n_vid2")!;
    vid2.enhancedPreviewUrl = undefined;
    gNoEnh.timeline.clips[1]!.artifactVariant = "enhanced";
    const qNoEnh = evaluateBatchQuote({ graph: gNoEnh, nodeIds: ["n_master"], tenantId: "tenant_alpha" });
    expect(qNoEnh.ok).toBe(false);
    if (!qNoEnh.ok) expect(qNoEnh.error.code).toBe("MISSING_ENHANCED_ARTIFACT");

    // 4. Codex P0-3: Standalone enhance-only MUST reject missing source artifact metadata!
    const gEnh = createDemoClayStoryboard(1000);
    const qMissingMeta = evaluateBatchQuote({
      graph: gEnh,
      nodeIds: ["n_vid2"],
      tenantId: "tenant_alpha",
      enhanceSpecs: { n_vid2: { sourceArtifactId: "art_orig_existing_123", enhanceMode: "4k" } },
    });
    expect(qMissingMeta.ok).toBe(false);
    if (!qMissingMeta.ok) expect(qMissingMeta.error.code).toBe("MISSING_SOURCE_METADATA");

    // 5. Same 5s 16:9 original artifact ALWAYS bills 7,500 wms (0.25 支) even after editing draft to 8s, 4s, or 9:16!
    const meta5s16x9 = {
      art_orig_existing_123: {
        artifactId: "art_orig_existing_123",
        mediaKind: "video" as const,
        variant: "orig" as const,
        durationSec: 5,
        aspectRatio: "16:9" as const,
      },
    };
    const v2 = gEnh.nodes.find((n) => n.id === "n_vid2")!;
    for (const [draftSec, draftRatio] of [
      [5, "16:9"],
      [8, "16:9"],
      [4, "16:9"],
      [8, "9:16"],
    ] as const) {
      (v2.config as { seconds: number; ratio: string }).seconds = draftSec;
      (v2.config as { seconds: number; ratio: string }).ratio = draftRatio;
      const qLocked = evaluateBatchQuote({
        graph: gEnh,
        nodeIds: ["n_vid2"],
        tenantId: "tenant_alpha",
        enhanceSpecs: { n_vid2: { sourceArtifactId: "art_orig_existing_123", enhanceMode: "4k" } },
        artifactMetadata: meta5s16x9,
      });
      expect(qLocked.ok).toBe(true);
      if (qLocked.ok) {
        expect(qLocked.quote.totalWeightedMs).toBe(7_500);
        expect(qLocked.quote.displayUnits).toBe("0.25");
        expect(qLocked.quote.items[0]!.op).toBe("enhance");
        expect(qLocked.quote.items[0]!.baseWeightedMs).toBe(0);
        expect(qLocked.quote.items[0]!.durationSec).toBe(5);
        expect(qLocked.quote.items[0]!.aspectRatio).toBe("16:9");
      }
    }

    // 6. Real vertical 9:16 original artifact MUST still be rejected even if draft ratio is changed to 16:9!
    (v2.config as { ratio: string }).ratio = "16:9";
    const qRealPortrait = evaluateBatchQuote({
      graph: gEnh,
      nodeIds: ["n_vid2"],
      tenantId: "tenant_alpha",
      enhanceSpecs: { n_vid2: { sourceArtifactId: "art_orig_portrait", enhanceMode: "4k" } },
      artifactMetadata: {
        art_orig_portrait: {
          artifactId: "art_orig_portrait",
          mediaKind: "video",
          variant: "orig",
          durationSec: 5,
          aspectRatio: "9:16",
        },
      },
    });
    expect(qRealPortrait.ok).toBe(false);
    if (!qRealPortrait.ok) expect(qRealPortrait.error.code).toBe("UNVERIFIED_ENHANCE_RATIO");

    // 7. Selecting a genuinely newly generated 8s 16:9 artifact quotes exact 12,000 wms (0.40 支)!
    const qReal8s = evaluateBatchQuote({
      graph: gEnh,
      nodeIds: ["n_vid2"],
      tenantId: "tenant_alpha",
      enhanceSpecs: { n_vid2: { sourceArtifactId: "art_orig_8s_real", enhanceMode: "4k" } },
      artifactMetadata: {
        art_orig_8s_real: {
          artifactId: "art_orig_8s_real",
          mediaKind: "video",
          variant: "orig",
          durationSec: 8,
          aspectRatio: "16:9",
        },
      },
    });
    expect(qReal8s.ok).toBe(true);
    if (qReal8s.ok) {
      expect(qReal8s.quote.totalWeightedMs).toBe(12_000);
      expect(qReal8s.quote.displayUnits).toBe("0.40");
    }
  });
});
