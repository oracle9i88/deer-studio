import {
  sha256Hex,
  type CanvasGraph,
  type ExportedAssetEntry,
  type MediaArtifactMeta,
} from "@deer-studio/core";
import { studioDb, type StoredArtifactRow } from "./db";

export const ASSET_URI_PREFIX = "asset://";

const sessionObjectUrls = new Map<string, string>();
const sessionMimeTypes = new Map<string, string>();

export function isAssetUri(url?: string): boolean {
  return Boolean(url && url.startsWith(ASSET_URI_PREFIX));
}

export function extractAssetId(url?: string): string | null {
  if (!url || !url.startsWith(ASSET_URI_PREFIX)) return null;
  return url.slice(ASSET_URI_PREFIX.length);
}

/**
 * Content-addressed immutable storage key from the SHA-256 content digest.
 * Two bundles reusing the same external artifactId with DIFFERENT image bytes
 * can NEVER overwrite each other in IndexedDB.
 */
export function makeContentAddressedAssetId(contentSha256: string): string {
  return `cas_${contentSha256}`;
}

/** Revokes all managed ObjectURLs (e.g. when the page unloads or the project is closed). */
export function revokeAllSessionAssetUrls(): void {
  for (const objUrl of sessionObjectUrls.values()) {
    try {
      URL.revokeObjectURL(objUrl);
    } catch {
      // ignore
    }
  }
  sessionObjectUrls.clear();
  sessionMimeTypes.clear();
}

export async function resolveRenderableUrl(uriOrUrl?: string): Promise<string | undefined> {
  if (!uriOrUrl) return undefined;
  const assetId = extractAssetId(uriOrUrl);
  if (!assetId) return uriOrUrl;

  const cacheKey = assetId;
  const cached = sessionObjectUrls.get(cacheKey);
  if (cached) return cached;

  const row = await studioDb.artifacts.get(assetId);
  if (!row || !row.blob) return undefined;
  const objUrl = URL.createObjectURL(row.blob);
  sessionObjectUrls.set(cacheKey, objUrl);
  sessionMimeTypes.set(cacheKey, row.meta.mimeType || row.blob.type || "");
  return objUrl;
}

export function getCachedRenderableMime(uriOrUrl?: string): string {
  if (!uriOrUrl) return "";
  const assetId = extractAssetId(uriOrUrl);
  if (assetId) return sessionMimeTypes.get(assetId) ?? "";
  if (/\.mp4($|\?)/i.test(uriOrUrl)) return "video/mp4";
  return "";
}

export function isVideoMediaUrl(uriOrUrl?: string): boolean {
  const mime = getCachedRenderableMime(uriOrUrl);
  if (mime.startsWith("video/")) return true;
  return Boolean(uriOrUrl && /\.mp4($|\?)/i.test(uriOrUrl));
}

/**
 * Atomically persists restored `.deer.zip` assets (under content-addressed immutable keys)
 * AND the new project graph inside ONE single Dexie `rw` transaction.
 * If ANY step fails mid-import, BOTH `artifacts` and `projects` roll back with zero impact
 * on previously existing projects!
 */
