import { describe, expect, test } from "bun:test";
import {
  BRAND,
  BUILTIN_AGENT_PACKS,
  createDemoClayStoryboard,
  exportFullProjectZip,
  importFullProjectZip,
  parseExternalAgentImport,
  SAMPLE_EXTERNAL_AGENT_MARKDOWN,
  sha256Hex,
  validateAndApplyPlanOps,
} from "@deer-studio/core";
import { getAllAgents, resolveAgentById } from "../src/lib/agentStore";
import { resolveAppFlavor } from "../src/lib/appMode";
import { makeContentAddressedAssetId } from "../src/lib/assetStore";
import { evaluateBackendAffinityForReconcile, resolveModeWhenHealthFails } from "../src/lib/backendAffinity";
import type { StoredRunRow } from "../src/lib/db";
import {
  planMetaUpgradeToV3,
  upgradeArtifactRowToV3,
  upgradeProjectRowToV3,
  upgradeRunRowToV3,
} from "../src/lib/dbUpgrade";
import { deriveNodeEnhanceStatus, requestedEnhance } from "../src/lib/enhanceStatus";
import { buildSanitizedFeedbackPayload, formatFeedbackShareText } from "../src/lib/feedback";
import { DEFAULT_LLM_CONFIG, findLlmPreset, LLM_PROVIDER_PRESETS, validateLlmBaseUrl } from "../src/lib/llmProviders";
import { applySemanticUndoDelta, computeProposalUndoDelta } from "../src/lib/projectTx";
import {
  connectLiveH3,
  DEFAULT_LIVE_H3_URL,
  validateLiveH3BaseUrl,
} from "../src/lib/liveH3Direct";
import {
  buildStoryboardPlaybackPlan,
  samplePlaybackFrameAt,
} from "../src/lib/storyboardPlayback";
import {
  computeDuplicatedClipRange,
  findInvalidTimelineClips,
  normalizeClipTrimRange,
  repairInvalidTimelineClips,
} from "../src/lib/timelineClips";

