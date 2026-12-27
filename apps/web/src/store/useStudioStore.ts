import { create } from "zustand";
import {
  BUILTIN_AGENT_IDS,
  BUILTIN_AGENT_PACKS,
  buildAgentPlanPayload,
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
  type AgentPack,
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
  getAllAgents,
  loadActiveAgentId,
  loadCustomAgents,
  resolveAgentById,
  saveActiveAgentId,
  saveCustomAgents,
} from "@/lib/agentStore";
import { isCustomerBetaMode } from "@/lib/appMode";
import {
  collectProjectAssetPayloads,
  importProjectAndAssetsAtomically,
  resolveRenderableUrl,
  revokeAllSessionAssetUrls,
} from "@/lib/assetStore";
import { studioDb, type StoredProjectRow, type StoredRunRow } from "@/lib/db";
import {
  detectGatewayTransport,
  getActiveLedgerInfo,
  notifyStudioTabs,
  studioGateway,
  subscribeStudioGatewaySync,
  type ActiveLedgerInfo,
  type GatewayTransportMode,
} from "@/lib/gatewayClient";
import { getOrCreateExecutionIntent } from "@/lib/persistentGateway";
import {
  applySemanticUndoDelta,
  commitProjectMutation,
  computeProposalUndoDelta,
  subscribeProjectSync,
  type ProposalUndoDelta,
} from "@/lib/projectTx";
import {
  computeDuplicatedClipRange,
  normalizeClipTrimRange,
  repairInvalidTimelineClips,
} from "@/lib/timelineClips";

export type ViewMode = "storyboard" | "canvas";
export type MobileTab = "home" | "agents" | "storyboard" | "canvas" | "master";

export interface ProjectSummaryItem {
  projectId: string;
  title: string;
  updatedAt: number;
  shotCount: number;
  coverUrl?: string;
}

export interface DirectorMessage {
  id: string;
  role: "user" | "assistant" | "system";
  text: string;
  agentName?: string;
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
  backendMode: GatewayTransportMode;
  ledgerInfo: ActiveLedgerInfo;
  usageStaleAt: number | null;
  usageUnavailable: boolean;
  sessionEpoch: number;
  h3KeyMemory: string;
  llmKeyMemory: string;
  llmProviderId: string;
  h3Verified: boolean;
  llmVerified: boolean;

  // Navigation & UI state
  viewMode: ViewMode;
  mobileTab: MobileTab;
  agentSubTab: "hub" | "chat";
  selectedNodeId: string | null;
  rightTab: "director" | "inspector" | "ledger";
  openModal:
    | null
    | "engine"
    | "approval"
    | "ab"
    | "export"
    | "feedback"
    | "about-beta"
    | "player"
    | "agent-import";
  mobileInspectorOpen: boolean;
  abTargetNodeId: string | null;
  abIsDemoFallback: boolean;

  // Super Agent Packs (built-in + externally imported declarative agents, persisted per tenant)
  customAgents: AgentPack[];
  activeAgentId: string;

  // Active workspace (strictly partitioned by tenantId & projectId)
  projects: ProjectSummaryItem[];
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

  // Director Copilot (isolated per project; semantic inverse delta preserves subsequent manual edits!)
  messages: DirectorMessage[];
  lastAppliedUndoDelta: ProposalUndoDelta | null;
  lastRemovedTimelineClip: { projectId: string; clip: TimelineClip; index: number } | null;

  toast: ToastNotice | null;

  // Lifecycle & tenant switching
  hydrate: () => Promise<void>;
  refreshGatewayAndRuns: () => Promise<void>;
  reconnectLedger: () => Promise<void>;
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
  setAgentSubTab: (tab: "hub" | "chat") => void;
  selectNode: (nodeId: string | null) => void;
  setRightTab: (tab: "director" | "inspector" | "ledger") => void;
  setOpenModal: (modal: StudioState["openModal"]) => void;
  setMobileInspectorOpen: (open: boolean) => void;
  openNodeEditor: (nodeId: string) => void;
  openABCompare: (nodeId: string, demoSample?: boolean) => void;
  setChaosMode: (mode: ChaosMode) => void;
  pushToast: (tone: ToastNotice["tone"], text: string) => void;
  clearToast: () => void;

