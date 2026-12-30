import { z } from "zod";
import { DEFAULT_CAMERA_CONFIG } from "./camera";
import {
  PORT_COMPATIBILITY,
  TARGET_HANDLE_MAX_INPUTS,
  type AspectRatio,
  type CanvasEdge,
  type CanvasGraph,
  type CanvasNode,
  type EnhanceMode,
  type PortKind,
  type StudioNodeKind,
  type TargetHandle,
  type VideoTier,
} from "./schema";

const ASPECT_RATIOS = ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] as const;
const VIDEO_TIERS = ["fast", "cinema", "looped", "ref", "omni"] as const;
const ENHANCE_MODES = ["none", "1080p_master", "2k", "4k"] as const;
const TARGET_HANDLES = [
  "prompt",
  "camera",
  "reference",
  "firstFrame",
  "lastFrame",
  "sourceAudio",
  "clips",
  "music",
] as const;

const createNodeOpSchema = z
  .object({
    op: z.literal("create"),
    alias: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/, "alias 须为字母开头的短标识"),
    kind: z.enum(["asset", "script", "camera", "image", "video", "master"]),
    title: z.string().min(1).max(80).optional(),
    stage: z.enum(["outline", "style", "grid", "keyframe", "video", "master"]).optional(),
    groupId: z.string().max(48).optional(),
    prompt: z.string().max(4000).optional(),
    ratio: z.enum(ASPECT_RATIOS).optional(),
    seconds: z.number().int().min(4).max(30).optional(),
    tier: z.enum(VIDEO_TIERS).optional(),
    inlineEnhance: z.enum(ENHANCE_MODES).optional(),
    isGrid: z.boolean().optional(),
  })
  .strict();

const updateNodeOpSchema = z
  .object({
    op: z.literal("update"),
    alias: z.string().min(1),
    title: z.string().min(1).max(80).optional(),
    prompt: z.string().max(4000).optional(),
    ratio: z.enum(ASPECT_RATIOS).optional(),
    seconds: z.number().int().min(4).max(30).optional(),
    tier: z.enum(VIDEO_TIERS).optional(),
    inlineEnhance: z.enum(ENHANCE_MODES).optional(),
  })
  .strict();

const connectOpSchema = z
  .object({
    op: z.literal("connect"),
    from: z.string().min(1),
    to: z.string().min(1),
    port: z.enum(TARGET_HANDLES),
  })
  .strict();

const disconnectOpSchema = z
  .object({
    op: z.literal("disconnect"),
    from: z.string().min(1),
    to: z.string().min(1),
    port: z.enum(TARGET_HANDLES).optional(),
  })
  .strict();

const deleteNodeOpSchema = z
  .object({
    op: z.literal("delete"),
    alias: z.string().min(1),
  })
  .strict();

export const planCanvasPayloadSchema = z
  .object({
    baseRevision: z.number().int().nonnegative(),
    ops: z
      .array(
        z.discriminatedUnion("op", [
          createNodeOpSchema,
          updateNodeOpSchema,
          connectOpSchema,
          disconnectOpSchema,
          deleteNodeOpSchema,
        ]),
      )
      .min(1)
      .max(32),
  })
  .strict();

export type PlanCanvasPayload = z.infer<typeof planCanvasPayloadSchema>;

export interface PlanRepairIssue {
  index: number;
  field: string;
  reason: string;
  allowedValues?: readonly string[];
}

export interface PlanValidationResult {
  ok: boolean;
  nextGraph?: CanvasGraph;
  touchedAliases?: string[];
  summaryLines?: string[];
  issues?: PlanRepairIssue[];
}

function defaultOutputPortForKind(kind: StudioNodeKind): PortKind {
  switch (kind) {
    case "camera":
      return "camera";
    case "image":
      return "image";
    case "video":
    case "master":
      return "video";
    case "script":
      return "text";
    case "asset":
      return "image";
  }
}

function actualOutputPort(node: CanvasNode): PortKind {
  if (node.kind === "asset") {
    const mk = (node.config as { mediaKind?: string }).mediaKind;
    if (mk === "audio") return "audio";
    if (mk === "video") return "video";
    if (mk === "note") return "text";
    return "image";
  }
  return defaultOutputPortForKind(node.kind);
}

