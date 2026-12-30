import JSZip from "jszip";
import { z } from "zod";
import { GRAPH_SCHEMA_VERSION, type CanvasGraph, type MediaArtifactMeta } from "./schema";

export const MAX_IMPORT_BUNDLE_BYTES = 200 * 1024 * 1024; // 200 MiB safety cap
export const MAX_IMPORT_MANIFEST_BYTES = 8 * 1024 * 1024;

export interface ExportedAssetEntry {
  artifactId: string;
  relPath: string;
  mimeType: string;
  bytes: number;
  sha256: string;
  variant: "orig" | "enhanced";
  mediaKind: "image" | "video" | "audio";
}

export interface PortableProjectManifest {
  format: "deer-studio-project";
  schemaVersion: typeof GRAPH_SCHEMA_VERSION;
  exportedAt: number;
  exportKind: "manifest-only" | "full-bundle";
  graph: CanvasGraph;
  assets: ExportedAssetEntry[];
}

const FORBIDDEN_SECRET_KEY_RE =
  /(api.?key|secret|token|authorization|bearer|approvalId|quoteToken|pendingIntent|signedUrl|signature)/i;

/**
 * Recursively strips any credential-like fields, temporary signed URLs, approval tokens,
 * or executable pending intents before exporting a project.
 */
