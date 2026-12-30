import Dexie, { type Table, type Transaction } from "dexie";
import type {
  CanvasGraph,
  ChaosMode,
  MediaArtifactMeta,
  NodeRun,
  SerializedGatewaySnapshot,
} from "@deer-studio/core";
import { planMetaUpgradeToV3, upgradeArtifactRowToV3, upgradeProjectRowToV3, upgradeRunRowToV3 } from "./dbUpgrade";

export interface StoredProjectRow {
  projectId: string;
  title: string;
  graph: CanvasGraph;
  updatedAt: number;
}

export type BackendEnv = "sqlite-bff" | "local-demo" | "live-h3";

export interface StoredRunRow extends NodeRun {
  projectId: string;
  /** Base node inputDigest (matches computeNodeInputDigest even for standalone enhance runs). */
  baseInputDigest?: string;
  /** Preserved original artifactId when op === "enhance". */
  sourceArtifactId?: string;
  /** Traceable merge_jobs ID when op === "merge" or master+enhance. */
  mergeJobId?: string;
  /** The backend (and its persistent instance ID) that accepted this job; only it may answer for it. */
  backendEnv?: BackendEnv;
  backendInstanceId?: string;
}

export interface StoredArtifactRow {
  artifactId: string;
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

export interface StoredMetaRow {
  key: string;
  value: unknown;
  updatedAt: number;
}

/**
 * v3 folds the old per-tenant workspaces ("内测客户 A/B") into the single local workspace:
 * every project, run, asset and imported agent is kept; tenant fields and the cached
 * balance rows are removed, and run rows get their backend binding renamed.
 */
async function upgradeToSingleWorkspace(tx: Transaction): Promise<void> {
  await tx.table("projects").toCollection().modify(upgradeProjectRowToV3);
  await tx.table("runs").toCollection().modify(upgradeRunRowToV3);
  await tx.table("artifacts").toCollection().modify(upgradeArtifactRowToV3);
  const meta = tx.table("meta");
  const plan = planMetaUpgradeToV3((await meta.toArray()) as StoredMetaRow[], Date.now());
  await meta.bulkDelete(plan.remove);
  if (plan.put.length > 0) await meta.bulkPut(plan.put);
}

class DeerStudioDB extends Dexie {
  projects!: Table<StoredProjectRow, string>;
  runs!: Table<StoredRunRow, string>;
  artifacts!: Table<StoredArtifactRow, string>;
  gatewayState!: Table<StoredGatewayStateRow, string>;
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
    this.version(3)
      .stores({
        projects: "projectId, updatedAt",
        runs: "runId, projectId, nodeId, idempotencyKey, status, createdAt, updatedAt",
        artifacts: "artifactId, updatedAt",
        gatewayState: "id",
        // Quote-bound execution intents are gone: every generate click now gets a fresh intent.
        executionIntents: null,
        meta: "key, updatedAt",
      })
      .upgrade(upgradeToSingleWorkspace);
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
