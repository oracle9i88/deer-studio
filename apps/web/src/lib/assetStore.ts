import {
  sha256Hex,
  type CanvasGraph,
  type ExportedAssetEntry,
  type MediaArtifactMeta,
} from "@deer-studio/core";
import { studioDb } from "./db";

export const ASSET_URI_PREFIX = "asset://";

const sessionObjectUrls = new Map<string, string>();

export function isAssetUri(url?: string): boolean {
  return Boolean(url && url.startsWith(ASSET_URI_PREFIX));
}

export function extractAssetId(url?: string): string | null {
  if (!url || !url.startsWith(ASSET_URI_PREFIX)) return null;
  return url.slice(ASSET_URI_PREFIX.length);
}

/** Revokes all managed ObjectURLs on tenant switch or logout (zero cross-tenant preview leaks!). */
export function revokeAllSessionAssetUrls(): void {
  for (const objUrl of sessionObjectUrls.values()) {
    try {
      URL.revokeObjectURL(objUrl);
    } catch {
      // ignore
    }
  }
  sessionObjectUrls.clear();
}

export async function resolveRenderableUrl(
  tenantId: string,
  uriOrUrl?: string,
): Promise<string | undefined> {
  if (!uriOrUrl) return undefined;
  const assetId = extractAssetId(uriOrUrl);
  if (!assetId) return uriOrUrl;

  const cacheKey = `${tenantId}::${assetId}`;
  const cached = sessionObjectUrls.get(cacheKey);
  if (cached) return cached;

  const row = await studioDb.artifacts.get(assetId);
  if (!row || row.tenantId !== tenantId || !row.blob) return undefined;
  const objUrl = URL.createObjectURL(row.blob);
  sessionObjectUrls.set(cacheKey, objUrl);
  return objUrl;
}

/**
 * Persists all restored ZIP assets into IndexedDB `studioDb.artifacts` atomically alongside
 * the imported graph, rewriting node preview URLs to `asset://<artifactId>` so offline
 * preview and subsequent offline re-export work 100% without touching `/samples/`.
 */
export async function persistImportedAssets(params: {
  tenantId: string;
  graph: CanvasGraph;
  restoredAssets: Array<{ entry: ExportedAssetEntry; bytes: Uint8Array }>;
}): Promise<CanvasGraph> {
  const now = Date.now();
  const nextGraph = structuredClone(params.graph);

  // Map old filenames/artifactIds -> stored artifactId so preview URLs bind directly to IndexedDB blobs
  const fileToAssetId = new Map<string, string>();
  const rowsToSave = [];

  for (const item of params.restoredAssets) {
    const fileName = item.entry.relPath.split("/").pop() ?? `${item.entry.artifactId}.bin`;
    const copy = new Uint8Array(item.bytes.byteLength);
    copy.set(item.bytes);
    const blob = new Blob([copy], { type: item.entry.mimeType });
    const baseArtifactId = item.entry.artifactId.replace(/^tenant_[a-z0-9]+_/, "");
    const scopedId = `${params.tenantId}_${baseArtifactId}`;
    const meta: MediaArtifactMeta = {
      artifactId: scopedId,
      ownerTenantId: params.tenantId,
      variant: item.entry.variant,
      mediaKind: item.entry.mediaKind,
      mimeType: item.entry.mimeType,
      fileName,
      bytes: item.bytes.byteLength,
      sha256: item.entry.sha256,
      pinned: true,
      createdAt: now,
    };
    rowsToSave.push({
      artifactId: scopedId,
      tenantId: params.tenantId,
      meta,
      blob,
      updatedAt: now,
    });
    fileToAssetId.set(item.entry.artifactId, scopedId);
    fileToAssetId.set(fileName, scopedId);
    // Match stem for bundled /samples/<stem>.jpg references
    const stem = fileName.replace(/\.[^.]+$/, "");
    fileToAssetId.set(stem, scopedId);
  }

  if (rowsToSave.length > 0) {
    await studioDb.artifacts.bulkPut(rowsToSave);
  }

  const remapUrl = (raw?: string): string | undefined => {
    if (!raw) return raw;
    if (isAssetUri(raw)) {
      const oldId = extractAssetId(raw)!;
      const mapped = fileToAssetId.get(oldId);
      return mapped ? `${ASSET_URI_PREFIX}${mapped}` : raw;
    }
    const base = raw.split("/").pop() ?? "";
    const stem = base.replace(/\.[^.]+$/, "");
    for (const [key, scopedId] of fileToAssetId.entries()) {
      if (key === base || key === stem || key.endsWith(`_${stem}`)) {
        return `${ASSET_URI_PREFIX}${scopedId}`;
      }
    }
    return raw;
  };

  for (const node of nextGraph.nodes) {
    if (node.previewUrl) node.previewUrl = remapUrl(node.previewUrl);
    if (node.enhancedPreviewUrl) node.enhancedPreviewUrl = remapUrl(node.enhancedPreviewUrl);
  }

  return nextGraph;
}