function scrubExportObject<T>(input: T): T {
  if (input === null || typeof input !== "object") return input;
  if (Array.isArray(input)) {
    return input.map((item) => scrubExportObject(item)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(input as Record<string, unknown>)) {
    if (FORBIDDEN_SECRET_KEY_RE.test(key)) continue;
    if (typeof val === "string" && /^https?:\/\/[^?]+\?(?:.*(?:sig|token|key|expires)=)/i.test(val)) {
      continue;
    }
    out[key] = scrubExportObject(val);
  }
  return out as T;
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy.buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function isSafeRelativeAssetPath(relPath: string): boolean {
  if (!relPath || relPath.startsWith("/") || relPath.startsWith("\\")) return false;
  if (relPath.includes("..") || relPath.includes("\\") || /[\u0000-\u001f]/.test(relPath)) return false;
  return /^assets\/[a-zA-Z0-9._-]+$/.test(relPath);
}

/**
 * Preview references an imported project may keep: content-addressed local assets or the
 * bundled offline samples. Anything else (http(s), data:, javascript:, protocol-relative…)
 * would make the app reach out to the network the moment the project is opened.
 */
const LOCAL_PREVIEW_URL_RE = /^(?:asset:\/\/[A-Za-z0-9._:-]+|\/samples\/[A-Za-z0-9._-]+)$/;

export function isLocalPreviewUrl(url: string): boolean {
  return LOCAL_PREVIEW_URL_RE.test(url) && !url.includes("..");
}

/** Drops non-local preview URLs from an untrusted imported graph (mutates in place). */
function stripNonLocalPreviewUrls(graph: CanvasGraph): void {
  for (const node of graph.nodes) {
    if (node.previewUrl !== undefined && !isLocalPreviewUrl(node.previewUrl)) {
      delete node.previewUrl;
    }
    if (node.enhancedPreviewUrl !== undefined && !isLocalPreviewUrl(node.enhancedPreviewUrl)) {
      delete node.enhancedPreviewUrl;
    }
  }
}

/** Minimal view of JSZip's runtime `internalStream` (present on every entry, missing from its typings). */
interface ZipEntryStream {
  on(event: "data", cb: (chunk: Uint8Array) => void): ZipEntryStream;
  on(event: "end", cb: () => void): ZipEntryStream;
  on(event: "error", cb: (err: Error) => void): ZipEntryStream;
  pause(): ZipEntryStream;
  resume(): ZipEntryStream;
}

/**
 * Decompresses one archive entry while counting the bytes actually produced, and stops as
 * soon as `maxBytes` is exceeded. The sizes in ZIP headers are attacker-controlled, so they
 * cannot be trusted to guard against decompression bombs on their own.
 * Resolves `null` when the entry is larger than `maxBytes`.
 */
export async function readZipEntryCapped(file: JSZip.JSZipObject, maxBytes: number): Promise<Uint8Array | null> {
  const declared = (file as unknown as { _data?: { uncompressedSize?: unknown } })._data?.uncompressedSize;
  if (typeof declared === "number" && declared > maxBytes) return null;

  const stream = (file as unknown as { internalStream(type: "uint8array"): ZipEntryStream }).internalStream(
    "uint8array",
  );
  return new Promise<Uint8Array | null>((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let total = 0;
    let settled = false;
    stream
      .on("data", (chunk) => {
        if (settled) return;
        total += chunk.byteLength;
        if (total > maxBytes) {
          settled = true;
          chunks.length = 0;
          stream.pause();
          resolve(null);
          return;
        }
        chunks.push(chunk);
      })
      .on("error", (err) => {
        if (settled) return;
        settled = true;
        reject(err);
      })
      .on("end", () => {
        if (settled) return;
        settled = true;
        const out = new Uint8Array(total);
        let offset = 0;
        for (const c of chunks) {
          out.set(c, offset);
          offset += c.byteLength;
        }
        resolve(out);
      })
      .resume();
  });
}

const canvasNodeSchema = z.object({
  id: z.string().min(1).max(120),
  alias: z.string().min(1).max(80),
  kind: z.enum(["asset", "script", "camera", "image", "video", "master"]),
  title: z.string().min(1).max(160),
  stage: z.enum(["outline", "style", "grid", "keyframe", "video", "master"]).optional(),
  groupId: z.string().max(80).optional(),
  position: z.object({ x: z.number().finite(), y: z.number().finite() }),
  config: z.record(z.string(), z.unknown()),
  activeRunId: z.string().max(120).optional(),
  previewUrl: z.string().max(512).optional(),
  enhancedPreviewUrl: z.string().max(512).optional(),
  updatedAt: z.number(),
});

const canvasEdgeSchema = z.object({
  id: z.string().min(1).max(160),
  source: z.string().min(1).max(120),
  sourceHandle: z.enum(["text", "image", "audio", "video", "camera"]),
  target: z.string().min(1).max(120),
  targetHandle: z.enum([
    "prompt",
    "camera",
    "reference",
    "firstFrame",
    "lastFrame",
    "sourceAudio",
    "clips",
    "music",
  ]),
  order: z.number().int().nonnegative().optional(),
});

const timelineClipSchema = z
  .object({
    clipId: z.string().min(1).max(120),
    sourceNodeId: z.string().min(1).max(120),
    artifactId: z.string().max(160).optional(),
    artifactVariant: z.enum(["orig", "enhanced"]),
    label: z.string().min(1).max(160),
    trimStartSec: z.number().nonnegative(),
    trimEndSec: z.number().positive(),
    order: z.number().int().nonnegative(),
    transitionAfter: z.object({
      type: z.enum(["cut", "xfade"]),
      durationSec: z.number().min(0).max(2),
    }),
  })
  .refine((c) => c.trimEndSec > c.trimStartSec, "片段裁切终点必须大于起点");

const timelineAudioSchema = z.object({
  trackId: z.string().min(1).max(120),
  sourceNodeId: z.string().max(120).optional(),
  assetId: z.string().max(160).optional(),
  label: z.string().min(1).max(160),
  startSec: z.number().nonnegative(),
  endSec: z.number().positive().optional(),
  volume: z.number().min(0).max(1),
});

const portableManifestSchema = z.object({
  format: z.literal("deer-studio-project"),
  schemaVersion: z.literal(GRAPH_SCHEMA_VERSION),
  exportedAt: z.number(),
  exportKind: z.enum(["manifest-only", "full-bundle"]),
  graph: z.object({
    schemaVersion: z.literal(GRAPH_SCHEMA_VERSION),
    projectId: z.string().min(1),
    title: z.string().min(1),
    revision: z.number().int().nonnegative(),
    contentRevision: z.number().int().nonnegative(),
    layoutRevision: z.number().int().nonnegative(),
    viewport: z.object({ x: z.number().finite(), y: z.number().finite(), zoom: z.number().positive() }),
    nodes: z.array(canvasNodeSchema),
    edges: z.array(canvasEdgeSchema),
    timeline: z.object({
      clips: z.array(timelineClipSchema),
      audioTrack: timelineAudioSchema.nullable(),
    }),
    createdAt: z.number(),
    updatedAt: z.number(),
  }),
  assets: z.array(
    z.object({
      artifactId: z.string().min(1),
      relPath: z.string().min(1),
      mimeType: z.string().min(1),
      bytes: z.number().int().nonnegative(),
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
      variant: z.enum(["orig", "enhanced"]),
      mediaKind: z.enum(["image", "video", "audio"]),
    }),
  ),
});

export function exportManifestJson(
  graph: CanvasGraph,
  assets: MediaArtifactMeta[] = [],
  now = Date.now(),
): string {
  const cleanGraph = scrubExportObject(structuredClone(graph));
  const manifest: PortableProjectManifest = {
    format: "deer-studio-project",
    schemaVersion: GRAPH_SCHEMA_VERSION,
    exportedAt: now,
    exportKind: "manifest-only",
    graph: cleanGraph,
    assets: assets.map((a) => ({
      artifactId: a.artifactId,
      relPath: `assets/${a.artifactId}.${extFromMime(a.mimeType)}`,
      mimeType: a.mimeType,
      bytes: a.bytes,
      sha256: a.sha256,
      variant: a.variant,
      mediaKind: a.mediaKind,
    })),
  };
  return JSON.stringify(manifest, null, 2);
}

export async function exportFullProjectZip(params: {
  graph: CanvasGraph;
  assetPayloads: Array<{
    meta: MediaArtifactMeta;
    bytes: Uint8Array;
  }>;
  now?: number;
}): Promise<Uint8Array> {
  const zip = new JSZip();
  const cleanGraph = scrubExportObject(structuredClone(params.graph));
  const entries: ExportedAssetEntry[] = [];

  for (const item of params.assetPayloads) {
    const ext = extFromMime(item.meta.mimeType);
    const safeId = item.meta.artifactId.replace(/[^a-zA-Z0-9._-]/g, "_");
    const relPath = `assets/${safeId}.${ext}`;
    const digest = await sha256Hex(item.bytes);
    zip.file(relPath, item.bytes);
    entries.push({
      artifactId: item.meta.artifactId,
      relPath,
      mimeType: item.meta.mimeType,
      bytes: item.bytes.byteLength,
      sha256: digest,
      variant: item.meta.variant,
      mediaKind: item.meta.mediaKind,
    });
  }

  const manifest: PortableProjectManifest = {
    format: "deer-studio-project",
    schemaVersion: GRAPH_SCHEMA_VERSION,
    exportedAt: params.now ?? Date.now(),
    exportKind: "full-bundle",
    graph: cleanGraph,
    assets: entries,
  };
  zip.file("manifest.json", JSON.stringify(manifest, null, 2));
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

export interface ImportedProjectResult {
  graph: CanvasGraph;
  exportKind: "manifest-only" | "full-bundle";
  missingAssetIds: string[];
  restoredAssets: Array<{
    entry: ExportedAssetEntry;
    bytes: Uint8Array;
  }>;
}

/**
 * Imports a `.deer.json` manifest strictly as a NEW project (fresh projectId),
 * reporting missing assets cleanly without making any external network calls.
 */
export function importManifestJson(
  rawJson: string,
  now = Date.now(),
): { ok: true; data: ImportedProjectResult } | { ok: false; error: string } {
  if (rawJson.length > MAX_IMPORT_MANIFEST_BYTES) {
    return { ok: false, error: "工程清单体积超过 8 MB 上限。" };
  }
  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(rawJson);
  } catch {
    return { ok: false, error: "工程清单 JSON 格式无效。" };
  }
  const checked = portableManifestSchema.safeParse(parsedRaw);
  if (!checked.success) {
    return { ok: false, error: `工程清单版本或结构校验失败：${checked.error.issues[0]?.message ?? ""}` };
  }
  for (const a of checked.data.assets) {
    if (!isSafeRelativeAssetPath(a.relPath)) {
      return { ok: false, error: `检测到非法素材路径：${a.relPath}` };
    }
  }
  const nodeIds = new Set(checked.data.graph.nodes.map((n) => n.id));
  for (const edge of checked.data.graph.edges) {
    if (!nodeIds.has(edge.source) || !nodeIds.has(edge.target)) {
      return { ok: false, error: `连线 ${edge.id} 引用了不存在的源或目标节点。` };
    }
  }
  for (const clip of checked.data.graph.timeline.clips) {
    if (!nodeIds.has(clip.sourceNodeId)) {
      return { ok: false, error: `时间线片段「${clip.label}」引用了不存在的源节点 ${clip.sourceNodeId}。` };
    }
  }
  const audio = checked.data.graph.timeline.audioTrack;
  if (audio?.sourceNodeId && !nodeIds.has(audio.sourceNodeId)) {
    return { ok: false, error: `时间线音轨引用了不存在的源节点 ${audio.sourceNodeId}。` };
  }

  const nextGraph = scrubExportObject(structuredClone(checked.data.graph)) as unknown as CanvasGraph;
  stripNonLocalPreviewUrls(nextGraph);
  nextGraph.projectId = `deer_imp_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  nextGraph.title = `${nextGraph.title}（导入）`;
  nextGraph.updatedAt = now;

  return {
    ok: true,
    data: {
      graph: nextGraph,
      exportKind: "manifest-only",
      missingAssetIds: checked.data.assets.map((a) => a.artifactId),
      restoredAssets: [],
    },
  };
}

/**
 * Imports a `.deer.zip` full bundle with strict path-traversal rejection, byte cap,
 * and per-file SHA-256 integrity checks. Always opens as a new project with zero network calls.
 */
export async function importFullProjectZip(
  zipBytes: Uint8Array,
  now = Date.now(),
): Promise<{ ok: true; data: ImportedProjectResult } | { ok: false; error: string }> {
  if (zipBytes.byteLength > MAX_IMPORT_BUNDLE_BYTES) {
    return { ok: false, error: "工程包体积超过 200 MB 上限。" };
  }
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(zipBytes);
  } catch {
    return { ok: false, error: "无法解压工程包，文件可能已损坏。" };
  }

  // Reject any archive member attempting path traversal or absolute paths
  for (const entryName of Object.keys(zip.files)) {
    if (
      entryName.startsWith("/") ||
      entryName.startsWith("\\") ||
      entryName.includes("..") ||
      entryName.includes("\\")
    ) {
      return { ok: false, error: `工程包包含不安全路径条目：${entryName}` };
    }
  }

  const manifestFile = zip.file("manifest.json");
  if (!manifestFile) {
    return { ok: false, error: "工程包缺少 manifest.json。" };
  }

  let manifestBytes: Uint8Array | null;
  try {
    manifestBytes = await readZipEntryCapped(manifestFile, MAX_IMPORT_MANIFEST_BYTES);
  } catch {
    return { ok: false, error: "无法解压 manifest.json，工程包可能已损坏。" };
  }
  if (!manifestBytes) {
    return { ok: false, error: "工程清单体积超过 8 MB 上限。" };
  }
  const manifestText = new TextDecoder().decode(manifestBytes);
  const baseCheck = importManifestJson(manifestText, now);
  if (!baseCheck.ok) return baseCheck;

  const manifest = JSON.parse(manifestText) as PortableProjectManifest;
  let totalBytes = 0;
  const restoredAssets: ImportedProjectResult["restoredAssets"] = [];
  const missingAssetIds: string[] = [];

  for (const asset of manifest.assets) {
    if (!isSafeRelativeAssetPath(asset.relPath)) {
      return { ok: false, error: `非法素材路径：${asset.relPath}` };
    }
    const f = zip.file(asset.relPath);
    if (!f) {
      missingAssetIds.push(asset.artifactId);
      continue;
    }
    let content: Uint8Array | null;
    try {
      // Cap each entry at the remaining budget so a single bomb entry stops early.
      content = await readZipEntryCapped(f, MAX_IMPORT_BUNDLE_BYTES - totalBytes);
    } catch {
      return { ok: false, error: `无法解压素材 ${asset.artifactId}，工程包可能已损坏。` };
    }
    if (!content) {
      return { ok: false, error: "解压后素材总大小超出安全上限。" };
    }
    totalBytes += content.byteLength;
    const actualHash = await sha256Hex(content);
    if (actualHash !== asset.sha256) {
      return {
        ok: false,
        error: `素材 ${asset.artifactId} SHA-256 校验不通过，文件可能被篡改或损坏。`,
      };
    }
    restoredAssets.push({ entry: asset, bytes: content });
  }

  return {
    ok: true,
    data: {
      graph: baseCheck.data.graph,
      exportKind: "full-bundle",
      missingAssetIds,
      restoredAssets,
    },
  };
}

function extFromMime(mime: string): string {
  const m = mime.toLowerCase();
  if (m.includes("png")) return "png";
  if (m.includes("jpeg") || m.includes("jpg")) return "jpg";
  if (m.includes("webp")) return "webp";
  if (m.includes("mp4")) return "mp4";
  if (m.includes("mpeg") || m.includes("mp3")) return "mp3";
  if (m.includes("wav")) return "wav";
  return "bin";
}