  // Super Agent Packs (select, import from external sources, delete custom)
  setActiveAgent: (agentId: string) => void;
  importCustomAgents: (agents: AgentPack[]) => Promise<number>;
  deleteCustomAgent: (agentId: string) => Promise<void>;
  runAgentPrompt: (
    prompt: string,
    options?: {
      agentId?: string;
      navigateToChat?: boolean;
      simulateRepairCase?: "ok_after_repair" | "fail_after_repair";
    },
  ) => void;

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
  undoRemoveTimelineClip: () => void;
  repairTimelineClips: () => Promise<boolean>;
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
// Per-tab rapid typing coordinator: prevents same-tab keystrokes from racing each other in IndexedDB
// while preserving genuine cross-tab conflict detection!
const localNodeEditSeq = new Map<string, number>();
const localNodeCommittedTs = new Map<string, number>();

function clearPollTimers() {
  for (const t of pollTimers.values()) clearTimeout(t);
  pollTimers.clear();
}

function mapProjectSummaries(rows: StoredProjectRow[]): ProjectSummaryItem[] {
  return rows.map((r) => {
    const videoNodes = r.graph.nodes.filter((n) => n.kind === "video");
    const cover =
      videoNodes.find((n) => n.previewUrl && !n.previewUrl.startsWith("asset://"))?.previewUrl ??
      r.graph.nodes.find((n) => n.previewUrl && !n.previewUrl.startsWith("asset://"))?.previewUrl;
    return {
      projectId: r.projectId,
      title: r.title,
      updatedAt: r.updatedAt,
      shotCount: videoNodes.length,
      coverUrl: cover,
    };
  });
}

function makeDefaultMessages(title: string): DirectorMessage[] {
  const customerBeta = isCustomerBetaMode();
  return [
    {
      id: `msg_welcome_${Date.now()}`,
      role: "assistant",
      at: Date.now(),
      text: customerBeta
        ? `当前工程「${title}」。选择任意内置或外部导入的智能体，输入一句想法即可生成分镜结构提案；确认应用后可在分镜与画布中微调并连播预览（当前体验版不扣费）。`
        : `当前工程「${title}」。您可以选择内置或外部导入的智能体发起结构提案，所有模拟算力执行均需经过服务端询价与一次性审批。`,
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
      mergeJobId: job.mergeJobId,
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

  // Conditionally merge node outputs ONLY into the exact target project inside the per-project lock
  // (prevents racing with concurrent user edits across tabs — fixes Codex Second-Batch!)
  const storedProj = await studioDb.projects.get(projectId);
  let linkedNodeCount = 0;
  if (storedProj && storedProj.tenantId === tenantId) {
    const allProjectRuns = await studioDb.runs
      .where("projectId")
      .equals(projectId)
      .toArray();
    const runById = new Map(allProjectRuns.map((r) => [r.runId, r]));

    await commitProjectMutation({
      tenantId,
      projectId,
      expectedRevision: storedProj.graph.revision,
      commutable: true,
      revisionKind: "metadata_only",
      mutate: (targetGraph, txNow) => {
        let localLinked = 0;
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
            if (!node.previewUrl && run.previewUrls?.orig) node.previewUrl = run.previewUrls.orig;
            if (run.artifactIds.enhanced && run.previewUrls?.enhanced) {
              node.enhancedPreviewUrl = run.previewUrls.enhanced;
            } else {
              node.enhancedPreviewUrl = undefined;
            }
          } else {
            if (run.previewUrls?.orig) node.previewUrl = run.previewUrls.orig;
            if (run.artifactIds.enhanced && run.previewUrls?.enhanced) {
              node.enhancedPreviewUrl = run.previewUrls.enhanced;
            } else {
              node.enhancedPreviewUrl = undefined;
            }
          }
          // Bind real immutable artifactId onto matching timeline clips so P0-3 trim checks & P1-2 merge_jobs reference exact owned artifacts!
          for (const clip of targetGraph.timeline.clips) {
            if (clip.sourceNodeId !== node.id) continue;
            if (clip.artifactVariant === "enhanced") {
              clip.artifactId = run.artifactIds.enhanced;
            } else if (run.artifactIds.orig) {
              clip.artifactId = run.artifactIds.orig;
            }
          }
          node.updatedAt = txNow;
          localLinked += 1;
        }
        linkedNodeCount = localLinked;
        return localLinked > 0 ? targetGraph : null;
      },
    });
  }

  return { updatedRuns, linkedNodeCount };
}

export const useStudioStore = create<StudioState>((set, get) => {
  // Listen for cross-tab gateway updates so Tab B reflects Tab A's balance & batches immediately!
  subscribeStudioGatewaySync(() => {
    void get().refreshGatewayAndRuns();
  });
  // Listen for cross-tab project mutations so Tab B stays in sync with Tab A's edits (zero lost edits!)
  subscribeProjectSync((ev) => {
    const { tenantId, graph } = get();
    if (ev.tenantId === tenantId && ev.projectId === graph.projectId && ev.revision > graph.revision) {
      void get().refreshGatewayAndRuns();
    }
  });

  const scheduleBatchPoll = (
    tenantId: string,
    projectId: string,
    batchId: string,
    retryCount = 0,
  ) => {
    if (pollTimers.has(batchId)) return;
    const delayMs = retryCount === 0 ? 950 : Math.min(4000, 1000 * Math.pow(1.5, retryCount));
    const t = setTimeout(async () => {
      pollTimers.delete(batchId);
      const pollRes = await studioGateway.getBatch(tenantId, batchId);

      // Codex P0-1: Transient network/poll drop MUST retry read-only polling with backoff,
      // and if still unreachable transition to `unknown` (NEVER stall silently or mark failed!).
      if (!pollRes.ok) {
        if (pollRes.transient && retryCount < 5) {
          scheduleBatchPoll(tenantId, projectId, batchId, retryCount + 1);
          return;
        }
        const stuckRows = (await studioDb.runs.where("projectId").equals(projectId).toArray()).filter(
          (r) => r.tenantId === tenantId && r.batchId === batchId && (r.status === "running" || r.status === "submitting"),
        );
        if (stuckRows.length > 0) {
          await studioDb.runs.bulkPut(
            stuckRows.map((r) => ({
              ...r,
              status: "unknown",
              error: `状态轮询中断（${pollRes.error}）：请点「待核对」向原账本只读查询恢复，严禁换键重发。`,
              updatedAt: Date.now(),
            })),
          );
          if (get().tenantId === tenantId) await get().refreshGatewayAndRuns();
        }
        return;
      }

      const batch = pollRes.batch;
      const localRuns = (await studioDb.runs.where("projectId").equals(projectId).toArray()).filter(
        (r) => r.tenantId === tenantId && (r.batchId === batchId || r.idempotencyKey === batch.idempotencyKey),
      );
      if (localRuns.length === 0) return;

      const allTerminal = batch.jobs.every((j) => j.status === "succeeded" || j.status === "failed");
      if (!allTerminal) {
        scheduleBatchPoll(tenantId, projectId, batchId, 0);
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
        const mergeRun = updatedRuns.find((r) => r.status === "succeeded" && r.mergeJobId);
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
        } else if (mergeRun) {
          get().pushToast(
            "success",
            `合片任务 ${mergeRun.mergeJobId} 已持久化完成（离线样片预览，时间线与裁点可按原键恢复）。`,
          );
        } else {
          get().pushToast("success", `批次 ${batch.batchId} 全部完成，账本与不可变产物已持久化。`);
        }
      }
    }, delayMs);
    pollTimers.set(batchId, t);
  };

  return {
    tenantId: "tenant_alpha",
    backendMode: "local-demo",
    ledgerInfo: getActiveLedgerInfo(),
    usageStaleAt: null,
    usageUnavailable: false,
    sessionEpoch: 1,
    h3KeyMemory: "",
    llmKeyMemory: "",
    llmProviderId: "default-deepseek-v4-pro",
    h3Verified: false,
    llmVerified: false,

    viewMode: "storyboard",
    mobileTab: isCustomerBetaMode() ? "home" : "storyboard",
    agentSubTab: "hub",
    selectedNodeId: null,
    rightTab: "director",
    openModal: null,
    mobileInspectorOpen: false,
    abTargetNodeId: null,
    abIsDemoFallback: false,

    customAgents: [],
    activeAgentId: BUILTIN_AGENT_PACKS[0]!.id,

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
    lastAppliedUndoDelta: null,
    lastRemovedTimelineClip: null,
    toast: null,

    refreshGatewayAndRuns: async () => {
      const { tenantId, graph } = get();
      const [usageRes, ledgerRes, storedProj, allRuns] = await Promise.all([
        studioGateway.getTenantUsage(tenantId),
        studioGateway.getLedger(tenantId),
        studioDb.projects.get(graph.projectId),
        studioDb.runs.where("tenantId").equals(tenantId).reverse().sortBy("createdAt"),
      ]);
      const info = getActiveLedgerInfo();
      const nextGraph = storedProj && storedProj.tenantId === tenantId ? storedProj.graph : graph;
      const resolvedAssetUrls = await resolveGraphAssetUrls(tenantId, nextGraph);
      set((s) => ({
        backendMode: info.mode,
        ledgerInfo: info,
        graph: nextGraph,
        resolvedAssetUrls,
        runs: refreshRunStaleness(nextGraph, allRuns),
        usage: usageRes.usage ?? s.usage,
        usageStaleAt: usageRes.stale ? usageRes.cachedAt : null,
        usageUnavailable: !usageRes.ok && !usageRes.usage,
        ledger: ledgerRes.ok ? ledgerRes.entries : s.ledger,
      }));
    },

    reconnectLedger: async () => {
      const info = await detectGatewayTransport();
      set({ backendMode: info.mode, ledgerInfo: info });
      if (info.mode === "sqlite-bff") {
        await get().refreshGatewayAndRuns();
        await get().reconcilePendingRuns(true);
        get().pushToast("success", `已重新连接原 SQLite 账本（${info.ledgerInstanceId}）。`);
      } else {
        await get().refreshGatewayAndRuns();
        get().pushToast("warning", `原账本仍不可达（${info.error ?? "请确认 BFF 已启动"}），离线编辑不受影响。`);
      }
    },

    hydrate: async () => {
      const info = await detectGatewayTransport();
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
      const [usageRes, ledgerRes, allRuns, resolvedAssetUrls, customAgents, savedAgentId] = await Promise.all([
        studioGateway.getTenantUsage(tenantId),
        studioGateway.getLedger(tenantId),
        studioDb.runs.where("tenantId").equals(tenantId).reverse().sortBy("createdAt"),
        resolveGraphAssetUrls(tenantId, activeGraph),
        loadCustomAgents(tenantId),
        loadActiveAgentId(tenantId),
      ]);
      const updatedInfo = getActiveLedgerInfo();
      const resolvedActiveAgent = resolveAgentById(customAgents, savedAgentId);

      set({
        backendMode: updatedInfo.mode,
        ledgerInfo: updatedInfo,
        projects: mapProjectSummaries(allRows),
        graph: activeGraph,
        resolvedAssetUrls,
        customAgents,
        activeAgentId: resolvedActiveAgent.id,
        runs: refreshRunStaleness(activeGraph, allRuns),
        usage: usageRes.usage ?? defaultUsage(tenantId),
        usageStaleAt: usageRes.stale ? usageRes.cachedAt : null,
        usageUnavailable: !usageRes.ok && !usageRes.usage,
        ledger: ledgerRes.ok ? ledgerRes.entries : [],
        selectedNodeId: activeGraph.nodes.find((n) => n.kind === "video")?.id ?? activeGraph.nodes[0]?.id ?? null,
        messages: makeDefaultMessages(activeGraph.title),
      });

      // Boot recovery: reconcile `submitting` and `running` rows strictly against their bound ledger!
      // If bound ledger is currently unreachable, keep/promote them to `unknown` (NEVER false "未扣费"!).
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
        mobileInspectorOpen: false,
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
        lastAppliedUndoDelta: null,
        lastRemovedTimelineClip: null,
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
    setAgentSubTab: (tab) => set({ agentSubTab: tab }),
    setActiveAgent: (agentId) => {
      const { customAgents, tenantId } = get();
      const resolved = resolveAgentById(customAgents, agentId);
      set({ activeAgentId: resolved.id });
      void saveActiveAgentId(tenantId, resolved.id);
    },
    importCustomAgents: async (incoming) => {
      const { tenantId, customAgents } = get();
      const filtered = incoming.filter((a) => !BUILTIN_AGENT_IDS.has(a.id));
      if (filtered.length === 0) return 0;
      const byId = new Map<string, AgentPack>();
      for (const a of filtered) byId.set(a.id, a);
      for (const a of customAgents) {
        if (!byId.has(a.id)) byId.set(a.id, a);
      }
      const nextList = [...byId.values()].slice(0, 50);
      await saveCustomAgents(tenantId, nextList);
      const firstId = filtered[0]!.id;
      await saveActiveAgentId(tenantId, firstId);
      set({ customAgents: nextList, activeAgentId: firstId });
      return filtered.length;
    },
    deleteCustomAgent: async (agentId) => {
      if (BUILTIN_AGENT_IDS.has(agentId)) return;
      const { tenantId, customAgents, activeAgentId } = get();
      const target = customAgents.find((a) => a.id === agentId);
      const nextList = customAgents.filter((a) => a.id !== agentId);
      await saveCustomAgents(tenantId, nextList);
      const nextActive =
        activeAgentId === agentId ? getAllAgents(nextList)[0]!.id : activeAgentId;
      await saveActiveAgentId(tenantId, nextActive);
      set({ customAgents: nextList, activeAgentId: nextActive });
      if (target) {
        get().pushToast("info", `已删除自定义智能体「${target.name}」。`);
      }
    },
    selectNode: (nodeId) =>
      set((s) => ({
        selectedNodeId: nodeId,
        rightTab: nodeId ? "inspector" : s.rightTab,
      })),
    setRightTab: (tab) => set({ rightTab: tab }),
    setOpenModal: (modal) => set({ openModal: modal }),
    setMobileInspectorOpen: (open) => set({ mobileInspectorOpen: open }),
    openNodeEditor: (nodeId) =>
      set({
        selectedNodeId: nodeId,
        rightTab: "inspector",
        mobileInspectorOpen: true,
      }),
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
        projects: mapProjectSummaries(allRows),
        selectedNodeId: g.nodes[0]?.id ?? null,
        activeQuote: null,
        activeQuoteError: null,
        activeExecutionIntentId: null,
        activeApproval: null,
        lastCreatedBatchNodeIds: [],
        lastAppliedUndoDelta: null, // Strictly isolate undo across projects!
        lastRemovedTimelineClip: null,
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
        projects: mapProjectSummaries(allRows),
        selectedNodeId: g.nodes.find((n) => n.kind === "video")?.id ?? g.nodes[0]?.id ?? null,
        activeQuote: null,
        activeQuoteError: null,
        activeExecutionIntentId: null,
        activeApproval: null,
        lastCreatedBatchNodeIds: [],
        lastAppliedUndoDelta: null,
        lastRemovedTimelineClip: null,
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
        lastAppliedUndoDelta: null, // Strictly isolate undo across projects!
        lastRemovedTimelineClip: null,
        messages: makeDefaultMessages(row.graph.title),
      });
    },

