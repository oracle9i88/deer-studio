import type {
  AspectRatio,
  CanvasGraph,
  CanvasNode,
  EnhanceMode,
  GatewayCapabilities,
  ImageNodeConfig,
  MasterNodeConfig,
  VideoNodeConfig,
} from "./schema";

/**
 * Batch planning: decides, for each selected node, which job runs on which route and model,
 * and rejects combinations the gateway cannot execute. Deer Studio is free software, so a
 * plan carries no prices, quotas or approvals — only what will run and why.
 */

export const DEFAULT_CAPABILITIES: GatewayCapabilities = {
  version: "1.7.0-m1a-sim",
  routes: {
    fast: true,
    cinema: true,
    omni: true,
    ref: false, // Explicitly disabled until Ref2VA weights are deployed
  },
  disallowedCombinations: [
    {
      code: "DISALLOWED_REF_PLUS_FL2VA",
      reason: "当前集群未开放主体参考(ref)与首尾帧(FL2VA)同时混传，请仅保留一种参考输入。",
    },
  ],
  enhance: {
    enabled: true,
    modelName: "SeedVR2-7B-Sharp",
    maxUploadMiB: 50,
    // Until vertical/square v2.1.0 is live-verified in M1b, only 16:9 is verified for SeedVR2.
    verifiedRatios: ["16:9"],
  },
  artifactTtlHours: 72,
};

/** v1.7.0 4×910B1 Looped-H3 TP4 live capability profile (unlocked when connected to h3_omni_gateway v1.7.0). */
export const V170_CAPABILITIES: GatewayCapabilities = {
  version: "1.7.0",
  routes: {
    fast: true,
    cinema: true,
    looped: true,
    omni: true,
    ref: true,
  },
  v170Features: {
    enabled: true,
    cleanAudioKvTail: true,
    earlyBlendF0Pin: true,
    ref2vaMultiRef: true,
    signageTextR1Guard: true,
    grainStabilize: true,
  },
  disallowedCombinations: [
    {
      code: "DISALLOWED_REF_PLUS_FL2VA",
      reason: "暂不支持主体参考(ref)与首尾帧(FL2VA)同时混传，请仅保留一种参考输入。",
    },
  ],
  enhance: {
    enabled: true,
    modelName: "SeedVR2-7B-Sharp",
    maxUploadMiB: 50,
    verifiedRatios: ["16:9"],
  },
  artifactTtlHours: 72,
};

/**
 * Fail-closed profile used by a live BFF until the gateway's real `/v1/capabilities` has been
 * read: every route is off, so nothing is dispatched on guessed capabilities.
 */
export const UNSYNCED_CAPABILITIES: GatewayCapabilities = {
  version: "unsynced",
  routes: { fast: false, cinema: false, looped: false, omni: false, ref: false },
  disallowedCombinations: [],
  enhance: { enabled: false, modelName: "SeedVR2-7B-Sharp", maxUploadMiB: 50, verifiedRatios: [] },
  artifactTtlHours: 72,
};

export interface StandaloneEnhanceSpec {
  sourceArtifactId: string;
  enhanceMode: Exclude<EnhanceMode, "none">;
}

export interface ResolvedArtifactMetadata {
  artifactId: string;
  mediaKind: "image" | "video" | "audio";
  variant: "orig" | "enhanced";
  durationSec?: number;
  aspectRatio?: AspectRatio;
}

export type JobOp = "image" | "video" | "enhance" | "merge";

export interface PlannedJob {
  nodeId: string;
  nodeAlias: string;
  nodeTitle: string;
  op: JobOp;
  requestedRoute: string;
  resolvedRoute: string;
  resolvedModel: string;
  routeChanged: boolean;
  routeChangeReason?: string;
  inputDigest: string;
  sourceArtifactId?: string;
  /** Duration and ratio the job will produce (standalone enhance: locked to the immutable source artifact). */
  durationSec?: number;
  aspectRatio?: AspectRatio;
  /** Enhancement applied by this job; "none" means only an original artifact is produced. */
  enhanceMode: EnhanceMode;
  /** Duration breakdown for master merge jobs. */
  durationNote?: {
    inputTotalSec: number;
    outputRenderedSec: number;
    outputFrames: number;
    derivedRatios: AspectRatio[];
  };
}

