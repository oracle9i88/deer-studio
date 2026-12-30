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
 * Canonical integer accounting unit: 1 支 (30s fast video) === 30,000 weightedMs.
 * All quoting, reservation, settlement, release, and batch summation stay strictly
 * in exact integers; conversion to display "支" happens ONLY at presentation time.
 */
export const UNIT_WEIGHTED_MS = 30_000 as const;

export const PRICE_VERSION = "2026-12-26.v1.7-integer-wms" as const;

/** Exact integer multipliers scaled by 1000 (1.0x = 1000 ms per second). */
export const ROUTE_MS_PER_SEC: Record<string, number> = {
  fast: 1_000,
  cinema: 1_800,
  looped: 2_200,
  omni: 6_000,
  omni_544p: 3_500,
  ref: 2_000,
};

/** Exact integer extra weightedMs per second for inline SeedVR2 enhancement. */
export const INLINE_ENHANCE_MS_PER_SEC: Record<EnhanceMode, number> = {
  none: 0,
  "1080p_master": 800,
  "2k": 1_000,
  "4k": 1_500,
};

/** Standalone post-enhance pricing per second (distinct from inline enhance). */
export const STANDALONE_ENHANCE_MS_PER_SEC: Record<EnhanceMode, number> = {
  none: 0,
  "1080p_master": 800,
  "2k": 1_000,
  "4k": 1_500,
};

/** Image generation exact weightedMs: 0.05 支 = 1,500 wms, 0.10 支 = 3,000 wms. */
export const IMAGE_TEXT_WEIGHTED_MS = 1_500 as const;
export const IMAGE_REF_WEIGHTED_MS = 3_000 as const;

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
  priceVersion: PRICE_VERSION,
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
  priceVersion: "2026-12-28.v1.7.0",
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

export interface QuoteLineItem {
  nodeId: string;
  nodeAlias: string;
  nodeTitle: string;
  op: "image" | "video" | "enhance" | "merge";
  requestedRoute: string;
  resolvedRoute: string;
  resolvedModel: string;
  routeChanged: boolean;
  routeChangeReason?: string;
  inputDigest: string;
  sourceArtifactId?: string;
  /** Authoritative billed duration & ratio (for standalone enhance: locked to immutable source artifact!). */
  durationSec?: number;
  aspectRatio?: AspectRatio;
  baseWeightedMs: number;
  enhanceWeightedMs: number;
  totalWeightedMs: number;
  /** Optional transparent duration breakdown for master merge/enhance billing. */
  durationNote?: {
    inputTotalSec: number;
    outputRenderedSec: number;
    outputFrames: number;
    derivedRatios: AspectRatio[];
  };
  feeBreakdown: Array<{
    feeKind: "image" | "video_base" | "enhance" | "merge";
    label: string;
    weightedMs: number;
  }>;
}

export interface ServerQuote {
  quoteId: string;
  tenantId: string;
  projectId: string;
  contentRevision: number;
  priceVersion: string;
  items: QuoteLineItem[];
  totalWeightedMs: number;
  displayUnits: string;
  createdAt: number;
  expiresAt: number;
  quoteToken: string;
}