    moveNodePosition: (nodeId, position) => {
      const { graph, tenantId } = get();
      const target = graph.nodes.find((n) => n.id === nodeId);
      if (!target) return;
      // Optimistic local state + lock-protected transactional commit (merges cleanly across tabs!)
      const optimistic = structuredClone(graph);
      const optTarget = optimistic.nodes.find((n) => n.id === nodeId);
      if (optTarget) optTarget.position = position;
      optimistic.revision += 1;
      optimistic.layoutRevision += 1;
      optimistic.updatedAt = Date.now();
      set({ graph: optimistic });

      void commitProjectMutation({
        tenantId,
        projectId: graph.projectId,
        expectedRevision: graph.revision,
        commutable: true,
        revisionKind: "layout",
        mutate: (latest) => {
          const t = latest.nodes.find((n) => n.id === nodeId);
          if (!t) return null;
          t.position = position;
          return latest;
        },
      }).then((res) => {
        if (res.ok && get().graph.projectId === res.graph.projectId && get().tenantId === tenantId) {
          set({ graph: res.graph });
        }
      });
    },

    updateNodeConfig: (nodeId, patch, title) => {
      const { graph, runs, tenantId } = get();
      const target = graph.nodes.find((n) => n.id === nodeId);
      if (!target) return;
      const editKey = `${tenantId}:${graph.projectId}:${nodeId}`;
      const mySeq = (localNodeEditSeq.get(editKey) ?? 0) + 1;
      localNodeEditSeq.set(editKey, mySeq);

      const expectedNodeUpdatedAt = target.updatedAt;
      const optimistic = structuredClone(graph);
      const optTarget = optimistic.nodes.find((n) => n.id === nodeId)!;
      if (title !== undefined) optTarget.title = title;
      optTarget.config = {
        ...(optTarget.config as unknown as Record<string, unknown>),
        ...patch,
      } as unknown as CanvasNode["config"];
      optTarget.updatedAt = Math.max(Date.now(), target.updatedAt + 1);
      optimistic.revision += 1;
      optimistic.contentRevision += 1;
      optimistic.updatedAt = optTarget.updatedAt;

      set({
        graph: optimistic,
        runs: refreshRunStaleness(optimistic, runs),
        activeQuote: null,
        activeApproval: null,
        activeExecutionIntentId: null,
      });

      void commitProjectMutation({
        tenantId,
        projectId: graph.projectId,
        expectedRevision: graph.revision,
        commutable: true,
        revisionKind: "content",
        mutate: (latest, now) => {
          const t = latest.nodes.find((n) => n.id === nodeId);
          if (!t) return { reject: "目标节点已被另一标签页删除，已同步最新工程。" };
          // Only treat as a cross-tab conflict if another tab (NOT our own rapid typing queue) modified this node!
          const writtenByThisTab = localNodeCommittedTs.get(editKey) === t.updatedAt;
          if (!writtenByThisTab && latest.revision > graph.revision && t.updatedAt > expectedNodeUpdatedAt) {
            return { reject: `节点「${t.title}」已在另一标签页被修改，已为您同步最新内容。` };
          }
          if (title !== undefined) t.title = title;
          t.config = {
            ...(t.config as unknown as Record<string, unknown>),
            ...patch,
          } as unknown as CanvasNode["config"];
          const committedAt = Math.max(now, t.updatedAt + 1);
          t.updatedAt = committedAt;
          localNodeCommittedTs.set(editKey, committedAt);
          return latest;
        },
      }).then((res) => {
        if (get().graph.projectId !== graph.projectId || get().tenantId !== tenantId) return;
        // Skip stale intermediate keystroke responses so fast mobile typing NEVER rewinds the textarea!
        if (localNodeEditSeq.get(editKey) !== mySeq) return;
        if (res.ok) {
          set({ graph: res.graph, runs: refreshRunStaleness(res.graph, get().runs) });
        } else {
          if (res.latestGraph) {
            set({ graph: res.latestGraph, runs: refreshRunStaleness(res.latestGraph, get().runs) });
          }
          get().pushToast("warning", res.reason);
        }
      });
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
      const title =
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
                  : `参考素材 ${count}`;
      const prompt = kind === "image" || kind === "video" ? "温暖棚拍电影质感，画面细节清晰" : undefined;

      void commitProjectMutation({
        tenantId,
        projectId: graph.projectId,
        expectedRevision: graph.revision,
        commutable: true,
        revisionKind: "content",
        mutate: (latest, txNow) => {
          const res = validateAndApplyPlanOps(
            latest,
            { baseRevision: latest.contentRevision, ops: [{ op: "create", alias, kind, title, prompt }] },
            txNow,
          );
          if (!res.ok || !res.nextGraph) return { reject: res.issues?.[0]?.reason ?? "添加节点失败" };
          return res.nextGraph;
        },
      }).then((res) => {
        if (!res.ok || get().graph.projectId !== graph.projectId) return;
        const created = res.graph.nodes.find((n) => n.alias === alias);
        set({
          graph: res.graph,
          selectedNodeId: created?.id ?? get().selectedNodeId,
          rightTab: "inspector",
          activeQuote: null,
          activeApproval: null,
        });
        if (created) get().pushToast("success", `已添加节点「${created.title}」。`);
      });
    },