export interface BatchPlan {
  projectId: string;
  contentRevision: number;
  items: PlannedJob[];
}

export interface PlanError {
  code:
    | "DISALLOWED_REF_PLUS_FL2VA"
    | "ROUTE_UNAVAILABLE"
    | "UNVERIFIED_ENHANCE_RATIO"
    | "EMPTY_TIMELINE"
    | "MISSING_SOURCE_CLIP"
    | "INVALID_TIMELINE_CLIP"
    | "INVALID_TRANSITION_OVERLAP"
    | "MISSING_ENHANCED_ARTIFACT"
    | "MISSING_SOURCE_ARTIFACT"
    | "MISSING_SOURCE_METADATA"
    | "INVALID_NODE_OP"
    | "EMPTY_BATCH";
  nodeId?: string;
  message: string;
}

/** Stable deterministic string digest (FNV-1a 64-bit hex) for browser + Bun compatibility. */
export function stableDigest(value: unknown): string {
  const canonical = canonicalJson(value);
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < canonical.length; i++) {
    const c = canonical.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c ^ (i & 0xff);
    h2 = Math.imul(h2, 0x01000193);
  }
  return (
    ((h1 >>> 0).toString(16).padStart(8, "0")) +
    ((h2 >>> 0).toString(16).padStart(8, "0"))
  );
}

function canonicalJson(val: unknown): string {
  if (val === null || typeof val !== "object") return JSON.stringify(val);
  if (Array.isArray(val)) return "[" + val.map(canonicalJson).join(",") + "]";
  const keys = Object.keys(val as Record<string, unknown>).sort();
  return (
    "{" +
    keys
      .map((k) => JSON.stringify(k) + ":" + canonicalJson((val as Record<string, unknown>)[k]))
      .join(",") +
    "}"
  );
}

export interface ResolvedNodeInputs {
  hasFirstFrame: boolean;
  hasLastFrame: boolean;
  hasSourceAudio: boolean;
  referenceCount: number;
  upstreamClipCount: number;
  upstreamDigests: Array<{ edgeId: string; sourceId: string; handle: string; activeRunId?: string; previewUrl?: string }>;
}

export function inspectNodeInputs(graph: CanvasGraph, nodeId: string): ResolvedNodeInputs {
  const incoming = graph.edges.filter((e) => e.target === nodeId);
  const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
  let hasFirstFrame = false;
  let hasLastFrame = false;
  let hasSourceAudio = false;
  let referenceCount = 0;
  let upstreamClipCount = 0;
  const upstreamDigests: ResolvedNodeInputs["upstreamDigests"] = [];

  for (const edge of incoming) {
    const src = nodeMap.get(edge.source);
    if (!src) continue;
    if (edge.targetHandle === "firstFrame") hasFirstFrame = true;
    if (edge.targetHandle === "lastFrame") hasLastFrame = true;
    if (edge.targetHandle === "sourceAudio") hasSourceAudio = true;
    if (edge.targetHandle === "reference") referenceCount += 1;
    if (edge.targetHandle === "clips") upstreamClipCount += 1;
    upstreamDigests.push({
      edgeId: edge.id,
      sourceId: src.id,
      handle: edge.targetHandle,
      activeRunId: src.activeRunId,
      previewUrl: src.previewUrl,
    });
  }

  upstreamDigests.sort((a, b) => a.edgeId.localeCompare(b.edgeId));
  return {
    hasFirstFrame,
    hasLastFrame,
    hasSourceAudio,
    referenceCount,
    upstreamClipCount,
    upstreamDigests,
  };
}

export function computeNodeInputDigest(graph: CanvasGraph, node: CanvasNode): string {
  const inputs = inspectNodeInputs(graph, node.id);
  // Deliberately excludes node.position so dragging on canvas NEVER invalidates runs.
  return stableDigest({
    kind: node.kind,
    config: node.config,
    timeline: node.kind === "master" ? graph.timeline : undefined,
    upstreamDigests: inputs.upstreamDigests,
  });
}

