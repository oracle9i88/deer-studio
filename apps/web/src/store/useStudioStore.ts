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
  validateAndApplyPlanOps,
  validatePlanWithSingleRepair,
  type AcceptedBatch,
  type AgentPack,
  type CanvasGraph,
  type CanvasNode,
  type ChaosMode,
  type EnhanceMode,
  type PlanCanvasPayload,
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
  activateLiveH3Backend,
  deactivateLiveH3Backend,
  detectGatewayTransport,
  getActiveBackendInfo,
  notifyStudioTabs,
  setBffAccessToken,
  studioGateway,
  subscribeStudioGatewaySync,
  type ActiveBackendInfo,
  type GatewayTransportMode,
} from "@/lib/gatewayClient";
import { connectLiveH3 } from "@/lib/liveH3Direct";
import { DEFAULT_LLM_CONFIG, type LlmConfig } from "@/lib/llmProviders";
import { newExecutionIntentId } from "@/lib/persistentGateway";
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

export interface StudioState {
  // Memory-only credentials & session epoch (NEVER written to localStorage or IndexedDB!)
  backendMode: GatewayTransportMode;
  backendInfo: ActiveBackendInfo;
  sessionEpoch: number;
  /** Access token of the user's own BFF (only needed when it runs against a real gateway). */
  bffTokenMemory: string;
  /** The user's own model provider: any OpenAI-compatible base URL, model and key. */
  llmConfig: LlmConfig;
  llmVerified: boolean;

  // Navigation & UI state
  viewMode: ViewMode;
  mobileTab: MobileTab;
  agentSubTab: "hub" | "chat";
  selectedNodeId: string | null;
  rightTab: "director" | "inspector" | "runs";
  openModal:
    | null
    | "engine"
    | "ab"
    | "export"
    | "feedback"
    | "about-beta"
    | "player"
    | "agent-import";
  mobileInspectorOpen: boolean;
  abTargetNodeId: string | null;
  abIsDemoFallback: boolean;

  // Super Agent Packs (built-in + externally imported declarative agents)
  customAgents: AgentPack[];
  activeAgentId: string;

  // Active workspace (partitioned by projectId)
  projects: ProjectSummaryItem[];
  graph: CanvasGraph;
  /** Resolved ObjectURLs for offline IndexedDB assets in the current graph. */
  resolvedAssetUrls: Record<string, string>;
  runs: StoredRunRow[];

  // Batch selection & submission state
  lastCreatedBatchNodeIds: string[];
  isSubmitting: boolean;
  chaosMode: ChaosMode;

  // Director Copilot (isolated per project; semantic inverse delta preserves subsequent manual edits!)
  messages: DirectorMessage[];
  lastAppliedUndoDelta: ProposalUndoDelta | null;
  lastRemovedTimelineClip: { projectId: string; clip: TimelineClip; index: number } | null;

  toast: ToastNotice | null;

  // Lifecycle
  hydrate: () => Promise<void>;
  refreshGatewayAndRuns: () => Promise<void>;
  reconnectBackend: () => Promise<void>;
  connectLiveH3Engine: (baseUrl: string, apiKey: string) => Promise<{ ok: boolean; message: string }>;
  disconnectLiveH3Engine: () => Promise<void>;
  logoutAndClearMemory: () => void;
  setMemoryCredentials: (patch: {
    bffToken?: string;
    llm?: Partial<LlmConfig>;
    llmVerified?: boolean;
    expectedEpoch?: number;
  }) => void;

  // Navigation
  setViewMode: (mode: ViewMode) => void;
  setMobileTab: (tab: MobileTab) => void;
  setAgentSubTab: (tab: "hub" | "chat") => void;
  selectNode: (nodeId: string | null) => void;
  setRightTab: (tab: "director" | "inspector" | "runs") => void;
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

  // One-click generation (single-flight lock, idempotent submit) & query-only reconciliation
  generateNodes: (nodeIds: string[], enhanceSpecs?: Record<string, StandaloneEnhanceSpec>) => Promise<void>;
  requestStandaloneEnhance: (nodeId: string, enhanceMode?: Exclude<EnhanceMode, "none">) => Promise<void>;
  reconcilePendingRuns: (includeUnknown?: boolean) => Promise<void>;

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
        ? `当前工程「${title}」。选择任意内置或外部导入的智能体，输入一句想法即可生成分镜结构提案；确认应用后可在分镜与画布中微调并连播预览。`
        : `当前工程「${title}」。您可以选择内置或外部导入的智能体发起结构提案；提案只改结构，确认后点「生成」才会提交到任务后端执行。`,
    },
  ];
}

/** Best guess at the job op before the backend answers; the accepted batch overwrites it. */
function provisionalOp(node: CanvasNode, enhanceSpec?: StandaloneEnhanceSpec): StoredRunRow["op"] | null {
  if (node.kind === "image") return "image";
  if (node.kind === "video") return enhanceSpec ? "enhance" : "video";
  if (node.kind === "master") {
    const mode = (node.config as { enhanceMode?: EnhanceMode }).enhanceMode;
    return mode && mode !== "none" ? "enhance" : "merge";
  }
  return null;
}