export async function importProjectAndAssetsAtomically(params: {
  graph: CanvasGraph;
  restoredAssets: Array<{ entry: ExportedAssetEntry; bytes: Uint8Array }>;
}): Promise<CanvasGraph> {
  const now = Date.now();
  const nextGraph = structuredClone(params.graph);

  // Pre-compute content hashes & immutable Blob rows BEFORE opening the IndexedDB transaction
  // (Dexie transactions auto-commit across non-IDB microtasks like crypto.subtle.digest!).
  const fileToCasId = new Map<string, string>();
  const rowsToSave: StoredArtifactRow[] = [];

  for (const item of params.restoredAssets) {
    const fileName = item.entry.relPath.split("/").pop() ?? `${item.entry.artifactId}.bin`;
    const copy = new Uint8Array(item.bytes.byteLength);
    copy.set(item.bytes);
    const actualSha = await sha256Hex(copy);
    const casId = makeContentAddressedAssetId(actualSha);
    const blob = new Blob([copy], { type: item.entry.mimeType });
    const meta: MediaArtifactMeta = {
      artifactId: casId,
      variant: item.entry.variant,
      mediaKind: item.entry.mediaKind,
      mimeType: item.entry.mimeType,
      fileName,
      bytes: copy.byteLength,
      sha256: actualSha,
      pinned: true,
      createdAt: now,
    };
    rowsToSave.push({
      artifactId: casId,
      meta,
      blob,
      updatedAt: now,
    });

    fileToCasId.set(item.entry.artifactId, casId);
    fileToCasId.set(fileName, casId);
    const stem = fileName.replace(/\.[^.]+$/, "");
    fileToCasId.set(stem, casId);
  }

  const remapUrl = (raw?: string): string | undefined => {
    if (!raw) return raw;
    if (isAssetUri(raw)) {
      const oldId = extractAssetId(raw)!;
      const mapped = fileToCasId.get(oldId);
      return mapped ? `${ASSET_URI_PREFIX}${mapped}` : raw;
    }
    const base = raw.split("/").pop() ?? "";
    const stem = base.replace(/\.[^.]+$/, "");
    for (const [key, casId] of fileToCasId.entries()) {
      if (key === base || key === stem || key.endsWith(`_${stem}`)) {
        return `${ASSET_URI_PREFIX}${casId}`;
      }
    }
    return raw;
  };

  for (const node of nextGraph.nodes) {
    if (node.previewUrl) node.previewUrl = remapUrl(node.previewUrl);
    if (node.enhancedPreviewUrl) node.enhancedPreviewUrl = remapUrl(node.enhancedPreviewUrl);
  }

  // Single atomic IndexedDB transaction for BOTH immutable blobs AND new project record!
  await studioDb.transaction("rw", studioDb.artifacts, studioDb.projects, async () => {
    for (const row of rowsToSave) {
      // Content-addressed immutability: only insert if absent; identical SHA-256 bytes never need overwrite!
      const existing = await studioDb.artifacts.get(row.artifactId);
      if (!existing) {
        await studioDb.artifacts.put(row);
      }
    }
    await studioDb.projects.put({
      projectId: nextGraph.projectId,
      title: nextGraph.title,
      graph: nextGraph,
      updatedAt: nextGraph.updatedAt,
    });
  });

  return nextGraph;
}

/**
 * Collects all referenced asset payloads strictly from local `studioDb.artifacts` first
 * (allowing 100% offline re-export with identical byte-for-byte SHA-256 hashes!).
 * Falls back to fetching bundled `/samples/` ONLY when a sample URL hasn't been cached yet.
 */
export async function collectProjectAssetPayloads(params: {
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
      if (!row || !row.blob) {
        missingRefs.push(assetId);
        continue;
      }
      const bytes = new Uint8Array(await row.blob.arrayBuffer());
      const digest = await sha256Hex(bytes);
      payloads.push({
        meta: { ...row.meta, artifactId: assetId, bytes: bytes.byteLength, sha256: digest },
        bytes,
      });
      continue;
    }

    if (uri.startsWith("/samples/")) {
      const fileName = uri.split("/").pop() ?? "sample.jpg";
      const stem = fileName.replace(/\.[^.]+$/, "");
      const sampleAlias = `sample_${stem}`;
      if (seenIds.has(sampleAlias)) continue;
      seenIds.add(sampleAlias);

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
        const casId = makeContentAddressedAssetId(digest);
        const meta: MediaArtifactMeta = {
          artifactId: sampleAlias,
          variant: uri.includes("enhanced") ? "enhanced" : "orig",
          mediaKind: "image",
          mimeType: "image/jpeg",
          fileName,
          bytes: copy.byteLength,
          sha256: digest,
          pinned: true,
          createdAt: Date.now(),
        };
        const existing = await studioDb.artifacts.get(casId);
        if (!existing) {
          await studioDb.artifacts.put({
            artifactId: casId,
            meta: { ...meta, artifactId: casId },
            blob: new Blob([copy], { type: "image/jpeg" }),
            updatedAt: Date.now(),
          });
        }
        payloads.push({ meta, bytes: copy });
      } catch {
        missingRefs.push(uri);
      }
    }
  }

  return { payloads, missingRefs };
}
