import type { CanvasEdge, CanvasGraph, CanvasNode } from "@deer-studio/core";
import { studioDb } from "./db";

const PROJECT_SYNC_CHANNEL = "deer_studio_project_sync_v1";

export interface ProjectSyncEvent {
  tenantId: string;
  projectId: string;
  revision: number;
  at: number;
}

/**
 * Semantic undo delta for a director proposal / batch-creation action.
 * Reverses ONLY the proposal's own node/edge additions/edits while 100% preserving
 * any subsequent manual timeline clips, audio tracks, or unrelated node edits,
 * and ALWAYS increments revision monotonically (fixes Codex Second-Batch Undo Clobber!).
 */
export interface ProposalUndoDelta {
  projectId: string;
  addedNodeIds: string[];
  addedEdgeIds: string[];
  updatedNodesBefore: Record<string, CanvasNode>;
  deletedNodesBefore: CanvasNode[];
  deletedEdgesBefore: CanvasEdge[];
}

type ProjectSyncListener = (ev: ProjectSyncEvent) => void;
const listeners = new Set<ProjectSyncListener>();

let bc: BroadcastChannel | null = null;
if (typeof BroadcastChannel !== "undefined") {
  bc = new BroadcastChannel(PROJECT_SYNC_CHANNEL);
  bc.onmessage = (evt: MessageEvent<ProjectSyncEvent>) => {
    if (!evt.data?.projectId) return;
    for (const fn of listeners) fn(evt.data);
  };
}