    connectNodes: (sourceId, targetId, targetHandle) => {
      const { graph, tenantId } = get();
      const src = graph.nodes.find((n) => n.id === sourceId);
      const dst = graph.nodes.find((n) => n.id === targetId);
      if (!src || !dst) return;
      void commitProjectMutation({
        tenantId,
        projectId: graph.projectId,
        expectedRevision: graph.revision,
        commutable: true,
        revisionKind: "content",
        mutate: (latest, txNow) => {
          const s = latest.nodes.find((n) => n.id === sourceId);
          const d = latest.nodes.find((n) => n.id === targetId);
          if (!s || !d) return { reject: "源或目标节点已不存在" };
          const res = validateAndApplyPlanOps(
            latest,
            { baseRevision: latest.contentRevision, ops: [{ op: "connect", from: s.alias, to: d.alias, port: targetHandle }] },
            txNow,
          );
          if (!res.ok || !res.nextGraph) return { reject: res.issues?.[0]?.reason ?? "无法建立连线" };
          return res.nextGraph;
        },
      }).then((res) => {
        if (get().graph.projectId !== graph.projectId) return;
        if (!res.ok) {
          get().pushToast("error", res.reason);
          return;
        }
        set({
          graph: res.graph,
          runs: refreshRunStaleness(res.graph, get().runs),
          activeQuote: null,
          activeApproval: null,
        });
      });
    },