/** Kahn topological check; returns true if the directed graph contains a cycle. */
export function hasGraphCycle(nodes: CanvasNode[], edges: CanvasEdge[]): boolean {
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const n of nodes) {
    inDegree.set(n.id, 0);
    adj.set(n.id, []);
  }
  for (const e of edges) {
    if (!adj.has(e.source) || !inDegree.has(e.target)) continue;
    adj.get(e.source)!.push(e.target);
    inDegree.set(e.target, (inDegree.get(e.target) ?? 0) + 1);
  }
  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }
  let visited = 0;
  while (queue.length > 0) {
    const cur = queue.shift()!;
    visited += 1;
    for (const nxt of adj.get(cur) ?? []) {
      const nextDeg = (inDegree.get(nxt) ?? 0) - 1;
      inDegree.set(nxt, nextDeg);
      if (nextDeg === 0) queue.push(nxt);
    }
  }
  return visited !== nodes.length;
}

function buildDefaultNodeConfig(
  kind: StudioNodeKind,
  op: z.infer<typeof createNodeOpSchema>,
): CanvasNode["config"] {
  const ratio: AspectRatio = op.ratio ?? "16:9";
  switch (kind) {
    case "asset":
      return { mediaKind: "image", noteText: op.prompt };
    case "script":
      return { summary: op.prompt ?? "", characters: [], shots: [] };
    case "camera":
      return { ...DEFAULT_CAMERA_CONFIG, customSuffix: op.prompt ?? "" };
    case "image":
      return {
        prompt: op.prompt ?? "",
        ratio,
        size: "1K",
        isGrid: Boolean(op.isGrid),
        gridLayout: op.isGrid ? "2x2" : undefined,
        gridCells: op.isGrid
          ? [0, 1, 2, 3].map((idx) => ({
              cellIndex: idx,
              title: `第 ${idx + 1} 格`,
              prompt: op.prompt ?? "",
              selected: true,
              referenceNodeAliases: [],
            }))
          : undefined,
      };
    case "video":
      return {
        prompt: op.prompt ?? "",
        requestedTier: (op.tier ?? "fast") as VideoTier,
        seconds: op.seconds ?? 5,
        ratio,
        resolution: "1080p",
        inlineEnhance: (op.inlineEnhance ?? "none") as EnhanceMode,
        targetFps: 24,
        autoAntiBlur: true,
      };
    case "master":
      return {
        targetFps: 24,
        enhanceMode: (op.inlineEnhance ?? "none") as EnhanceMode,
        defaultTransitionSec: 0.5,
      };
  }
}

/**
 * Validates and applies a declarative `plan_canvas` payload strictly on a cloned copy of
 * the graph. Never starts a generation. Returns structured single-retry repair issues on failure.
 */
