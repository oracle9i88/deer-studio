import { describe, expect, test } from "bun:test";
import JSZip from "jszip";
import {
  buildExpandGridPlan,
  buildVideoSeriesPlan,
  compileCameraPrompt,
  createDemoClayStoryboard,
  DEFAULT_CAMERA_CONFIG,
  exportFullProjectZip,
  exportManifestJson,
  importFullProjectZip,
  importManifestJson,
  inspectApiKeySafely,
  sha256Hex,
  validateAndApplyPlanOps,
  validatePlanWithSingleRepair,
  type MediaArtifactMeta,
} from "../src";

describe("Director flat schema, camera compiler, key check, and portable export/import", () => {
  test("Flat plan_canvas validates, rejects cycles/unknown props/bad ports, and returns allowedValues for 1-retry repair", () => {
    const graph = createDemoClayStoryboard(1000);

    // Valid flat create + connect
    const ok = validateAndApplyPlanOps(graph, {
      baseRevision: graph.contentRevision,
      ops: [
        { op: "create", alias: "extra_v", kind: "video", title: "补镜", seconds: 5, tier: "cinema" },
        { op: "connect", from: "kf_01", to: "extra_v", port: "firstFrame" },
      ],
    });
    expect(ok.ok).toBe(true);
    expect(ok.nextGraph?.contentRevision).toBe(graph.contentRevision + 1);

    // Unknown extra field blocked by .strict()
    const badExtra = validateAndApplyPlanOps(graph, {
      baseRevision: graph.contentRevision,
      ops: [{ op: "create", alias: "x1", kind: "video", dryRun: false }],
    });
    expect(badExtra.ok).toBe(false);

    // Port mismatch returns structured allowedValues
    const badPort = validateAndApplyPlanOps(graph, {
      baseRevision: graph.contentRevision,
      ops: [{ op: "connect", from: "cam_clay", to: "vid_1to2", port: "firstFrame" }],
    });
    expect(badPort.ok).toBe(false);
    expect(badPort.issues?.[0]?.allowedValues).toContain("camera");

    // Cycle detection (master_cut -> vid_1to2 creates cycle vid_1to2 -> master_cut -> vid_1to2)
    const cycleRes = validateAndApplyPlanOps(graph, {
      baseRevision: graph.contentRevision,
      ops: [
        { op: "create", alias: "m2", kind: "master" },
        { op: "connect", from: "master_cut", to: "m2", port: "clips" },
        { op: "connect", from: "m2", to: "master_cut", port: "clips" },
      ],
    });
    expect(cycleRes.ok).toBe(false);
    expect(cycleRes.issues?.[0]?.reason).toContain("环路");
  });

  test("2x2 grid expansion and explicit FL2VA (N->N-1) vs Independent (N->N) video planning", () => {
    const graph = createDemoClayStoryboard(1000);
    // Keep only grid + script + cam + master to test fresh expansion
    graph.nodes = graph.nodes.filter((n) => ["n_script", "n_cam", "n_grid", "n_master"].includes(n.id));
    graph.edges = graph.edges.filter((e) => e.source === "n_script" || e.source === "n_cam");

    const expandPlan = buildExpandGridPlan(graph, "n_grid");
    expect(expandPlan).not.toBeNull();
    const expanded = validateAndApplyPlanOps(graph, expandPlan!);
    expect(expanded.ok).toBe(true);
    const g2 = expanded.nextGraph!;
    const kfAliases = ["grid_style_kf1", "grid_style_kf2", "grid_style_kf3", "grid_style_kf4"];
    expect(kfAliases.every((a) => g2.nodes.some((n) => n.alias === a))).toBe(true);

    // Continuous FL2VA: 4 frames -> 3 videos (1->2, 2->3, 3->4)
    const flPlan = buildVideoSeriesPlan(g2, kfAliases, "continuous_fl2va");
    const gFl = validateAndApplyPlanOps(g2, flPlan!).nextGraph!;
    expect(gFl.nodes.filter((n) => n.kind === "video").length).toBe(3);

    // Independent shots: 4 frames -> 4 videos (never silently collapsed to 3!)
    const indPlan = buildVideoSeriesPlan(g2, kfAliases, "independent_shots");
    const gInd = validateAndApplyPlanOps(g2, indPlan!).nextGraph!;
    expect(gInd.nodes.filter((n) => n.kind === "video").length).toBe(4);
  });

  test("Portable export/import preserves duplicate-source trimmed clips, scrubs secrets, and blocks tampered/traversal zips", async () => {
    const graph = createDemoClayStoryboard(1000);
    // Insert the SAME video source TWICE with different trim ranges
    graph.timeline.clips.push({
      clipId: "clip_01_reprise",
      sourceNodeId: "n_vid1",
      artifactVariant: "orig",
      label: "镜 1→2 尾段复用",
      trimStartSec: 2.5,
      trimEndSec: 4.5,
      order: 3,
      transitionAfter: { type: "cut", durationSec: 0 },
    });
    // Inject a sentinel secret field into a node config to verify scrubber removes it
    (graph.nodes[0]!.config as unknown as Record<string, unknown>).apiKey = "SENTINEL_SECRET_NEVER_EXPORT";

    const bytes = new TextEncoder().encode("fake-png-bytes-12345");
    const digest = await sha256Hex(bytes);
    const meta: MediaArtifactMeta = {
      artifactId: "art_sample_1",
      ownerTenantId: "tenant_alpha",
      variant: "orig",
      mediaKind: "image",
      mimeType: "image/png",
      fileName: "sample.png",
      bytes: bytes.byteLength,
      sha256: digest,
      pinned: true,
      createdAt: 1000,
    };

    // 1. Manifest-only export scrubs secret & imports as brand new project
    const manifestStr = exportManifestJson(graph, [meta], 2000);
    expect(manifestStr).not.toContain("SENTINEL_SECRET_NEVER_EXPORT");
    const impM = importManifestJson(manifestStr, 3000);
    expect(impM.ok).toBe(true);
    if (!impM.ok) return;
    expect(impM.data.graph.projectId).not.toBe(graph.projectId);
    expect(impM.data.graph.timeline.clips.filter((c) => c.sourceNodeId === "n_vid1").length).toBe(2);
    expect(impM.data.missingAssetIds).toEqual(["art_sample_1"]);

    // 2. Full ZIP bundle round-trip verifies SHA-256 and restores asset offline
    const zipBytes = await exportFullProjectZip({
      graph,
      assetPayloads: [{ meta, bytes }],
      now: 2000,
    });
    const impZ = await importFullProjectZip(zipBytes, 3000);
    expect(impZ.ok).toBe(true);
    if (!impZ.ok) return;
    expect(impZ.data.restoredAssets.length).toBe(1);
    expect(impZ.data.missingAssetIds.length).toBe(0);

    // 3. Tampered asset inside ZIP fails SHA-256 check
    const tamperedZip = await JSZip.loadAsync(zipBytes);
    tamperedZip.file("assets/art_sample_1.png", new TextEncoder().encode("CORRUPTED"));
    const badHash = await importFullProjectZip(await tamperedZip.generateAsync({ type: "uint8array" }));
    expect(badHash.ok).toBe(false);

    // 4. Path traversal entry rejected
    const evilZip = await JSZip.loadAsync(zipBytes);
    evilZip.file("../escape.txt", "boom");
    const badPath = await importFullProjectZip(await evilZip.generateAsync({ type: "uint8array" }));
    expect(badPath.ok).toBe(false);

    // 5. Strict Zod manifest rejects clip referencing nonexistent sourceNodeId (fixes P0 #5!)
    const badGraph = structuredClone(graph);
    badGraph.timeline.clips[0]!.sourceNodeId = "n_nonexistent_clip_source";
    const badManifest = exportManifestJson(badGraph, []);
    const badImp = importManifestJson(badManifest);
    expect(badImp.ok).toBe(false);
  });

  test("Director single-repair executes at most once: recovers valid repair and blocks still-invalid repair", () => {
    const graph = createDemoClayStoryboard(1000);
    // Case A: First payload has wrong port -> repairOnce fixes port -> succeeds in 2 attempts
    const badInitial = {
      baseRevision: graph.contentRevision,
      ops: [{ op: "connect", from: "cam_clay", to: "vid_1to2", port: "firstFrame" }],
    };
    const repairedOk = validatePlanWithSingleRepair(graph, badInitial, (issues) => {
      expect(issues[0]?.allowedValues).toContain("camera");
      return {
        baseRevision: graph.contentRevision,
        ops: [{ op: "connect", from: "cam_clay", to: "vid_1to2", port: "camera" }],
      };
    });
    expect(repairedOk.ok).toBe(true);
    expect(repairedOk.repaired).toBe(true);
    expect(repairedOk.attempts).toBe(2);

    // Case B: Repair still invalid -> rejects cleanly without applying (attempts === 2)
    const repairedStillBad = validatePlanWithSingleRepair(graph, badInitial, () => ({
      baseRevision: graph.contentRevision,
      ops: [{ op: "connect", from: "nonexistent_alias", to: "vid_1to2", port: "camera" }],
    }));
    expect(repairedStillBad.ok).toBe(false);
    expect(repairedStillBad.repaired).toBe(false);
    expect(repairedStillBad.attempts).toBe(2);
    expect(repairedStillBad.result.nextGraph).toBeUndefined();
  });

  test("Camera compiler and safe masked key check work without mutating credentials", () => {
    const cam = compileCameraPrompt(DEFAULT_CAMERA_CONFIG);
    expect(cam.promptEn).toContain("35mm");
    expect(cam.summaryZh).toContain("35mm");

    const k = inspectApiKeySafely("  Bearer sk-beta-LEBOLXjW1cvr  ");
    expect(k.strippedBearer).toBe(true);
    expect(k.strippedWhitespace).toBe(true);
    expect(k.cleaned).toBe("sk-beta-LEBOLXjW1cvr"); // NEVER mutated O -> 0 automatically!
    expect(k.confusableHints.some((h) => h.suggestion.includes("字母 O"))).toBe(true);
  });
});