/**
 * Canonical frozen request digest shared identically by Web Core and the SQLite BFF.
 * Depends strictly on effective node inputs, standalone enhance target artifacts and
 * timeline parameters, so an idempotent replay is recognised as the same request.
 */
export function computeBatchRequestDigest(params: {
  graph: CanvasGraph;
  nodeIds: string[];
  enhanceSpecs?: Record<string, StandaloneEnhanceSpec>;
  artifactMetadata?: Record<string, ResolvedArtifactMetadata>;
}): string {
  const uniqueIds = [...new Set(params.nodeIds)].sort();
  const nodeMap = new Map(params.graph.nodes.map((n) => [n.id, n]));
  const items = uniqueIds.map((nodeId) => {
    const node = nodeMap.get(nodeId);
    const enhanceSpec = params.enhanceSpecs?.[nodeId] ?? null;
    if (!node) {
      return { nodeId, missing: true, enhanceSpec };
    }
    if (enhanceSpec) {
      const meta = params.artifactMetadata?.[enhanceSpec.sourceArtifactId];
      // Standalone enhance digest binds strictly to immutable source artifact metadata + target enhance mode!
      return {
        nodeId,
        kind: node.kind,
        standaloneEnhance: {
          sourceArtifactId: enhanceSpec.sourceArtifactId,
          enhanceMode: enhanceSpec.enhanceMode,
          durationSec: meta?.durationSec ?? null,
          aspectRatio: meta?.aspectRatio ?? null,
          variant: meta?.variant ?? null,
        },
      };
    }
    return {
      nodeId,
      kind: node.kind,
      inputDigest: computeNodeInputDigest(params.graph, node),
      standaloneEnhance: null,
    };
  });
  return stableDigest({
    projectId: params.graph.projectId,
    contentRevision: params.graph.contentRevision,
    items,
  });
}

function validateEnhanceRatio(
  mode: EnhanceMode,
  ratio: AspectRatio,
  capabilities: GatewayCapabilities,
  nodeId: string,
): PlanError | null {
  if (mode === "none") return null;
  if (!capabilities.enhance.enabled) {
    return {
      code: "ROUTE_UNAVAILABLE",
      nodeId,
      message: "当前集群未启用精修服务。",
    };
  }
  if (!capabilities.enhance.verifiedRatios.includes(ratio)) {
    return {
      code: "UNVERIFIED_ENHANCE_RATIO",
      nodeId,
      message: `当前精修仅已验证 ${capabilities.enhance.verifiedRatios.join(" / ")} 画幅；${ratio} 画幅需待 SeedVR2 v2.1.0 补边裁剪实测通过后开放。`,
    };
  }
  return null;
}

/** Clamps a video node's requested length to the 4–30 s window every route accepts. */
export function clampVideoSeconds(seconds: number): number {
  return Math.max(4, Math.min(30, Math.round(seconds)));
}

/**
 * Pure planner shared by the offline simulator and the SQLite BFF. Resolves the exact execution
 * route for every selected node, surfacing automatic route changes (e.g. fast -> omni) with a
 * reason, and validates timeline trims, transitions and enhancement ratios up front.
 */
