import { create } from "zustand";
import {
  buildExpandGridPlan,
  buildVideoSeriesPlan,
  computeNodeInputDigest,
  createBlankStoryboard,
  createDemoClayStoryboard,
  exportFullProjectZip,
  exportManifestJson,
  importFullProjectZip,
  importManifestJson,
  UNIT_WEIGHTED_MS,
  validateAndApplyPlanOps,
  validatePlanWithSingleRepair,
  type AcceptedBatch,
  type ApprovalRecord,
  type CanvasGraph,
  type CanvasNode,
  type ChaosMode,
  type EnhanceMode,
  type LedgerEntry,
  type PlanCanvasPayload,
  type ServerQuote,
  type StandaloneEnhanceSpec,
  type StudioNodeKind,
  type TimelineAudioTrack,
  type TimelineClip,
} from "@deer-studio/core";
import {
  collectProjectAssetPayloads,
  persistImportedAssets,
  resolveRenderableUrl,
  revokeAllSessionAssetUrls,
} from "@/lib/assetStore";
import { studioDb, type StoredRunRow } from "@/lib/db";
import {
  getOrCreateExecutionIntent,
  persistentGateway,
  subscribeGatewaySync,
} from "@/lib/persistentGateway";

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
    repairedOnce?: boolean;
  };
}

export interface ToastNotice {
  id: string;
  tone: "info" | "success" | "warning" | "error";
  text: string;
}

export interface TenantUsageSnapshot {
  tenantId: string;
  label: string;
  quotaWeightedMs: number;
  reservedWeightedMs: number;
  settledWeightedMs: number;
  availableWeightedMs: number;
  availableUnitsDisplay: string;
  reservedUnitsDisplay: string;
  settledUnitsDisplay: string;
}

export interface StudioState {
  // Memory-only credentials & session epoch (NEVER written to localStorage!)
  tenantId: string;
  sessionEpoch: number;
  h3KeyMemory: string;
  llmKeyMemory: string;
  llmProviderId: string;
  h3Verified: boolean;
  llmVerified: boolean;

  // Navigation & UI state
  viewMode: ViewMode;
  mobileTab: MobileTab;
  selectedNodeId: string | null;
  rightTab: "director" | "inspector" | "ledger";
  openModal: null | "engine" | "approval" | "ab" | "export" | "feedback";
  abTargetNodeId: string | null;
  abIsDemoFallback: boolean;

  // Active workspace (strictly partitioned by tenantId & projectId)
  projects: Array<{ projectId: string; title: string; updatedAt: number }>;
  graph: CanvasGraph;
  /** Resolved ObjectURLs for offline IndexedDB assets in the current graph. */
  resolvedAssetUrls: Record<string, string>;
  runs: StoredRunRow[];
  ledger: LedgerEntry[];
  usage: TenantUsageSnapshot;

  // Batch selection & approval state
  lastCreatedBatchNodeIds: string[];
  activeQuote: ServerQuote | null;
  activeQuoteError: string | null;
  activeEnhanceSpecs: Record<string, StandaloneEnhanceSpec> | null;
  pendingQuoteGuard: {
    blockedNodes: Array<{ nodeId: string; nodeTitle: string; status: string }>;
  } | null;
  activeExecutionIntentId: string | null;
  activeApproval: ApprovalRecord | null;
  isSubmittingApproval: boolean;
  chaosMode: ChaosMode;

  // Director Copilot (isolated per project!)
  messages: DirectorMessage[];
  lastAppliedUndoGraph: { projectId: string; graph: CanvasGraph } | null;

  toast: ToastNotice | null;

  // Lifecycle & tenant switching
  hydrate: () => Promise<void>;
  refreshGatewayAndRuns: () => Promise<void>;
  switchTenant: (nextTenantId: string) => Promise<void>;
  logoutAndClearMemory: () => void;
  setMemoryCredentials: (patch: {
    h3Key?: string;
    llmKey?: string;
    llmProviderId?: string;
    h3Verified?: boolean;
    llmVerified?: boolean;
    expectedEpoch?: number;
  }) => void;

  // Navigation
  setViewMode: (mode: ViewMode) => void;
  setMobileTab: (tab: MobileTab) => void;
  selectNode: (nodeId: string | null) => void;
  setRightTab: (tab: "director" | "inspector" | "ledger") => void;
  setOpenModal: (modal: StudioState["openModal"]) => void;
  openABCompare: (nodeId: string, demoSample?: boolean) => void;
  setChaosMode: (mode: ChaosMode) => void;
  pushToast: (tone: ToastNotice["tone"], text: string) => void;
  clearToast: () => void;

  // Project management (explicit Blank vs Demo Clone!)
  createBlankProject: (title?: string) => Promise<void>;
  cloneDemoProject: () => Promise<void>;
  switchProject: (projectId: string) => Promise<void>;

  // Graph mutations
  moveNodePosition: (nodeId: string, position: { x: number; y: number }) => void;
  updateNodeConfig: (nodeId: string, patch: Record<string, unknown>, title?: string) => void;
  toggleGridCell: (nodeId: string, cellIndex: number) => void;
  addQuickNode: (kind: StudioNodeKind) => void;
  connectNodes: (
    sourceId: string,
    targetId: string,
    targetHandle: CanvasGraph["edges"][number]["targetHandle"],
  ) => void;
  deleteNode: (nodeId: string) => void;
  expandGridNode: (gridNodeId: string) => void;
  createVideoSeriesFromKeyframes: (mode: "continuous_fl2va" | "independent_shots") => void;
  syncVideoNodesToTimeline: (nodeIds: string[], strategy: "append" | "replace") => void;

  // Timeline mutations
  duplicateTimelineClip: (clipId: string) => void;
  updateTimelineClip: (clipId: string, patch: Partial<TimelineClip>) => void;
  removeTimelineClip: (clipId: string) => void;
  setAudioTrack: (track: TimelineAudioTrack | null) => void;

  // Director proposals (strict baseRevision, real 1-retry repair path!)
  sendDirectorPrompt: (prompt: string, simulateRepairCase?: "ok_after_repair" | "fail_after_repair") => void;
  applyProposal: (messageId: string) => void;
  undoLastProposal: () => void;

  // Quoting, single-flight approval lock, execution & query-only reconciliation
  requestQuoteForNodes: (
    nodeIds: string[],
    forceNewIntent?: boolean,
    enhanceSpecs?: Record<string, StandaloneEnhanceSpec>,
  ) => Promise<void>;
  requestStandaloneEnhanceQuote: (
    nodeId: string,
    enhanceMode?: Exclude<EnhanceMode, "none">,
  ) => Promise<void>;
  confirmApprovalAndSubmit: () => Promise<void>;
  reconcilePendingRuns: (includeUnknown?: boolean) => Promise<void>;
  testCrossTenantMergeGuard: () => Promise<void>;