export interface QuoteError {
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

/** Formats exact integer weightedMs to display "支" ONLY at UI boundaries. */
export function formatUnits(weightedMs: number, decimals = 2): string {
  if (!Number.isInteger(weightedMs)) {
    throw new Error(`weightedMs must be an integer, got ${weightedMs}`);
  }
  const units = weightedMs / UNIT_WEIGHTED_MS;
  return units.toFixed(decimals);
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
  // Deliberately excludes node.position so dragging on canvas NEVER invalidates quotes or runs.
  return stableDigest({
    kind: node.kind,
    config: node.config,
    timeline: node.kind === "master" ? graph.timeline : undefined,
    upstreamDigests: inputs.upstreamDigests,
  });
}

/**
 * Canonical frozen request digest shared identically by Web Core and SQLite BFF.
 * Depends strictly on effective node inputs, standalone enhance target artifacts,
 * and timeline parameters — NEVER on the live price catalog so idempotent lookup
 * still works cleanly after a priceVersion bump.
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
): QuoteError | null {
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

/**
 * Pure server-equivalent quote engine. Evaluates exact final execution routes and
 * integer weightedMs totals, surfacing route escalations (e.g. fast -> omni) explicitly.
 */
export function evaluateBatchQuote(params: {
  graph: CanvasGraph;
  nodeIds: string[];
  tenantId: string;
  enhanceSpecs?: Record<string, StandaloneEnhanceSpec>;
  artifactMetadata?: Record<string, ResolvedArtifactMetadata>;
  capabilities?: GatewayCapabilities;
  now?: number;
  ttlMs?: number;
}): { ok: true; quote: ServerQuote } | { ok: false; error: QuoteError } {
  const capabilities = params.capabilities ?? DEFAULT_CAPABILITIES;
  const now = params.now ?? Date.now();
  const ttlMs = params.ttlMs ?? 10 * 60 * 1000;
  const uniqueIds = [...new Set(params.nodeIds)];

  if (uniqueIds.length === 0) {
    return { ok: false, error: { code: "EMPTY_BATCH", message: "请至少选择一个可执行节点。" } };
  }

  const nodeMap = new Map(params.graph.nodes.map((n) => [n.id, n]));
  const items: QuoteLineItem[] = [];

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
      const wms = hasRef ? IMAGE_REF_WEIGHTED_MS : IMAGE_TEXT_WEIGHTED_MS;
      items.push({
        nodeId: node.id,
        nodeAlias: node.alias,
        nodeTitle: node.title,
        op: "image",
        requestedRoute: resolvedRoute,
        resolvedRoute,
        resolvedModel: "minimax-h3-image",
        routeChanged: false,
        routeChangeReason: hasRef ? "带参考图，走参考图重绘（0.10 支/张）" : undefined,
        inputDigest,
        baseWeightedMs: wms,
        enhanceWeightedMs: 0,
        totalWeightedMs: wms,
        feeBreakdown: [
          {
            feeKind: "image",
            label: hasRef ? `高清参考重绘 (${cfg.ratio})` : `高清文生图 (${cfg.ratio})`,
            weightedMs: wms,
          },
        ],
      });
      continue;
    }

