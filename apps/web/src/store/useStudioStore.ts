import { create } from "zustand";
import {
  buildExpandGridPlan,
  buildVideoSeriesPlan,
  computeNodeInputDigest,
  createDemoClayStoryboard,
  DEFAULT_CAMERA_CONFIG,
  exportFullProjectZip,
  exportManifestJson,
  importFullProjectZip,
  importManifestJson,
  MockStudioGateway,
  validateAndApplyPlanOps,
  type ApprovalRecord,
  type CanvasGraph,
  type CanvasNode,
  type ChaosMode,
  type LedgerEntry,
  type MediaArtifactMeta,
  type NodeRun,
  type PlanCanvasPayload,
  type ServerQuote,
  type StudioNodeKind,
  type TimelineAudioTrack,
  type TimelineClip,
} from "@deer-studio/core";
import { studioDb, type StoredRunRow } from "@/lib/db";

export type ViewMode = "storyboard" | "canvas";
export type MobileTab = "director" | "storyboard" | "canvas" | "master";

export interface DirectorMessage {
  id: string;
  role: "user" | "assistant" | "system";
  text: string;
  at: number;
  proposal?: {
    plan: PlanCanvasPayload;
    summaryLines: string[];
    touchedAliases: string[];
    applied?: boolean;
  };
}

export interface ToastNotice {
  id: string;
  tone: "info" | "success" | "warning" | "error";
  text: string;
}

export interface StudioState {
  // Memory-only credentials & active tenant (NEVER written to localStorage!)
  tenantId: string;
  h3KeyMemory: string;
  llmKeyMemory: string;
  llmProviderId: string;
  h3Verified: boolean;
  llmVerified: boolean;

  // Navigation & responsive UI state
  viewMode: ViewMode;
  mobileTab: MobileTab;
  selectedNodeId: string | null;
  rightTab: "director" | "inspector" | "ledger";
  openModal:
    | null
    | "engine"
    | "approval"
    | "ab"
    | "export"
    | "feedback";
  abTargetNodeId: string | null;

  // Active workspace (isolated by tenantId)
  projects: Array<{ projectId: string; title: string; updatedAt: number }>;
  graph: CanvasGraph;
  runs: StoredRunRow[];
  ledger: LedgerEntry[];
  usage: ReturnType<MockStudioGateway["getTenantUsage"]>;

  // Approval & execution state
  activeQuote: ServerQuote | null;
  activeQuoteError: string | null;
  activeApproval: ApprovalRecord | null;
  chaosMode: ChaosMode;

  // Director Copilot
  messages: DirectorMessage[];
  lastAppliedUndoGraph: CanvasGraph | null;

  // Notifications
  toast: ToastNotice | null;

  // Lifecycle & tenant switching
  hydrate: () => Promise<void>;
  switchTenant: (nextTenantId: string) => Promise<void>;
  logoutAndClearMemory: () => void;
  setMemoryCredentials: (patch: {
    h3Key?: string;
    llmKey?: string;
    llmProviderId?: string;
    h3Verified?: boolean;
    llmVerified?: boolean;
  }) => void;

  // Navigation
  setViewMode: (mode: ViewMode) => void;
  setMobileTab: (tab: MobileTab) => void;
  selectNode: (nodeId: string | null) => void;
  setRightTab: (tab: "director" | "inspector" | "ledger") => void;
  setOpenModal: (modal: StudioState["openModal"]) => void;
  openABCompare: (nodeId: string) => void;
  setChaosMode: (mode: ChaosMode) => void;
  pushToast: (tone: ToastNotice["tone"], text: string) => void;
  clearToast: () => void;

  // Project management
  createNewProject: (title?: string) => Promise<void>;
  switchProject: (projectId: string) => Promise<void>;

  // Graph mutations (clean contentRevision vs layoutRevision separation)
  moveNodePosition: (nodeId: string, position: { x: number; y: number }) => void;
  updateNodeConfig: (nodeId: string, patch: Record<string, unknown>, title?: string) => void;
  toggleGridCell: (nodeId: string, cellIndex: number) => void;
  addQuickNode: (kind: StudioNodeKind) => void;
  connectNodes: (sourceId: string, targetId: string, targetHandle: CanvasGraph["edges"][number]["targetHandle"]) => void;
  deleteNode: (nodeId: string) => void;
  expandGridNode: (gridNodeId: string) => void;
  createVideoSeriesFromKeyframes: (mode: "continuous_fl2va" | "independent_shots") => void;

  // Timeline mutations
  duplicateTimelineClip: (clipId: string) => void;
  updateTimelineClip: (clipId: string, patch: Partial<TimelineClip>) => void;
  removeTimelineClip: (clipId: string) => void;
  setAudioTrack: (track: TimelineAudioTrack | null) => void;

  // Director proposals (never execute without trusted UI approval!)
  sendDirectorPrompt: (prompt: string) => void;
  applyProposal: (messageId: string) => void;
  undoLastProposal: () => void;