  // Export / Import
  exportManifest: () => string;
  exportBundleZip: () => Promise<{ bytes: Uint8Array; missingRefs: string[] }>;
  importFromFile: (file: File) => Promise<{ ok: boolean; message: string }>;
}

// Synchronous module-level re-entrancy mutex (Codex P0 #2: blocks same-tick double-click!)
let syncSubmitLock = false;
let toastTimer: ReturnType<typeof setTimeout> | null = null;
let pollTimers = new Map<string, ReturnType<typeof setTimeout>>();

function clearPollTimers() {
  for (const t of pollTimers.values()) clearTimeout(t);
  pollTimers.clear();
}

function makeDefaultMessages(title: string): DirectorMessage[] {
  return [
    {
      id: `msg_welcome_${Date.now()}`,
      role: "assistant",
      at: Date.now(),
      text: `当前工程「${title}」。您可以直接微调分镜、编辑摄影机参数或发起导演结构提案；所有模拟算力执行均需经过服务端询价与一次性审批。`,
    },
  ];
}

function defaultUsage(tenantId: string): TenantUsageSnapshot {
  const isBeta = tenantId === "tenant_beta";
  const quota = (isBeta ? 30 : 500) * UNIT_WEIGHTED_MS;
  return {
    tenantId,
    label: isBeta ? "内测客户 B（30 支）" : "内测客户 A（500 支）",
    quotaWeightedMs: quota,
    reservedWeightedMs: 0,
    settledWeightedMs: 0,
    availableWeightedMs: quota,
    availableUnitsDisplay: isBeta ? "30.00" : "500.00",
    reservedUnitsDisplay: "0.00",
    settledUnitsDisplay: "0.00",
  };
}

function refreshRunStaleness(graph: CanvasGraph, runs: StoredRunRow[]): StoredRunRow[] {
  const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
  return runs.map((run) => {
    if (run.projectId !== graph.projectId) return run;
    if (run.status !== "succeeded") return run;
    const node = nodeMap.get(run.nodeId);
    if (!node) return run;
    const currentDigest = computeNodeInputDigest(graph, node);
    const compareDigest = run.baseInputDigest ?? run.inputDigest;
    if (currentDigest !== compareDigest) {
      return {
        ...run,
        staleReason: "上游镜头或节点参数已变更，建议重新询价重算",
      };
    }
    return { ...run, staleReason: undefined };
  });
}