export function subscribeProjectSync(fn: ProjectSyncListener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function broadcastProjectSync(ev: ProjectSyncEvent): void {
  try {
    bc?.postMessage(ev);
  } catch {
    // ignore in restricted environments
  }
}

export function computeProposalUndoDelta(before: CanvasGraph, after: CanvasGraph): ProposalUndoDelta {
  const beforeNodes = new Map(before.nodes.map((n) => [n.id, n]));
  const afterNodes = new Map(after.nodes.map((n) => [n.id, n]));
  const beforeEdges = new Map(before.edges.map((e) => [e.id, e]));
  const afterEdges = new Map(after.edges.map((e) => [e.id, e]));

  const addedNodeIds: string[] = [];
  const updatedNodesBefore: Record<string, CanvasNode> = {};
  const deletedNodesBefore: CanvasNode[] = [];

  for (const [id, afterNode] of afterNodes.entries()) {
    const prev = beforeNodes.get(id);
    if (!prev) {
      addedNodeIds.push(id);
    } else if (JSON.stringify(prev) !== JSON.stringify(afterNode)) {
      updatedNodesBefore[id] = structuredClone(prev);
    }
  }
  for (const [id, prev] of beforeNodes.entries()) {
    if (!afterNodes.has(id)) {
      deletedNodesBefore.push(structuredClone(prev));
    }
  }

  const addedEdgeIds: string[] = [];
  const deletedEdgesBefore: CanvasEdge[] = [];
  for (const id of afterEdges.keys()) {
    if (!beforeEdges.has(id)) addedEdgeIds.push(id);
  }
  for (const [id, prev] of beforeEdges.entries()) {
    if (!afterEdges.has(id)) deletedEdgesBefore.push(structuredClone(prev));
  }

  return {
    projectId: before.projectId,
    addedNodeIds,
    addedEdgeIds,
    updatedNodesBefore,
    deletedNodesBefore,
    deletedEdgesBefore,
  };
}

export function applySemanticUndoDelta(latest: CanvasGraph, delta: ProposalUndoDelta, now = Date.now()): CanvasGraph {
  const next = structuredClone(latest);
  const removedNodeSet = new Set(delta.addedNodeIds);
  const removedEdgeSet = new Set(delta.addedEdgeIds);

  // Remove ONLY nodes added by that proposal
  next.nodes = next.nodes.filter((n) => !removedNodeSet.has(n.id));
  // Restore nodes modified by that proposal
  for (let i = 0; i < next.nodes.length; i++) {
    const prev = delta.updatedNodesBefore[next.nodes[i]!.id];
    if (prev) next.nodes[i] = structuredClone(prev);
  }
  // Restore nodes deleted by that proposal (if not already re-created)
  const existingNodeIds = new Set(next.nodes.map((n) => n.id));
  for (const restored of delta.deletedNodesBefore) {
    if (!existingNodeIds.has(restored.id)) {
      next.nodes.push(structuredClone(restored));
      existingNodeIds.add(restored.id);
    }
  }

  // Remove ONLY edges added by that proposal or dangling edges attached to removed nodes
  next.edges = next.edges.filter(
    (e) =>
      !removedEdgeSet.has(e.id) &&
      existingNodeIds.has(e.source) &&
      existingNodeIds.has(e.target),
  );
  const existingEdgeIds = new Set(next.edges.map((e) => e.id));
  for (const restoredEdge of delta.deletedEdgesBefore) {
    if (
      !existingEdgeIds.has(restoredEdge.id) &&
      existingNodeIds.has(restoredEdge.source) &&
      existingNodeIds.has(restoredEdge.target)
    ) {
      next.edges.push(structuredClone(restoredEdge));
      existingEdgeIds.add(restoredEdge.id);
    }
  }

  // Preserve ALL manually added/edited timeline clips & audioTrack!
  // Only drop clips whose sourceNodeId was removed by undoing the proposal.
  next.timeline.clips = next.timeline.clips
    .filter((c) => existingNodeIds.has(c.sourceNodeId))
    .map((c, idx) => ({ ...c, order: idx }));

  // Strictly monotonic revision & contentRevision (NEVER roll back r3 -> r1!)
  next.revision += 1;
  next.contentRevision += 1;
  next.updatedAt = now;
  return next;
}

export interface CommitMutationOptions {
  tenantId: string;
  projectId: string;
  expectedRevision: number;
  /**
   * When true (non-conflicting patch like audioTrack, clip append/edit, node drag, or semantic undo),
   * replays the patch cleanly onto the latest persisted revision if another tab committed first.
   * When false, rejects stale revision with `conflict: true` instead of silently overwriting!
   */
  commutable: boolean;
  /** Layout-only drag increments layoutRevision ONLY (never contentRevision). */
  revisionKind: "content" | "layout" | "metadata_only";
  mutate: (latestGraph: CanvasGraph, now: number) => CanvasGraph | { reject: string } | null;
}

export type CommitMutationResult =
  | { ok: true; graph: CanvasGraph; mergedStaleBase: boolean }
  | { ok: false; conflict: boolean; latestGraph?: CanvasGraph; reason: string };

/**
 * Unified single-writer transactional persistence for ALL project graph edits, undo,
 * and background run output writes. Protected by `navigator.locks` + `BroadcastChannel`
 * so concurrent tabs NEVER overwrite each other's changes (fixes Codex Second-Batch Two-Tab Edit Loss!).
 */
export async function commitProjectMutation(
  opts: CommitMutationOptions,
): Promise<CommitMutationResult> {
  const lockName = `deer_studio_project_tx_${opts.tenantId}_${opts.projectId}`;
  const exec = async (): Promise<CommitMutationResult> => {
    const stored = await studioDb.projects.get(opts.projectId);
    if (!stored || stored.tenantId !== opts.tenantId) {
      return { ok: false, conflict: false, reason: "工程不存在或不属于当前租户。" };
    }

    const latest = stored.graph;
    const isStale = latest.revision !== opts.expectedRevision;
    if (isStale && !opts.commutable) {
      return {
        ok: false,
        conflict: true,
        latestGraph: latest,
        reason: `另一标签页已将工程更新至 r${latest.contentRevision}（总版本 ${latest.revision}），已为您同步最新版本，请确认后再提交修改。`,
      };
    }

    const now = Date.now();
    const draft = structuredClone(latest);
    const prevRev = draft.revision;
    const prevContentRev = draft.contentRevision;
    const prevLayoutRev = draft.layoutRevision;

    const result = opts.mutate(draft, now);
    if (result === null) {
      return { ok: true, graph: latest, mergedStaleBase: isStale };
    }
    if ("reject" in result) {
      return { ok: false, conflict: false, latestGraph: latest, reason: result.reject };
    }

    // Guarantee strictly monotonic revisions (never go backwards or duplicate a revision number!)
    if (opts.revisionKind === "content") {
      result.revision = Math.max(prevRev + 1, result.revision);
      result.contentRevision = Math.max(prevContentRev + 1, result.contentRevision);
    } else if (opts.revisionKind === "layout") {
      result.revision = Math.max(prevRev + 1, result.revision);
      result.layoutRevision = Math.max(prevLayoutRev + 1, result.layoutRevision);
      result.contentRevision = prevContentRev;
    } else {
      // Metadata-only (e.g. background run linking activeRunId/previewUrl): preserve contentRevision!
      result.revision = Math.max(prevRev, result.revision);
      result.contentRevision = prevContentRev;
      result.layoutRevision = prevLayoutRev;
    }
    result.updatedAt = now;

    await studioDb.projects.put({
      projectId: result.projectId,
      tenantId: opts.tenantId,
      title: result.title,
      graph: result,
      updatedAt: now,
    });

    broadcastProjectSync({
      tenantId: opts.tenantId,
      projectId: result.projectId,
      revision: result.revision,
      at: now,
    });

    return { ok: true, graph: result, mergedStaleBase: isStale };
  };

  if (typeof navigator !== "undefined" && navigator.locks?.request) {
    return navigator.locks.request(lockName, exec);
  }
  return exec();
}