/** Refusals after which nothing was accepted and the same click can simply be retried. */
const RETRYABLE_REFUSALS = new Set(["OVERLAPPING_INFLIGHT_JOB", "BFF_UNREACHABLE", "UNAUTHORIZED", "GATEWAY_NOT_READY"]);

async function listAllProjectsNewestFirst(): Promise<StoredProjectRow[]> {
  return studioDb.projects.orderBy("updatedAt").reverse().toArray();
}

async function listAllRunsNewestFirst(): Promise<StoredRunRow[]> {
  return studioDb.runs.orderBy("createdAt").reverse().toArray();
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
        staleReason: "上游镜头或节点参数已变更，建议重新生成",
      };
    }
    return { ...run, staleReason: undefined };
  });
}

async function resolveGraphAssetUrls(graph: CanvasGraph): Promise<Record<string, string>> {
  const map: Record<string, string> = {};
  for (const n of graph.nodes) {
    if (n.previewUrl) {
      const r = await resolveRenderableUrl(n.previewUrl);
      if (r) map[n.previewUrl] = r;
    }
    if (n.enhancedPreviewUrl) {
      const r = await resolveRenderableUrl(n.enhancedPreviewUrl);
      if (r) map[n.enhancedPreviewUrl] = r;
    }
  }
  return map;
}

async function persistGraph(graph: CanvasGraph) {
  await studioDb.projects.put({
    projectId: graph.projectId,
    title: graph.title,
    graph,
    updatedAt: graph.updatedAt,
  });
}

/**
 * Shared result writer used identically by BOTH normal polling AND unknown-receipt reconciliation.
 * Strictly scoped to `projectId` in IndexedDB (NEVER writes to whichever project happens
 * to be open on screen).
 * Checks node existence, inputDigest match, and run freshness before updating active display outputs.
 */