export function validateAndApplyPlanOps(
  graph: CanvasGraph,
  rawPayload: unknown,
  now = Date.now(),
): PlanValidationResult {
  const parsed = planCanvasPayloadSchema.safeParse(rawPayload);
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map((issue) => ({
        index: typeof issue.path[1] === "number" ? issue.path[1] : -1,
        field: issue.path.join(".") || "root",
        reason: issue.message,
      })),
    };
  }

  const payload = parsed.data;
  if (payload.baseRevision !== graph.contentRevision) {
    return {
      ok: false,
      issues: [
        {
          index: -1,
          field: "baseRevision",
          reason: `画布内容版本已变为 ${graph.contentRevision}（提案基线为 ${payload.baseRevision}），请基于最新版本重新规划。`,
        },
      ],
    };
  }

  const nextGraph: CanvasGraph = structuredClone(graph);
  const issues: PlanRepairIssue[] = [];
  const touchedAliases = new Set<string>();
  const summaryLines: string[] = [];

  const findByAlias = (alias: string) => nextGraph.nodes.find((n) => n.alias === alias);

  for (let i = 0; i < payload.ops.length; i++) {
    const op = payload.ops[i]!;
    if (op.op === "create") {
      if (findByAlias(op.alias)) {
        issues.push({
          index: i,
          field: "alias",
          reason: `别名 "${op.alias}" 已存在，禁止重复创建。`,
        });
        continue;
      }
      const colMap: Record<StudioNodeKind, number> = {
        asset: 0,
        script: 0,
        camera: 1,
        image: 2,
        video: 3,
        master: 4,
      };
      const col = colMap[op.kind];
      const sameColCount = nextGraph.nodes.filter((n) => colMap[n.kind] === col).length;
      const newNode: CanvasNode = {
        id: `n_${op.alias}_${now.toString(36)}_${i}`,
        alias: op.alias,
        kind: op.kind,
        title: op.title ?? `${op.kind}:${op.alias}`,
        stage: op.stage,
        groupId: op.groupId,
        position: { x: 80 + col * 340, y: 80 + sameColCount * 240 },
        config: buildDefaultNodeConfig(op.kind, op),
        updatedAt: now,
      };
      nextGraph.nodes.push(newNode);
      touchedAliases.add(op.alias);
      summaryLines.push(`新增 ${op.kind} 节点「${newNode.title}」(${op.alias})`);
    } else if (op.op === "update") {
      const target = findByAlias(op.alias);
      if (!target) {
        issues.push({
          index: i,
          field: "alias",
          reason: `未找到待更新节点 "${op.alias}"。`,
          allowedValues: nextGraph.nodes.map((n) => n.alias),
        });
        continue;
      }
      if (op.title) target.title = op.title;
      const cfg = target.config as unknown as Record<string, unknown>;
      if (op.prompt !== undefined && "prompt" in cfg) cfg.prompt = op.prompt;
      if (op.ratio !== undefined && "ratio" in cfg) cfg.ratio = op.ratio;
      if (op.seconds !== undefined && "seconds" in cfg) cfg.seconds = op.seconds;
      if (op.tier !== undefined && "requestedTier" in cfg) cfg.requestedTier = op.tier;
      if (op.inlineEnhance !== undefined && "inlineEnhance" in cfg) cfg.inlineEnhance = op.inlineEnhance;
      target.updatedAt = now;
      touchedAliases.add(op.alias);
      summaryLines.push(`更新节点「${target.title}」(${op.alias})`);
    } else if (op.op === "connect") {
      const src = findByAlias(op.from);
      const dst = findByAlias(op.to);
      if (!src) {
        issues.push({
          index: i,
          field: "from",
          reason: `源节点 "${op.from}" 不存在。`,
          allowedValues: nextGraph.nodes.map((n) => n.alias),
        });
        continue;
      }
      if (!dst) {
        issues.push({
          index: i,
          field: "to",
          reason: `目标节点 "${op.to}" 不存在。`,
          allowedValues: nextGraph.nodes.map((n) => n.alias),
        });
        continue;
      }
      if (src.id === dst.id) {
        issues.push({ index: i, field: "to", reason: "节点不能连接到自身。" });
        continue;
      }
      const srcPort = actualOutputPort(src);
      const expectedPort = PORT_COMPATIBILITY[op.port];
      if (srcPort !== expectedPort) {
        issues.push({
          index: i,
          field: "port",
          reason: `端口类型不匹配：源节点输出为 ${srcPort}，但端口 ${op.port} 要求 ${expectedPort}。`,
          allowedValues: Object.entries(PORT_COMPATIBILITY)
            .filter(([, p]) => p === srcPort)
            .map(([k]) => k),
        });
        continue;
      }
      const existingToPort = nextGraph.edges.filter(
        (e) => e.target === dst.id && e.targetHandle === op.port,
      );
      const alreadyConnected = existingToPort.some((e) => e.source === src.id);
      if (alreadyConnected) continue;

      const maxInputs = TARGET_HANDLE_MAX_INPUTS[op.port];
      if (existingToPort.length >= maxInputs) {
        issues.push({
          index: i,
          field: "port",
          reason: `节点 "${dst.alias}" 的端口 ${op.port} 最多支持 ${maxInputs} 条输入连线。`,
        });
        continue;
      }
      nextGraph.edges.push({
        id: `e_${src.id}_${dst.id}_${op.port}`,
        source: src.id,
        sourceHandle: srcPort,
        target: dst.id,
        targetHandle: op.port,
        order: existingToPort.length,
      });
      touchedAliases.add(dst.alias);
      summaryLines.push(`连接 ${src.alias} → ${dst.alias}.${op.port}`);
    } else if (op.op === "disconnect") {
      const src = findByAlias(op.from);
      const dst = findByAlias(op.to);
      if (!src || !dst) {
        issues.push({ index: i, field: "from", reason: "断开连线的源或目标节点不存在。" });
        continue;
      }
      nextGraph.edges = nextGraph.edges.filter(
        (e) =>
          !(
            e.source === src.id &&
            e.target === dst.id &&
            (op.port ? e.targetHandle === op.port : true)
          ),
      );
      touchedAliases.add(dst.alias);
      summaryLines.push(`断开 ${src.alias} → ${dst.alias}`);
    } else if (op.op === "delete") {
      const target = findByAlias(op.alias);
      if (!target) {
        issues.push({ index: i, field: "alias", reason: `待删除节点 "${op.alias}" 不存在。` });
        continue;
      }
      nextGraph.nodes = nextGraph.nodes.filter((n) => n.id !== target.id);
      nextGraph.edges = nextGraph.edges.filter(
        (e) => e.source !== target.id && e.target !== target.id,
      );
      nextGraph.timeline.clips = nextGraph.timeline.clips.filter(
        (c) => c.sourceNodeId !== target.id,
      );
      summaryLines.push(`删除节点「${target.title}」(${op.alias})`);
    }
  }

  if (issues.length === 0 && hasGraphCycle(nextGraph.nodes, nextGraph.edges)) {
    issues.push({
      index: -1,
      field: "ops",
      reason: "操作结果存在循环依赖（环路），画布图谱必须为有向无环图 (DAG)。",
    });
  }

  if (issues.length > 0) {
    return { ok: false, issues };
  }

  nextGraph.revision += 1;
  nextGraph.contentRevision += 1;
  nextGraph.updatedAt = now;
  return {
    ok: true,
    nextGraph,
    touchedAliases: [...touchedAliases],
    summaryLines,
  };
}