async function resolveGraphAssetUrls(
  tenantId: string,
  graph: CanvasGraph,
): Promise<Record<string, string>> {
  const map: Record<string, string> = {};
  for (const n of graph.nodes) {
    if (n.previewUrl) {
      const r = await resolveRenderableUrl(tenantId, n.previewUrl);
      if (r) map[n.previewUrl] = r;
    }
    if (n.enhancedPreviewUrl) {
      const r = await resolveRenderableUrl(tenantId, n.enhancedPreviewUrl);
      if (r) map[n.enhancedPreviewUrl] = r;
    }
  }
  return map;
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

/**
 * Shared result writer used identically by BOTH normal polling AND unknown-receipt reconciliation.
 * Strictly scoped to `(tenantId, projectId)` in IndexedDB (NEVER writes to whichever project happens
 * to be open on screen — fixes Codex P0 #4!).
 * Checks node existence, inputDigest match, and run freshness before updating active display outputs.
 */
async function applyBatchOutcomesToProject(params: {
  tenantId: string;
  projectId: string;
  batch: AcceptedBatch;
  localRuns: StoredRunRow[];
}): Promise<{ updatedRuns: StoredRunRow[]; linkedNodeCount: number }> {
  const { tenantId, projectId, batch, localRuns } = params;
  const now = Date.now();
  const updatedRuns: StoredRunRow[] = [];

  for (const row of localRuns) {
    const job = batch.jobs.find((j) => j.nodeId === row.nodeId);
    if (!job) {
      // Never fabricate success for missing child jobs!
      updatedRuns.push({
        ...row,
        batchId: batch.batchId,
        status: "unknown",
        error: "核对回执缺少该子任务记录，保持待核对状态。",
        updatedAt: now,
      });
      continue;
    }
    updatedRuns.push({
      ...row,
      batchId: batch.batchId,
      remoteJobId: job.jobId,
      upstreamId: job.upstreamId,
      reservations: job.reservations,
      artifactIds: job.artifactIds,
      previewUrls: job.previewUrls,
      status: job.status,
      progress: job.status === "succeeded" ? 100 : job.status === "failed" ? 0 : 50,
      error: job.error,
      updatedAt: now,
    });
  }

  await studioDb.runs.bulkPut(updatedRuns);

  // Conditionally merge node outputs ONLY into the exact target project (tenantId + projectId)
  const storedProj = await studioDb.projects.get(projectId);
  let linkedNodeCount = 0;
  if (storedProj && storedProj.tenantId === tenantId) {
    const targetGraph = structuredClone(storedProj.graph);
    const allProjectRuns = await studioDb.runs
      .where("projectId")
      .equals(projectId)
      .toArray();
    const runById = new Map(allProjectRuns.map((r) => [r.runId, r]));

    for (const run of updatedRuns) {
      if (run.status !== "succeeded") continue;
      const node = targetGraph.nodes.find((n) => n.id === run.nodeId);
      if (!node) continue;

      // Compare base node inputDigest (works identically for full runs AND standalone enhance retries!)
      const currentDigest = computeNodeInputDigest(targetGraph, node);
      const expectedBaseDigest = run.baseInputDigest ?? run.inputDigest;
      if (currentDigest !== expectedBaseDigest) continue;

      if (node.activeRunId) {
        const existingActive = runById.get(node.activeRunId);
        // Replay idempotency invariant (Codex First-Batch C):
        // If activeRunId ALREADY points to the SAME (batchId, remoteJobId) with identical artifacts,
        // DO NOT overwrite activeRunId or node.updatedAt (protects downstream inputDigests!).
        if (
          existingActive &&
          existingActive.batchId === run.batchId &&
          existingActive.remoteJobId === run.remoteJobId &&
          existingActive.artifactIds.orig === run.artifactIds.orig &&
          existingActive.artifactIds.enhanced === run.artifactIds.enhanced
        ) {
          continue;
        }
        if (existingActive && existingActive.createdAt > run.createdAt) {
          continue; // Late old run stays in history only!
        }
      }

      node.activeRunId = run.runId;
      if (run.op === "enhance") {
        // Standalone enhance retry: preserve immutable original previewUrl; only attach enhanced result if succeeded!
        if (!node.previewUrl && run.previewUrls?.orig) node.previewUrl = run.previewUrls.orig;
        if (run.artifactIds.enhanced && run.previewUrls?.enhanced) {
          node.enhancedPreviewUrl = run.previewUrls.enhanced;
        } else {
          node.enhancedPreviewUrl = undefined;
        }
      } else {
        if (run.previewUrls?.orig) node.previewUrl = run.previewUrls.orig;
        // Codex truthfulness rule: if enhance failed (no enhanced artifactId), CLEAR stale enhancedPreviewUrl!
        if (run.artifactIds.enhanced && run.previewUrls?.enhanced) {
          node.enhancedPreviewUrl = run.previewUrls.enhanced;
        } else {
          node.enhancedPreviewUrl = undefined;
        }
      }
      node.updatedAt = now;
      linkedNodeCount += 1;
    }

    if (linkedNodeCount > 0) {
      targetGraph.updatedAt = now;
      await persistGraph(tenantId, targetGraph);
    }
  }

  return { updatedRuns, linkedNodeCount };
}

export const useStudioStore = create<StudioState>((set, get) => {
  // Listen for cross-tab gateway updates so Tab B reflects Tab A's balance & batches immediately!
  subscribeGatewaySync(() => {
    void get().refreshGatewayAndRuns();
  });

  const scheduleBatchPoll = (tenantId: string, projectId: string, batchId: string) => {
    if (pollTimers.has(batchId)) return;
    const t = setTimeout(async () => {
      pollTimers.delete(batchId);
      const batch = await persistentGateway.getBatch(tenantId, batchId);
      if (!batch) return;
      const localRuns = (await studioDb.runs.where("projectId").equals(projectId).toArray()).filter(
        (r) => r.tenantId === tenantId && (r.batchId === batchId || r.idempotencyKey === batch.idempotencyKey),
      );
      if (localRuns.length === 0) return;

      const allTerminal = batch.jobs.every((j) => j.status === "succeeded" || j.status === "failed");
      if (!allTerminal) {
        scheduleBatchPoll(tenantId, projectId, batchId);
        return;
      }

      const { updatedRuns } = await applyBatchOutcomesToProject({
        tenantId,
        projectId,
        batch,
        localRuns,
      });

      // Refresh UI ONLY if still viewing the same tenant; reload target graph ONLY if viewing the same project!
      if (get().tenantId === tenantId) {
        await get().refreshGatewayAndRuns();
        const failedCnt = updatedRuns.filter((r) => r.status === "failed").length;
        const enhFailCnt = updatedRuns.filter(
          (r) => r.status === "succeeded" && r.error && r.error.includes("精修"),
        ).length;
        if (failedCnt > 0) {
          get().pushToast(
            "warning",
            `批次完成：${updatedRuns.length - failedCnt} 项成功可复用，${failedCnt} 项失败已自动释放配额。`,
          );
        } else if (enhFailCnt > 0) {
          get().pushToast(
            "warning",
            "原片生成成功并已保留；精修阶段失败，精修费用已单独释放退回，A/B 示例图已清空。",
          );
        } else {
          get().pushToast("success", `批次 ${batch.batchId} 全部完成，账本与不可变产物已持久化。`);
        }
      }
    }, 950);
    pollTimers.set(batchId, t);
  };

  return {
    tenantId: "tenant_alpha",
    sessionEpoch: 1,
    h3KeyMemory: "",
    llmKeyMemory: "",
    llmProviderId: "default-deepseek-v4-pro",
    h3Verified: false,
    llmVerified: false,

    viewMode: "storyboard",
    mobileTab: "storyboard",
    selectedNodeId: null,
    rightTab: "director",
    openModal: null,
    abTargetNodeId: null,
    abIsDemoFallback: false,

    projects: [],
    graph: createDemoClayStoryboard(Date.now(), "alpha"),
    resolvedAssetUrls: {},
    runs: [],
    ledger: [],
    usage: defaultUsage("tenant_alpha"),

    lastCreatedBatchNodeIds: [],
    activeQuote: null,
    activeQuoteError: null,
    activeEnhanceSpecs: null,
    pendingQuoteGuard: null,
    activeExecutionIntentId: null,
    activeApproval: null,
    isSubmittingApproval: false,
    chaosMode: "normal",

    messages: makeDefaultMessages("圣诞黏土微缩短片 · 四镜连续样片"),
    lastAppliedUndoGraph: null,
    toast: null,

    refreshGatewayAndRuns: async () => {
      const { tenantId, graph } = get();
      const [usage, ledger, storedProj, allRuns] = await Promise.all([
        persistentGateway.getTenantUsage(tenantId),
        persistentGateway.getLedger(tenantId),
        studioDb.projects.get(graph.projectId),
        studioDb.runs.where("tenantId").equals(tenantId).reverse().sortBy("createdAt"),
      ]);
      const nextGraph = storedProj && storedProj.tenantId === tenantId ? storedProj.graph : graph;
      const resolvedAssetUrls = await resolveGraphAssetUrls(tenantId, nextGraph);
      set({
        graph: nextGraph,
        resolvedAssetUrls,
        runs: refreshRunStaleness(nextGraph, allRuns),
        usage,
        ledger,
      });
    },

    hydrate: async () => {
      const { tenantId } = get();
      const rows = await studioDb.projects.where("tenantId").equals(tenantId).reverse().sortBy("updatedAt");
      let activeGraph: CanvasGraph;
      if (rows.length === 0) {
        activeGraph = createDemoClayStoryboard(Date.now(), tenantId.replace("tenant_", ""));
        await persistGraph(tenantId, activeGraph);
      } else {
        activeGraph = rows[0]!.graph;
      }
      const allRows = await studioDb.projects.where("tenantId").equals(tenantId).reverse().sortBy("updatedAt");
      const [usage, ledger, allRuns, resolvedAssetUrls] = await Promise.all([
        persistentGateway.getTenantUsage(tenantId),
        persistentGateway.getLedger(tenantId),
        studioDb.runs.where("tenantId").equals(tenantId).reverse().sortBy("createdAt"),
        resolveGraphAssetUrls(tenantId, activeGraph),
      ]);

      set({
        projects: allRows.map((r) => ({ projectId: r.projectId, title: r.title, updatedAt: r.updatedAt })),
        graph: activeGraph,
        resolvedAssetUrls,
        runs: refreshRunStaleness(activeGraph, allRuns),
        usage,
        ledger,
        selectedNodeId: activeGraph.nodes.find((n) => n.kind === "video")?.id ?? activeGraph.nodes[0]?.id ?? null,
        messages: makeDefaultMessages(activeGraph.title),
      });

      // Boot recovery: automatically reconcile `submitting` and `running` rows (leaving `unknown` visible for explicit or auto check!)
      const hasInflight = allRuns.some((r) => r.status === "submitting" || r.status === "running");
      if (hasInflight) {
        await get().reconcilePendingRuns(false);
      }
    },

    switchTenant: async (nextTenantId) => {
      // Codex P0 #3: Increment sessionEpoch, clear all in-memory keys & ObjectURLs, unmount modals/players!
      clearPollTimers();
      revokeAllSessionAssetUrls();
      syncSubmitLock = false;
      set((s) => ({
        tenantId: nextTenantId,
        sessionEpoch: s.sessionEpoch + 1,
        h3KeyMemory: "",
        llmKeyMemory: "",
        h3Verified: false,
        llmVerified: false,
        openModal: null,
        abTargetNodeId: null,
        activeQuote: null,
        activeQuoteError: null,
        activeEnhanceSpecs: null,
        pendingQuoteGuard: null,
        activeExecutionIntentId: null,
        activeApproval: null,
        isSubmittingApproval: false,
        selectedNodeId: null,
        lastCreatedBatchNodeIds: [],
        lastAppliedUndoGraph: null,
      }));
      await get().hydrate();
      const label = get().usage.label;
      get().pushToast("info", `已切换至 ${label}，已清空当前会话内存密钥并重置配置表单。`);
    },

    logoutAndClearMemory: () => {
      clearPollTimers();
      revokeAllSessionAssetUrls();
      syncSubmitLock = false;
      set((s) => ({
        sessionEpoch: s.sessionEpoch + 1,
        h3KeyMemory: "",
        llmKeyMemory: "",
        h3Verified: false,
        llmVerified: false,
        abTargetNodeId: null,
        activeQuote: null,
        activeQuoteError: null,
        activeEnhanceSpecs: null,
        pendingQuoteGuard: null,
        activeExecutionIntentId: null,
        activeApproval: null,
        isSubmittingApproval: false,
        openModal: null,
      }));
      get().pushToast("info", "已清空当前会话内存密钥并重置配置表单。");
    },

    setMemoryCredentials: (patch) =>
      set((s) => {
        if (patch.expectedEpoch !== undefined && patch.expectedEpoch !== s.sessionEpoch) {
          return s; // Discard late verification from a previous tenant/session!
        }
        return {
          h3KeyMemory: patch.h3Key ?? s.h3KeyMemory,
          llmKeyMemory: patch.llmKey ?? s.llmKeyMemory,
          llmProviderId: patch.llmProviderId ?? s.llmProviderId,
          h3Verified: patch.h3Verified ?? s.h3Verified,
          llmVerified: patch.llmVerified ?? s.llmVerified,
        };
      }),

    setViewMode: (mode) => set({ viewMode: mode }),
    setMobileTab: (tab) => set({ mobileTab: tab }),
    selectNode: (nodeId) =>
      set((s) => ({
        selectedNodeId: nodeId,
        rightTab: nodeId ? "inspector" : s.rightTab,
      })),
    setRightTab: (tab) => set({ rightTab: tab }),
    setOpenModal: (modal) => set({ openModal: modal }),
    openABCompare: (nodeId, demoSample = false) =>
      set({ abTargetNodeId: nodeId, abIsDemoFallback: demoSample, openModal: "ab" }),
    setChaosMode: (mode) => set({ chaosMode: mode }),

    pushToast: (tone, text) => {
      if (toastTimer) clearTimeout(toastTimer);
      const id = `t_${Date.now()}`;
      set({ toast: { id, tone, text } });
      toastTimer = setTimeout(() => {
        if (get().toast?.id === id) set({ toast: null });
      }, 5200);
    },
    clearToast: () => set({ toast: null }),

    createBlankProject: async (title) => {
      const { tenantId } = get();
      const now = Date.now();
      const g = createBlankStoryboard(
        title?.trim() || `空白分镜 ${new Date(now).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}`,
        now,
      );
      await persistGraph(tenantId, g);
      const allRows = await studioDb.projects.where("tenantId").equals(tenantId).reverse().sortBy("updatedAt");
      set({
        graph: g,
        resolvedAssetUrls: {},
        projects: allRows.map((r) => ({ projectId: r.projectId, title: r.title, updatedAt: r.updatedAt })),
        selectedNodeId: g.nodes[0]?.id ?? null,
        activeQuote: null,
        activeQuoteError: null,
        activeExecutionIntentId: null,
        activeApproval: null,
        lastCreatedBatchNodeIds: [],
        lastAppliedUndoGraph: null, // Strictly isolate undo across projects!
        messages: makeDefaultMessages(g.title),
      });
      get().pushToast("success", `已新建空白工程「${g.title}」（节点 ID 与撤销栈已完全独立）。`);
    },

    cloneDemoProject: async () => {
      const { tenantId } = get();
      const now = Date.now();
      const suffix = `${now.toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
      const g = createDemoClayStoryboard(now, suffix);
      g.title = `圣诞样片副本 ${new Date(now).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}`;
      await persistGraph(tenantId, g);
      const allRows = await studioDb.projects.where("tenantId").equals(tenantId).reverse().sortBy("updatedAt");
      const resolvedAssetUrls = await resolveGraphAssetUrls(tenantId, g);
      set({
        graph: g,
        resolvedAssetUrls,
        projects: allRows.map((r) => ({ projectId: r.projectId, title: r.title, updatedAt: r.updatedAt })),
        selectedNodeId: g.nodes.find((n) => n.kind === "video")?.id ?? g.nodes[0]?.id ?? null,
        activeQuote: null,
        activeQuoteError: null,
        activeExecutionIntentId: null,
        activeApproval: null,
        lastCreatedBatchNodeIds: [],
        lastAppliedUndoGraph: null,
        messages: makeDefaultMessages(g.title),
      });
      get().pushToast("success", `已复制独立圣诞示例工程「${g.title}」。`);
    },

    switchProject: async (projectId) => {
      const { tenantId } = get();
      const row = await studioDb.projects.get(projectId);
      if (!row || row.tenantId !== tenantId) return;
      const [runs, resolvedAssetUrls] = await Promise.all([
        studioDb.runs.where("tenantId").equals(tenantId).reverse().sortBy("createdAt"),
        resolveGraphAssetUrls(tenantId, row.graph),
      ]);
      set({
        graph: row.graph,
        resolvedAssetUrls,
        runs: refreshRunStaleness(row.graph, runs),
        selectedNodeId: row.graph.nodes[0]?.id ?? null,
        activeQuote: null,
        activeQuoteError: null,
        activeExecutionIntentId: null,
        activeApproval: null,
        lastCreatedBatchNodeIds: [],
        lastAppliedUndoGraph: null, // Strictly isolate undo across projects!
        messages: makeDefaultMessages(row.graph.title),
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

      set({
        graph: next,
        runs: refreshRunStaleness(next, runs),
        activeQuote: null,
        activeApproval: null,
        activeExecutionIntentId: null,
      });
      void persistGraph(tenantId, next);
    },

    toggleGridCell: (nodeId, cellIndex) => {
      const node = get().graph.nodes.find((n) => n.id === nodeId && n.kind === "image");
      if (!node) return;
      const cfg = node.config as {
        gridCells?: Array<{
          cellIndex: number;
          selected: boolean;
          title: string;
          prompt: string;
          referenceNodeAliases: string[];
        }>;
      };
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
        lastCreatedBatchNodeIds: get().lastCreatedBatchNodeIds.filter((id) => id !== nodeId),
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
      set({
        graph: res.nextGraph,
        lastAppliedUndoGraph: { projectId: graph.projectId, graph },
      });
      void persistGraph(tenantId, res.nextGraph);
      get().pushToast("success", `已按所选宫格创建 ${res.touchedAliases?.length ?? 0} 个独立高清重绘节点（未自动扣费）。`);
    },

    createVideoSeriesFromKeyframes: (mode) => {
      const { graph, tenantId } = get();
      const kfs = graph.nodes.filter((n) => n.kind === "image" && !(n.config as { isGrid?: boolean }).isGrid);
      const prevIds = new Set(graph.nodes.map((n) => n.id));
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
      const newlyCreatedIds = res.nextGraph.nodes
        .filter((n) => n.kind === "video" && !prevIds.has(n.id))
        .map((n) => n.id);

      set({
        graph: res.nextGraph,
        lastCreatedBatchNodeIds: newlyCreatedIds,
        lastAppliedUndoGraph: { projectId: graph.projectId, graph },
      });
      void persistGraph(tenantId, res.nextGraph);
      get().pushToast(
        "success",
        mode === "continuous_fl2va"
          ? `已新增 ${newlyCreatedIds.length} 段连续首尾帧视频，可直接「询价本批新建」或同步到时间线。`
          : `已新增 ${newlyCreatedIds.length} 段独立分镜视频（未压缩镜数），可直接「询价本批新建」或同步到时间线。`,
      );
    },

    syncVideoNodesToTimeline: (nodeIds, strategy) => {
      const { graph, tenantId } = get();
      const next = structuredClone(graph);
      const nodeMap = new Map(next.nodes.map((n) => [n.id, n]));
      const baseClips = strategy === "replace" ? [] : [...next.timeline.clips];
      const now = Date.now();
      for (const nid of nodeIds) {
        const node = nodeMap.get(nid);
        if (!node || node.kind !== "video") continue;
        const sec = (node.config as { seconds?: number }).seconds ?? 5;
        baseClips.push({
          clipId: `clip_${now.toString(36)}_${baseClips.length}`,
          sourceNodeId: node.id,
          artifactVariant: node.enhancedPreviewUrl ? "enhanced" : "orig",
          label: node.title,
          trimStartSec: 0,
          trimEndSec: sec,
          order: baseClips.length,
          transitionAfter: { type: "xfade", durationSec: 0.5 },
        });
      }
      if (baseClips.length > 0) {
        baseClips[baseClips.length - 1]!.transitionAfter = { type: "cut", durationSec: 0 };
      }
      next.timeline.clips = baseClips.map((c, idx) => ({ ...c, order: idx }));
      next.revision += 1;
      next.contentRevision += 1;
      next.updatedAt = now;
      set({ graph: next, activeQuote: null, activeApproval: null });
      void persistGraph(tenantId, next);
      get().pushToast(
        "success",
        strategy === "replace"
          ? `已用所选 ${nodeIds.length} 段替换时间线。`
          : `已将所选 ${nodeIds.length} 段追加到时间线末尾。`,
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
        transitionAfter: { type: "cut", durationSec: 0 },
      };
      next.timeline.clips.push(copy);
      next.revision += 1;
      next.contentRevision += 1;
      next.updatedAt = Date.now();
      set({ graph: next, activeQuote: null, activeApproval: null });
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
      set({ graph: next, activeQuote: null, activeApproval: null });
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
      set({ graph: next, activeQuote: null, activeApproval: null });
      void persistGraph(tenantId, next);
    },

    setAudioTrack: (track) => {
      const { graph, tenantId } = get();
      const next = structuredClone(graph);
      next.timeline.audioTrack = track;
      next.revision += 1;
      next.contentRevision += 1;
      next.updatedAt = Date.now();
      set({ graph: next, activeQuote: null, activeApproval: null });
      void persistGraph(tenantId, next);
    },

    sendDirectorPrompt: (prompt, simulateRepairCase) => {
      const text = prompt.trim();
      if (!text) return;
      const { graph, messages } = get();
      const now = Date.now();
      const userMsg: DirectorMessage = { id: `u_${now}`, role: "user", text, at: now };
      const suffix = now.toString(36).slice(-4);

      let initialPayload: unknown;
      let repairFn: (issues: Array<{ index: number; field: string; reason: string }>) => unknown = () => initialPayload;
      let replyText = "";

      if (simulateRepairCase) {
        // Real 1-retry validation path for Codex inspection
        const camNode = graph.nodes.find((n) => n.kind === "camera");
        const vidNode = graph.nodes.find((n) => n.kind === "video");
        initialPayload = {
          baseRevision: graph.contentRevision,
          ops: [
            {
              op: "connect",
              from: camNode?.alias ?? "missing_cam",
              to: vidNode?.alias ?? "missing_vid",
              port: "firstFrame", // Deliberately wrong port type (camera -> firstFrame)
            },
          ],
        };
        repairFn = () =>
          simulateRepairCase === "ok_after_repair"
            ? {
                baseRevision: graph.contentRevision,
                ops: [
                  {
                    op: "create",
                    alias: `kf_fix_${suffix}`,
                    kind: "image",
                    title: "修复后新增关键帧",
                    stage: "keyframe",
                    ratio: "16:9",
                    prompt: text,
                  },
                ],
              }
            : {
                baseRevision: graph.contentRevision,
                ops: [{ op: "connect", from: "still_nonexistent", to: "also_missing", port: "camera" }],
              };
        replyText =
          simulateRepairCase === "ok_after_repair"
            ? "首次提案存在端口错配，已触发单次自动修复并通过 Zod 校验（仅修改结构，不扣费）。"
            : "";
      } else if (text.includes("MV") || text.includes("音乐")) {
        initialPayload = {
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
          "已起草「音乐 MV · 第一阶段定妆宫格」变更提案（仅修改结构不扣费）。应用后可先以 0.05 支生成 2×2 风格锁图。";
      } else if (text.includes("短剧") || text.includes("三视图")) {
        initialPayload = {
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
          "已生成「短剧单角色三视图 → 精准接线防串脸」提案（仅修改结构，不扣费）。";
      } else {
        initialPayload = {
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
          "已生成扁平画布变更提案（含关键帧与首帧驱动连线）。接入首帧后询价将明确提示自动切换至 omni 通道。";
      }

      const checked = validatePlanWithSingleRepair(graph, initialPayload, repairFn, now);
      const finalPlan = (checked.repaired ? repairFn(checked.firstIssues ?? []) : initialPayload) as PlanCanvasPayload;

      const botMsg: DirectorMessage = {
        id: `a_${now + 1}`,
        role: "assistant",
        at: now + 1,
        text: checked.ok
          ? replyText
          : `提案首次校验失败，且完成 1 次自动修复后仍未通过（已拦截，不会应用）：${checked.result.issues?.map((i) => i.reason).join("；")}`,
        proposal: checked.ok
          ? {
              plan: finalPlan,
              summaryLines: checked.result.summaryLines ?? [],
              touchedAliases: checked.result.touchedAliases ?? [],
              applied: false,
              repairedOnce: checked.repaired,
            }
          : undefined,
      };
      set({ messages: [...messages, userMsg, botMsg] });
    },

    applyProposal: (messageId) => {
      const { graph, messages, tenantId } = get();
      const targetMsg = messages.find((m) => m.id === messageId);
      if (!targetMsg?.proposal || targetMsg.proposal.applied) return;

      // Codex P0 #4: STRICT baseRevision check — NEVER silently overwrite baseRevision!
      const res = validateAndApplyPlanOps(graph, targetMsg.proposal.plan);
      if (!res.ok || !res.nextGraph) {
        get().pushToast("error", res.issues?.[0]?.reason ?? "提案基线版本已过期，请基于最新画布重新生成提案。");
        return;
      }
      set({
        graph: res.nextGraph,
        lastAppliedUndoGraph: { projectId: graph.projectId, graph },
        messages: messages.map((m) =>
          m.id === messageId && m.proposal
            ? { ...m, proposal: { ...m.proposal, applied: true } }
            : m,
        ),
      });
      void persistGraph(tenantId, res.nextGraph);
      get().pushToast("success", "已应用导演画布提案（可撤销，尚未触发任何扣费）。");
    },

    undoLastProposal: () => {
      const { lastAppliedUndoGraph, graph, tenantId } = get();
      if (!lastAppliedUndoGraph || lastAppliedUndoGraph.projectId !== graph.projectId) {
        set({ lastAppliedUndoGraph: null });
        return;
      }
      set({
        graph: lastAppliedUndoGraph.graph,
        lastAppliedUndoGraph: null,
        activeQuote: null,
        activeApproval: null,
      });
      void persistGraph(tenantId, lastAppliedUndoGraph.graph);
      get().pushToast("info", "已撤销当前工程的上一次画布提案变更。");
    },

    requestQuoteForNodes: async (nodeIds, forceNewIntent = false, enhanceSpecs) => {
      const { graph, tenantId } = get();
      const uniqueIds = [...new Set(nodeIds)];
      const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));

      // Codex First-Batch A: Unified pending/unknown guard across ALL entry points (storyboard, canvas, batch, redo)!
      const projectRuns = (await studioDb.runs.where("projectId").equals(graph.projectId).toArray()).filter(
        (r) => r.tenantId === tenantId && (r.status === "unknown" || r.status === "submitting" || r.status === "running"),
      );

      const blockedNodes: Array<{ nodeId: string; nodeTitle: string; status: string }> = [];
      const cleanNodeIds: string[] = [];

      for (const nid of uniqueIds) {
        const node = nodeMap.get(nid);
        if (!node) continue;
        const currDigest = computeNodeInputDigest(graph, node);
        const conflict = projectRuns.find(
          (r) =>
            r.nodeId === nid &&
            (r.status === "unknown" || (r.baseInputDigest ?? r.inputDigest) === currDigest),
        );
        if (conflict) {
          blockedNodes.push({ nodeId: nid, nodeTitle: node.title, status: conflict.status });
        } else {
          cleanNodeIds.push(nid);
        }
      }

      // If EVERY requested node is pending/unknown, block opening a new paid quote and route straight to recovery!
      if (blockedNodes.length > 0 && cleanNodeIds.length === 0) {
        set({
          activeQuote: null,
          activeExecutionIntentId: null,
          activeEnhanceSpecs: null,
          activeQuoteError: null,
          pendingQuoteGuard: { blockedNodes },
          openModal: "approval",
        });
        return;
      }

      const filteredSpecs = enhanceSpecs
        ? Object.fromEntries(
            Object.entries(enhanceSpecs).filter(([k]) => cleanNodeIds.includes(k)),
          )
        : undefined;

      const qRes = await persistentGateway.createQuote({
        graph,
        nodeIds: cleanNodeIds,
        tenantId,
        enhanceSpecs: filteredSpecs && Object.keys(filteredSpecs).length > 0 ? filteredSpecs : undefined,
      });
      if (!qRes.ok) {
        set({
          activeQuote: null,
          activeExecutionIntentId: null,
          activeEnhanceSpecs: null,
          activeQuoteError: qRes.error.message,
          pendingQuoteGuard: blockedNodes.length > 0 ? { blockedNodes } : null,
          openModal: "approval",
        });
        return;
      }
      const executionIntentId = await getOrCreateExecutionIntent({
        tenantId,
        projectId: graph.projectId,
        quote: qRes.quote,
        forceNew: forceNewIntent,
      });
      set({
        activeQuote: qRes.quote,
        activeExecutionIntentId: executionIntentId,
        activeEnhanceSpecs: filteredSpecs && Object.keys(filteredSpecs).length > 0 ? filteredSpecs : null,
        activeQuoteError: null,
        activeApproval: null,
        pendingQuoteGuard: blockedNodes.length > 0 ? { blockedNodes } : null,
        openModal: "approval",
      });
    },

    requestStandaloneEnhanceQuote: async (nodeId, enhanceMode = "4k") => {
      const { graph, runs } = get();
      const node = graph.nodes.find((n) => n.id === nodeId && n.kind === "video");
      if (!node) return;
      const projectNodeRuns = runs.filter((r) => r.nodeId === nodeId && r.projectId === graph.projectId);
      const activeRun = node.activeRunId
        ? projectNodeRuns.find((r) => r.runId === node.activeRunId) ?? projectNodeRuns[0]
        : projectNodeRuns[0];
      const origId =
        activeRun?.artifactIds.orig ??
        projectNodeRuns.find((r) => Boolean(r.artifactIds.orig))?.artifactIds.orig;
      if (!origId) {
        get().pushToast("warning", "该镜头尚无已落盘原片，请先生成原片后再单独补精修。");
        return;
      }
      await get().requestQuoteForNodes([nodeId], true, {
        [nodeId]: { sourceArtifactId: origId, enhanceMode },
      });
    },

    confirmApprovalAndSubmit: async () => {
      // Codex P0 #2: Synchronous re-entrancy mutex BEFORE any await!
      if (syncSubmitLock) return;
      const { activeQuote, activeExecutionIntentId, activeEnhanceSpecs, graph, tenantId, chaosMode } = get();
      if (!activeQuote || !activeExecutionIntentId) return;

      syncSubmitLock = true;
      set({ isSubmittingApproval: true, activeQuoteError: null });

      const capturedProjectId = graph.projectId;
      const capturedTenantId = tenantId;
      const now = Date.now();
      const idempotencyKey = `idem_${activeExecutionIntentId}_${capturedTenantId}`;
      const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));

      try {
        // 1. Codex First-Batch C: Deterministic runId keyed by (tenant, project, executionIntentId, nodeId)
        //    so two open tabs confirming the SAME intent upsert the EXACT SAME rows (NEVER 6 duplicates for 3 jobs!).
        const pendingRows: StoredRunRow[] = [];
        for (const item of activeQuote.items) {
          const deterministicRunId = `run_${capturedTenantId}_${capturedProjectId}_${activeExecutionIntentId}_${item.nodeId}`;
          const existing = await studioDb.runs.get(deterministicRunId);
          // If another tab ALREADY completed this exact intent+node, keep its existing terminal state!
          if (existing && (existing.status === "succeeded" || existing.status === "failed") && existing.batchId) {
            pendingRows.push(existing);
            continue;
          }
          const targetNode = nodeMap.get(item.nodeId);
          const baseInputDigest = targetNode ? computeNodeInputDigest(graph, targetNode) : item.inputDigest;
          pendingRows.push({
            runId: deterministicRunId,
            projectId: capturedProjectId,
            nodeId: item.nodeId,
            nodeAlias: item.nodeAlias,
            op: item.op,
            intentId: activeExecutionIntentId,
            idempotencyKey,
            tenantId: capturedTenantId,
            inputDigest: item.inputDigest,
            baseInputDigest,
            sourceArtifactId: item.sourceArtifactId,
            inputRevision: graph.contentRevision,
            resolvedRoute: item.resolvedRoute,
            resolvedModel: item.resolvedModel,
            quotedWeightedMs: item.totalWeightedMs,
            reservations: existing?.reservations ?? [],
            status: existing?.status === "running" ? "running" : "submitting",
            progress: existing?.status === "running" ? existing.progress : 8,
            artifactIds: item.sourceArtifactId ? { orig: item.sourceArtifactId } : existing?.artifactIds ?? {},
            createdAt: existing?.createdAt ?? now,
            updatedAt: now,
          });
        }
        await studioDb.runs.bulkPut(pendingRows);

        // 2. Single transactional Approve + Submit backed by navigator.locks + persistent gateway!
        const res = await persistentGateway.approveAndSubmitBatch({
          graph,
          quoteId: activeQuote.quoteId,
          quoteToken: activeQuote.quoteToken,
          tenantId: capturedTenantId,
          executionIntentId: activeExecutionIntentId,
          idempotencyKey,
          nodeIds: activeQuote.items.map((i) => i.nodeId),
          enhanceSpecs: activeEnhanceSpecs ?? undefined,
          chaosMode,
        });

        if (!res.ok) {
          if (res.error.code === "RECEIPT_DROPPED_SIMULATED") {
            const unknownRows: StoredRunRow[] = pendingRows.map((r) => ({
              ...r,
              approvalId: res.approval?.approvalId,
              status: "unknown",
              progress: 25,
              error: "网络中断未收到回执：网关可能已受理，请点「核对恢复原单」，严禁换键重发。",
              updatedAt: Date.now(),
            }));
            await studioDb.runs.bulkPut(unknownRows);
            await get().refreshGatewayAndRuns();
            set({
              openModal: null,
              activeQuote: null,
              activeEnhanceSpecs: null,
              pendingQuoteGuard: null,
              activeApproval: null,
              activeExecutionIntentId: null,
            });
            get().pushToast(
              "warning",
              "已模拟断网丢回执：受理记录已持久化，请点顶部「待核对」找回原单。",
            );
            return;
          }

          await studioDb.runs.bulkPut(
            pendingRows.map((r) => ({
              ...r,
              status: "failed",
              progress: 0,
              error: res.error.message,
              updatedAt: Date.now(),
            })),
          );
          await get().refreshGatewayAndRuns();
          set({ activeQuoteError: res.error.message });
          return;
        }

        // 3. Persist accepted batchId, jobIds & upstreamIds immediately (merging cleanly with any prior row for same job)
        const batch = res.batch;
        const existingProjectRuns = await studioDb.runs
          .where("projectId")
          .equals(capturedProjectId)
          .toArray();
        const acceptedRows: StoredRunRow[] = [];

        for (const row of pendingRows) {
          const matched = batch.jobs.find((j) => j.nodeId === row.nodeId);
          // Merge by (batchId, remoteJobId) if another local row already holds this exact remote job
          const canonicalPrior = matched
            ? existingProjectRuns.find(
                (r) =>
                  r.tenantId === capturedTenantId &&
                  r.batchId === batch.batchId &&
                  r.remoteJobId === matched.jobId &&
                  r.runId !== row.runId,
              )
            : undefined;
          if (canonicalPrior) {
            await studioDb.runs.delete(row.runId);
            acceptedRows.push({
              ...canonicalPrior,
              status:
                matched?.status === "succeeded" || matched?.status === "failed"
                  ? matched.status
                  : canonicalPrior.status,
              reservations: matched?.reservations ?? canonicalPrior.reservations,
              artifactIds: matched?.artifactIds ?? canonicalPrior.artifactIds,
              previewUrls: matched?.previewUrls ?? canonicalPrior.previewUrls,
              error: matched?.error,
              updatedAt: Date.now(),
            });
            continue;
          }
          acceptedRows.push({
            ...row,
            approvalId: res.approval.approvalId,
            batchId: batch.batchId,
            remoteJobId: matched?.jobId,
            upstreamId: matched?.upstreamId,
            reservations: matched?.reservations ?? [],
            status: matched?.status === "succeeded" || matched?.status === "failed" ? matched.status : "running",
            progress: matched?.status === "succeeded" ? 100 : 45,
            artifactIds: matched?.artifactIds ?? row.artifactIds,
            previewUrls: matched?.previewUrls,
            error: matched?.error,
            updatedAt: Date.now(),
          });
        }

        await studioDb.runs.bulkPut(acceptedRows);
        await get().refreshGatewayAndRuns();
        set({
          openModal: null,
          activeQuote: null,
          activeEnhanceSpecs: null,
          pendingQuoteGuard: null,
          activeApproval: null,
          activeExecutionIntentId: null,
        });

        const allTerminal = batch.jobs.every((j) => j.status === "succeeded" || j.status === "failed");
        if (allTerminal) {
          await applyBatchOutcomesToProject({
            tenantId: capturedTenantId,
            projectId: capturedProjectId,
            batch,
            localRuns: acceptedRows,
          });
          await get().refreshGatewayAndRuns();
        } else {
          get().pushToast("info", `批次 ${batch.batchId} 已受理并预占配额，正在执行 ${batch.jobs.length} 项任务…`);
          scheduleBatchPoll(capturedTenantId, capturedProjectId, batch.batchId);
        }
      } finally {
        syncSubmitLock = false;
        set({ isSubmittingApproval: false });
      }
    },

    reconcilePendingRuns: async (includeUnknown = true) => {
      const { tenantId } = get();
      const allRuns = await studioDb.runs.where("tenantId").equals(tenantId).toArray();
      const targetStatuses = includeUnknown ? ["unknown", "submitting", "running"] : ["submitting", "running"];
      const candidates = allRuns.filter((r) => targetStatuses.includes(r.status));
      if (candidates.length === 0) return;

      // Group strictly by (projectId, idempotencyKey)
      const groups = new Map<string, StoredRunRow[]>();
      for (const r of candidates) {
        const gKey = `${r.projectId}::${r.idempotencyKey}`;
        const list = groups.get(gKey) ?? [];
        list.push(r);
        groups.set(gKey, list);
      }

      let recoveredCompleted = 0;
      let recoveredRunning = 0;
      let confirmedNotAccepted = 0;
      let queryFailedCount = 0;

      for (const groupRows of groups.values()) {
        const first = groupRows[0]!;
        const resolved = await persistentGateway.resolveByIdempotency({
          tenantId,
          op: "batch",
          idempotencyKey: first.idempotencyKey,
        });

        // Codex First-Batch A: Query failure MUST keep `unknown` and NEVER claim "未扣费"!
        if (!resolved.ok) {
          queryFailedCount += 1;
          await studioDb.runs.bulkPut(
            groupRows.map((r) => ({
              ...r,
              status: "unknown",
              error: `核对请求失败，状态仍未知（切勿换键重发）：${resolved.error}`,
              updatedAt: Date.now(),
            })),
          );
          continue;
        }

        if (!resolved.found) {
          confirmedNotAccepted += 1;
          await studioDb.runs.bulkPut(
            groupRows.map((r) => ({
              ...r,
              status: "failed",
              progress: 0,
              error: "经网关权威核对，该幂等键确未被受理、未发生预占。",
              updatedAt: Date.now(),
            })),
          );
          continue;
        }

        const batch = resolved.batch;
        const allTerminal = batch.jobs.every((j) => j.status === "succeeded" || j.status === "failed");
        if (!allTerminal) {
          recoveredRunning += 1;
          await studioDb.runs.bulkPut(
            groupRows.map((r) => {
              const job = batch.jobs.find((j) => j.nodeId === r.nodeId);
              return {
                ...r,
                batchId: batch.batchId,
                remoteJobId: job?.jobId,
                upstreamId: job?.upstreamId,
                reservations: job?.reservations ?? [],
                status: "running",
                progress: 55,
                error: undefined,
                updatedAt: Date.now(),
              };
            }),
          );
          scheduleBatchPoll(tenantId, first.projectId, batch.batchId);
          continue;
        }

        recoveredCompleted += 1;
        await applyBatchOutcomesToProject({
          tenantId,
          projectId: first.projectId,
          batch,
          localRuns: groupRows,
        });
      }

      set({ pendingQuoteGuard: null });
      await get().refreshGatewayAndRuns();

      if (queryFailedCount > 0) {
        get().pushToast("error", `有 ${queryFailedCount} 笔核对请求失败，状态保持待核对，请稍后重试。`);
      } else if (recoveredCompleted > 0) {
        get().pushToast(
          "success",
          `核对完成：已找回 ${recoveredCompleted} 笔已受理批次并同步节点输出，零重复扣费。`,
        );
      } else if (recoveredRunning > 0) {
        get().pushToast("info", `核对确认 ${recoveredRunning} 笔原批次仍在处理中，已自动接续轮询。`);
      } else if (confirmedNotAccepted > 0 && includeUnknown) {
        get().pushToast("info", `经核对有 ${confirmedNotAccepted} 笔未进入网关受理记录（未扣费）。`);
      }
    },

    testCrossTenantMergeGuard: async () => {
      const { tenantId } = get();
      const check = await persistentGateway.verifyArtifactAccess(tenantId, ["art_orig_foreign_tenant_demo"]);
      if (!check.ok) {
        get().pushToast("success", `跨租户防串读拦截生效（${check.code}）：${check.message}`);
      }
    },

    exportManifest: () => exportManifestJson(get().graph, []),

    exportBundleZip: async () => {
      const { graph, tenantId } = get();
      const { payloads, missingRefs } = await collectProjectAssetPayloads({ tenantId, graph });
      const bytes = await exportFullProjectZip({ graph, assetPayloads: payloads });
      return { bytes, missingRefs };
    },

    importFromFile: async (file) => {
      const { tenantId } = get();
      const isZip = file.name.toLowerCase().endsWith(".zip");
      if (isZip) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const res = await importFullProjectZip(bytes);
        if (!res.ok) return { ok: false, message: res.error };

        // Codex P0 #5: Atomically persist restored asset blobs into IndexedDB and bind graph refs!
        const boundGraph = await persistImportedAssets({
          tenantId,
          graph: res.data.graph,
          restoredAssets: res.data.restoredAssets,
        });
        await persistGraph(tenantId, boundGraph);
        const allRows = await studioDb.projects.where("tenantId").equals(tenantId).reverse().sortBy("updatedAt");
        const resolvedAssetUrls = await resolveGraphAssetUrls(tenantId, boundGraph);

        set({
          graph: boundGraph,
          resolvedAssetUrls,
          projects: allRows.map((r) => ({ projectId: r.projectId, title: r.title, updatedAt: r.updatedAt })),
          selectedNodeId: boundGraph.nodes[0]?.id ?? null,
          lastAppliedUndoGraph: null,
          activeQuote: null,
          activeApproval: null,
          messages: makeDefaultMessages(boundGraph.title),
        });

        const missingText =
          res.data.missingAssetIds.length > 0
            ? `；缺少 ${res.data.missingAssetIds.length} 份素材（${res.data.missingAssetIds.join(", ")}）`
            : "";
        return {
          ok: true,
          message: `已作为新工程「${boundGraph.title}」导入，已落盘 ${res.data.restoredAssets.length} 份本地素材${missingText}。`,
        };
      }

      const text = await file.text();
      const res = importManifestJson(text);
      if (!res.ok) return { ok: false, message: res.error };
      await persistGraph(tenantId, res.data.graph);
      const allRows = await studioDb.projects.where("tenantId").equals(tenantId).reverse().sortBy("updatedAt");
      set({
        graph: res.data.graph,
        resolvedAssetUrls: {},
        projects: allRows.map((r) => ({ projectId: r.projectId, title: r.title, updatedAt: r.updatedAt })),
        selectedNodeId: res.data.graph.nodes[0]?.id ?? null,
        lastAppliedUndoGraph: null,
        activeQuote: null,
        activeApproval: null,
        messages: makeDefaultMessages(res.data.graph.title),
      });
      const missTip = res.data.missingAssetIds.length
        ? `（纯清单导入，缺少 ${res.data.missingAssetIds.length} 份媒体文件：${res.data.missingAssetIds.slice(0, 3).join(", ")}）`
        : "";
      return { ok: true, message: `已作为新工程「${res.data.graph.title}」导入${missTip}。` };
    },
  };
});