async function applyBatchOutcomesToProject(params: {
  projectId: string;
  batch: AcceptedBatch;
  localRuns: StoredRunRow[];
}): Promise<{ updatedRuns: StoredRunRow[]; linkedNodeCount: number }> {
  const { projectId, batch, localRuns } = params;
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
      op: job.op,
      enhanceMode: job.enhanceMode,
      resolvedRoute: job.resolvedRoute,
      resolvedModel: job.resolvedModel,
      routeChangeReason: job.routeChangeReason,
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
  if (storedProj) {
    const allProjectRuns = await studioDb.runs
      .where("projectId")
      .equals(projectId)
      .toArray();
    const runById = new Map(allProjectRuns.map((r) => [r.runId, r]));

    await commitProjectMutation({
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
  // Listen for cross-tab gateway updates so Tab B reflects Tab A's batches immediately!
  subscribeStudioGatewaySync(() => {
    void get().refreshGatewayAndRuns();
  });
  // Listen for cross-tab project mutations so Tab B stays in sync with Tab A's edits (zero lost edits!)
  subscribeProjectSync((ev) => {
    const { graph } = get();
    if (ev.projectId === graph.projectId && ev.revision > graph.revision) {
      void get().refreshGatewayAndRuns();
    }
  });

  const scheduleBatchPoll = (projectId: string, batchId: string, retryCount = 0) => {
    if (pollTimers.has(batchId)) return;
    const delayMs = retryCount === 0 ? 950 : Math.min(4000, 1000 * Math.pow(1.5, retryCount));
    const t = setTimeout(async () => {
      pollTimers.delete(batchId);
      const pollRes = await studioGateway.getBatch(batchId);

      // Codex P0-1: Transient network/poll drop MUST retry read-only polling with backoff,
      // and if still unreachable transition to `unknown` (NEVER stall silently or mark failed!).
      if (!pollRes.ok) {
        if (pollRes.transient && retryCount < 5) {
          scheduleBatchPoll(projectId, batchId, retryCount + 1);
          return;
        }
        const stuckRows = (await studioDb.runs.where("projectId").equals(projectId).toArray()).filter(
          (r) => r.batchId === batchId && (r.status === "running" || r.status === "submitting"),
        );
        if (stuckRows.length > 0) {
          await studioDb.runs.bulkPut(
            stuckRows.map((r) => ({
              ...r,
              status: "unknown",
              error: `状态轮询中断（${pollRes.error}）：请点「待核对」向原任务后端只读查询恢复，切勿换键重发。`,
              updatedAt: Date.now(),
            })),
          );
          await get().refreshGatewayAndRuns();
        }
        return;
      }

      const batch = pollRes.batch;
      const localRuns = (await studioDb.runs.where("projectId").equals(projectId).toArray()).filter(
        (r) => r.batchId === batchId || r.idempotencyKey === batch.idempotencyKey,
      );
      if (localRuns.length === 0) return;

      const allTerminal = batch.jobs.every((j) => j.status === "succeeded" || j.status === "failed");
      if (!allTerminal) {
        scheduleBatchPoll(projectId, batchId, 0);
        return;
      }

      const { updatedRuns } = await applyBatchOutcomesToProject({
        projectId,
        batch,
        localRuns,
      });

      {
        await get().refreshGatewayAndRuns();
        const failedCnt = updatedRuns.filter((r) => r.status === "failed").length;
        const enhFailCnt = updatedRuns.filter(
          (r) => r.status === "succeeded" && r.error && r.error.includes("精修"),
        ).length;
        const mergeRun = updatedRuns.find((r) => r.status === "succeeded" && r.mergeJobId);
        if (failedCnt > 0) {
          get().pushToast(
            "warning",
            `批次完成：${updatedRuns.length - failedCnt} 项成功，${failedCnt} 项失败，可单独重新生成。`,
          );
        } else if (enhFailCnt > 0) {
          get().pushToast(
            "warning",
            "原片生成成功并已保留；精修阶段失败，A/B 对比图已清空，可单独重试精修。",
          );
        } else if (mergeRun) {
          get().pushToast(
            "success",
            `合片任务 ${mergeRun.mergeJobId} 已持久化完成（离线样片预览，时间线与裁点可按原键恢复）。`,
          );
        } else {
          get().pushToast("success", `批次 ${batch.batchId} 全部完成，产物已保存。`);
        }
      }
    }, delayMs);
    pollTimers.set(batchId, t);
  };

  return {
    backendMode: "local-demo",
    backendInfo: getActiveBackendInfo(),
    sessionEpoch: 1,
    bffTokenMemory: "",
    llmConfig: { ...DEFAULT_LLM_CONFIG },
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
    graph: createDemoClayStoryboard(Date.now(), "main"),
    resolvedAssetUrls: {},
    runs: [],

    lastCreatedBatchNodeIds: [],
    isSubmitting: false,
    chaosMode: "normal",

    messages: makeDefaultMessages("圣诞黏土微缩短片 · 四镜连续样片"),
    lastAppliedUndoDelta: null,
    lastRemovedTimelineClip: null,
    toast: null,

    refreshGatewayAndRuns: async () => {
      const { graph } = get();
      const [storedProj, allRuns] = await Promise.all([
        studioDb.projects.get(graph.projectId),
        listAllRunsNewestFirst(),
      ]);
      const info = getActiveBackendInfo();
      const nextGraph = storedProj ? storedProj.graph : graph;
      const resolvedAssetUrls = await resolveGraphAssetUrls(nextGraph);
      set({
        backendMode: info.mode,
        backendInfo: info,
        graph: nextGraph,
        resolvedAssetUrls,
        runs: refreshRunStaleness(nextGraph, allRuns),
      });
    },

    reconnectBackend: async () => {
      const info = await detectGatewayTransport();
      set({ backendMode: info.mode, backendInfo: info });
      if (info.mode === "sqlite-bff") {
        await get().refreshGatewayAndRuns();
        await get().reconcilePendingRuns(true);
        get().pushToast("success", `已重新连接原 BFF 任务后端（${info.instanceId}）。`);
      } else if (info.mode === "live-h3") {
        await get().refreshGatewayAndRuns();
        get().pushToast("success", `已连接 MiniMax-H3 v${info.liveCapabilities?.version ?? "1.7.0"} 实时算力。`);
      } else {
        await get().refreshGatewayAndRuns();
        get().pushToast("warning", `原任务后端仍不可达（${info.error ?? "请确认 BFF 已启动"}），离线编辑不受影响。`);
      }
    },

    connectLiveH3Engine: async (baseUrl, apiKey) => {
      const res = await connectLiveH3(baseUrl, apiKey);
      if (!res.ok) {
        return { ok: false, message: res.reason };
      }
      const info = activateLiveH3Backend(res, apiKey, true);
      set({ backendMode: info.mode, backendInfo: info });
      const msg = `已直连 MiniMax-H3 v${res.capabilities.version}（${res.tenantName}，原生 1080p${res.capabilities.dualTp4Pool ? " · 双并发" : ""}）。`;
      get().pushToast("success", msg);
      return { ok: true, message: msg };
    },

    disconnectLiveH3Engine: async () => {
      clearPollTimers();
      const info = await deactivateLiveH3Backend();
      set({ backendMode: info.mode, backendInfo: info });
      get().pushToast("info", "已断开 H3 算力直连并清除本机密钥，切回离线样片模式。");
    },

    hydrate: async () => {
      await detectGatewayTransport();
      const rows = await listAllProjectsNewestFirst();
      let activeGraph: CanvasGraph;
      if (rows.length === 0) {
        activeGraph = createDemoClayStoryboard(Date.now(), "main");
        await persistGraph(activeGraph);
      } else {
        activeGraph = rows[0]!.graph;
      }
      const allRows = await listAllProjectsNewestFirst();
      const [allRuns, resolvedAssetUrls, customAgents, savedAgentId] = await Promise.all([
        listAllRunsNewestFirst(),
        resolveGraphAssetUrls(activeGraph),
        loadCustomAgents(),
        loadActiveAgentId(),
      ]);
      const updatedInfo = getActiveBackendInfo();
      const resolvedActiveAgent = resolveAgentById(customAgents, savedAgentId);

      set({
        backendMode: updatedInfo.mode,
        backendInfo: updatedInfo,
        projects: mapProjectSummaries(allRows),
        graph: activeGraph,
        resolvedAssetUrls,
        customAgents,
        activeAgentId: resolvedActiveAgent.id,
        runs: refreshRunStaleness(activeGraph, allRuns),
        selectedNodeId: activeGraph.nodes.find((n) => n.kind === "video")?.id ?? activeGraph.nodes[0]?.id ?? null,
        messages: makeDefaultMessages(activeGraph.title),
      });

      // Boot recovery: reconcile `submitting` and `running` rows strictly against their bound backend!
      // If that backend is currently unreachable, keep/promote them to `unknown` (NEVER a false "未受理").
      const hasInflight = allRuns.some((r) => r.status === "submitting" || r.status === "running");
      if (hasInflight) {
        await get().reconcilePendingRuns(false);
      }
    },

    logoutAndClearMemory: () => {
      clearPollTimers();
      revokeAllSessionAssetUrls();
      syncSubmitLock = false;
      setBffAccessToken("");
      set((s) => ({
        sessionEpoch: s.sessionEpoch + 1,
        bffTokenMemory: "",
        llmConfig: { ...s.llmConfig, apiKey: "" },
        llmVerified: false,
        abTargetNodeId: null,
        isSubmitting: false,
        openModal: null,
      }));
      get().pushToast("info", "已清空当前会话内存中的密钥与访问令牌。");
    },

    setMemoryCredentials: (patch) =>
      set((s) => {
        if (patch.expectedEpoch !== undefined && patch.expectedEpoch !== s.sessionEpoch) {
          return s; // Discard a late connection test from a cleared session!
        }
        if (patch.bffToken !== undefined) setBffAccessToken(patch.bffToken);
        const llmChanged =
          patch.llm !== undefined &&
          (Object.keys(patch.llm) as Array<keyof LlmConfig>).some((k) => patch.llm![k] !== s.llmConfig[k]);
        return {
          bffTokenMemory: patch.bffToken ?? s.bffTokenMemory,
          llmConfig: patch.llm ? { ...s.llmConfig, ...patch.llm } : s.llmConfig,
          // Any edit to the provider settings invalidates an earlier successful test.
          llmVerified: patch.llmVerified ?? (llmChanged ? false : s.llmVerified),
        };
      }),

    setViewMode: (mode) => set({ viewMode: mode }),
    setMobileTab: (tab) => set({ mobileTab: tab }),
    setAgentSubTab: (tab) => set({ agentSubTab: tab }),
    setActiveAgent: (agentId) => {
      const { customAgents } = get();
      const resolved = resolveAgentById(customAgents, agentId);
      set({ activeAgentId: resolved.id });
      void saveActiveAgentId(resolved.id);
    },
    importCustomAgents: async (incoming) => {
      const { customAgents } = get();
      const filtered = incoming.filter((a) => !BUILTIN_AGENT_IDS.has(a.id));
      if (filtered.length === 0) return 0;
      const byId = new Map<string, AgentPack>();
      for (const a of filtered) byId.set(a.id, a);
      for (const a of customAgents) {
        if (!byId.has(a.id)) byId.set(a.id, a);
      }
      const nextList = [...byId.values()].slice(0, 50);
      await saveCustomAgents(nextList);
      const firstId = filtered[0]!.id;
      await saveActiveAgentId(firstId);
      set({ customAgents: nextList, activeAgentId: firstId });
      return filtered.length;
    },
    deleteCustomAgent: async (agentId) => {
      if (BUILTIN_AGENT_IDS.has(agentId)) return;
      const { customAgents, activeAgentId } = get();
      const target = customAgents.find((a) => a.id === agentId);
      const nextList = customAgents.filter((a) => a.id !== agentId);
      await saveCustomAgents(nextList);
      const nextActive =
        activeAgentId === agentId ? getAllAgents(nextList)[0]!.id : activeAgentId;
      await saveActiveAgentId(nextActive);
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
      const now = Date.now();
      const g = createBlankStoryboard(
        title?.trim() || `空白分镜 ${new Date(now).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}`,
        now,
      );
      await persistGraph(g);
      const allRows = await listAllProjectsNewestFirst();
      set({
        graph: g,
        resolvedAssetUrls: {},
        projects: mapProjectSummaries(allRows),
        selectedNodeId: g.nodes[0]?.id ?? null,
        lastCreatedBatchNodeIds: [],
        lastAppliedUndoDelta: null, // Strictly isolate undo across projects!
        lastRemovedTimelineClip: null,
        messages: makeDefaultMessages(g.title),
      });
      get().pushToast("success", `已新建空白工程「${g.title}」（节点 ID 与撤销栈已完全独立）。`);
    },

    cloneDemoProject: async () => {
      const now = Date.now();
      const suffix = `${now.toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
      const g = createDemoClayStoryboard(now, suffix);
      g.title = `圣诞样片副本 ${new Date(now).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}`;
      await persistGraph(g);
      const allRows = await listAllProjectsNewestFirst();
      const resolvedAssetUrls = await resolveGraphAssetUrls(g);
      set({
        graph: g,
        resolvedAssetUrls,
        projects: mapProjectSummaries(allRows),
        selectedNodeId: g.nodes.find((n) => n.kind === "video")?.id ?? g.nodes[0]?.id ?? null,
        lastCreatedBatchNodeIds: [],
        lastAppliedUndoDelta: null,
        lastRemovedTimelineClip: null,
        messages: makeDefaultMessages(g.title),
      });
      get().pushToast("success", `已复制独立圣诞示例工程「${g.title}」。`);
    },

    switchProject: async (projectId) => {
      const row = await studioDb.projects.get(projectId);
      if (!row) return;
      const [runs, resolvedAssetUrls] = await Promise.all([
        listAllRunsNewestFirst(),
        resolveGraphAssetUrls(row.graph),
      ]);
      set({
        graph: row.graph,
        resolvedAssetUrls,
        runs: refreshRunStaleness(row.graph, runs),
        selectedNodeId: row.graph.nodes[0]?.id ?? null,
        lastCreatedBatchNodeIds: [],
        lastAppliedUndoDelta: null, // Strictly isolate undo across projects!
        lastRemovedTimelineClip: null,
        messages: makeDefaultMessages(row.graph.title),
      });
    },

    moveNodePosition: (nodeId, position) => {
      const { graph } = get();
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
        if (res.ok && get().graph.projectId === res.graph.projectId) {
          set({ graph: res.graph });
        }
      });
    },

    updateNodeConfig: (nodeId, patch, title) => {
      const { graph, runs } = get();
      const target = graph.nodes.find((n) => n.id === nodeId);
      if (!target) return;
      const editKey = `${graph.projectId}:${nodeId}`;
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
      });

      void commitProjectMutation({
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
        if (get().graph.projectId !== graph.projectId) return;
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
      const { graph } = get();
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
            });
        if (created) get().pushToast("success", `已添加节点「${created.title}」。`);
      });
    },

    connectNodes: (sourceId, targetId, targetHandle) => {
      const { graph } = get();
      const src = graph.nodes.find((n) => n.id === sourceId);
      const dst = graph.nodes.find((n) => n.id === targetId);
      if (!src || !dst) return;
      void commitProjectMutation({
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
            });
      });
    },

    deleteNode: (nodeId) => {
      const { graph } = get();
      const target = graph.nodes.find((n) => n.id === nodeId);
      if (!target) return;
      void commitProjectMutation({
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
            });
        get().pushToast("info", `已删除节点「${target.title}」。`);
      });
    },

    expandGridNode: (gridNodeId) => {
      const { graph } = get();
      let delta: ProposalUndoDelta | null = null;
      let touchedCount = 0;

      void commitProjectMutation({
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
        get().pushToast("success", `已按所选宫格创建 ${touchedCount} 个独立高清重绘节点（尚未生成，确认后点「生成」）。`);
      });
    },

    createVideoSeriesFromKeyframes: (mode) => {
      const { graph } = get();
      let delta: ProposalUndoDelta | null = null;
      let newlyCreatedIds: string[] = [];

      void commitProjectMutation({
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
            ? `已新增 ${newlyCreatedIds.length} 段连续首尾帧视频，可直接「生成本批新建」或同步到时间线。`
            : `已新增 ${newlyCreatedIds.length} 段独立分镜视频（未压缩镜数），可直接「生成本批新建」或同步到时间线。`,
        );
      });
    },

    syncVideoNodesToTimeline: (nodeIds, strategy) => {
      const { graph, runs } = get();
      void commitProjectMutation({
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
        set({ graph: res.graph });
        get().pushToast(
          "success",
          strategy === "replace"
            ? `已用所选 ${nodeIds.length} 段替换时间线。`
            : `已将所选 ${nodeIds.length} 段追加到时间线末尾。`,
        );
      });
    },

    duplicateTimelineClip: (clipId) => {
      const { graph } = get();
      void commitProjectMutation({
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
        set({ graph: res.graph });
        get().pushToast("success", "已复用同一素材片段，可独立调整起止裁点。");
      });
    },

    updateTimelineClip: (clipId, patch) => {
      const { graph } = get();
      void commitProjectMutation({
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
        set({ graph: res.graph });
      });
    },

    removeTimelineClip: (clipId) => {
      const { graph } = get();
      let removedSnapshot: { projectId: string; clip: TimelineClip; index: number } | null = null;
      void commitProjectMutation({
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
      const { lastRemovedTimelineClip, graph } = get();
      if (!lastRemovedTimelineClip || lastRemovedTimelineClip.projectId !== graph.projectId) {
        set({ lastRemovedTimelineClip: null });
        return;
      }
      const restore = lastRemovedTimelineClip;
      void commitProjectMutation({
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
            });
        get().pushToast("success", `已恢复片段「${restore.clip.label}」。`);
      });
    },

    repairTimelineClips: async () => {
      const { graph } = get();
      const res = await commitProjectMutation({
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
      set({ graph: res.graph });
      get().pushToast("success", "已修正时间线异常裁点，现在可安全导出并交接工程包。");
      return true;
    },

    setAudioTrack: (track) => {
      const { graph } = get();
      // Commutable across tabs: attaching audio on Tab 2 cleanly merges on top of Tab 1's clip edits!
      void commitProjectMutation({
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
        set({ graph: res.graph });
      });
    },

    runAgentPrompt: (prompt, options) => {
      const text = prompt.trim();
      if (!text) return;
      const { graph, messages, customAgents, activeAgentId } = get();
      const agent = resolveAgentById(customAgents, options?.agentId ?? activeAgentId);
      if (agent.id !== activeAgentId) {
        void saveActiveAgentId(agent.id);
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
            ? "首次提案存在端口错配，已触发单次自动修复并通过 Zod 校验（仅修改结构，不会自动生成）。"
            : "";
      } else {
        initialPayload = buildAgentPlanPayload(graph, agent, text, now);
        replyText = customerBeta
          ? `「${agent.name}」已按 ${agent.defaults.ratio} · ${agent.defaults.seconds}s 规则起草分镜提案（仅修改结构，不会自动生成）。点击下方「应用提案到画布」即可加入当前工程。`
          : `「${agent.name}」已生成扁平画布变更提案（默认 ${agent.defaults.ratio} · ${agent.defaults.seconds}s，仅修改结构；确认后点「生成」才会执行）。`;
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
      const { graph, messages } = get();
      const targetMsg = messages.find((m) => m.id === messageId);
      if (!targetMsg?.proposal || targetMsg.proposal.applied) return;
      const plan = targetMsg.proposal.plan;
      let delta: ProposalUndoDelta | null = null;

      // Codex P0 #4 + Second-Batch: STRICT baseRevision check inside transactional lock,
      // storing a semantic inverse delta (NEVER clobbers subsequent manual edits on undo!).
      void commitProjectMutation({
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
        get().pushToast("success", "已应用导演画布提案（撤销时保留后续手工修改，未自动生成）。");
      });
    },

    undoLastProposal: () => {
      const { lastAppliedUndoDelta, graph } = get();
      if (!lastAppliedUndoDelta || lastAppliedUndoDelta.projectId !== graph.projectId) {
        set({ lastAppliedUndoDelta: null });
        return;
      }
      const deltaToReverse = lastAppliedUndoDelta;
      void commitProjectMutation({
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
            });
        get().pushToast(
          "info",
          `已语义撤销上次画布提案（版本递增至 r${res.graph.contentRevision}，保留所有后续手工修改）。`,
        );
      });
    },

    generateNodes: async (nodeIds, enhanceSpecs) => {
      // Synchronous re-entrancy mutex BEFORE any await: a double click never submits twice.
      if (syncSubmitLock) return;
      syncSubmitLock = true;
      set({ isSubmitting: true });

      const { graph, chaosMode } = get();
      const capturedProjectId = graph.projectId;
      const now = Date.now();
      const executionIntentId = newExecutionIntentId();
      const idempotencyKey = `idem_${executionIntentId}`;

      try {
        const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
        // Unified pending/unknown guard across ALL entry points (storyboard, canvas, batch, redo),
        // re-read from IndexedDB so a submission from another tab is seen too.
        const inflightRuns = (await studioDb.runs.where("projectId").equals(capturedProjectId).toArray()).filter(
          (r) => r.status === "unknown" || r.status === "submitting" || r.status === "running",
        );
        const blockedTitles: string[] = [];
        const cleanNodes: CanvasNode[] = [];
        for (const nid of [...new Set(nodeIds)]) {
          const node = nodeMap.get(nid);
          if (!node) continue;
          if (inflightRuns.some((r) => r.nodeId === nid)) {
            blockedTitles.push(node.title);
          } else {
            cleanNodes.push(node);
          }
        }
        if (cleanNodes.length === 0) {
          get().pushToast(
            "warning",
            blockedTitles.length > 0
              ? `${blockedTitles.length} 个镜头仍在生成或待核对（${blockedTitles.slice(0, 3).join("、")}），请等待完成或先点「待核对」恢复。`
              : "没有可生成的节点。",
          );
          return;
        }

        // Bind the exact backend that will accept this job BEFORE submitting.
        const backend = getActiveBackendInfo();
        if (backend.mode === "bff-unreachable" || !backend.instanceId) {
          get().pushToast("error", "原 BFF 任务后端当前不可达，已阻止提交；请先重新连接后再生成。");
          return;
        }

        const cleanIds = new Set(cleanNodes.map((n) => n.id));
        const filteredSpecs = enhanceSpecs
          ? Object.fromEntries(Object.entries(enhanceSpecs).filter(([k]) => cleanIds.has(k)))
          : {};
        const specs = Object.keys(filteredSpecs).length > 0 ? filteredSpecs : undefined;

        // 1. Persist `submitting` rows first, so an interrupted receipt can always be recovered by key.
        const pendingRows: StoredRunRow[] = [];
        for (const node of cleanNodes) {
          const spec = specs?.[node.id];
          const op = provisionalOp(node, spec);
          if (!op) continue;
          const inputDigest = computeNodeInputDigest(graph, node);
          pendingRows.push({
            runId: `run_${capturedProjectId}_${executionIntentId}_${node.id}`,
            projectId: capturedProjectId,
            nodeId: node.id,
            nodeAlias: node.alias,
            op,
            intentId: executionIntentId,
            idempotencyKey,
            backendEnv: backend.env,
            backendInstanceId: backend.instanceId,
            inputDigest,
            baseInputDigest: inputDigest,
            sourceArtifactId: spec?.sourceArtifactId,
            inputRevision: graph.contentRevision,
            resolvedRoute: "pending",
            resolvedModel: "pending",
            status: "submitting",
            progress: 8,
            artifactIds: spec ? { orig: spec.sourceArtifactId } : {},
            createdAt: now,
            updatedAt: now,
          });
        }
        if (pendingRows.length === 0) {
          get().pushToast("warning", "所选节点不是可生成的图片、视频或合片节点。");
          return;
        }
        await studioDb.runs.bulkPut(pendingRows);
        notifyStudioTabs();
        await get().refreshGatewayAndRuns();

        // 2. Submit once, with the idempotency key that recovery will use.
        const res = await studioGateway.submitBatch({
          graph,
          executionIntentId,
          idempotencyKey,
          nodeIds: pendingRows.map((r) => r.nodeId),
          enhanceSpecs: specs,
          chaosMode,
        });

        if (!res.ok) {
          // ANY uncertain receipt (dropped connection, truncated JSON, 5xx) keeps the jobs as `unknown`.
          if (res.uncertainReceipt) {
            await studioDb.runs.bulkPut(
              pendingRows.map((r) => ({
                ...r,
                status: "unknown" as const,
                progress: 25,
                error: res.error.message,
                updatedAt: Date.now(),
              })),
            );
            notifyStudioTabs();
            await get().refreshGatewayAndRuns();
            get().pushToast(
              "warning",
              "提交响应未完整到达：已锁定原幂等键与原任务后端，请点「待核对」找回原单，切勿换键重发。",
            );
            return;
          }

          // Authoritative refusal: nothing was accepted.
          if (RETRYABLE_REFUSALS.has(res.error.code)) {
            await studioDb.runs.bulkDelete(pendingRows.map((r) => r.runId));
          } else {
            await studioDb.runs.bulkPut(
              pendingRows.map((r) => ({
                ...r,
                status: "failed" as const,
                progress: 0,
                error: res.error.message,
                updatedAt: Date.now(),
              })),
            );
          }
          notifyStudioTabs();
          await get().refreshGatewayAndRuns();
          get().pushToast("error", res.error.message);
          return;
        }

        // 3. Persist the accepted batch: job ids, routes and any route change the backend made.
        const batch = res.batch;
        const acceptedRows: StoredRunRow[] = pendingRows.map((row) => {
          const job = batch.jobs.find((j) => j.nodeId === row.nodeId);
          if (!job) {
            return {
              ...row,
              batchId: batch.batchId,
              status: "unknown" as const,
              error: "受理回执缺少该子任务记录，保持待核对状态。",
              updatedAt: Date.now(),
            };
          }
          return {
            ...row,
            batchId: batch.batchId,
            remoteJobId: job.jobId,
            upstreamId: job.upstreamId,
            mergeJobId: job.mergeJobId,
            op: job.op,
            enhanceMode: job.enhanceMode,
            inputDigest: job.inputDigest ?? row.inputDigest,
            resolvedRoute: job.resolvedRoute,
            resolvedModel: job.resolvedModel,
            routeChangeReason: job.routeChangeReason,
            status: job.status === "succeeded" || job.status === "failed" ? job.status : ("running" as const),
            progress: job.status === "succeeded" ? 100 : 45,
            artifactIds: job.artifactIds ?? row.artifactIds,
            previewUrls: job.previewUrls,
            error: job.error,
            updatedAt: Date.now(),
          };
        });
        await studioDb.runs.bulkPut(acceptedRows);
        notifyStudioTabs();
        await get().refreshGatewayAndRuns();

        const routeChanges = batch.jobs.filter((j) => j.routeChangeReason);
        const skippedText = blockedTitles.length > 0 ? `；已跳过 ${blockedTitles.length} 个仍在处理的镜头` : "";
        const allTerminal = batch.jobs.every((j) => j.status === "succeeded" || j.status === "failed");
        if (allTerminal) {
          await applyBatchOutcomesToProject({ projectId: capturedProjectId, batch, localRuns: acceptedRows });
          await get().refreshGatewayAndRuns();
        } else {
          const mergeJob = batch.jobs.find((j) => j.mergeJobId);
          get().pushToast(
            "info",
            mergeJob
              ? `合片任务 ${mergeJob.mergeJobId} 已受理，正在生成${skippedText}…`
              : routeChanges.length > 0
                ? `已提交 ${batch.jobs.length} 项任务；${routeChanges[0]!.nodeAlias}：${routeChanges[0]!.routeChangeReason}${skippedText}`
                : `已提交 ${batch.jobs.length} 项任务，正在生成${skippedText}…`,
          );
          scheduleBatchPoll(capturedProjectId, batch.batchId);
        }
      } catch (e) {
        // Safety net: an unexpected client exception AFTER rows were written never leaves them `submitting`.
        const errMsg = e instanceof Error ? e.message : "提交过程中发生异常，状态待核对";
        const persisted = (await studioDb.runs.where("idempotencyKey").equals(idempotencyKey).toArray()).filter(
          (r) => r.status === "submitting",
        );
        if (persisted.length > 0) {
          await studioDb.runs.bulkPut(
            persisted.map((r) => ({
              ...r,
              status: "unknown" as const,
              progress: 25,
              error: `提交异常中断（${errMsg}）：已保留原幂等键进入待核对，切勿换键重发。`,
              updatedAt: Date.now(),
            })),
          );
          await get().refreshGatewayAndRuns();
        }
        get().pushToast("warning", `提交异常中断（${errMsg}），请点「待核对」确认原单状态。`);
      } finally {
        syncSubmitLock = false;
        set({ isSubmitting: false });
      }
    },

    requestStandaloneEnhance: async (nodeId, enhanceMode = "4k") => {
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
      await get().generateNodes([nodeId], { [nodeId]: { sourceArtifactId: origId, enhanceMode } });
    },

    reconcilePendingRuns: async (includeUnknown = true) => {
      const allRuns = await studioDb.runs.toArray();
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
        // Pass the bound backend identity strictly; NEVER allow a different backend to claim "未受理"!
        const resolved = await studioGateway.resolveByIdempotency({
          op: "batch",
          idempotencyKey: first.idempotencyKey,
          expectedBackendEnv: first.backendEnv,
          expectedInstanceId: first.backendInstanceId,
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
              error: `经原任务后端（${first.backendInstanceId}）核对，该任务确未被受理，可重新生成。`,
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
                enhanceMode: job?.enhanceMode ?? r.enhanceMode,
                status: "running",
                progress: 55,
                error: undefined,
                updatedAt: Date.now(),
              };
            }),
          );
          scheduleBatchPoll(first.projectId, batch.batchId);
          continue;
        }

        recoveredCompleted += 1;
        await applyBatchOutcomesToProject({
          projectId: first.projectId,
          batch,
          localRuns: groupRows,
        });
      }

      await get().refreshGatewayAndRuns();

      if (queryFailedCount > 0) {
        get().pushToast("warning", `原任务后端暂不可达或实例不匹配：已保留 ${queryFailedCount} 笔待核对，切勿换键重发。`);
      } else if (recoveredCompleted > 0) {
        get().pushToast(
          "success",
          `核对完成：已找回 ${recoveredCompleted} 笔已受理批次并同步节点输出，未重复生成。`,
        );
      } else if (recoveredRunning > 0) {
        get().pushToast("info", `核对确认 ${recoveredRunning} 笔原批次仍在处理中，已自动接续轮询。`);
      } else if (confirmedNotAccepted > 0 && includeUnknown) {
        get().pushToast("info", `经原任务后端核对有 ${confirmedNotAccepted} 笔确未受理，可重新生成。`);
      }
    },

    exportManifest: () => exportManifestJson(get().graph, []),

    exportBundleZip: async () => {
      const { graph } = get();
      const { payloads, missingRefs } = await collectProjectAssetPayloads({ graph });
      const bytes = await exportFullProjectZip({ graph, assetPayloads: payloads });
      return { bytes, missingRefs };
    },

    importFromFile: async (file) => {
      const isZip = file.name.toLowerCase().endsWith(".zip");
      if (isZip) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const res = await importFullProjectZip(bytes);
        if (!res.ok) return { ok: false, message: res.error };

        // Codex Second-Batch: Atomically persist immutable content-addressed blobs + new project in ONE Dexie transaction!
        const boundGraph = await importProjectAndAssetsAtomically({
          graph: res.data.graph,
          restoredAssets: res.data.restoredAssets,
        });
        const allRows = await listAllProjectsNewestFirst();
        const resolvedAssetUrls = await resolveGraphAssetUrls(boundGraph);

        set({
          graph: boundGraph,
          resolvedAssetUrls,
          projects: mapProjectSummaries(allRows),
          selectedNodeId: boundGraph.nodes[0]?.id ?? null,
          lastAppliedUndoDelta: null,
          lastRemovedTimelineClip: null,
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
      await persistGraph(res.data.graph);
      const allRows = await listAllProjectsNewestFirst();
      set({
        graph: res.data.graph,
        resolvedAssetUrls: {},
        projects: mapProjectSummaries(allRows),
        selectedNodeId: res.data.graph.nodes[0]?.id ?? null,
        lastAppliedUndoDelta: null,
        lastRemovedTimelineClip: null,
        messages: makeDefaultMessages(res.data.graph.title),
      });
      const missTip = res.data.missingAssetIds.length
        ? `（纯清单导入，缺少 ${res.data.missingAssetIds.length} 份媒体文件：${res.data.missingAssetIds.slice(0, 3).join(", ")}）`
        : "";
      return { ok: true, message: `已作为新工程「${res.data.graph.title}」导入${missTip}。` };
    },
  };
});
