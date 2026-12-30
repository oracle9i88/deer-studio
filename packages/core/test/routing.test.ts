import { describe, expect, test } from "bun:test";
import { moneyKeys } from "./moneyKeys";
import {
  computeNodeInputDigest,
  createDemoClayStoryboard,
  GRAPH_SCHEMA_VERSION,
  planBatch,
  UNSYNCED_CAPABILITIES,
  type CanvasGraph,
  type VideoNodeConfig,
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

function videoNode(id: string, patch: Partial<VideoNodeConfig> = {}, y = 0): CanvasGraph["nodes"][number] {
  return {
    id,
    alias: id,
    kind: "video",
    title: id,
    position: { x: 300, y },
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
      ...patch,
    },
  };
}

const keyframe: CanvasGraph["nodes"][number] = {
  id: "img1",
  alias: "img1",
  kind: "image",
  title: "KF1",
  position: { x: 0, y: 0 },
  updatedAt: 1,
  config: { prompt: "a", ratio: "16:9", size: "1K", isGrid: false },
};

describe("Batch routing and validation", () => {
  test("plans one job per selected video with its own duration and route, and nothing about prices", () => {
    const nodes = Array.from({ length: 6 }, (_, i) => videoNode(`v${i}`));
    const graph = makeBlankGraph(nodes);

    const p6 = planBatch({ graph, nodeIds: nodes.map((n) => n.id) });
    expect(p6.ok).toBe(true);
    if (!p6.ok) return;
    expect(p6.plan.items.length).toBe(6);
    expect(p6.plan.items.every((i) => i.op === "video" && i.resolvedRoute === "fast" && i.durationSec === 5)).toBe(true);
    expect(p6.plan.items.every((i) => i.enhanceMode === "none" && !i.routeChanged)).toBe(true);
    // The plan says what will run and why; it carries no money fields at all.
    expect(moneyKeys(p6.plan)).toEqual([]);

    const p5 = planBatch({ graph, nodeIds: nodes.slice(0, 5).map((n) => n.id) });
    expect(p5.ok).toBe(true);
    if (p5.ok) expect(p5.plan.items.map((i) => i.nodeId)).toEqual(["v0", "v1", "v2", "v3", "v4"]);

    // Fail closed until capabilities have been read from a live gateway.
    const unsynced = planBatch({ graph, nodeIds: ["v0"], capabilities: UNSYNCED_CAPABILITIES });
    expect(unsynced.ok).toBe(false);
    if (!unsynced.ok) expect(unsynced.error.code).toBe("ROUTE_UNAVAILABLE");

    const empty = planBatch({ graph, nodeIds: [] });
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.error.code).toBe("EMPTY_BATCH");
  });

  test("Server routing resolves fast/cinema + firstFrame/sourceAudio to omni with explicit routeChangeReason", () => {
    const g = makeBlankGraph(
      [
        keyframe,
        {
          id: "aud1",
          alias: "aud1",
          kind: "asset",
          title: "BGM",
          position: { x: 0, y: 100 },
          updatedAt: 1,
          config: { mediaKind: "audio", fileName: "bgm.mp3" },
        },
        videoNode("v_fast_fl"),
        videoNode("v_cinema_fl_4k", { requestedTier: "cinema", inlineEnhance: "4k" }, 200),
        videoNode("v_fast_audio", {}, 400),
      ],
      [
        { id: "e1", source: "img1", sourceHandle: "image", target: "v_fast_fl", targetHandle: "firstFrame" },
        { id: "e2", source: "img1", sourceHandle: "image", target: "v_cinema_fl_4k", targetHandle: "firstFrame" },
        { id: "e3", source: "aud1", sourceHandle: "audio", target: "v_fast_audio", targetHandle: "sourceAudio" },
      ],
    );

    const res = planBatch({ graph: g, nodeIds: ["v_fast_fl", "v_cinema_fl_4k", "v_fast_audio"] });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const [i1, i2, i3] = res.plan.items;
    expect(i1!.resolvedRoute).toBe("omni");
    expect(i1!.routeChanged).toBe(true);
    expect(i1!.routeChangeReason).toBeTruthy();

    expect(i2!.resolvedRoute).toBe("omni");
    expect(i2!.enhanceMode).toBe("4k");

    expect(i3!.resolvedRoute).toBe("omni");
    expect(i3!.routeChanged).toBe(true);
  });

  test("Disallows combining reference images and firstFrame until ref capability is declared", () => {
    const g = makeBlankGraph(
      [{ ...keyframe, title: "Ref" }, videoNode("v1", { requestedTier: "omni" })],
      [
        { id: "e1", source: "img1", sourceHandle: "image", target: "v1", targetHandle: "firstFrame" },
        { id: "e2", source: "img1", sourceHandle: "image", target: "v1", targetHandle: "reference" },
      ],
    );

    const res = planBatch({ graph: g, nodeIds: ["v1"] });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("DISALLOWED_REF_PLUS_FL2VA");
  });

  test("Blocks unverified vertical 9:16 SeedVR2 enhance until v2.1.0 is verified", () => {
    const g = makeBlankGraph([videoNode("v_vert", { ratio: "9:16", inlineEnhance: "2k" })]);
    const res = planBatch({ graph: g, nodeIds: ["v_vert"] });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("UNVERIFIED_ENHANCE_RATIO");
  });

  test("Demo storyboard plans its grid, keyframes and videos in one batch", () => {
    const demo = createDemoClayStoryboard(1000);
    const v2 = demo.nodes.find((n) => n.id === "n_vid2")!;
    (v2.config as { inlineEnhance: string }).inlineEnhance = "none";

    const res = planBatch({
      graph: demo,
      nodeIds: ["n_grid", "n_kf1", "n_kf2", "n_kf3", "n_kf4", "n_vid1", "n_vid2", "n_vid3"],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.plan.items.filter((i) => i.op === "image").length).toBe(5);
    expect(res.plan.items.filter((i) => i.op === "video").length).toBe(3);
    expect(res.plan.items.every((i) => i.enhanceMode === "none")).toBe(true);
  });

  test("Moving node x/y coordinates never changes inputDigest", () => {
    const demo = createDemoClayStoryboard(1000);
    const v1 = demo.nodes.find((n) => n.id === "n_vid1")!;
    const d1 = computeNodeInputDigest(demo, v1);
    v1.position = { x: 9999, y: -420 };
    const d2 = computeNodeInputDigest(demo, v1);
    expect(d1).toBe(d2);
  });

  test("Master plan derives actual source aspect ratios, blocks vertical 9:16 4K, blocks empty timeline, and measures the rendered 14s output", () => {
    // 1. Default 16:9 3x5s with two 0.5s xfades = 14.0s rendered output (336 frames)
    const demo16 = createDemoClayStoryboard(1000);
    (demo16.nodes.find((n) => n.id === "n_master")!.config as { enhanceMode: string }).enhanceMode = "4k";
    const q16 = planBatch({ graph: demo16, nodeIds: ["n_master"] });
    expect(q16.ok).toBe(true);
    if (q16.ok) {
      const master = q16.plan.items[0]!;
      expect(master.op).toBe("enhance");
      expect(master.enhanceMode).toBe("4k");
      expect(master.durationSec).toBe(14);
      expect(master.aspectRatio).toBe("16:9");
      expect(master.durationNote?.inputTotalSec).toBe(15);
      expect(master.durationNote?.outputRenderedSec).toBe(14);
      expect(master.durationNote?.outputFrames).toBe(336);
    }

    // Without enhancement the master job is a plain merge.
    const demoMerge = createDemoClayStoryboard(1000);
    (demoMerge.nodes.find((n) => n.id === "n_master")!.config as { enhanceMode: string }).enhanceMode = "none";
    const qMerge = planBatch({ graph: demoMerge, nodeIds: ["n_master"] });
    expect(qMerge.ok).toBe(true);
    if (qMerge.ok) expect(qMerge.plan.items[0]!.op).toBe("merge");

    // 2. All 3 source videos changed to 9:16 -> Master 4K enhance MUST be rejected
    const demoVert = createDemoClayStoryboard(1000);
    for (const n of demoVert.nodes) {
      if (n.kind === "video") (n.config as { ratio: string }).ratio = "9:16";
    }
    (demoVert.nodes.find((n) => n.id === "n_master")!.config as { enhanceMode: string }).enhanceMode = "4k";
    const qVert = planBatch({ graph: demoVert, nodeIds: ["n_master"] });
    expect(qVert.ok).toBe(false);
    if (!qVert.ok) expect(qVert.error.code).toBe("UNVERIFIED_ENHANCE_RATIO");

    // 3. Empty timeline MUST be rejected cleanly
    const demoEmpty = createDemoClayStoryboard(1000);
    demoEmpty.timeline.clips = [];
    const qEmpty = planBatch({ graph: demoEmpty, nodeIds: ["n_master"] });
    expect(qEmpty.ok).toBe(false);
    if (!qEmpty.ok) expect(qEmpty.error.code).toBe("EMPTY_TIMELINE");
  });

  test("Rejects out-of-bounds clip trims, two-sided crossfade overflow, and missing enhanced artifact variant; plans standalone enhance from the real source artifact", () => {
    // 1. Out-of-bounds trimEndSec (10s > 5s source) rejected
    const gTrim = createDemoClayStoryboard(1000);
    gTrim.timeline.clips[0]!.trimEndSec = 10;
    const qTrim = planBatch({ graph: gTrim, nodeIds: ["n_master"] });
    expect(qTrim.ok).toBe(false);
    if (!qTrim.ok) expect(qTrim.error.code).toBe("INVALID_TIMELINE_CLIP");

    // 2. Crossfade 1.0s into a 0.5s tail clip rejected (two-sided headroom check!)
    const gXf = createDemoClayStoryboard(1000);
    gXf.timeline.clips[1]!.transitionAfter = { type: "xfade", durationSec: 1.0 };
    gXf.timeline.clips[2]!.trimStartSec = 0;
    gXf.timeline.clips[2]!.trimEndSec = 0.5;
    const qXf = planBatch({ graph: gXf, nodeIds: ["n_master"] });
    expect(qXf.ok).toBe(false);
    if (!qXf.ok) expect(qXf.error.code).toBe("INVALID_TRANSITION_OVERLAP");

    // 3. Clip requesting 'enhanced' variant when node has NO enhanced artifact rejected
    const gNoEnh = createDemoClayStoryboard(1000);
    const vid2 = gNoEnh.nodes.find((n) => n.id === "n_vid2")!;
    vid2.enhancedPreviewUrl = undefined;
    gNoEnh.timeline.clips[1]!.artifactVariant = "enhanced";
    const qNoEnh = planBatch({ graph: gNoEnh, nodeIds: ["n_master"] });
    expect(qNoEnh.ok).toBe(false);
    if (!qNoEnh.ok) expect(qNoEnh.error.code).toBe("MISSING_ENHANCED_ARTIFACT");

    // 4. Standalone enhance-only MUST reject missing source artifact metadata!
    const gEnh = createDemoClayStoryboard(1000);
    const qMissingMeta = planBatch({
      graph: gEnh,
      nodeIds: ["n_vid2"],
      enhanceSpecs: { n_vid2: { sourceArtifactId: "art_orig_existing_123", enhanceMode: "4k" } },
    });
    expect(qMissingMeta.ok).toBe(false);
    if (!qMissingMeta.ok) expect(qMissingMeta.error.code).toBe("MISSING_SOURCE_METADATA");

    // 5. The real 5s 16:9 original decides duration and ratio, whatever the draft now says (8s, 4s or 9:16)!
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
      const qLocked = planBatch({
        graph: gEnh,
        nodeIds: ["n_vid2"],
        enhanceSpecs: { n_vid2: { sourceArtifactId: "art_orig_existing_123", enhanceMode: "4k" } },
        artifactMetadata: meta5s16x9,
      });
      expect(qLocked.ok).toBe(true);
      if (qLocked.ok) {
        const item = qLocked.plan.items[0]!;
        expect(item.op).toBe("enhance");
        expect(item.enhanceMode).toBe("4k");
        expect(item.sourceArtifactId).toBe("art_orig_existing_123");
        expect(item.durationSec).toBe(5);
        expect(item.aspectRatio).toBe("16:9");
      }
    }

    // 6. Real vertical 9:16 original artifact MUST still be rejected even if draft ratio is changed to 16:9!
    (v2.config as { ratio: string }).ratio = "16:9";
    const qRealPortrait = planBatch({
      graph: gEnh,
      nodeIds: ["n_vid2"],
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

    // 7. A genuinely new 8s 16:9 artifact plans an 8s enhance!
    const qReal8s = planBatch({
      graph: gEnh,
      nodeIds: ["n_vid2"],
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
    if (qReal8s.ok) expect(qReal8s.plan.items[0]!.durationSec).toBe(8);
  });
});