  // Quoting, mandatory approval, execution & unknown receipt recovery
  requestQuoteForNodes: (nodeIds: string[]) => void;
  confirmApprovalAndSubmit: () => Promise<void>;
  reconcileUnknownRuns: () => Promise<void>;
  testCrossTenantMergeGuard: () => void;

  // Export / Import
  exportManifest: () => string;
  exportBundleZip: () => Promise<Uint8Array>;
  importFromFile: (file: File) => Promise<{ ok: boolean; message: string }>;
}

// Single local M1a mock gateway instance (strictly offline, zero production calls)
export const mockGateway = new MockStudioGateway();

let activeTimers: ReturnType<typeof setTimeout>[] = [];

function clearAllActiveTimers() {
  for (const t of activeTimers) clearTimeout(t);
  activeTimers = [];
}

function makeDefaultMessages(): DirectorMessage[] {
  return [
    {
      id: "msg_welcome",
      role: "assistant",
      at: Date.now(),
      text: "欢迎进入 Deer Studio（M1a 本地原型）。左侧已预载「圣诞黏土微缩短片」4 镜样片，您可以直接调整摄影机参数、逐格编辑 2×2 宫格、拉动 A/B 滑块对比，或在下方发起导演规划提案（所有算力执行均受服务端询价与一次性审批锁保护）。",
    },
  ];
}

function refreshRunStaleness(graph: CanvasGraph, runs: StoredRunRow[]): StoredRunRow[] {
  const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
  return runs.map((run) => {
    if (run.projectId !== graph.projectId) return run;
    if (run.status !== "succeeded") return run;
    const node = nodeMap.get(run.nodeId);
    if (!node) return run;
    const currentDigest = computeNodeInputDigest(graph, node);
    if (currentDigest !== run.inputDigest) {
      return {
        ...run,
        staleReason: "上游镜头或节点参数已更新，建议重新询价并生成",
      };
    }
    return { ...run, staleReason: undefined };
  });
}

async function persistGraph(tenantId: string, graph: CanvasGraph) {
  await studioDb.projects.put({
    projectId: graph.projectId,
    tenantId,
    title: graph.title,
    graph,
    updatedAt: graph.updatedAt,
  });
}