describe("Deer Studio Web Invariants (Content-Addressed Assets & Semantic Proposal Undo)", () => {
  test("Two bundles reusing the same artifactId with different image bytes map to distinct immutable content-addressed keys", async () => {
    const bytesA = new TextEncoder().encode("bundle-A-first-shot-original-jpeg-bytes");
    const bytesB = new TextEncoder().encode("bundle-B-first-shot-modified-jpeg-bytes");
    const shaA = await sha256Hex(bytesA);
    const shaB = await sha256Hex(bytesB);
    expect(shaA).not.toBe(shaB);

    const keyA = makeContentAddressedAssetId(shaA);
    const keyB = makeContentAddressedAssetId(shaB);

    expect(keyA).not.toBe(keyB);
    expect(keyA).toBe(`cas_${shaA}`);
    // Same bytes, same key: one workspace, so identical media is stored once.
    expect(makeContentAddressedAssetId(shaA)).toBe(keyA);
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
      inputDigest: "d1",
      inputRevision: 1,
      resolvedRoute: "omni",
      resolvedModel: "minimax-h3-omni",
      enhanceMode: "4k",
      status: "succeeded",
      progress: 100,
      artifactIds: { orig: "art_orig_5s_v2" },
      error: "原片生成成功并已保留；精修阶段失败，可单独重试精修。",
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
      enhanceMode: "none",
      artifactIds: { orig: "art_orig_v1" },
      error: undefined,
    };
    vid1.activeRunId = origOnlyRun.runId;
    const unreqState = deriveNodeEnhanceStatus({ node: vid1, runs: [origOnlyRun], projectId: g.projectId });
    expect(unreqState.state).toBe("unrequested");

    expect(requestedEnhance(failedRun)).toBe(true);
    expect(requestedEnhance(runningRetry)).toBe(true);
    expect(requestedEnhance(origOnlyRun)).toBe(false);
  });

  test("Backend affinity: only the backend that accepted a job may say it was never accepted", () => {
    // Health failure after the BFF was used, or with BFF-bound runs, enters `bff-unreachable`, never `local-demo`.
    expect(resolveModeWhenHealthFails({ hasPreviousBffMeta: true, hasBffBoundRuns: false })).toBe("bff-unreachable");
    expect(resolveModeWhenHealthFails({ hasPreviousBffMeta: false, hasBffBoundRuns: true })).toBe("bff-unreachable");
    expect(resolveModeWhenHealthFails({ hasPreviousBffMeta: false, hasBffBoundRuns: false })).toBe("local-demo");

    const check = (activeMode: "sqlite-bff" | "bff-unreachable" | "local-demo", activeInstanceId: string | null, env?: "sqlite-bff" | "local-demo", id?: string) =>
      evaluateBackendAffinityForReconcile({ activeMode, activeInstanceId, expectedBackendEnv: env, expectedInstanceId: id });

    // A row with no binding stays unknown.
    expect(check("sqlite-bff", "bff_1").allowed).toBe(false);
    // The BFF is down: the local demo backend must not answer for it.
    expect(check("bff-unreachable", null, "sqlite-bff", "bff_1").allowed).toBe(false);
    expect(check("local-demo", "local_demo_1", "sqlite-bff", "bff_1").allowed).toBe(false);
    // A different SQLite file (new instance id) is refused.
    expect(check("sqlite-bff", "bff_NEW_EMPTY", "sqlite-bff", "bff_ORIGINAL").allowed).toBe(false);
    // The exact backend is allowed.
    expect(check("sqlite-bff", "bff_ORIGINAL", "sqlite-bff", "bff_ORIGINAL")).toEqual({ allowed: true, target: "sqlite-bff" });
    expect(check("local-demo", "local_demo_1", "local-demo", "local_demo_1")).toEqual({ allowed: true, target: "local-demo" });
    expect(check("local-demo", "local_demo_2", "local-demo", "local_demo_1").allowed).toBe(false);
  });

  test("IndexedDB v3 upgrade folds both former workspaces into one and drops every fee and tenant field", () => {
    const project: Record<string, unknown> = { projectId: "p1", tenantId: "tenant_beta", graph: {}, updatedAt: 1 };
    upgradeProjectRowToV3(project);
    expect(project).toEqual({ projectId: "p1", graph: {}, updatedAt: 1 });

    const run: Record<string, unknown> = {
      runId: "r1",
      projectId: "p1",
      tenantId: "tenant_alpha",
      ledgerEnv: "sqlite-bff",
      ledgerInstanceId: "bff_ledger_abc",
      approvalId: "apr_1",
      quotedWeightedMs: 37_500,
      reservations: [{ feeKind: "video_base" }, { feeKind: "enhance" }],
      status: "succeeded",
    };
    upgradeRunRowToV3(run);
    expect(run).toEqual({
      runId: "r1",
      projectId: "p1",
      backendEnv: "sqlite-bff",
      backendInstanceId: "bff_ledger_abc",
      enhanceMode: "4k",
      status: "succeeded",
    });
    const plain: Record<string, unknown> = { runId: "r2", reservations: [{ feeKind: "video_base" }] };
    upgradeRunRowToV3(plain);
    expect(plain).toEqual({ runId: "r2" });

    const artifact: Record<string, unknown> = { artifactId: "a1", tenantId: "tenant_alpha", meta: { ownerTenantId: "tenant_alpha", mediaKind: "video" } };
    upgradeArtifactRowToV3(artifact);
    expect(artifact).toEqual({ artifactId: "a1", meta: { mediaKind: "video" } });

    const plan = planMetaUpgradeToV3(
      [
        { key: "custom_agents_v1::tenant_beta", value: [{ id: "agent_b" }, { id: "agent_shared", from: "beta" }], updatedAt: 1 },
        { key: "custom_agents_v1::tenant_alpha", value: [{ id: "agent_a" }, { id: "agent_shared", from: "alpha" }], updatedAt: 1 },
        { key: "active_agent_id_v1::tenant_beta", value: "agent_b", updatedAt: 1 },
        { key: "active_agent_id_v1::tenant_alpha", value: "agent_a", updatedAt: 1 },
        { key: "cached_usage_tenant_alpha", value: { quota: 1 }, updatedAt: 1 },
        { key: "last_bff_ledger_v1", value: { ledgerInstanceId: "bff_ledger_abc", lastSeenAt: 42 }, updatedAt: 1 },
        { key: "unrelated_setting", value: true, updatedAt: 1 },
      ],
      1000,
    );
    expect(plan.remove.sort()).toEqual([
      "active_agent_id_v1::tenant_alpha",
      "active_agent_id_v1::tenant_beta",
      "cached_usage_tenant_alpha",
      "custom_agents_v1::tenant_alpha",
      "custom_agents_v1::tenant_beta",
      "last_bff_ledger_v1",
    ]);
    const put = Object.fromEntries(plan.put.map((r) => [r.key, r.value]));
    expect((put.custom_agents_v1 as Array<{ id: string }>).map((a) => a.id).sort()).toEqual(["agent_a", "agent_b", "agent_shared"]);
    expect(put.active_agent_id_v1).toBe("agent_a");
    expect(put.last_bff_backend_v1).toEqual({ instanceId: "bff_ledger_abc", lastSeenAt: 42 });
  });

  test("Bring-your-own-key: presets are OpenAI-compatible https endpoints and base URLs cannot smuggle secrets", () => {
    for (const p of LLM_PROVIDER_PRESETS) {
      if (p.id === "custom") {
        expect(p.baseUrl).toBe("");
        continue;
      }
      const v = validateLlmBaseUrl(p.baseUrl);
      expect(v.ok).toBe(true);
      expect(p.baseUrl.startsWith("https://")).toBe(true);
    }
    expect(DEFAULT_LLM_CONFIG.apiKey).toBe("");
    expect(findLlmPreset("no-such-provider").id).toBe("custom");

    expect(validateLlmBaseUrl("https://api.example.com/v1/")).toEqual({ ok: true, url: "https://api.example.com/v1" });
    expect(validateLlmBaseUrl("http://localhost:11434/v1")).toEqual({ ok: true, url: "http://localhost:11434/v1" });
    expect(validateLlmBaseUrl("http://127.0.0.1:1234/v1").ok).toBe(true);
    for (const bad of [
      "",
      "not a url",
      "http://api.example.com/v1",
      "ftp://api.example.com",
      "https://user:pass@api.example.com/v1",
      "https://api.example.com/v1?key=sk-123",
      "https://api.example.com/v1#sk-123",
      "javascript:alert(1)",
    ]) {
      expect(validateLlmBaseUrl(bad).ok).toBe(false);
    }
  });

  test("M2 Android Customer Beta: flavor isolation, storyboard playback trim/xfade responsiveness, and sanitized feedback formatting", () => {
    // 1. Flavor resolution: native Android or VITE_DEER_APP_FLAVOR=customer-beta -> customer-beta
    expect(resolveAppFlavor({ envFlavor: "customer-beta", isNative: false })).toBe("customer-beta");
    expect(resolveAppFlavor({ isNative: true })).toBe("customer-beta");
    expect(resolveAppFlavor({ search: "?flavor=customer-beta", isNative: false })).toBe("customer-beta");
    expect(resolveAppFlavor({ envFlavor: "dev-offline", isNative: true })).toBe("dev-offline");
    expect(resolveAppFlavor({ isNative: false, search: "" })).toBe("dev-offline");

    // 2. Storyboard local playback plan reflects trim edits & xfade overlaps immediately
    const g = createDemoClayStoryboard(1_700_000_000_000, "m2play");
    const planInitial = buildStoryboardPlaybackPlan(g);
    expect(planInitial.segments).toHaveLength(3);
    // 5 + 5 + 5 - 0.5 - 0.5 = 14.0s
    expect(planInitial.totalDurationSec).toBe(14);

    // Mid-crossfade between clip 0 (ends 5.0) and clip 1 (starts 4.5): t=4.75 -> incomingOpacity = 0.5
    const xfadeFrame = samplePlaybackFrameAt(planInitial, 4.75);
    expect(xfadeFrame.primary?.index).toBe(0);
    expect(xfadeFrame.incoming?.index).toBe(1);
    expect(xfadeFrame.incomingOpacity).toBeCloseTo(0.5, 2);

    // Edit clip 1 trimEndSec from 5 -> 2.5s AND edit shot prompt text -> playback updates immediately!
    g.timeline.clips[0]!.trimEndSec = 2.5;
    const vid1 = g.nodes.find((n) => n.id === g.timeline.clips[0]!.sourceNodeId)!;
    (vid1.config as { prompt: string }).prompt = "客户实测改写：慢推暖光木屋特写";
    const planEdited = buildStoryboardPlaybackPlan(g);
    // 2.5 + 5 + 5 - 0.5 - 0.5 = 11.5s
    expect(planEdited.totalDurationSec).toBe(11.5);
    expect(planEdited.segments[0]!.promptText).toBe("客户实测改写：慢推暖光木屋特写");

    // 3. Feedback formatter includes exact beta version, build code, page & text — zero secrets/projects
    const payload = buildSanitizedFeedbackPayload({
      draft: {
        tags: ["改镜头顺手度", "样片预览节奏"],
        message: "手机改描述很顺手，希望能支持手势拖拽排序。",
        contact: "试用客户小王",
        updatedAt: 1_700_000_000_000,
      },
      appInfo: {
        appName: BRAND.displayName,
        appId: BRAND.androidBetaAppId,
        versionName: BRAND.appVersion,
        versionCode: BRAND.androidVersionCode,
        platform: "android",
      },
      context: {
        pageLabel: "分镜流",
        selectedShotTitle: "视频段 2 · 镜 2→3",
      },
    });
    expect(payload.version).toBe("0.2.0-beta.4");
    expect(payload.build).toBe(20005);
    expect(payload.appId).toBe("studio.deer.app.beta");
    expect(payload.autoAttachedProjectOrSecrets).toBe(false);

    const shareText = formatFeedbackShareText({
      draft: {
        tags: payload.tags,
        message: payload.message,
        contact: payload.contact,
        updatedAt: 1_700_000_000_000,
      },
      appInfo: {
        appName: BRAND.displayName,
        appId: BRAND.androidBetaAppId,
        versionName: BRAND.appVersion,
        versionCode: BRAND.androidVersionCode,
        platform: "android",
      },
      context: { pageLabel: "分镜流", selectedShotTitle: "视频段 2 · 镜 2→3" },
    });
    expect(shareText).toContain("0.2.0-beta.4 (build 20005)");
    expect(shareText).toContain("studio·deer·app·beta");
    expect(shareText).not.toContain("studio.deer.app.beta");
    expect(shareText).toContain("所在页面：分镜流 / 视频段 2 · 镜 2→3");
    expect(shareText).toContain("未自动附带工程、素材或任何密钥");
  });

  test("M2 beta.3 Super Agents: imported custom agents appear first, resolve safely, and never overwrite built-in agents", () => {
    const imported = parseExternalAgentImport(SAMPLE_EXTERNAL_AGENT_MARKDOWN, {
      now: 1_766_900_000_000,
      sourceChannel: "paste",
    });
    expect(imported.ok).toBe(true);
    const customList = imported.agents;
    const merged = getAllAgents(customList);
    expect(merged.length).toBe(BUILTIN_AGENT_PACKS.length + 1);
    expect(merged[0]!.id).toBe(customList[0]!.id);
    expect(resolveAgentById(customList, customList[0]!.id).name).toBe("电影感雨夜氛围导演");
    expect(resolveAgentById(customList, "nonexistent-id").id).toBe(BUILTIN_AGENT_PACKS[0]!.id);
  });

  test("Codex Round-6 beta.2: short-clip duplicate never creates negative trimStartSec, round-trips .deer.zip cleanly, rejects legacy invalid negative trim, and unifies 0.5s xfade duration", async () => {
    // 1. Short & regular duplicate ranges (0.5s, 1.0s, 4.0s, non-zero in-points)
    const rHalf = computeDuplicatedClipRange({ trimStartSec: 0, trimEndSec: 0.5 });
    expect(rHalf).toEqual({ trimStartSec: 0, trimEndSec: 0.5 });
    // Repeating duplicate on the duplicated 0.5s clip stays valid!
    expect(computeDuplicatedClipRange(rHalf)).toEqual({ trimStartSec: 0, trimEndSec: 0.5 });

    const rOne = computeDuplicatedClipRange({ trimStartSec: 0, trimEndSec: 1.0 });
    expect(rOne).toEqual({ trimStartSec: 0, trimEndSec: 1.0 });

    const rFour = computeDuplicatedClipRange({ trimStartSec: 0, trimEndSec: 4.0 });
    expect(rFour).toEqual({ trimStartSec: 1.0, trimEndSec: 4.0 });

    const rNonZeroLong = computeDuplicatedClipRange({ trimStartSec: 1.5, trimEndSec: 4.0 });
    expect(rNonZeroLong).toEqual({ trimStartSec: 2.5, trimEndSec: 4.0 });

    const rNonZeroShort = computeDuplicatedClipRange({ trimStartSec: 2.0, trimEndSec: 2.5 });
    expect(rNonZeroShort).toEqual({ trimStartSec: 2.0, trimEndSec: 2.5 });

    // Normalization clamps negative/inverted/NaN inputs safely
    expect(normalizeClipTrimRange(-2, 0.5)).toEqual({ trimStartSec: 0, trimEndSec: 0.5 });
    expect(normalizeClipTrimRange(4, 3)).toEqual({ trimStartSec: 4, trimEndSec: 4.5 });

    // 2. Full portable .deer.zip round-trip after duplicating a 0.5s clip -> imports cleanly with 4 clips!
    const g = createDemoClayStoryboard(1_700_000_000_000, "r6half");
    g.timeline.clips[0]!.trimStartSec = 0;
    g.timeline.clips[0]!.trimEndSec = 0.5;

    // Unified playback duration for 0.5s (xfade 0.5s clamped to 0.225s) + 5s (xfade 0.5s) + 5s = 9.775s -> 9.8s
    const planHalf = buildStoryboardPlaybackPlan(g);
    expect(planHalf.totalDurationSec.toFixed(1)).toBe("9.8");

    const dupRange = computeDuplicatedClipRange(g.timeline.clips[0]!);
    g.timeline.clips.push({
      ...structuredClone(g.timeline.clips[0]!),
      clipId: "clip_dup_half_sec",
      label: "镜 1→2（复用裁段）",
      trimStartSec: dupRange.trimStartSec,
      trimEndSec: dupRange.trimEndSec,
      order: 3,
      transitionAfter: { type: "cut", durationSec: 0 },
    });
    expect(findInvalidTimelineClips(g.timeline.clips)).toHaveLength(0);

    const zipBytes = await exportFullProjectZip({ graph: g, assetPayloads: [] });
    const imported = await importFullProjectZip(zipBytes);
    expect(imported.ok).toBe(true);
    if (imported.ok) {
      expect(imported.data.graph.timeline.clips).toHaveLength(4);
      expect(imported.data.graph.timeline.clips[3]!.trimStartSec).toBe(0);
      expect(imported.data.graph.timeline.clips[3]!.trimEndSec).toBe(0.5);
    }

    // 3. Legacy negative-inpoint bundle MUST STILL be strictly rejected by importFullProjectZip
    //    (NEVER weaken import validation!) AND detected + explicitly repairable pre-export!
    const gBroken = structuredClone(g);
    gBroken.timeline.clips[3]!.trimStartSec = -0.5;
    const issues = findInvalidTimelineClips(gBroken.timeline.clips);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.clipIndex).toBe(4);
    expect(issues[0]!.reason).toContain("-0.5");

    const brokenZip = await exportFullProjectZip({ graph: gBroken, assetPayloads: [] });
    const rejected = await importFullProjectZip(brokenZip);
    expect(rejected.ok).toBe(false);

    const repairedClips = repairInvalidTimelineClips(gBroken.timeline.clips);
    expect(findInvalidTimelineClips(repairedClips)).toHaveLength(0);
    expect(repairedClips[3]!.trimStartSec).toBe(0);
    expect(repairedClips[3]!.trimEndSec).toBe(0.5);
  });

  test("M2 beta.4 Direct Live H3 v1.7.0: URL guard, capability sync (enhance disabled), and live-h3 backend affinity", async () => {
    expect(validateLiveH3BaseUrl(DEFAULT_LIVE_H3_URL)).toEqual({ ok: true, url: DEFAULT_LIVE_H3_URL });
    expect(validateLiveH3BaseUrl("http://1.95.69.170/h3-api").ok).toBe(false);
    expect(validateLiveH3BaseUrl("https://user:pass@1.95.69.170/h3-api").ok).toBe(false);
    expect(validateLiveH3BaseUrl("https://1.95.69.170/h3-api?key=1").ok).toBe(false);

    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/v1/capabilities")) {
        return new Response(
          JSON.stringify({
            version: "1.7.0",
            routes: { fast: true, cinema: true, looped: true, ref: true, omni: false },
            route_concurrency: { fast: 2, cinema: 2, looped: 2, ref: 2, omni: 0 },
            v170_features: { dual_tp4_pool: true, early_blend_f0_pin: true, clean_audio_kv_tail: true },
            enhance: { enabled: false },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ tenant: "beta_01", name: "内测席位 #1" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const conn = await connectLiveH3(DEFAULT_LIVE_H3_URL, "sk-h3-test-valid-key", mockFetch);
    expect(conn.ok).toBe(true);
    if (conn.ok) {
      expect(conn.capabilities.version).toBe("1.7.0");
      expect(conn.capabilities.enhanceEnabled).toBe(false);
      expect(conn.capabilities.dualTp4Pool).toBe(true);
      expect(conn.capabilities.routes.ref).toBe(true);
      expect(conn.tenantName).toBe("内测席位 #1");
    }

    expect(
      evaluateBackendAffinityForReconcile({
        activeMode: "live-h3",
        activeInstanceId: "live_h3_1.95.69.170",
        expectedBackendEnv: "live-h3",
        expectedInstanceId: "live_h3_1.95.69.170",
      }),
    ).toEqual({ allowed: true, target: "live-h3" });
    expect(
      evaluateBackendAffinityForReconcile({
        activeMode: "local-demo",
        activeInstanceId: "demo_1",
        expectedBackendEnv: "live-h3",
        expectedInstanceId: "live_h3_1.95.69.170",
      }).allowed,
    ).toBe(false);
  });
});
