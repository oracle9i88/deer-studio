import Dexie, { type Table } from "dexie";
import type {
  CanvasGraph,
  ChaosMode,
  MediaArtifactMeta,
  NodeRun,
  SerializedGatewaySnapshot,
} from "@deer-studio/core";

export interface StoredProjectRow {
  projectId: string;
  tenantId: string;
  title: string;
  graph: CanvasGraph;
  updatedAt: number;
}

export interface StoredRunRow extends NodeRun {
  projectId: string;
  /** Base node inputDigest (matches computeNodeInputDigest even for standalone enhance runs). */
  baseInputDigest?: string;
  /** Preserved original artifactId when op === "enhance". */
  sourceArtifactId?: string;
  /** Traceable merge_jobs ID when op === "merge" or master+enhance. */
  mergeJobId?: string;
  /** Codex P0-1: Authoritative ledger environment & persistent instance ID that owns this order. */
  ledgerEnv?: "sqlite-bff" | "local-demo";
  ledgerInstanceId?: string;
}

export interface StoredArtifactRow {
  artifactId: string;
  tenantId: string;
  meta: MediaArtifactMeta;
  blob?: Blob;
  updatedAt: number;
}

export interface StoredGatewayStateRow {
  id: "singleton";
  snapshot: SerializedGatewaySnapshot;
  /** Simulated server-side async completion schedule, surviving page reloads & tab switches. */
  pendingJobsSchedule: Array<{
    batchId: string;
    chaosMode: ChaosMode;
    completeAt: number;
  }>;
  updatedAt: number;
}

export interface StoredExecutionIntentRow {
  /** Deterministic key: `${tenantId}::${projectId}::${scopeHash}` */
  intentKey: string;
  executionIntentId: string;
  tenantId: string;
  projectId: string;
  createdAt: number;
}

export interface StoredMetaRow {
  key: string;
  value: unknown;
  updatedAt: number;
}

class DeerStudioDB extends Dexie {
  projects!: Table<StoredProjectRow, string>;
  runs!: Table<StoredRunRow, string>;
  artifacts!: Table<StoredArtifactRow, string>;
  gatewayState!: Table<StoredGatewayStateRow, string>;
  executionIntents!: Table<StoredExecutionIntentRow, string>;
  meta!: Table<StoredMetaRow, string>;

  constructor() {
    super("deer_studio_local_v2");
    this.version(1).stores({
      projects: "projectId, tenantId, updatedAt",
      runs: "runId, tenantId, projectId, nodeId, idempotencyKey, status, updatedAt",
      artifacts: "artifactId, tenantId, updatedAt",
      gatewayState: "id",
      executionIntents: "intentKey, tenantId, projectId, createdAt",
    });
    this.version(2).stores({
      projects: "projectId, tenantId, updatedAt",
      runs: "runId, tenantId, projectId, nodeId, idempotencyKey, status, updatedAt",
      artifacts: "artifactId, tenantId, updatedAt",
      gatewayState: "id",
      executionIntents: "intentKey, tenantId, projectId, createdAt",
      meta: "key, updatedAt",
    });
  }
}

export const studioDb = new DeerStudioDB();

export async function probeBrowserStorage(): Promise<{
  usageMiB: number;
  quotaMiB: number;
  persisted: boolean;
}> {
  try {
    const est = await navigator.storage?.estimate?.();
    const persisted = (await navigator.storage?.persisted?.()) ?? false;
    return {
      usageMiB: Math.round(((est?.usage ?? 0) / (1024 * 1024)) * 10) / 10,
      quotaMiB: Math.round(((est?.quota ?? 0) / (1024 * 1024)) * 10) / 10,
      persisted,
    };
  } catch {
    return { usageMiB: 0, quotaMiB: 0, persisted: false };
  }
}