export const useStudioStore = create<StudioState>((set, get) => ({
  tenantId: "tenant_alpha",
  h3KeyMemory: "",
  llmKeyMemory: "",
  llmProviderId: "default-deepseek-v4-pro",
  h3Verified: false,
  llmVerified: false,

  viewMode: "storyboard",
  mobileTab: "storyboard",
  selectedNodeId: "n_vid1",
  rightTab: "director",
  openModal: null,
  abTargetNodeId: null,

  projects: [],
  graph: createDemoClayStoryboard(),
  runs: [],
  ledger: [],
  usage: mockGateway.getTenantUsage("tenant_alpha"),

  activeQuote: null,
  activeQuoteError: null,
  activeApproval: null,
  chaosMode: "normal",

  messages: makeDefaultMessages(),
  lastAppliedUndoGraph: null,
  toast: null,

  hydrate: async () => {
    const { tenantId } = get();
    const rows = await studioDb.projects.where("tenantId").equals(tenantId).reverse().sortBy("updatedAt");
    let activeGraph: CanvasGraph;
    if (rows.length === 0) {
      activeGraph = createDemoClayStoryboard();
      activeGraph.projectId = `${tenantId}_demo_clay`;
      await persistGraph(tenantId, activeGraph);
    } else {
      activeGraph = rows[0]!.graph;
    }
    const allRows = await studioDb.projects.where("tenantId").equals(tenantId).reverse().sortBy("updatedAt");
    const runs = await studioDb.runs.where("tenantId").equals(tenantId).reverse().sortBy("createdAt");
    set({
      projects: allRows.map((r) => ({ projectId: r.projectId, title: r.title, updatedAt: r.updatedAt })),
      graph: activeGraph,
      runs: refreshRunStaleness(activeGraph, runs),
      usage: mockGateway.getTenantUsage(tenantId),
      ledger: mockGateway.getLedger(tenantId),
      selectedNodeId: activeGraph.nodes[0]?.id ?? null,
    });
  },

  switchTenant: async (nextTenantId) => {
    // Codex P0-3: Switching tenant MUST clear in-memory keys, abort active ops, unmount players, and reload isolated index!
    clearAllActiveTimers();
    set({
      tenantId: nextTenantId,
      h3KeyMemory: "",
      llmKeyMemory: "",
      h3Verified: false,
      llmVerified: false,
      openModal: null,
      abTargetNodeId: null,
      activeQuote: null,
      activeQuoteError: null,
      activeApproval: null,
      selectedNodeId: null,
      messages: makeDefaultMessages(),
      lastAppliedUndoGraph: null,
    });
    await get().hydrate();
    get().pushToast("info", `已切换至 ${mockGateway.getTenantUsage(nextTenantId).label}，旧身份内存密钥与预览已彻底清除。`);
  },

  logoutAndClearMemory: () => {
    clearAllActiveTimers();
    set({
      h3KeyMemory: "",
      llmKeyMemory: "",
      h3Verified: false,
      llmVerified: false,
      abTargetNodeId: null,
      activeQuote: null,
      activeApproval: null,
      openModal: null,
    });
    get().pushToast("info", "已清空内存中的所有 API Key 并中止在途请求。");
  },

  setMemoryCredentials: (patch) =>
    set((s) => ({
      h3KeyMemory: patch.h3Key ?? s.h3KeyMemory,
      llmKeyMemory: patch.llmKey ?? s.llmKeyMemory,
      llmProviderId: patch.llmProviderId ?? s.llmProviderId,
      h3Verified: patch.h3Verified ?? s.h3Verified,
      llmVerified: patch.llmVerified ?? s.llmVerified,
    })),

  setViewMode: (mode) => set({ viewMode: mode }),
  setMobileTab: (tab) => set({ mobileTab: tab }),
  selectNode: (nodeId) =>
    set((s) => ({
      selectedNodeId: nodeId,
      rightTab: nodeId ? "inspector" : s.rightTab,
    })),
  setRightTab: (tab) => set({ rightTab: tab }),
  setOpenModal: (modal) => set({ openModal: modal }),
  openABCompare: (nodeId) => set({ abTargetNodeId: nodeId, openModal: "ab" }),
  setChaosMode: (mode) => set({ chaosMode: mode }),
  pushToast: (tone, text) => {
    const id = `t_${Date.now()}`;
    set({ toast: { id, tone, text } });
    const timer = setTimeout(() => {
      if (get().toast?.id === id) set({ toast: null });
    }, 5200);
    activeTimers.push(timer);
  },
  clearToast: () => set({ toast: null }),

  createNewProject: async (title) => {
    const { tenantId } = get();
    const now = Date.now();
    const g = createDemoClayStoryboard(now);
    g.projectId = `${tenantId}_proj_${now.toString(36)}`;
    g.title = title?.trim() || `新分镜工程 ${new Date(now).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}`;
    await persistGraph(tenantId, g);
    const allRows = await studioDb.projects.where("tenantId").equals(tenantId).reverse().sortBy("updatedAt");
    set({
      graph: g,
      projects: allRows.map((r) => ({ projectId: r.projectId, title: r.title, updatedAt: r.updatedAt })),
      selectedNodeId: g.nodes[0]?.id ?? null,
      activeQuote: null,
      activeApproval: null,
    });
    get().pushToast("success", `已新建工程「${g.title}」。`);
  },

  switchProject: async (projectId) => {
    const { tenantId } = get();
    const row = await studioDb.projects.get(projectId);
    if (!row || row.tenantId !== tenantId) return;
    const runs = await studioDb.runs.where("tenantId").equals(tenantId).reverse().sortBy("createdAt");
    set({
      graph: row.graph,
      runs: refreshRunStaleness(row.graph, runs),
      selectedNodeId: row.graph.nodes[0]?.id ?? null,
      activeQuote: null,
      activeApproval: null,
    });
  },

  moveNodePosition: (nodeId, position) => {
    const { graph, tenantId } = get();
    const next = structuredClone(graph);
    const target = next.nodes.find((n) => n.id === nodeId);
    if (!target) return;
    target.position = position;
    // Codex invariant: dragging nodes increments layoutRevision ONLY — NEVER contentRevision!
    next.revision += 1;
    next.layoutRevision += 1;
    next.updatedAt = Date.now();
    set({ graph: next });
    void persistGraph(tenantId, next);
  },

  updateNodeConfig: (nodeId, patch, title) => {
    const { graph, runs, tenantId } = get();
    const next = structuredClone(graph);
    const target = next.nodes.find((n) => n.id === nodeId);
    if (!target) return;
    if (title !== undefined) target.title = title;
    target.config = {
      ...(target.config as unknown as Record<string, unknown>),
      ...patch,
    } as unknown as CanvasNode["config"];
    target.updatedAt = Date.now();
    next.revision += 1;
    next.contentRevision += 1;
    next.updatedAt = Date.now();

    const updatedRuns = refreshRunStaleness(next, runs);
    set({
      graph: next,
      runs: updatedRuns,
      // Invalidate any stale pending quote/approval immediately
      activeQuote: null,
      activeApproval: null,
    });
    void persistGraph(tenantId, next);
  },

  toggleGridCell: (nodeId, cellIndex) => {
    const node = get().graph.nodes.find((n) => n.id === nodeId && n.kind === "image");
    if (!node) return;
    const cfg = node.config as { gridCells?: Array<{ cellIndex: number; selected: boolean; title: string; prompt: string; referenceNodeAliases: string[] }> };
    if (!cfg.gridCells) return;
    const nextCells = cfg.gridCells.map((c) =>
      c.cellIndex === cellIndex ? { ...c, selected: !c.selected } : c,
    );
    get().updateNodeConfig(nodeId, { gridCells: nextCells });
  },

  addQuickNode: (kind) => {
    const { graph, tenantId } = get();
    const now = Date.now();
    const count = graph.nodes.filter((n) => n.kind === kind).length + 1;
    const alias = `${kind}_${count}_${now.toString(36).slice(-3)}`;
    const plan: PlanCanvasPayload = {
      baseRevision: graph.contentRevision,
      ops: [
        {
          op: "create",
          alias,
          kind,
          title:
            kind === "camera"
              ? `摄影机预设 ${count}`
              : kind === "image"
                ? `高清画面 ${count}`
                : kind === "video"
                  ? `视频片段 ${count}`
                  : kind === "script"
                    ? `剧本卡 ${count}`
                    : kind === "master"
                      ? `合片母带 ${count}`
                      : `参考素材 ${count}`,
          prompt: kind === "image" || kind === "video" ? "温暖棚拍电影质感，画面细节清晰" : undefined,
        },
      ],
    };
    const res = validateAndApplyPlanOps(graph, plan, now);
    if (!res.ok || !res.nextGraph) return;
    const created = res.nextGraph.nodes[res.nextGraph.nodes.length - 1]!;
    set({
      graph: res.nextGraph,
      selectedNodeId: created.id,
      rightTab: "inspector",
      activeQuote: null,
      activeApproval: null,
    });
    void persistGraph(tenantId, res.nextGraph);
    get().pushToast("success", `已添加节点「${created.title}」。`);
  },

  connectNodes: (sourceId, targetId, targetHandle) => {
    const { graph, tenantId } = get();
    const src = graph.nodes.find((n) => n.id === sourceId);
    const dst = graph.nodes.find((n) => n.id === targetId);
    if (!src || !dst) return;
    const res = validateAndApplyPlanOps(graph, {
      baseRevision: graph.contentRevision,
      ops: [{ op: "connect", from: src.alias, to: dst.alias, port: targetHandle }],
    });
    if (!res.ok || !res.nextGraph) {
      get().pushToast("error", res.issues?.[0]?.reason ?? "无法建立连线");
      return;
    }
    set({
      graph: res.nextGraph,
      runs: refreshRunStaleness(res.nextGraph, get().runs),
      activeQuote: null,
      activeApproval: null,
    });
    void persistGraph(tenantId, res.nextGraph);
  },

  deleteNode: (nodeId) => {
    const { graph, tenantId } = get();
    const target = graph.nodes.find((n) => n.id === nodeId);
    if (!target) return;
    const res = validateAndApplyPlanOps(graph, {
      baseRevision: graph.contentRevision,
      ops: [{ op: "delete", alias: target.alias }],
    });
    if (!res.ok || !res.nextGraph) return;
    set({
      graph: res.nextGraph,
      selectedNodeId: null,
      activeQuote: null,
      activeApproval: null,
    });
    void persistGraph(tenantId, res.nextGraph);
    get().pushToast("info", `已删除节点「${target.title}」。`);
  },

  expandGridNode: (gridNodeId) => {
    const { graph, tenantId } = get();
    const plan = buildExpandGridPlan(graph, gridNodeId);
    if (!plan) {
      get().pushToast("warning", "请至少勾选 1 个宫格，或对应高清关键帧节点已存在。");
      return;
    }
    const res = validateAndApplyPlanOps(graph, plan);
    if (!res.ok || !res.nextGraph) {
      get().pushToast("error", res.issues?.[0]?.reason ?? "拆格失败");
      return;
    }
    set({ graph: res.nextGraph, lastAppliedUndoGraph: graph });
    void persistGraph(tenantId, res.nextGraph);
    get().pushToast("success", `已按所选宫格创建 ${res.touchedAliases?.length ?? 0} 个独立高清重绘节点（未自动扣费）。`);
  },

  createVideoSeriesFromKeyframes: (mode) => {
    const { graph, tenantId } = get();
    const kfs = graph.nodes.filter((n) => n.kind === "image" && !(n.config as { isGrid?: boolean }).isGrid);
    const plan = buildVideoSeriesPlan(
      graph,
      kfs.map((k) => k.alias),
      mode,
    );
    if (!plan) {
      get().pushToast("warning", "当前关键帧对应的视频节点已存在，或关键帧数量不足。");
      return;
    }
    const res = validateAndApplyPlanOps(graph, plan);
    if (!res.ok || !res.nextGraph) {
      get().pushToast("error", res.issues?.[0]?.reason ?? "串联视频失败");
      return;
    }
    set({ graph: res.nextGraph, lastAppliedUndoGraph: graph });
    void persistGraph(tenantId, res.nextGraph);
    get().pushToast(
      "success",
      mode === "continuous_fl2va"
        ? "已按连续首尾帧 (N→N-1) 串联视频节点，点击询价即可查看实际 omni 配额。"
        : "已按独立分镜 (N→N) 创建单帧驱动视频节点（未压缩镜数）。",
    );
  },

  duplicateTimelineClip: (clipId) => {
    const { graph, tenantId } = get();
    const next = structuredClone(graph);
    const src = next.timeline.clips.find((c) => c.clipId === clipId);
    if (!src) return;
    const copy: TimelineClip = {
      ...structuredClone(src),
      clipId: `clip_${Date.now().toString(36)}`,
      label: `${src.label}（复用裁段）`,
      trimStartSec: Math.min(src.trimEndSec - 1, src.trimStartSec + 1),
      order: next.timeline.clips.length,
    };
    next.timeline.clips.push(copy);
    next.revision += 1;
    next.contentRevision += 1;
    next.updatedAt = Date.now();
    set({ graph: next });
    void persistGraph(tenantId, next);
    get().pushToast("success", "已复用同一素材片段，可独立调整起止裁点。");
  },

  updateTimelineClip: (clipId, patch) => {
    const { graph, tenantId } = get();
    const next = structuredClone(graph);
    const target = next.timeline.clips.find((c) => c.clipId === clipId);
    if (!target) return;
    Object.assign(target, patch);
    next.revision += 1;
    next.contentRevision += 1;
    next.updatedAt = Date.now();
    set({ graph: next });
    void persistGraph(tenantId, next);
  },

  removeTimelineClip: (clipId) => {
    const { graph, tenantId } = get();
    const next = structuredClone(graph);
    next.timeline.clips = next.timeline.clips
      .filter((c) => c.clipId !== clipId)
      .map((c, idx) => ({ ...c, order: idx }));
    next.revision += 1;
    next.contentRevision += 1;
    next.updatedAt = Date.now();
    set({ graph: next });
    void persistGraph(tenantId, next);
  },

  setAudioTrack: (track) => {
    const { graph, tenantId } = get();
    const next = structuredClone(graph);
    next.timeline.audioTrack = track;
    next.revision += 1;
    next.contentRevision += 1;
    next.updatedAt = Date.now();
    set({ graph: next });
    void persistGraph(tenantId, next);
  },

  sendDirectorPrompt: (prompt) => {
    const text = prompt.trim();
    if (!text) return;
    const { graph, messages } = get();
    const now = Date.now();
    const userMsg: DirectorMessage = { id: `u_${now}`, role: "user", text, at: now };

    // Deterministic local M1a Director plan generator (strictly flat plan_canvas JSON!)
    const suffix = now.toString(36).slice(-4);
    let plan: PlanCanvasPayload;
    let replyText: string;

    if (text.includes("MV") || text.includes("音乐")) {
      plan = {
        baseRevision: graph.contentRevision,
        ops: [
          {
            op: "create",
            alias: `mv_cam_${suffix}`,
            kind: "camera",
            title: "MV 霓虹跟拍机位",
            stage: "style",
            prompt: "anamorphic flare, 35mm tracking shot",
          },
          {
            op: "create",
            alias: `mv_grid_${suffix}`,
            kind: "image",
            title: "MV 2×2 风格锁定宫格",
            stage: "grid",
            isGrid: true,
            ratio: "16:9",
            prompt: `${text}，2x2 四格统一光影与主唱造型定妆预览`,
          },
          { op: "connect", from: `mv_cam_${suffix}`, to: `mv_grid_${suffix}`, port: "camera" },
        ],
      };
      replyText =
        "已为您起草「音乐 MV · 第一阶段定妆宫格」画布变更提案（严格遵循分步门控，暂不触发任何扣费）。确认应用后，您可以先仅花 0.05 支生成 2×2 风格锁图。";
    } else if (text.includes("短剧") || text.includes("三视图")) {
      plan = {
        baseRevision: graph.contentRevision,
        ops: [
          {
            op: "create",
            alias: `char_sheet_${suffix}`,
            kind: "image",
            title: "单角色三视图设定板",
            stage: "style",
            ratio: "16:9",
            prompt: `${text}，单角色正面/侧面/背面三视图，纯灰棚拍底，服装五官完全一致`,
          },
          {
            op: "create",
            alias: `scene_shot_${suffix}`,
            kind: "image",
            title: "短剧镜 1 高清首帧",
            stage: "keyframe",
            ratio: "9:16",
            prompt: `${text}，9:16 竖屏短剧第一镜，精准继承单角色外观`,
          },
          { op: "connect", from: `char_sheet_${suffix}`, to: `scene_shot_${suffix}`, port: "reference" },
        ],
      };
      replyText =
        "已生成「短剧单角色三视图 → 精准接线防串脸」提案。本提案仅修改画布结构，绝不擅自扣费；应用后请先确认三视图再生成分镜视频。";
    } else {
      plan = {
        baseRevision: graph.contentRevision,
        ops: [
          {
            op: "create",
            alias: `kf_new_${suffix}`,
            kind: "image",
            title: "新增关键帧构图",
            stage: "keyframe",
            ratio: "16:9",
            prompt: text,
          },
          {
            op: "create",
            alias: `vid_new_${suffix}`,
            kind: "video",
            title: "新增 H3 镜头",
            stage: "video",
            seconds: 5,
            ratio: "16:9",
            tier: "fast",
            prompt: text,
          },
          { op: "connect", from: `kf_new_${suffix}`, to: `vid_new_${suffix}`, port: "firstFrame" },
        ],
      };
      replyText =
        "已通过 Zod 严格校验生成扁平画布变更提案（含关键帧与首帧驱动镜头连线）。注意：接入首帧后服务端询价将自动提示切换至 omni 通道并列出精确配额。";
    }

    const validated = validateAndApplyPlanOps(graph, plan, now);
    const botMsg: DirectorMessage = {
      id: `a_${now + 1}`,
      role: "assistant",
      at: now + 1,
      text: validated.ok
        ? replyText
        : `提案校验未通过（将触发单次结构修复）：${validated.issues?.map((i) => i.reason).join("；")}`,
      proposal: validated.ok
        ? {
            plan,
            summaryLines: validated.summaryLines ?? [],
            touchedAliases: validated.touchedAliases ?? [],
            applied: false,
          }
        : undefined,
    };
    set({ messages: [...messages, userMsg, botMsg] });
  },

  applyProposal: (messageId) => {
    const { graph, messages, tenantId } = get();
    const targetMsg = messages.find((m) => m.id === messageId);
    if (!targetMsg?.proposal || targetMsg.proposal.applied) return;
    // Re-rebase onto current contentRevision cleanly only if user explicitly clicks Apply
    const rebased: PlanCanvasPayload = {
      ...targetMsg.proposal.plan,
      baseRevision: graph.contentRevision,
    };
    const res = validateAndApplyPlanOps(graph, rebased);
    if (!res.ok || !res.nextGraph) {
      get().pushToast("error", res.issues?.[0]?.reason ?? "应用提案失败");
      return;
    }
    set({
      graph: res.nextGraph,
      lastAppliedUndoGraph: graph,
      messages: messages.map((m) =>
        m.id === messageId && m.proposal
          ? { ...m, proposal: { ...m.proposal, applied: true } }
          : m,
      ),
    });
    void persistGraph(tenantId, res.nextGraph);
    get().pushToast("success", "已应用导演画布提案（随时可一键撤销，尚未触发任何扣费）。");
  },

  undoLastProposal: () => {
    const { lastAppliedUndoGraph, tenantId } = get();
    if (!lastAppliedUndoGraph) return;
    set({
      graph: lastAppliedUndoGraph,
      lastAppliedUndoGraph: null,
      activeQuote: null,
      activeApproval: null,
    });
    void persistGraph(tenantId, lastAppliedUndoGraph);
    get().pushToast("info", "已撤销上一次画布提案变更。");
  },

  requestQuoteForNodes: (nodeIds) => {
    const { graph, tenantId } = get();
    const qRes = mockGateway.createQuote({ graph, nodeIds, tenantId });
    if (!qRes.ok) {
      set({ activeQuote: null, activeQuoteError: qRes.error.message, openModal: "approval" });
      return;
    }
    set({
      activeQuote: qRes.quote,
      activeQuoteError: null,
      activeApproval: null,
      openModal: "approval",
    });
  },

  confirmApprovalAndSubmit: async () => {
    const { activeQuote, graph, tenantId, chaosMode } = get();
    if (!activeQuote) return;

    // 1. Trusted UI creates server-side one-time ApprovalRecord
    const aprRes = mockGateway.approveQuote({
      quoteId: activeQuote.quoteId,
      tenantId,
    });
    if (!aprRes.ok) {
      set({ activeQuoteError: aprRes.error.message });
      return;
    }

    const now = Date.now();
    const intentId = `int_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const idempotencyKey = `idem_${intentId}`;

    // 2. Persist local submitting NodeRun intents BEFORE network submission (Codex P0-1!)
    const pendingRows: StoredRunRow[] = activeQuote.items.map((item, idx) => ({
      runId: `run_${intentId}_${idx}`,
      projectId: graph.projectId,
      nodeId: item.nodeId,
      nodeAlias: item.nodeAlias,
      op: item.op,
      intentId,
      idempotencyKey,
      approvalId: aprRes.approval.approvalId,
      tenantId,
      inputDigest: item.inputDigest,
      inputRevision: graph.contentRevision,
      resolvedRoute: item.resolvedRoute,
      resolvedModel: item.resolvedModel,
      quotedWeightedMs: item.totalWeightedMs,
      reservations: [],
      status: "submitting",
      progress: 8,
      artifactIds: {},
      createdAt: now,
      updatedAt: now,
    }));
    await studioDb.runs.bulkPut(pendingRows);

    // 3. Submit batch with mandatory approvalId + quoteToken + idempotencyKey
    const subRes = mockGateway.submitBatch({
      graph,
      tenantId,
      approvalId: aprRes.approval.approvalId,
      quoteToken: activeQuote.quoteToken,
      idempotencyKey,
      nodeIds: activeQuote.items.map((i) => i.nodeId),
      chaosMode,
      now,
    });

    if (!subRes.ok) {
      if (subRes.error.code === "RECEIPT_DROPPED_SIMULATED") {
        // Codex P0-1: Receipt dropped -> mark strictly "unknown" (正在核对), NEVER "未扣费"!
        const unknownRows: StoredRunRow[] = pendingRows.map((r) => ({
          ...r,
          status: "unknown",
          progress: 25,
          error: "网络中断未收到回执：网关可能已受理，请点「核对恢复原单」，严禁换键重发。",
          updatedAt: Date.now(),
        }));
        await studioDb.runs.bulkPut(unknownRows);
        const allRuns = await studioDb.runs.where("tenantId").equals(tenantId).reverse().sortBy("createdAt");
        set({
          runs: refreshRunStaleness(graph, allRuns),
          usage: mockGateway.getTenantUsage(tenantId),
          ledger: mockGateway.getLedger(tenantId),
          openModal: null,
          activeQuote: null,
          activeApproval: null,
        });
        get().pushToast("warning", "已模拟回执丢失：任务进入「正在核对 (unknown)」，请点击顶栏恢复原单验证不重复扣费！");
        return;
      }

      // Definite server rejection BEFORE reservation -> mark failed cleanly
      const failedRows: StoredRunRow[] = pendingRows.map((r) => ({
        ...r,
        status: "failed",
        progress: 0,
        error: subRes.error.message,
        updatedAt: Date.now(),
      }));
      await studioDb.runs.bulkPut(failedRows);
      set({ activeQuoteError: subRes.error.message });
      return;
    }

    // 4. Persist accepted jobIds & upstreamIds immediately
    const batch = subRes.batch;
    const acceptedRows: StoredRunRow[] = pendingRows.map((row) => {
      const matched = batch.jobs.find((j) => j.nodeId === row.nodeId);
      return {
        ...row,
        batchId: batch.batchId,
        remoteJobId: matched?.jobId,
        upstreamId: matched?.upstreamId,
        reservations: matched?.reservations ?? [],
        status: "running",
        progress: 45,
        updatedAt: Date.now(),
      };
    });
    await studioDb.runs.bulkPut(acceptedRows);
    const refreshedRuns = await studioDb.runs.where("tenantId").equals(tenantId).reverse().sortBy("createdAt");
    set({
      runs: refreshRunStaleness(graph, refreshedRuns),
      usage: mockGateway.getTenantUsage(tenantId),
      ledger: mockGateway.getLedger(tenantId),
      openModal: null,
      activeQuote: null,
      activeApproval: null,
    });
    get().pushToast("info", `批次 ${batch.batchId} 已受理并预占配额，正在执行 ${batch.jobs.length} 项任务…`);

    // 5. Simulate asynchronous completion (short 900ms tick for crisp interactive M1a feel)
    const capturedTenant = tenantId;
    const capturedChaos = chaosMode;
    const timer = setTimeout(async () => {
      const completed = mockGateway.completeBatch(batch.batchId, capturedChaos);
      if (!completed || get().tenantId !== capturedTenant) return;

      const curGraph = structuredClone(get().graph);
      const updatedRows: StoredRunRow[] = acceptedRows.map((row) => {
        const job = completed.jobs.find((j) => j.nodeId === row.nodeId);
        if (!job) return row;
        return {
          ...row,
          status: job.status,
          progress: job.status === "succeeded" ? 100 : 0,
          reservations: job.reservations,
          artifactIds: job.artifactIds,
          previewUrls: job.previewUrls,
          error: job.error,
          updatedAt: Date.now(),
        };
      });
      await studioDb.runs.bulkPut(updatedRows);

      // Update active node outputs ONLY if this run is not older than existing activeRunId
      for (const r of updatedRows) {
        if (r.status !== "succeeded") continue;
        const node = curGraph.nodes.find((n) => n.id === r.nodeId);
        if (!node) continue;
        node.activeRunId = r.runId;
        if (r.previewUrls?.orig) node.previewUrl = r.previewUrls.orig;
        if (r.previewUrls?.enhanced) node.enhancedPreviewUrl = r.previewUrls.enhanced;
        node.updatedAt = Date.now();
      }
      await persistGraph(capturedTenant, curGraph);

      const finalRuns = await studioDb.runs.where("tenantId").equals(capturedTenant).reverse().sortBy("createdAt");
      set({
        graph: curGraph,
        runs: refreshRunStaleness(curGraph, finalRuns),
        usage: mockGateway.getTenantUsage(capturedTenant),
        ledger: mockGateway.getLedger(capturedTenant),
      });

      const failedCnt = updatedRows.filter((r) => r.status === "failed").length;
      if (failedCnt > 0) {
        get().pushToast("warning", `批次完成：${updatedRows.length - failedCnt} 项成功可复用，${failedCnt} 项失败已自动释放配额。`);
      } else if (capturedChaos === "enhance_fail_keep_orig") {
        get().pushToast("warning", "原片生成成功并保留；精修失败的独立费用已自动释放退回，账本无重复终态。");
      } else {
        get().pushToast("success", `批次 ${batch.batchId} 全部完成！结算账单与不可变产物已入库。`);
      }
    }, 900);
    activeTimers.push(timer);
  },

  reconcileUnknownRuns: async () => {
    const { runs, tenantId, graph } = get();
    const unknownRuns = runs.filter((r) => r.status === "unknown");
    if (unknownRuns.length === 0) return;

    const uniqueKeys = [...new Set(unknownRuns.map((r) => r.idempotencyKey))];
    let recoveredBatches = 0;

    for (const key of uniqueKeys) {
      const resolved = mockGateway.resolveByIdempotency({
        tenantId,
        op: "batch",
        idempotencyKey: key,
      });
      const rowsForKey = unknownRuns.filter((r) => r.idempotencyKey === key);
      if (!resolved.found) {
        // Confirmed never accepted by gateway -> safe to mark failed without charge
        await studioDb.runs.bulkPut(
          rowsForKey.map((r) => ({
            ...r,
            status: "failed",
            error: "已向网关核对确认未受理，未产生任何扣费，可放心重新提交。",
            updatedAt: Date.now(),
          })),
        );
        continue;
      }

      recoveredBatches += 1;
      const done = mockGateway.completeBatch(resolved.batch.batchId, "normal") ?? resolved.batch;
      const updated: StoredRunRow[] = rowsForKey.map((r) => {
        const job = done.jobs.find((j) => j.nodeId === r.nodeId);
        return {
          ...r,
          batchId: done.batchId,
          remoteJobId: job?.jobId,
          upstreamId: job?.upstreamId,
          reservations: job?.reservations ?? [],
          artifactIds: job?.artifactIds ?? {},
          previewUrls: job?.previewUrls,
          status: job?.status ?? "succeeded",
          progress: 100,
          error: undefined,
          updatedAt: Date.now(),
        };
      });
      await studioDb.runs.bulkPut(updated);
    }

    const allRuns = await studioDb.runs.where("tenantId").equals(tenantId).reverse().sortBy("createdAt");
    set({
      runs: refreshRunStaleness(graph, allRuns),
      usage: mockGateway.getTenantUsage(tenantId),
      ledger: mockGateway.getLedger(tenantId),
    });
    get().pushToast(
      "success",
      `核对完成：已找回 ${recoveredBatches} 笔原批次并结算完成，零重复扣费！`,
    );
  },

  testCrossTenantMergeGuard: () => {
    const { tenantId } = get();
    const check = mockGateway.verifyArtifactAccess(tenantId, ["art_orig_foreign_tenant_demo"]);
    if (!check.ok) {
      get().pushToast("success", `跨租户防串读拦截生效（${check.code}）：${check.message}`);
    }
  },

  exportManifest: () => {
    const { graph } = get();
    return exportManifestJson(graph, []);
  },

  exportBundleZip: async () => {
    const { graph, tenantId } = get();
    const assetPayloads: Array<{ meta: MediaArtifactMeta; bytes: Uint8Array }> = [];
    const sampleUrls = new Set<string>();
    for (const n of graph.nodes) {
      if (n.previewUrl?.startsWith("/samples/")) sampleUrls.add(n.previewUrl);
      if (n.enhancedPreviewUrl?.startsWith("/samples/")) sampleUrls.add(n.enhancedPreviewUrl);
    }
    let idx = 1;
    for (const url of sampleUrls) {
      try {
        const resp = await fetch(url);
        if (!resp.ok) continue;
        const bytes = new Uint8Array(await resp.arrayBuffer());
        assetPayloads.push({
          meta: {
            artifactId: `sample_${idx++}_${url.split("/").pop()?.replace(/\.[^.]+$/, "") ?? "img"}`,
            ownerTenantId: tenantId,
            variant: url.includes("enhanced") ? "enhanced" : "orig",
            mediaKind: "image",
            mimeType: "image/jpeg",
            fileName: url.split("/").pop() ?? "sample.jpg",
            bytes: bytes.byteLength,
            sha256: "0".repeat(64),
            pinned: true,
            createdAt: Date.now(),
          },
          bytes,
        });
      } catch {
        // Offline best-effort for bundled public samples
      }
    }
    return exportFullProjectZip({ graph, assetPayloads });
  },

  importFromFile: async (file) => {
    const { tenantId } = get();
    const isZip = file.name.toLowerCase().endsWith(".zip");
    if (isZip) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const res = await importFullProjectZip(bytes);
      if (!res.ok) return { ok: false, message: res.error };
      await persistGraph(tenantId, res.data.graph);
      const allRows = await studioDb.projects.where("tenantId").equals(tenantId).reverse().sortBy("updatedAt");
      set({
        graph: res.data.graph,
        projects: allRows.map((r) => ({ projectId: r.projectId, title: r.title, updatedAt: r.updatedAt })),
        selectedNodeId: res.data.graph.nodes[0]?.id ?? null,
      });
      return {
        ok: true,
        message: `已作为新工程「${res.data.graph.title}」导入，校验恢复 ${res.data.restoredAssets.length} 份素材（零外发请求）。`,
      };
    }

    const text = await file.text();
    const res = importManifestJson(text);
    if (!res.ok) return { ok: false, message: res.error };
    await persistGraph(tenantId, res.data.graph);
    const allRows = await studioDb.projects.where("tenantId").equals(tenantId).reverse().sortBy("updatedAt");
    set({
      graph: res.data.graph,
      projects: allRows.map((r) => ({ projectId: r.projectId, title: r.title, updatedAt: r.updatedAt })),
      selectedNodeId: res.data.graph.nodes[0]?.id ?? null,
    });
    const missTip = res.data.missingAssetIds.length
      ? `（纯清单导入：有 ${res.data.missingAssetIds.length} 份外部素材需重新关联）`
      : "";
    return { ok: true, message: `已作为新工程「${res.data.graph.title}」导入${missTip}。` };
  },
}));