    if (node.kind === "video") {
      const cfg = node.config as VideoNodeConfig;
      const standaloneSpec = params.enhanceSpecs?.[node.id];

      // Standalone enhance-only retry on an existing immutable original artifact (NEVER regenerates base video!)
      // Codex P0-3: Strictly price & validate from the immutable source artifact's actual duration & aspectRatio,
      // NEVER from the editable draft node config!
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
              message: `原片产物 (${standaloneSpec.sourceArtifactId}) 缺少真实时长或画幅元数据，拒绝按草稿参数计价；请先补齐源片信息或重新生成原片。`,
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

        const billedMs = Math.round(sourceMeta.durationSec * 1000);
        const enhRate = STANDALONE_ENHANCE_MS_PER_SEC[standaloneSpec.enhanceMode] ?? 0;
        const enhWms = Math.round((billedMs * enhRate) / 1000);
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
            ? `已锁定原片实际规格 ${sourceMeta.durationSec}s · ${sourceMeta.aspectRatio} 计费（草稿已改为 ${cfg.seconds}s · ${cfg.ratio}，如需精修新版请先重生成原片）`
            : `基于现有不可变原片 (${standaloneSpec.sourceArtifactId} · ${sourceMeta.durationSec}s · ${sourceMeta.aspectRatio}) 单独补精修，不重新生成原片`,
          inputDigest: enhDigest,
          sourceArtifactId: standaloneSpec.sourceArtifactId,
          durationSec: sourceMeta.durationSec,
          aspectRatio: sourceMeta.aspectRatio,
          baseWeightedMs: 0,
          enhanceWeightedMs: enhWms,
          totalWeightedMs: enhWms,
          feeBreakdown: [
            {
              feeKind: "enhance",
              label: `独立精修 ${capabilities.enhance.modelName} (${standaloneSpec.enhanceMode} · 原片实际 ${sourceMeta.durationSec}s · 保留原片)`,
              weightedMs: enhWms,
            },
          ],
        });
        continue;
      }

      const hasFl2va = inputs.hasFirstFrame || inputs.hasLastFrame;
      const hasLegacyOmniOnly = inputs.hasLastFrame || inputs.hasSourceAudio;
      const hasSingleFirstFrameOnly = inputs.hasFirstFrame && !inputs.hasLastFrame && !inputs.hasSourceAudio;
      const hasMediaControl = hasFl2va || inputs.hasSourceAudio;

      // Hard guard from Codex audit: never allow reference_images + first/last frame together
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
        routeChangeReason = "已启用 v1.7.0 Ref2VA 多主体锁角色（强制 R=1 防分身 + 棚级音频，2.0×）";
      } else if (hasLegacyOmniOnly && requestedRoute !== "omni") {
        resolvedRoute = "omni";
        routeChanged = true;
        const triggers: string[] = [];
        if (inputs.hasLastFrame) triggers.push("首尾帧");
        if (inputs.hasSourceAudio) triggers.push("锁定源音频");
        routeChangeReason = `已接入${triggers.join("与")}，自动切换为 omni 全能通道（6.0×）`;
      } else if (hasSingleFirstFrameOnly && requestedRoute !== "omni") {
        if (capabilities.v170Features?.earlyBlendF0Pin) {
          // v1.7.0 Early-Blend F0-Pin handles single-frame I2V directly without 6.0x omni escalation!
          routeChanged = false;
          routeChangeReason = "已启用 v1.7.0 Early-Blend F0-Pin 首帧锁定（SSIM 0.99），保留原档位免升级 omni";
        } else {
          resolvedRoute = "omni";
          routeChanged = true;
          routeChangeReason = "已接入首尾帧，自动切换为 omni 全能通道（6.0×）";
        }
      } else if (hasMediaControl && requestedRoute !== "omni") {
        resolvedRoute = "omni";
        routeChanged = true;
        routeChangeReason = "已接入媒体控制信号，自动切换为 omni 全能通道（6.0×）";
      }

      if (resolvedRoute === "looped" && !capabilities.routes.looped) {
        if (capabilities.routes.cinema) {
          resolvedRoute = "cinema";
          routeChanged = true;
          routeChangeReason = "当前节点未单独挂载 looped 路由，自动回落至 cinema 档位（1.8×）";
        } else {
          return { ok: false, error: { code: "ROUTE_UNAVAILABLE", nodeId, message: "路由 looped 当前不可用。" } };
        }
      }

      if (!capabilities.routes[resolvedRoute]) {
        return { ok: false, error: { code: "ROUTE_UNAVAILABLE", nodeId, message: `路由 ${resolvedRoute} 当前不可用。` } };
      }

      const sec = Math.max(4, Math.min(30, Math.round(cfg.seconds)));
      const rateKey = resolvedRoute === "omni" && cfg.resolution === "540p" ? "omni_544p" : resolvedRoute;
      const baseWms = sec * (ROUTE_MS_PER_SEC[rateKey] ?? 1_000);
      const enhWms = sec * (INLINE_ENHANCE_MS_PER_SEC[cfg.inlineEnhance] ?? 0);

      const feeBreakdown: QuoteLineItem["feeBreakdown"] = [
        {
          feeKind: "video_base",
          label: `${resolvedRoute} 视频 ${sec}s (${cfg.resolution} ${cfg.ratio})`,
          weightedMs: baseWms,
        },
      ];
      if (enhWms > 0) {
        feeBreakdown.push({
          feeKind: "enhance",
          label: `内联 ${capabilities.enhance.modelName} (${cfg.inlineEnhance})`,
          weightedMs: enhWms,
        });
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
        durationSec: sec,
        aspectRatio: cfg.ratio,
        baseWeightedMs: baseWms,
        enhanceWeightedMs: enhWms,
        totalWeightedMs: baseWms + enhWms,
        feeBreakdown,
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
            message: "时间线为空，请先添加至少 1 段可用视频片段再询价合片或精修。",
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
              message: `时间线片段「${clip.label}」引用的源节点 (${clip.sourceNodeId}) 不存在或已删除，无法询价。`,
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
              ? Math.max(4, Math.min(30, Math.round((srcNode.config as VideoNodeConfig).seconds)))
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
              message: `片段「${clip.label}」裁点 [${clip.trimStartSec}s–${clip.trimEndSec}s] 非法或超出片源实际时长 (${sourceMaxSec}s)，请修正后再询价。`,
            },
          };
        }

        // Verify enhanced variant actually exists before permitting merge/enhance quote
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
        // Validate EVERY derived ratio against capabilities.enhance.verifiedRatios (fixes P0 #6!)
        for (const r of ratioList) {
          const enhanceErr = validateEnhanceRatio(cfg.enhanceMode, r, capabilities, node.id);
          if (enhanceErr) return { ok: false, error: enhanceErr };
        }
      }

      // Bill post-merge enhance strictly on exact rendered output duration (e.g., 3x5s - 2x0.5s = 14s = 336 frames @ 24fps)
      const outputRenderedSec = Math.max(0.5, Number((inputTotalSec - overlapTotalSec).toFixed(3)));
      const outputFrames = Math.round(outputRenderedSec * cfg.targetFps);
      const billedOutputMs = Math.round(outputRenderedSec * 1000);
      // Integer weightedMs: (billedOutputMs * ratePerSec) / 1000 — exact integer for 0.5s increments!
      const enhRatePerSec = STANDALONE_ENHANCE_MS_PER_SEC[cfg.enhanceMode] ?? 0;
      const enhWms = cfg.enhanceMode === "none" ? 0 : Math.round((billedOutputMs * enhRatePerSec) / 1000);

      const mixedRatioNote =
        ratioList.length > 1
          ? `检测到混合画幅（${ratioList.join(" / ")}），合片将统一居中适配首个画幅 ${ratioList[0]}`
          : undefined;

      const feeBreakdown: QuoteLineItem["feeBreakdown"] = [
        {
          feeKind: "merge",
          label: `多段叠化合片（输入 ${inputTotalSec.toFixed(1)}s → 输出 ${outputRenderedSec.toFixed(1)}s / ${outputFrames} 帧 @ ${cfg.targetFps}fps）`,
          weightedMs: 0,
        },
      ];
      if (enhWms > 0) {
        feeBreakdown.push({
          feeKind: "enhance",
          label: `独立精修 ${capabilities.enhance.modelName} (${cfg.enhanceMode} · 按输出 ${outputRenderedSec.toFixed(1)}s 计费)`,
          weightedMs: enhWms,
        });
      }
      items.push({
        nodeId: node.id,
        nodeAlias: node.alias,
        nodeTitle: node.title,
        op: enhWms > 0 ? "enhance" : "merge",
        requestedRoute: "master",
        resolvedRoute: enhWms > 0 ? "master+enhance" : "master",
        resolvedModel: enhWms > 0 ? capabilities.enhance.modelName : "ffmpeg-merge",
        routeChanged: Boolean(mixedRatioNote),
        routeChangeReason: mixedRatioNote,
        inputDigest,
        baseWeightedMs: 0,
        enhanceWeightedMs: enhWms,
        totalWeightedMs: enhWms,
        durationNote: {
          inputTotalSec,
          outputRenderedSec,
          outputFrames,
          derivedRatios: ratioList,
        },
        feeBreakdown,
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

  // Sum strictly in exact integers before formatting display units
  const totalWeightedMs = items.reduce((sum, item) => sum + item.totalWeightedMs, 0);
  const expiresAt = now + ttlMs;
  const nonce =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().replace(/-/g, "").slice(0, 12)
      : Math.random().toString(36).slice(2, 12);
  const quoteId =
    "qt_" + stableDigest({ now, nonce, tenantId: params.tenantId, items: items.map((i) => i.inputDigest) });
  const quoteToken =
    "qtok_" +
    stableDigest({
      quoteId,
      tenantId: params.tenantId,
      projectId: params.graph.projectId,
      contentRevision: params.graph.contentRevision,
      priceVersion: capabilities.priceVersion,
      totalWeightedMs,
      expiresAt,
      items: items.map((i) => ({
        nodeId: i.nodeId,
        inputDigest: i.inputDigest,
        resolvedRoute: i.resolvedRoute,
        totalWeightedMs: i.totalWeightedMs,
      })),
    });

  return {
    ok: true,
    quote: {
      quoteId,
      tenantId: params.tenantId,
      projectId: params.graph.projectId,
      contentRevision: params.graph.contentRevision,
      priceVersion: capabilities.priceVersion,
      items,
      totalWeightedMs,
      displayUnits: formatUnits(totalWeightedMs, 2),
      createdAt: now,
      expiresAt,
      quoteToken,
    },
  };
}