/**
 * Enforces the Codex Director single-repair contract:
 * 1) Validate first payload; if valid, return immediately.
 * 2) If invalid, call `repairOnce(issues)` AT MOST ONCE with only `{ index, field, reason, allowedValues }`.
 * 3) Validate repaired payload; if still invalid, return failure cleanly (NEVER auto-apply!).
 */
export function validatePlanWithSingleRepair(
  graph: CanvasGraph,
  initialPayload: unknown,
  repairOnce: (issues: PlanRepairIssue[]) => unknown,
  now = Date.now(),
): {
  ok: boolean;
  repaired: boolean;
  attempts: number;
  result: PlanValidationResult;
  firstIssues?: PlanRepairIssue[];
} {
  const first = validateAndApplyPlanOps(graph, initialPayload, now);
  if (first.ok) {
    return { ok: true, repaired: false, attempts: 1, result: first };
  }
  const repairedPayload = repairOnce(first.issues ?? []);
  const second = validateAndApplyPlanOps(graph, repairedPayload, now);
  return {
    ok: second.ok,
    repaired: second.ok,
    attempts: 2,
    result: second,
    firstIssues: first.issues,
  };
}

/**
 * Expands selected cells of a 2x2 storyboard grid node into independent 1080p keyframe nodes
 * referencing the grid node (never hard-cropping).
 */