    deleteNode: (nodeId) => {
      const { graph, tenantId } = get();
      const target = graph.nodes.find((n) => n.id === nodeId);
      if (!target) return;
      void commitProjectMutation({
        tenantId,
        projectId: graph.projectId,
        expectedRevision: graph.revision,
        commutable: true,
        revisionKind: "content",
        mutate: (latest, txNow) => {
          const t = latest.nodes.find((n) => n.id === nodeId);
          if (!t) return null;
          const res = validateAndApplyPlanOps(
            latest,
            { baseRevision: latest.contentRevision, ops: [{ op: "delete", alias: t.alias }] },
            txNow,
          );
          if (!res.ok || !res.nextGraph) return { reject: res.issues?.[0]?.reason ?? "删除节点失败" };
          return res.nextGraph;
        },
      }).then((res) => {
        if (!res.ok || get().graph.projectId !== graph.projectId) return;
        set({
          graph: res.graph,
          selectedNodeId: null,
          lastCreatedBatchNodeIds: get().lastCreatedBatchNodeIds.filter((id) => id !== nodeId),
          activeQuote: null,
          activeApproval: null,
        });
        get().pushToast("info", `已删除节点「${target.title}」。`);
      });
    },

    expandGridNode: (gridNodeId) => {
      const { graph, tenantId } = get();
      let delta: ProposalUndoDelta | null = null;
      let touchedCount = 0;

      void commitProjectMutation({
        tenantId,
        projectId: graph.projectId,
        expectedRevision: graph.revision,
        commutable: true,
        revisionKind: "content",
        mutate: (latest, txNow) => {
          const plan = buildExpandGridPlan(latest, gridNodeId);
          if (!plan) return { reject: "请至少勾选 1 个宫格，或对应高清关键帧节点已存在。" };
          const res = validateAndApplyPlanOps(latest, plan, txNow);
          if (!res.ok || !res.nextGraph) return { reject: res.issues?.[0]?.reason ?? "拆格失败" };
          delta = computeProposalUndoDelta(latest, res.nextGraph);
          touchedCount = res.touchedAliases?.length ?? 0;
          return res.nextGraph;
        },
      }).then((res) => {
        if (get().graph.projectId !== graph.projectId) return;
        if (!res.ok) {
          get().pushToast("warning", res.reason);
          return;
        }
        set({ graph: res.graph, lastAppliedUndoDelta: delta });
        get().pushToast("success", `已按所选宫格创建 ${touchedCount} 个独立高清重绘节点（未自动扣费）。`);
      });
    },

    createVideoSeriesFromKeyframes: (mode) => {
      const { graph, tenantId } = get();
      let delta: ProposalUndoDelta | null = null;
      let newlyCreatedIds: string[] = [];

      void commitProjectMutation({
        tenantId,
        projectId: graph.projectId,
        expectedRevision: graph.revision,
        commutable: true,
        revisionKind: "content",
        mutate: (latest, txNow) => {
          const kfs = latest.nodes.filter((n) => n.kind === "image" && !(n.config as { isGrid?: boolean }).isGrid);
          const prevIds = new Set(latest.nodes.map((n) => n.id));
          const plan = buildVideoSeriesPlan(latest, kfs.map((k) => k.alias), mode);
          if (!plan) return { reject: "当前关键帧对应的视频节点已存在，或关键帧数量不足。" };
          const res = validateAndApplyPlanOps(latest, plan, txNow);
          if (!res.ok || !res.nextGraph) return { reject: res.issues?.[0]?.reason ?? "串联视频失败" };
          newlyCreatedIds = res.nextGraph.nodes
            .filter((n) => n.kind === "video" && !prevIds.has(n.id))
            .map((n) => n.id);
          delta = computeProposalUndoDelta(latest, res.nextGraph);
          return res.nextGraph;
        },
      }).then((res) => {
        if (get().graph.projectId !== graph.projectId) return;
        if (!res.ok) {
          get().pushToast("warning", res.reason);
          return;
        }
        set({
          graph: res.graph,
          lastCreatedBatchNodeIds: newlyCreatedIds,
          lastAppliedUndoDelta: delta,
        });
        get().pushToast(
          "success",
          mode === "continuous_fl2va"
            ? `已新增 ${newlyCreatedIds.length} 段连续首尾帧视频，可直接「询价本批新建」或同步到时间线。`
            : `已新增 ${newlyCreatedIds.length} 段独立分镜视频（未压缩镜数），可直接「询价本批新建」或同步到时间线。`,
        );
      });
    },