export function planBatch(params: {
  graph: CanvasGraph;
  nodeIds: string[];
  enhanceSpecs?: Record<string, StandaloneEnhanceSpec>;
  artifactMetadata?: Record<string, ResolvedArtifactMetadata>;
  capabilities?: GatewayCapabilities;
}): { ok: true; plan: BatchPlan } | { ok: false; error: PlanError } {
  const capabilities = params.capabilities ?? DEFAULT_CAPABILITIES;
  const uniqueIds = [...new Set(params.nodeIds)];

  if (uniqueIds.length === 0) {
    return { ok: false, error: { code: "EMPTY_BATCH", message: "请至少选择一个可执行节点。" } };
  }

  const nodeMap = new Map(params.graph.nodes.map((n) => [n.id, n]));
  const items: PlannedJob[] = [];

  for (const nodeId of uniqueIds) {
    const node = nodeMap.get(nodeId);
    if (!node) {
      return { ok: false, error: { code: "INVALID_NODE_OP", nodeId, message: `节点 ${nodeId} 不存在。` } };
    }
    const inputs = inspectNodeInputs(params.graph, node.id);
    const inputDigest = computeNodeInputDigest(params.graph, node);

    if (node.kind === "image") {
      const cfg = node.config as ImageNodeConfig;
      const hasRef = inputs.referenceCount > 0;
      const resolvedRoute =
        hasRef && !capabilities.routes.omni && capabilities.v170Features?.enabled
          ? "fast"
          : hasRef
            ? "omni"
            : "fast";
      if (!capabilities.routes[resolvedRoute]) {
        return { ok: false, error: { code: "ROUTE_UNAVAILABLE", nodeId, message: `路由 ${resolvedRoute} 当前不可用。` } };
      }
      items.push({
        nodeId: node.id,
        nodeAlias: node.alias,
        nodeTitle: node.title,
        op: "image",
        requestedRoute: resolvedRoute,
        resolvedRoute,
        resolvedModel: "minimax-h3-image",
        routeChanged: false,
        routeChangeReason: hasRef ? "带参考图，走参考图重绘" : undefined,
        inputDigest,
        aspectRatio: cfg.ratio,
        enhanceMode: "none",
      });
      continue;
    }

    if (node.kind === "video") {
      const cfg = node.config as VideoNodeConfig;
      const standaloneSpec = params.enhanceSpecs?.[node.id];

      // Standalone enhance-only retry on an existing immutable original artifact (NEVER regenerates base video!)
      // Validates against the immutable source artifact's actual duration & aspectRatio,
      // NEVER the editable draft node config.
      if (standaloneSpec) {
        if (!standaloneSpec.sourceArtifactId?.trim()) {
          return {
            ok: false,
            error: {
              code: "MISSING_SOURCE_ARTIFACT",
              nodeId: node.id,
              message: `节点「${node.title}」缺少不可变原片产物标识，无法发起单独精修。`,
            },
          };
        }
        const sourceMeta = params.artifactMetadata?.[standaloneSpec.sourceArtifactId];
        if (
          !sourceMeta ||
          sourceMeta.mediaKind !== "video" ||
          typeof sourceMeta.durationSec !== "number" ||
          !Number.isFinite(sourceMeta.durationSec) ||
          sourceMeta.durationSec <= 0 ||
          !sourceMeta.aspectRatio
        ) {
          return {
            ok: false,
            error: {
              code: "MISSING_SOURCE_METADATA",
              nodeId: node.id,
              message: `原片产物 (${standaloneSpec.sourceArtifactId}) 缺少真实时长或画幅元数据，无法按草稿参数精修；请先补齐源片信息或重新生成原片。`,
            },
          };
        }

        const enhanceErr = validateEnhanceRatio(
          standaloneSpec.enhanceMode,
          sourceMeta.aspectRatio,
          capabilities,
          node.id,
        );
        if (enhanceErr) return { ok: false, error: enhanceErr };

        const enhDigest = stableDigest({
          op: "standalone_enhance",
          sourceArtifactId: standaloneSpec.sourceArtifactId,
          enhanceMode: standaloneSpec.enhanceMode,
          sourceDurationSec: sourceMeta.durationSec,
          sourceAspectRatio: sourceMeta.aspectRatio,
          sourceVariant: sourceMeta.variant,
        });
        const draftDiffers =
          cfg.seconds !== sourceMeta.durationSec || cfg.ratio !== sourceMeta.aspectRatio;
        items.push({
          nodeId: node.id,
          nodeAlias: node.alias,
          nodeTitle: node.title,
          op: "enhance",
          requestedRoute: "enhance",
          resolvedRoute: "enhance",
          resolvedModel: capabilities.enhance.modelName,
          routeChanged: draftDiffers,
          routeChangeReason: draftDiffers
            ? `已锁定原片实际规格 ${sourceMeta.durationSec}s · ${sourceMeta.aspectRatio} 精修（草稿已改为 ${cfg.seconds}s · ${cfg.ratio}，如需精修新版请先重生成原片）`
            : `基于现有不可变原片 (${standaloneSpec.sourceArtifactId} · ${sourceMeta.durationSec}s · ${sourceMeta.aspectRatio}) 单独补精修，不重新生成原片`,
          inputDigest: enhDigest,
          sourceArtifactId: standaloneSpec.sourceArtifactId,
          durationSec: sourceMeta.durationSec,
          aspectRatio: sourceMeta.aspectRatio,
          enhanceMode: standaloneSpec.enhanceMode,
        });
        continue;
      }

      const hasFl2va = inputs.hasFirstFrame || inputs.hasLastFrame;
      const hasLegacyOmniOnly = inputs.hasLastFrame || inputs.hasSourceAudio;
      const hasSingleFirstFrameOnly = inputs.hasFirstFrame && !inputs.hasLastFrame && !inputs.hasSourceAudio;
      const hasMediaControl = hasFl2va || inputs.hasSourceAudio;

      // Hard guard: never allow reference_images + first/last frame together
      if (inputs.referenceCount > 0 && hasFl2va) {
        return {
          ok: false,
          error: {
            code: "DISALLOWED_REF_PLUS_FL2VA",
            nodeId: node.id,
            message: `节点「${node.title}」同时接入了主体参考图与首尾帧。当前能力声明未开放二者混传，请拆除其中一种连线。`,
          },
        };
      }

      if ((inputs.referenceCount > 0 || cfg.requestedTier === "ref") && !capabilities.routes.ref) {
        return {
          ok: false,
          error: {
            code: "ROUTE_UNAVAILABLE",
            nodeId: node.id,
            message: `节点「${node.title}」需要多主体参考(ref)路由，但当前集群尚未启用 Ref2VA 权重。`,
          },
        };
      }

      const enhanceErr = validateEnhanceRatio(cfg.inlineEnhance, cfg.ratio, capabilities, node.id);
      if (enhanceErr) return { ok: false, error: enhanceErr };

      const requestedRoute = cfg.requestedTier;
      let resolvedRoute: "fast" | "cinema" | "looped" | "ref" | "omni" = requestedRoute;
      let routeChanged = false;
      let routeChangeReason: string | undefined;

      if (inputs.referenceCount > 0 || requestedRoute === "ref") {
        resolvedRoute = "ref";
        routeChanged = requestedRoute !== "ref";
        routeChangeReason = "已启用 v1.7.0 Ref2VA 多主体锁角色（强制 R=1 防分身 + 棚级音频）";
      } else if (hasLegacyOmniOnly && requestedRoute !== "omni") {
        resolvedRoute = "omni";
        routeChanged = true;
        const triggers: string[] = [];
        if (inputs.hasLastFrame) triggers.push("首尾帧");
        if (inputs.hasSourceAudio) triggers.push("锁定源音频");
        routeChangeReason = `已接入${triggers.join("与")}，自动切换为 omni 全能通道`;
      } else if (hasSingleFirstFrameOnly && requestedRoute !== "omni") {
        if (capabilities.v170Features?.earlyBlendF0Pin) {
          // v1.7.0 Early-Blend F0-Pin handles single-frame I2V directly without switching to omni.
          routeChanged = false;
          routeChangeReason = "已启用 v1.7.0 Early-Blend F0-Pin 首帧锁定（SSIM 0.99），保留原档位无需切换 omni";
        } else {
          resolvedRoute = "omni";
          routeChanged = true;
          routeChangeReason = "已接入首尾帧，自动切换为 omni 全能通道";
        }
      } else if (hasMediaControl && requestedRoute !== "omni") {
        resolvedRoute = "omni";
        routeChanged = true;
        routeChangeReason = "已接入媒体控制信号，自动切换为 omni 全能通道";
      }

      if (resolvedRoute === "looped" && !capabilities.routes.looped) {
        if (capabilities.routes.cinema) {
          resolvedRoute = "cinema";
          routeChanged = true;
          routeChangeReason = "当前节点未单独挂载 looped 路由，自动回落至 cinema 档位";
        } else {
          return { ok: false, error: { code: "ROUTE_UNAVAILABLE", nodeId, message: "路由 looped 当前不可用。" } };
        }
      }

      if (!capabilities.routes[resolvedRoute]) {
        return { ok: false, error: { code: "ROUTE_UNAVAILABLE", nodeId, message: `路由 ${resolvedRoute} 当前不可用。` } };
      }

      items.push({
        nodeId: node.id,
        nodeAlias: node.alias,
        nodeTitle: node.title,
        op: "video",
        requestedRoute,
        resolvedRoute,
        resolvedModel: `minimax-h3-${resolvedRoute}`,
        routeChanged,
        routeChangeReason,
        inputDigest,
        durationSec: clampVideoSeconds(cfg.seconds),
        aspectRatio: cfg.ratio,
        enhanceMode: cfg.inlineEnhance,
      });
      continue;
    }

    if (node.kind === "master") {
      const cfg = node.config as MasterNodeConfig;
      const clips = params.graph.timeline.clips;
      if (clips.length === 0) {
        return {
          ok: false,
          error: {
            code: "EMPTY_TIMELINE",
            nodeId: node.id,
            message: "时间线为空，请先添加至少 1 段可用视频片段再合片或精修。",
          },
        };
      }

      // Derive actual source ratios & strictly validate clip source bounds, artifact variant availability, and two-sided xfade headroom
      const derivedRatios = new Set<AspectRatio>();
      let inputTotalSec = 0;
      let overlapTotalSec = 0;
      const clipDurations: number[] = [];

      for (let cIdx = 0; cIdx < clips.length; cIdx++) {
        const clip = clips[cIdx]!;
        const srcNode = nodeMap.get(clip.sourceNodeId);
        if (!srcNode) {
          return {
            ok: false,
            error: {
              code: "MISSING_SOURCE_CLIP",
              nodeId: node.id,
              message: `时间线片段「${clip.label}」引用的源节点 (${clip.sourceNodeId}) 不存在或已删除，无法合片。`,
            },
          };
        }

        const selectedArtifactMeta = clip.artifactId
          ? params.artifactMetadata?.[clip.artifactId]
          : undefined;

        const sourceMaxSec =
          typeof selectedArtifactMeta?.durationSec === "number" && selectedArtifactMeta.durationSec > 0
            ? selectedArtifactMeta.durationSec
            : srcNode.kind === "video"
              ? clampVideoSeconds((srcNode.config as VideoNodeConfig).seconds)
              : 30;
        if (
          !Number.isFinite(clip.trimStartSec) ||
          !Number.isFinite(clip.trimEndSec) ||
          clip.trimStartSec < 0 ||
          clip.trimEndSec <= clip.trimStartSec ||
          clip.trimEndSec > sourceMaxSec
        ) {
          return {
            ok: false,
            error: {
              code: "INVALID_TIMELINE_CLIP",
              nodeId: node.id,
              message: `片段「${clip.label}」裁点 [${clip.trimStartSec}s–${clip.trimEndSec}s] 非法或超出片源实际时长 (${sourceMaxSec}s)，请修正后再合片。`,
            },
          };
        }

        // Verify enhanced variant actually exists before permitting merge/enhance
        if (clip.artifactVariant === "enhanced") {
          const hasEnhancedAsset =
            selectedArtifactMeta?.variant === "enhanced" ||
            Boolean(srcNode.enhancedPreviewUrl) ||
            Boolean(clip.artifactId?.startsWith("art_enh_"));
          if (!hasEnhancedAsset) {
            return {
              ok: false,
              error: {
                code: "MISSING_ENHANCED_ARTIFACT",
                nodeId: node.id,
                message: `片段「${clip.label}」指定使用精修版本，但该镜头尚无可用精修产物；请先单独补精修，或明确改选原片版本。`,
              },
            };
          }
        }

        const clipDur = Number((clip.trimEndSec - clip.trimStartSec).toFixed(3));
        clipDurations.push(clipDur);
        inputTotalSec += clipDur;

        if (selectedArtifactMeta?.aspectRatio) {
          derivedRatios.add(selectedArtifactMeta.aspectRatio);
        } else if (srcNode.kind === "video") {
          derivedRatios.add((srcNode.config as VideoNodeConfig).ratio);
        } else if (srcNode.kind === "image") {
          derivedRatios.add((srcNode.config as ImageNodeConfig).ratio);
        } else {
          derivedRatios.add("16:9");
        }
      }

      // Two-sided crossfade headroom validation across adjacent clips (both outgoing AND incoming clips must have room!)
      for (let cIdx = 0; cIdx < clips.length; cIdx++) {
        const clip = clips[cIdx]!;
        const durA = clipDurations[cIdx]!;
        const prevXfade =
          cIdx > 0 && clips[cIdx - 1]!.transitionAfter.type === "xfade"
            ? Math.max(0, clips[cIdx - 1]!.transitionAfter.durationSec)
            : 0;
        const nextXfade =
          cIdx < clips.length - 1 && clip.transitionAfter.type === "xfade"
            ? Math.max(0, clip.transitionAfter.durationSec)
            : 0;

        if (cIdx < clips.length - 1 && clip.transitionAfter.type === "xfade") {
          const durB = clipDurations[cIdx + 1]!;
          if (nextXfade <= 0 || nextXfade >= durA || nextXfade >= durB) {
            return {
              ok: false,
              error: {
                code: "INVALID_TRANSITION_OVERLAP",
                nodeId: node.id,
                message: `片段「${clip.label}」(${durA.toFixed(1)}s) 与下一段「${clips[cIdx + 1]!.label}」(${durB.toFixed(1)}s) 的 ${nextXfade}s 叠化超出相邻片段可用时长，请缩短叠化或改用硬切。`,
              },
            };
          }
          overlapTotalSec += nextXfade;
        }
        if (prevXfade + nextXfade >= durA) {
          return {
            ok: false,
            error: {
              code: "INVALID_TRANSITION_OVERLAP",
              nodeId: node.id,
              message: `片段「${clip.label}」(${durA.toFixed(1)}s) 前后叠化总时长 (${(prevXfade + nextXfade).toFixed(1)}s) 已耗尽有效画面，请调短叠化时长。`,
            },
          };
        }
      }

      const ratioList = [...derivedRatios];
      if (cfg.enhanceMode !== "none") {
        // Validate EVERY derived ratio against capabilities.enhance.verifiedRatios
        for (const r of ratioList) {
          const enhanceErr = validateEnhanceRatio(cfg.enhanceMode, r, capabilities, node.id);
          if (enhanceErr) return { ok: false, error: enhanceErr };
        }
      }

      // Exact rendered output duration (e.g., 3x5s - 2x0.5s = 14s = 336 frames @ 24fps)
      const outputRenderedSec = Math.max(0.5, Number((inputTotalSec - overlapTotalSec).toFixed(3)));
      const outputFrames = Math.round(outputRenderedSec * cfg.targetFps);
      const withEnhance = cfg.enhanceMode !== "none";

      const mixedRatioNote =
        ratioList.length > 1
          ? `检测到混合画幅（${ratioList.join(" / ")}），合片将统一居中适配首个画幅 ${ratioList[0]}`
          : undefined;

      items.push({
        nodeId: node.id,
        nodeAlias: node.alias,
        nodeTitle: node.title,
        op: withEnhance ? "enhance" : "merge",
        requestedRoute: "master",
        resolvedRoute: withEnhance ? "master+enhance" : "master",
        resolvedModel: withEnhance ? capabilities.enhance.modelName : "ffmpeg-merge",
        routeChanged: Boolean(mixedRatioNote),
        routeChangeReason: mixedRatioNote,
        inputDigest,
        durationSec: outputRenderedSec,
        aspectRatio: ratioList[0],
        enhanceMode: cfg.enhanceMode,
        durationNote: {
          inputTotalSec,
          outputRenderedSec,
          outputFrames,
          derivedRatios: ratioList,
        },
      });
      continue;
    }

    return {
      ok: false,
      error: {
        code: "INVALID_NODE_OP",
        nodeId: node.id,
        message: `节点「${node.title}」(${node.kind}) 属于策划/素材节点，无需算力执行。`,
      },
    };
  }

  return {
    ok: true,
    plan: {
      projectId: params.graph.projectId,
      contentRevision: params.graph.contentRevision,
      items,
    },
  };
}
