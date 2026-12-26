import Dexie, { type Table } from "dexie";
import type { CanvasGraph, MediaArtifactMeta, NodeRun } from "@deer-studio/core";

export interface StoredProjectRow {
  projectId: string;
  tenantId: string;
  title: string;
  graph: CanvasGraph;
  updatedAt: number;
}

export interface StoredRunRow extends NodeRun {
  projectId: string;
}

export interface StoredArtifactRow {
  artifactId: string;
  tenantId: string;
  meta: MediaArtifactMeta;
  blob?: Blob;
  updatedAt: number;
}

class DeerStudioDB extends Dexie {
  projects!: Table<StoredProjectRow, string>;
  runs!: Table<StoredRunRow, string>;
  artifacts!: Table<StoredArtifactRow, string>;

  constructor() {
    super("deer_studio_local_v1");
    this.version(1).stores({
      projects: "projectId, tenantId, updatedAt",
      runs: "runId, tenantId, projectId, nodeId, idempotencyKey, status, updatedAt",
      artifacts: "artifactId, tenantId, updatedAt",
    });
  }
}

export const studioDb = new DeerStudioDB();

/**
 * Storage estimation helper (Codex audit: probe quota and never silently ignore storage pressure).
 */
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