    syncVideoNodesToTimeline: (nodeIds, strategy) => {
      const { graph, tenantId, runs } = get();
      void commitProjectMutation({
        tenantId,
        projectId: graph.projectId,
        expectedRevision: graph.revision,
        commutable: true,
        revisionKind: "content",
        mutate: (latest, now) => {
          const nodeMap = new Map(latest.nodes.map((n) => [n.id, n]));
          const baseClips = strategy === "replace" ? [] : [...latest.timeline.clips];
          for (const nid of nodeIds) {
            const node = nodeMap.get(nid);
            if (!node || node.kind !== "video") continue;
            const sec = (node.config as { seconds?: number }).seconds ?? 5;
            const latestRun = runs.find(
              (r) => r.projectId === latest.projectId && r.nodeId === node.id && r.status === "succeeded",
            );
            const variant: "orig" | "enhanced" =
              latestRun?.artifactIds.enhanced ? "enhanced" : "orig";
            const boundArtifactId =
              variant === "enhanced" ? latestRun?.artifactIds.enhanced : latestRun?.artifactIds.orig;
            baseClips.push({
              clipId: `clip_${now.toString(36)}_${baseClips.length}`,
              sourceNodeId: node.id,
              artifactId: boundArtifactId,
              artifactVariant: variant,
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
          latest.timeline.clips = baseClips.map((c, idx) => ({ ...c, order: idx }));
          return latest;
        },
      }).then((res) => {
        if (!res.ok || get().graph.projectId !== graph.projectId) return;
        set({ graph: res.graph, activeQuote: null, activeApproval: null });
        get().pushToast(
          "success",
          strategy === "replace"
            ? `已用所选 ${nodeIds.length} 段替换时间线。`
            : `已将所选 ${nodeIds.length} 段追加到时间线末尾。`,
        );
      });
    },

    duplicateTimelineClip: (clipId) => {
      const { graph, tenantId } = get();
      void commitProjectMutation({
        tenantId,
        projectId: graph.projectId,
        expectedRevision: graph.revision,
        commutable: true,
        revisionKind: "content",
        mutate: (latest, now) => {
          const src = latest.timeline.clips.find((c) => c.clipId === clipId);
          if (!src) return { reject: "源裁段已不存在" };
          // Codex Round-6 P0 fix: guaranteed valid 0 <= trimStartSec < trimEndSec even for 0.5s / 1.0s clips!
          const nextRange = computeDuplicatedClipRange(src);
          const copy: TimelineClip = {
            ...structuredClone(src),
            clipId: `clip_${now.toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
            label: `${src.label}（复用裁段）`,
            trimStartSec: nextRange.trimStartSec,
            trimEndSec: nextRange.trimEndSec,
            order: latest.timeline.clips.length,
            transitionAfter: { type: "cut", durationSec: 0 },
          };
          latest.timeline.clips.push(copy);
          return latest;
        },
      }).then((res) => {
        if (!res.ok || get().graph.projectId !== graph.projectId) return;
        set({ graph: res.graph, activeQuote: null, activeApproval: null });
        get().pushToast("success", "已复用同一素材片段，可独立调整起止裁点。");
      });
    },

    updateTimelineClip: (clipId, patch) => {
      const { graph, tenantId } = get();
      void commitProjectMutation({
        tenantId,
        projectId: graph.projectId,
        expectedRevision: graph.revision,
        commutable: true,
        revisionKind: "content",
        mutate: (latest) => {
          const target = latest.timeline.clips.find((c) => c.clipId === clipId);
          if (!target) return null;
          Object.assign(target, patch);
          // Enforce shared invariant on every trim mutation: 0 <= trimStartSec < trimEndSec
          if (patch.trimStartSec !== undefined || patch.trimEndSec !== undefined) {
            const norm = normalizeClipTrimRange(target.trimStartSec, target.trimEndSec);
            target.trimStartSec = norm.trimStartSec;
            target.trimEndSec = norm.trimEndSec;
          }
          return latest;
        },
      }).then((res) => {
        if (!res.ok || get().graph.projectId !== graph.projectId) return;
        set({ graph: res.graph, activeQuote: null, activeApproval: null });
      });
    },

    removeTimelineClip: (clipId) => {
      const { graph, tenantId } = get();
      let removedSnapshot: { projectId: string; clip: TimelineClip; index: number } | null = null;
      void commitProjectMutation({
        tenantId,
        projectId: graph.projectId,
        expectedRevision: graph.revision,
        commutable: true,
        revisionKind: "content",
        mutate: (latest) => {
          const idx = latest.timeline.clips.findIndex((c) => c.clipId === clipId);
          if (idx < 0) return null;
          removedSnapshot = {
            projectId: latest.projectId,
            clip: structuredClone(latest.timeline.clips[idx]!),
            index: idx,
          };
          latest.timeline.clips = latest.timeline.clips
            .filter((c) => c.clipId !== clipId)
            .map((c, i) => ({ ...c, order: i }));
          return latest;
        },
      }).then((res) => {
        if (!res.ok || get().graph.projectId !== graph.projectId) return;
        set({
          graph: res.graph,
          activeQuote: null,
          activeApproval: null,
          lastRemovedTimelineClip: removedSnapshot ?? get().lastRemovedTimelineClip,
        });
        if (removedSnapshot) {
          get().pushToast(
            "info",
            `已移出「${removedSnapshot.clip.label}」，可在时间线点击「撤销删除」或从上方重新加入。`,
          );
        }
      });
    },

    undoRemoveTimelineClip: () => {
      const { lastRemovedTimelineClip, graph, tenantId } = get();
      if (!lastRemovedTimelineClip || lastRemovedTimelineClip.projectId !== graph.projectId) {
        set({ lastRemovedTimelineClip: null });
        return;
      }
      const restore = lastRemovedTimelineClip;
      void commitProjectMutation({
        tenantId,
        projectId: graph.projectId,
        expectedRevision: graph.revision,
        commutable: true,
        revisionKind: "content",
        mutate: (latest) => {
          const insertAt = Math.max(0, Math.min(restore.index, latest.timeline.clips.length));
          const copy = structuredClone(restore.clip);
          const norm = normalizeClipTrimRange(copy.trimStartSec, copy.trimEndSec);
          copy.trimStartSec = norm.trimStartSec;
          copy.trimEndSec = norm.trimEndSec;
          latest.timeline.clips.splice(insertAt, 0, copy);
          latest.timeline.clips = latest.timeline.clips.map((c, i) => ({ ...c, order: i }));
          return latest;
        },
      }).then((res) => {
        if (!res.ok || get().graph.projectId !== graph.projectId) return;
        set({
          graph: res.graph,
          lastRemovedTimelineClip: null,
          activeQuote: null,
          activeApproval: null,
        });
        get().pushToast("success", `已恢复片段「${restore.clip.label}」。`);
      });
    },

    repairTimelineClips: async () => {
      const { graph, tenantId } = get();
      const res = await commitProjectMutation({
        tenantId,
        projectId: graph.projectId,
        expectedRevision: graph.revision,
        commutable: true,
        revisionKind: "content",
        mutate: (latest) => {
          latest.timeline.clips = repairInvalidTimelineClips(latest.timeline.clips);
          return latest;
        },
      });
      if (!res.ok || get().graph.projectId !== graph.projectId) return false;
      set({ graph: res.graph, activeQuote: null, activeApproval: null });
      get().pushToast("success", "已修正时间线异常裁点，现在可安全导出并交接工程包。");
      return true;
    },

    setAudioTrack: (track) => {
      const { graph, tenantId } = get();
      // Commutable across tabs: attaching audio on Tab 2 cleanly merges on top of Tab 1's clip edits!
      void commitProjectMutation({
        tenantId,
        projectId: graph.projectId,
        expectedRevision: graph.revision,
        commutable: true,
        revisionKind: "content",
        mutate: (latest) => {
          latest.timeline.audioTrack = track;
          return latest;
        },
      }).then((res) => {
        if (!res.ok || get().graph.projectId !== graph.projectId) return;
        set({ graph: res.graph, activeQuote: null, activeApproval: null });
      });
    },

    runAgentPrompt: (prompt, options) => {
      const text = prompt.trim();
      if (!text) return;
      const { graph, messages, customAgents, activeAgentId, tenantId } = get();
      const agent = resolveAgentById(customAgents, options?.agentId ?? activeAgentId);
      if (agent.id !== activeAgentId) {
        void saveActiveAgentId(tenantId, agent.id);
      }
      const now = Date.now();
      const userMsg: DirectorMessage = {
        id: `u_${now}`,
        role: "user",
        text,
        agentName: agent.name,
        at: now,
      };
      const suffix = now.toString(36).slice(-4);
      const simulateRepairCase = options?.simulateRepairCase;
      const customerBeta = isCustomerBetaMode();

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
      } else {
        initialPayload = buildAgentPlanPayload(graph, agent, text, now);
        replyText = customerBeta
          ? `「${agent.name}」已按 ${agent.defaults.ratio} · ${agent.defaults.seconds}s 规则起草分镜提案（仅修改结构不扣费）。点击下方「应用提案到画布」即可加入当前工程。`
          : `「${agent.name}」已生成扁平画布变更提案（默认 ${agent.defaults.ratio} · ${agent.defaults.seconds}s，仅修改结构不扣费；后续执行仍须服务端询价与审批）。`;
      }

      const checked = validatePlanWithSingleRepair(graph, initialPayload, repairFn, now);
      const finalPlan = (checked.repaired ? repairFn(checked.firstIssues ?? []) : initialPayload) as PlanCanvasPayload;

      const botMsg: DirectorMessage = {
        id: `a_${now + 1}`,
        role: "assistant",
        agentName: agent.name,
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
      set({
        activeAgentId: agent.id,
        messages: [...messages, userMsg, botMsg],
        ...(options?.navigateToChat
          ? { mobileTab: "agents", agentSubTab: "chat", rightTab: "director" }
          : {}),
      });
    },

    sendDirectorPrompt: (prompt, simulateRepairCase) => {
      get().runAgentPrompt(prompt, { simulateRepairCase });
    },

    applyProposal: (messageId) => {
      const { graph, messages, tenantId } = get();
      const targetMsg = messages.find((m) => m.id === messageId);
      if (!targetMsg?.proposal || targetMsg.proposal.applied) return;
      const plan = targetMsg.proposal.plan;
      let delta: ProposalUndoDelta | null = null;

      // Codex P0 #4 + Second-Batch: STRICT baseRevision check inside transactional lock,
      // storing a semantic inverse delta (NEVER clobbers subsequent manual edits on undo!).
      void commitProjectMutation({
        tenantId,
        projectId: graph.projectId,
        expectedRevision: graph.revision,
        commutable: false,
        revisionKind: "content",
        mutate: (latest, txNow) => {
          const res = validateAndApplyPlanOps(latest, plan, txNow);
          if (!res.ok || !res.nextGraph) {
            return { reject: res.issues?.[0]?.reason ?? "提案基线版本已过期，请基于最新画布重新生成提案。" };
          }
          delta = computeProposalUndoDelta(latest, res.nextGraph);
          return res.nextGraph;
        },
      }).then((res) => {
        if (get().graph.projectId !== graph.projectId) return;
        if (!res.ok) {
          if (res.latestGraph) set({ graph: res.latestGraph });
          get().pushToast("error", res.reason);
          return;
        }
        set({
          graph: res.graph,
          lastAppliedUndoDelta: delta,
          messages: get().messages.map((m) =>
            m.id === messageId && m.proposal
              ? { ...m, proposal: { ...m.proposal, applied: true } }
              : m,
          ),
        });
        get().pushToast("success", "已应用导演画布提案（撤销时保留后续手工修改，未触发扣费）。");
      });
    },

    undoLastProposal: () => {
      const { lastAppliedUndoDelta, graph, tenantId } = get();
      if (!lastAppliedUndoDelta || lastAppliedUndoDelta.projectId !== graph.projectId) {
        set({ lastAppliedUndoDelta: null });
        return;
      }
      const deltaToReverse = lastAppliedUndoDelta;
      void commitProjectMutation({
        tenantId,
        projectId: graph.projectId,
        expectedRevision: graph.revision,
        commutable: true,
        revisionKind: "content",
        mutate: (latest, now) => applySemanticUndoDelta(latest, deltaToReverse, now),
      }).then((res) => {
        if (!res.ok || get().graph.projectId !== graph.projectId) return;
        set({
          graph: res.graph,
          lastAppliedUndoDelta: null,
          activeQuote: null,
          activeApproval: null,
        });
        get().pushToast(
          "info",
          `已语义撤销上次画布提案（版本递增至 r${res.graph.contentRevision}，保留所有后续手工修改）。`,
        );
      });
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

      const qRes = await studioGateway.createQuote({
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
        // 0. Codex P0-2: Re-check IndexedDB pending & post-quote runs RIGHT BEFORE submit!
        //    Blocks pre-opened overlapping quotes on Tab B after Tab A has already submitted!
        const freshProjectRuns = (await studioDb.runs.where("projectId").equals(capturedProjectId).toArray()).filter(
          (r) => r.tenantId === capturedTenantId,
        );
        const blockedOverlap: Array<{ nodeId: string; nodeTitle: string; status: string }> = [];
        let supersededMessage: string | null = null;

        for (const item of activeQuote.items) {
          const pendingConflict = freshProjectRuns.find(
            (r) =>
              r.nodeId === item.nodeId &&
              r.intentId !== activeExecutionIntentId &&
              (r.status === "unknown" || r.status === "submitting" || r.status === "running"),
          );
          if (pendingConflict) {
            blockedOverlap.push({
              nodeId: item.nodeId,
              nodeTitle: item.nodeTitle,
              status: pendingConflict.status,
            });
            continue;
          }
          const newerCompleted = freshProjectRuns.find(
            (r) =>
              r.nodeId === item.nodeId &&
              r.intentId !== activeExecutionIntentId &&
              r.op === item.op &&
              r.createdAt >= activeQuote.createdAt &&
              r.status === "succeeded",
          );
          if (newerCompleted) {
            supersededMessage = `该报价生成后，镜头「${item.nodeTitle}」已在另一标签页执行完成；旧报价已自动失效，如需重做请重新询价确认。`;
          }
        }

        if (blockedOverlap.length > 0 || supersededMessage) {
          set({
            activeQuote: null,
            activeExecutionIntentId: null,
            activeEnhanceSpecs: null,
            pendingQuoteGuard: blockedOverlap.length > 0 ? { blockedNodes: blockedOverlap } : null,
            activeQuoteError:
              supersededMessage ??
              `另一标签页已对 ${blockedOverlap.length} 个重叠镜头发起提交，此旧报价已自动失效，请先核对原单状态。`,
          });
          await get().refreshGatewayAndRuns();
          return;
        }

        // Bind exact ledger affinity BEFORE submit (Codex P0-1)
        const currentLedger = getActiveLedgerInfo();
        if (currentLedger.mode === "bff-unreachable" || !currentLedger.ledgerInstanceId) {
          set({
            activeQuoteError: "原 SQLite 账本当前不可达，已阻止提交；请先重连账本后再操作。",
          });
          return;
        }

        // 1. Codex First-Batch C: Deterministic runId keyed by (tenant, project, executionIntentId, nodeId)
        const pendingRows: StoredRunRow[] = [];
        for (const item of activeQuote.items) {
          const deterministicRunId = `run_${capturedTenantId}_${capturedProjectId}_${activeExecutionIntentId}_${item.nodeId}`;
          const existing = await studioDb.runs.get(deterministicRunId);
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
            ledgerEnv: currentLedger.env,
            ledgerInstanceId: currentLedger.ledgerInstanceId,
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
        notifyStudioTabs(); // Immediately alert sibling tabs of in-flight overlap!

        // 2. Single transactional Approve + Submit routed to local SQLite BFF (or isolated local-demo)!
        const res = await studioGateway.approveAndSubmitBatch({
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
          // Codex P0-1: ANY uncertain receipt (simulated drop OR real HTTP disconnect / truncated JSON / 5xx)
          // MUST close the approval modal and persist `unknown` bound to the original ledger!
          if (res.uncertainReceipt) {
            const unknownRows: StoredRunRow[] = pendingRows.map((r) => ({
              ...r,
              approvalId: res.approval?.approvalId,
              status: "unknown",
              progress: 25,
              error: res.error.message,
              updatedAt: Date.now(),
            }));
            await studioDb.runs.bulkPut(unknownRows);
            notifyStudioTabs();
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
              "提交响应未完整到达：已锁定原幂等键与原账本，请点顶部「待核对」找回原单，严禁换键重发。",
            );
            return;
          }

          // Authoritative pre-batch refusal BEFORE reservation (overlap / superseded / BFF unreachable on /api/approvals)
          if (
            res.error.code === "OVERLAPPING_INFLIGHT_JOB" ||
            res.error.code === "QUOTE_SUPERSEDED_BY_NEWER_EXECUTION" ||
            getActiveLedgerInfo().mode === "bff-unreachable"
          ) {
            for (const r of pendingRows) {
              if (r.status === "submitting") await studioDb.runs.delete(r.runId);
            }
            await get().refreshGatewayAndRuns();
            set({
              activeQuote: null,
              activeExecutionIntentId: null,
              activeEnhanceSpecs: null,
              activeQuoteError: res.error.message,
            });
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

        // 3. Persist accepted batchId, jobIds, upstreamIds & mergeJobId immediately
        const batch = res.batch;
        const existingProjectRuns = await studioDb.runs
          .where("projectId")
          .equals(capturedProjectId)
          .toArray();
        const acceptedRows: StoredRunRow[] = [];

        for (const row of pendingRows) {
          const matched = batch.jobs.find((j) => j.nodeId === row.nodeId);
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
              mergeJobId: matched?.mergeJobId ?? canonicalPrior.mergeJobId,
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
            mergeJobId: matched?.mergeJobId,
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
        notifyStudioTabs();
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
          const mergeJob = batch.jobs.find((j) => j.mergeJobId);
          get().pushToast(
            "info",
            mergeJob
              ? `合片任务 ${mergeJob.mergeJobId} 已受理并持久化，正在生成离线样片预览…`
              : `批次 ${batch.batchId} 已受理并预占配额，正在执行 ${batch.jobs.length} 项任务…`,
          );
          scheduleBatchPoll(capturedTenantId, capturedProjectId, batch.batchId);
        }
      } catch (e) {
        // Final safety net: unexpected client exception AFTER pendingRows were written -> NEVER leave stuck in submitting!
        const errMsg = e instanceof Error ? e.message : "提交过程中发生异常，状态待核对";
        const persisted = (await studioDb.runs.where("idempotencyKey").equals(idempotencyKey).toArray()).filter(
          (r) => r.tenantId === capturedTenantId && r.status === "submitting",
        );
        if (persisted.length > 0) {
          await studioDb.runs.bulkPut(
            persisted.map((r) => ({
              ...r,
              status: "unknown",
              progress: 25,
              error: `提交异常中断（${errMsg}）：已保留原幂等键进入待核对，严禁换键重发。`,
              updatedAt: Date.now(),
            })),
          );
          set({
            openModal: null,
            activeQuote: null,
            activeEnhanceSpecs: null,
            activeApproval: null,
            activeExecutionIntentId: null,
          });
          await get().refreshGatewayAndRuns();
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
        // Codex P0-1: Pass bound ledger identity strictly; NEVER allow a different ledger to claim "未受理"!
        const resolved = await studioGateway.resolveByIdempotency({
          tenantId,
          op: "batch",
          idempotencyKey: first.idempotencyKey,
          expectedLedgerEnv: first.ledgerEnv,
          expectedLedgerInstanceId: first.ledgerInstanceId,
        });

        if (!resolved.ok) {
          queryFailedCount += 1;
          await studioDb.runs.bulkPut(
            groupRows.map((r) => ({
              ...r,
              status: "unknown",
              error: resolved.error,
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
              error: `经原账本（${first.ledgerInstanceId}）权威核对，该幂等键确未被受理、未发生预占。`,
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
                mergeJobId: job?.mergeJobId,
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
        get().pushToast("warning", `原账本暂不可达或实例不匹配：已保留 ${queryFailedCount} 笔待核对，切勿换键重发。`);
      } else if (recoveredCompleted > 0) {
        get().pushToast(
          "success",
          `核对完成：已找回 ${recoveredCompleted} 笔已受理批次并同步节点输出，零重复扣费。`,
        );
      } else if (recoveredRunning > 0) {
        get().pushToast("info", `核对确认 ${recoveredRunning} 笔原批次仍在处理中，已自动接续轮询。`);
      } else if (confirmedNotAccepted > 0 && includeUnknown) {
        get().pushToast("info", `经原账本核对有 ${confirmedNotAccepted} 笔确未受理（未扣费）。`);
      }
    },

    testCrossTenantMergeGuard: async () => {
      const { tenantId } = get();
      const check = await studioGateway.verifyArtifactAccess(tenantId, ["art_orig_foreign_tenant_demo"]);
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

        // Codex Second-Batch: Atomically persist immutable content-addressed blobs + new project in ONE Dexie transaction!
        const boundGraph = await importProjectAndAssetsAtomically({
          tenantId,
          graph: res.data.graph,
          restoredAssets: res.data.restoredAssets,
        });
        const allRows = await studioDb.projects.where("tenantId").equals(tenantId).reverse().sortBy("updatedAt");
        const resolvedAssetUrls = await resolveGraphAssetUrls(tenantId, boundGraph);

        set({
          graph: boundGraph,
          resolvedAssetUrls,
          projects: mapProjectSummaries(allRows),
          selectedNodeId: boundGraph.nodes[0]?.id ?? null,
          lastAppliedUndoDelta: null,
          lastRemovedTimelineClip: null,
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
        projects: mapProjectSummaries(allRows),
        selectedNodeId: res.data.graph.nodes[0]?.id ?? null,
        lastAppliedUndoDelta: null,
        lastRemovedTimelineClip: null,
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