export function buildExpandGridPlan(
  graph: CanvasGraph,
  gridNodeId: string,
): PlanCanvasPayload | null {
  const gridNode = graph.nodes.find((n) => n.id === gridNodeId && n.kind === "image");
  if (!gridNode) return null;
  const cfg = gridNode.config as {
    prompt: string;
    ratio: AspectRatio;
    gridCells?: Array<{ cellIndex: number; title: string; prompt: string; selected: boolean }>;
  };
  const cells = (cfg.gridCells ?? []).filter((c) => c.selected);
  if (cells.length === 0) return null;

  const ops: PlanCanvasPayload["ops"] = [];
  for (const cell of cells) {
    const alias = `${gridNode.alias}_kf${cell.cellIndex + 1}`;
    if (graph.nodes.some((n) => n.alias === alias)) continue;
    ops.push({
      op: "create",
      alias,
      kind: "image",
      title: cell.title || `高清关键帧 ${cell.cellIndex + 1}`,
      stage: "keyframe",
      groupId: `${gridNode.alias}_keyframes`,
      prompt: cell.prompt || cfg.prompt,
      ratio: cfg.ratio,
    });
    ops.push({
      op: "connect",
      from: gridNode.alias,
      to: alias,
      port: "reference",
    });
  }
  if (ops.length === 0) return null;
  return { baseRevision: graph.contentRevision, ops };
}

/**
 * Explicitly constructs either:
 *  - "continuous_fl2va": N keyframes -> N-1 first+last frame transitions (1->2, 2->3, 3->4)
 *  - "independent_shots": N keyframes -> N independent single-frame video shots
 */
export function buildVideoSeriesPlan(
  graph: CanvasGraph,
  keyframeAliases: string[],
  mode: "continuous_fl2va" | "independent_shots",
  options?: { seconds?: number; ratio?: AspectRatio; masterAlias?: string },
): PlanCanvasPayload | null {
  const sec = options?.seconds ?? 5;
  const ratio = options?.ratio ?? "16:9";
  if (mode === "continuous_fl2va" && keyframeAliases.length < 2) return null;
  if (mode === "independent_shots" && keyframeAliases.length < 1) return null;

  const ops: PlanCanvasPayload["ops"] = [];
  const master = options?.masterAlias
    ? graph.nodes.find((n) => n.alias === options.masterAlias && n.kind === "master")
    : graph.nodes.find((n) => n.kind === "master");

  if (mode === "continuous_fl2va") {
    for (let i = 0; i < keyframeAliases.length - 1; i++) {
      const fromA = keyframeAliases[i]!;
      const toA = keyframeAliases[i + 1]!;
      const vAlias = `vid_fl_${i + 1}to${i + 2}`;
      if (graph.nodes.some((n) => n.alias === vAlias)) continue;
      ops.push({
        op: "create",
        alias: vAlias,
        kind: "video",
        title: `首尾帧过渡 ${i + 1}→${i + 2}`,
        stage: "video",
        groupId: "video_fl2va_batch",
        prompt: `镜头从第 ${i + 1} 帧自然平滑过渡至第 ${i + 2} 帧，保持角色造型、光线与材质完全一致。`,
        ratio,
        seconds: sec,
        tier: "omni",
      });
      ops.push({ op: "connect", from: fromA, to: vAlias, port: "firstFrame" });
      ops.push({ op: "connect", from: toA, to: vAlias, port: "lastFrame" });
      if (master) ops.push({ op: "connect", from: vAlias, to: master.alias, port: "clips" });
    }
  } else {
    for (let i = 0; i < keyframeAliases.length; i++) {
      const kf = keyframeAliases[i]!;
      const vAlias = `vid_shot_${i + 1}`;
      if (graph.nodes.some((n) => n.alias === vAlias)) continue;
      ops.push({
        op: "create",
        alias: vAlias,
        kind: "video",
        title: `独立分镜 ${i + 1}`,
        stage: "video",
        groupId: "video_independent_batch",
        prompt: `基于第 ${i + 1} 帧首帧自然延展动态表演与微运镜，保持主体一致。`,
        ratio,
        seconds: sec,
        tier: "omni",
      });
      ops.push({ op: "connect", from: kf, to: vAlias, port: "firstFrame" });
      if (master) ops.push({ op: "connect", from: vAlias, to: master.alias, port: "clips" });
    }
  }

  if (ops.length === 0) return null;
  return { baseRevision: graph.contentRevision, ops };
}