/**
 * Collects all referenced asset payloads strictly from local `studioDb.artifacts` first
 * (allowing 100% offline re-export with identical SHA-256 hashes!). Falls back to fetching
 * bundled `/samples/` ONLY when a sample URL hasn't been cached into IndexedDB yet.
 */
export async function collectProjectAssetPayloads(params: {
  tenantId: string;
  graph: CanvasGraph;
}): Promise<{
  payloads: Array<{ meta: MediaArtifactMeta; bytes: Uint8Array }>;
  missingRefs: string[];
}> {
  const uris = new Set<string>();
  for (const n of params.graph.nodes) {
    if (n.previewUrl) uris.add(n.previewUrl);
    if (n.enhancedPreviewUrl) uris.add(n.enhancedPreviewUrl);
  }

  const payloads: Array<{ meta: MediaArtifactMeta; bytes: Uint8Array }> = [];
  const missingRefs: string[] = [];
  const seenIds = new Set<string>();

  for (const uri of uris) {
    const assetId = extractAssetId(uri);
    if (assetId) {
      if (seenIds.has(assetId)) continue;
      seenIds.add(assetId);
      const row = await studioDb.artifacts.get(assetId);
      if (!row || row.tenantId !== params.tenantId || !row.blob) {
        missingRefs.push(assetId);
        continue;
      }
      const bytes = new Uint8Array(await row.blob.arrayBuffer());
      const digest = await sha256Hex(bytes);
      payloads.push({
        meta: { ...row.meta, bytes: bytes.byteLength, sha256: digest },
        bytes,
      });
      continue;
    }

    if (uri.startsWith("/samples/")) {
      const fileName = uri.split("/").pop() ?? "sample.jpg";
      const stem = fileName.replace(/\.[^.]+$/, "");
      const localKey = `${params.tenantId}_sample_${stem}`;
      if (seenIds.has(localKey)) continue;
      seenIds.add(localKey);

      // Try IndexedDB cache first so offline export works even if /samples/ is blocked!
      const cached = await studioDb.artifacts.get(localKey);
      if (cached && cached.tenantId === params.tenantId && cached.blob) {
        const bytes = new Uint8Array(await cached.blob.arrayBuffer());
        const digest = await sha256Hex(bytes);
        payloads.push({
          meta: { ...cached.meta, bytes: bytes.byteLength, sha256: digest },
          bytes,
        });
        continue;
      }

      try {
        const resp = await fetch(uri);
        if (!resp.ok) {
          missingRefs.push(uri);
          continue;
        }
        const bytes = new Uint8Array(await resp.arrayBuffer());
        const digest = await sha256Hex(bytes);
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        const meta: MediaArtifactMeta = {
          artifactId: `sample_${stem}`,
          ownerTenantId: params.tenantId,
          variant: uri.includes("enhanced") ? "enhanced" : "orig",
          mediaKind: "image",
          mimeType: "image/jpeg",
          fileName,
          bytes: bytes.byteLength,
          sha256: digest,
          pinned: true,
          createdAt: Date.now(),
        };
        // Cache locally in IndexedDB for future offline use
        await studioDb.artifacts.put({
          artifactId: localKey,
          tenantId: params.tenantId,
          meta,
          blob: new Blob([copy], { type: "image/jpeg" }),
          updatedAt: Date.now(),
        });
        payloads.push({ meta, bytes });
      } catch {
        missingRefs.push(uri);
      }
    }
  }

  return { payloads, missingRefs };
}
