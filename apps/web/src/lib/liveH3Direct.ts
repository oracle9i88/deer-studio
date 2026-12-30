import {
  compileCameraPrompt,
  computeNodeInputDigest,
  sha256Hex,
  type AcceptedBatch,
  type CameraNodeConfig,
  type CanvasGraph,
  type ImageNodeConfig,
  type MediaArtifactMeta,
  type SubmitBatchError,
  type VideoNodeConfig,
} from "@deer-studio/core";
import { ASSET_URI_PREFIX, extractAssetId, makeContentAddressedAssetId } from "./assetStore";
import { studioDb } from "./db";

type AcceptedJob = AcceptedBatch["jobs"][number];

export const DEFAULT_LIVE_H3_URL = "https://1.95.69.170/h3-api";
const LIVE_H3_STORAGE_KEY = "deer_studio_live_h3_v1";
const MAX_DOWNLOAD_BYTES = 120 * 1024 * 1024; // 120 MiB cap for 1080p clips

export interface LiveH3Capabilities {
  version: string;
  routes: {
    fast: boolean;
    cinema: boolean;
    looped: boolean;
    ref: boolean;
    omni: boolean;
  };
  routeConcurrency: Record<string, number>;
  enhanceEnabled: boolean;
  dualTp4Pool: boolean;
  earlyBlendF0Pin: boolean;
  cleanAudioKvTail: boolean;
}

export interface LiveH3ConnectionConfig {
  baseUrl: string;
  apiKey: string;
}

export interface LiveH3ConnectionResult {
  ok: true;
  baseUrl: string;
  instanceId: string;
  tenantName: string;
  capabilities: LiveH3Capabilities;
}

export type LiveH3ConnectOutcome =
  | LiveH3ConnectionResult
  | { ok: false; reason: string };

export const DEFAULT_V170_LIVE_CAPS: LiveH3Capabilities = {
  version: "1.7.0",
  routes: { fast: true, cinema: true, looped: true, ref: true, omni: false },
  routeConcurrency: { fast: 2, cinema: 2, looped: 2, ref: 2, omni: 0 },
  enhanceEnabled: false,
  dualTp4Pool: true,
  earlyBlendF0Pin: true,
  cleanAudioKvTail: true,
};

/**
 * Validates a direct MiniMax-H3 gateway base URL.
 * Allows https:// anywhere, or http:// only on localhost/127.0.0.1 for local dev.
 * Rejects embedded credentials, query strings, and fragments.
 */
export function validateLiveH3BaseUrl(
  raw: string,
): { ok: true; url: string } | { ok: false; reason: string } {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) {
    return { ok: false, reason: "请填写 MiniMax-H3 网关地址（默认 https://1.95.69.170/h3-api）。" };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: "网关地址格式无效，请输入完整的 https:// 地址。" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: "网关地址不能包含用户名或密码。" };
  }
  if (parsed.search || parsed.hash) {
    return { ok: false, reason: "网关地址不能包含查询参数（?）或片段（#）。" };
  }
  const isLocal = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLocal)) {
    return { ok: false, reason: "远端网关必须使用 https:// 协议。" };
  }
  return { ok: true, url: trimmed };
}

export function loadSavedLiveH3Config(): LiveH3ConnectionConfig | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(LIVE_H3_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LiveH3ConnectionConfig>;
    if (typeof parsed.baseUrl === "string" && typeof parsed.apiKey === "string" && parsed.apiKey.trim()) {
      return { baseUrl: parsed.baseUrl.trim(), apiKey: parsed.apiKey.trim() };
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

export function saveLiveH3Config(cfg: LiveH3ConnectionConfig): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(
      LIVE_H3_STORAGE_KEY,
      JSON.stringify({ baseUrl: cfg.baseUrl.trim(), apiKey: cfg.apiKey.trim() }),
    );
  } catch {
    // ignore storage errors
  }
}

export function clearSavedLiveH3Config(): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.removeItem(LIVE_H3_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

function parseCapabilities(raw: Record<string, unknown>): LiveH3Capabilities {
  const routesRaw = (raw.routes ?? {}) as Record<string, unknown>;
  const concRaw = (raw.route_concurrency ?? {}) as Record<string, unknown>;
  const enhRaw = (raw.enhance ?? {}) as Record<string, unknown>;
  const v170Raw = (raw.v170_features ?? {}) as Record<string, unknown>;
  return {
    version: typeof raw.version === "string" ? raw.version : "1.7.0",
    routes: {
      fast: routesRaw.fast !== false,
      cinema: routesRaw.cinema !== false,
      looped: Boolean(routesRaw.looped),
      ref: Boolean(routesRaw.ref),
      omni: Boolean(routesRaw.omni),
    },
    routeConcurrency: Object.fromEntries(
      Object.entries(concRaw).map(([k, v]) => [k, typeof v === "number" ? v : 1]),
    ),
    enhanceEnabled: enhRaw.enabled === true,
    dualTp4Pool: Boolean(v170Raw.dual_tp4_pool),
    earlyBlendF0Pin: v170Raw.early_blend_f0_pin !== false,
    cleanAudioKvTail: v170Raw.clean_audio_kv_tail !== false,
  };
}

/**
 * Probes `/v1/capabilities` and authenticates the user's Bearer key via `/v1/usage`.
 * Never leaks or logs the API key.
 */
export async function connectLiveH3(
  rawBaseUrl: string,
  rawApiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<LiveH3ConnectOutcome> {
  const urlCheck = validateLiveH3BaseUrl(rawBaseUrl);
  if (!urlCheck.ok) return urlCheck;
  const apiKey = rawApiKey.trim();
  if (apiKey.length < 8) {
    return { ok: false, reason: "请粘贴完整的 MiniMax-H3 API Key（长度不足 8 位）。" };
  }

  const base = urlCheck.url;
  try {
    const capRes = await fetchImpl(`${base}/v1/capabilities`, {
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
    if (!capRes.ok) {
      return { ok: false, reason: `网关能力探测失败（HTTP ${capRes.status}），请确认地址是否正确。` };
    }
    const capJson = (await capRes.json()) as Record<string, unknown>;
    const capabilities = parseCapabilities(capJson);

    const usageRes = await fetchImpl(`${base}/v1/usage`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
    if (usageRes.status === 401 || usageRes.status === 403) {
      return { ok: false, reason: "API Key 无效或已停用（HTTP 401），请核对是否漏复制字符。" };
    }
    if (!usageRes.ok) {
      return { ok: false, reason: `密钥校验失败（HTTP ${usageRes.status}）。` };
    }
    const usageJson = (await usageRes.json()) as Record<string, unknown>;
    const tenantName =
      (typeof usageJson.name === "string" && usageJson.name.trim()) ||
      (typeof usageJson.tenant === "string" && usageJson.tenant.trim()) ||
      "MiniMax-H3 已认证";
    const hostTag = new URL(base).host.replace(/[^a-zA-Z0-9._-]/g, "_");
    return {
      ok: true,
      baseUrl: base,
      instanceId: `live_h3_${hostTag}`,
      tenantName,
      capabilities,
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : "无法连接到 H3 网关";
    return { ok: false, reason: `连接失败（${msg}），请检查网络或网关地址。` };
  }
}

// ---------------------------------------------------------------- Direct Batch Runner

interface DirectBatchState {
  batch: AcceptedBatch;
  baseUrl: string;
  apiKey: string;
}

const activeDirectBatches = new Map<string, DirectBatchState>();
const idempotencyToBatchId = new Map<string, string>();

let currentLiveConfig: LiveH3ConnectionConfig | null = null;
let currentLiveCaps: LiveH3Capabilities = { ...DEFAULT_V170_LIVE_CAPS };

export function setActiveLiveH3Session(
  cfg: LiveH3ConnectionConfig | null,
  caps?: LiveH3Capabilities,
): void {
  currentLiveConfig = cfg ? { baseUrl: cfg.baseUrl.replace(/\/+$/, ""), apiKey: cfg.apiKey.trim() } : null;
  if (caps) currentLiveCaps = caps;
}

export function getActiveLiveH3Session(): {
  config: LiveH3ConnectionConfig | null;
  capabilities: LiveH3Capabilities;
} {
  return { config: currentLiveConfig, capabilities: currentLiveCaps };
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function resolveNodePreviewToDataUrl(previewUrl?: string): Promise<string | null> {
  if (!previewUrl) return null;
  if (previewUrl.startsWith("data:image/")) return previewUrl;
  const assetId = extractAssetId(previewUrl);
  if (assetId) {
    const row = await studioDb.artifacts.get(assetId);
    if (!row?.blob || !row.meta.mimeType.startsWith("image/")) return null;
    const buf = new Uint8Array(await row.blob.arrayBuffer());
    return `data:${row.meta.mimeType};base64,${bytesToBase64(buf)}`;
  }
  if (previewUrl.startsWith("/") || previewUrl.startsWith("./")) {
    try {
      const res = await fetch(previewUrl);
      if (!res.ok) return null;
      const blob = await res.blob();
      if (!blob.type.startsWith("image/")) return null;
      const buf = new Uint8Array(await blob.arrayBuffer());
      return `data:${blob.type};base64,${bytesToBase64(buf)}`;
    } catch {
      return null;
    }
  }
  return null;
}

async function storeBlobAsAsset(blob: Blob, mediaKind: "image" | "video", ext: string): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (bytes.byteLength > MAX_DOWNLOAD_BYTES) {
    throw new Error(`下载文件超过上限（${(bytes.byteLength / 1048576).toFixed(1)} MB）`);
  }
  const digest = await sha256Hex(bytes);
  const casId = makeContentAddressedAssetId(digest);
  const mimeType = blob.type || (mediaKind === "video" ? "video/mp4" : "image/png");
  const now = Date.now();
  const meta: MediaArtifactMeta = {
    artifactId: casId,
    variant: "orig",
    mediaKind,
    mimeType,
    fileName: `${casId.slice(0, 16)}.${ext}`,
    bytes: bytes.byteLength,
    sha256: digest,
    pinned: true,
    createdAt: now,
  };
  await studioDb.artifacts.put({
    artifactId: casId,
    meta,
    blob: new Blob([bytes], { type: mimeType }),
    updatedAt: now,
  });
  return `${ASSET_URI_PREFIX}${casId}`;
}

function modelForVideoTier(tier: VideoNodeConfig["requestedTier"], hasRefs: boolean): string {
  if (hasRefs || tier === "ref") return "minimax-h3-ref";
  if (tier === "looped") return "minimax-h3-looped";
  if (tier === "cinema") return "minimax-h3-cinema";
  if (tier === "omni") return "minimax-h3-omni";
  return "minimax-h3-fast";
}

function routeForVideoTier(tier: VideoNodeConfig["requestedTier"], hasRefs: boolean): string {
  if (hasRefs || tier === "ref") return "ref";
  if (tier === "looped" || tier === "omni") return "looped";
  if (tier === "cinema") return "cinema";
  return "fast";
}

async function runDirectImageJob(
  state: DirectBatchState,
  job: AcceptedJob,
  cfg: ImageNodeConfig,
): Promise<void> {
  const res = await fetch(`${state.baseUrl}/v1/images/generations`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${state.apiKey}`,
    },
    body: JSON.stringify({
      model: "minimax-h3-image",
      prompt: cfg.prompt,
      ratio: cfg.ratio || "16:9",
      response_format: "b64_json",
    }),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`生图失败（HTTP ${res.status}）：${txt.slice(0, 200)}`);
  }
  const data = (await res.json()) as { data?: Array<{ b64_json?: string }> };
  const b64 = data.data?.[0]?.b64_json;
  if (!b64) throw new Error("网关未返回有效图片数据");
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const assetUri = await storeBlobAsAsset(new Blob([bytes], { type: "image/png" }), "image", "png");
  const assetId = extractAssetId(assetUri) ?? job.jobId;
  job.status = "succeeded";
  job.artifactIds = { orig: assetId };
  job.previewUrls = { orig: assetUri };
}

async function runDirectVideoJob(
  state: DirectBatchState,
  job: AcceptedJob,
  graph: CanvasGraph,
  nodeId: string,
  cfg: VideoNodeConfig,
  idempotencyKey: string,
): Promise<void> {
  const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
  const incoming = graph.edges.filter((e) => e.target === nodeId);
  const firstEdge = incoming.find((e) => e.targetHandle === "firstFrame");
  const lastEdge = incoming.find((e) => e.targetHandle === "lastFrame");
  const refEdges = incoming.filter((e) => e.targetHandle === "reference");
  const camEdge = incoming.find((e) => e.targetHandle === "camera");

  if (lastEdge && !currentLiveCaps.routes.omni) {
    throw new Error("当前 v1.7.0 集群暂不支持双首尾帧（last_frame），请仅连接首帧或使用参考图锁角色。");
  }

  let prompt = cfg.prompt.trim();
  if (camEdge) {
    const camNode = nodeMap.get(camEdge.source);
    if (camNode && camNode.kind === "camera") {
      const suffix = compileCameraPrompt(camNode.config as CameraNodeConfig);
      if (suffix) prompt = `${prompt} ${suffix}`.trim();
    }
  }

  const refUrls: string[] = [];
  for (const re of refEdges) {
    const src = nodeMap.get(re.source);
    const dataUrl = await resolveNodePreviewToDataUrl(src?.previewUrl);
    if (dataUrl) refUrls.push(dataUrl);
  }
  const firstFrameDataUrl =
    refUrls.length === 0 && firstEdge
      ? await resolveNodePreviewToDataUrl(nodeMap.get(firstEdge.source)?.previewUrl)
      : null;

  const hasRefs = refUrls.length > 0;
  const model = modelForVideoTier(cfg.requestedTier, hasRefs);

  const payload: Record<string, unknown> = {
    model,
    prompt,
    seconds: cfg.seconds || 5,
    ratio: cfg.ratio || "16:9",
    resolution: "1080p",
    enhance: "none",
    idempotency_key: `${idempotencyKey}_${nodeId}`.slice(0, 150),
    lock_first_frame: cfg.lockFirstFrame !== false && Boolean(firstFrameDataUrl),
    clean_audio_tail: cfg.cleanAudioTail !== false,
    grain_stabilize: cfg.grainStabilize !== false,
  };
  if (firstFrameDataUrl) payload.first_frame = firstFrameDataUrl;
  if (hasRefs) payload.reference_images = refUrls;

  const subRes = await fetch(`${state.baseUrl}/v1/videos`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${state.apiKey}`,
    },
    body: JSON.stringify(payload),
  });
  if (!subRes.ok) {
    const txt = await subRes.text().catch(() => "");
    throw new Error(`提交视频失败（HTTP ${subRes.status}）：${txt.slice(0, 240)}`);
  }
  const created = (await subRes.json()) as { id?: string; route?: string };
  if (!created.id) throw new Error("网关未返回任务 ID");
  job.upstreamId = created.id;
  if (created.route) job.resolvedRoute = created.route;

  // Poll until completed or failed
  const deadline = Date.now() + 15 * 60 * 1000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 2500));
    const pollRes = await fetch(`${state.baseUrl}/v1/videos/${encodeURIComponent(created.id)}`, {
      headers: { Authorization: `Bearer ${state.apiKey}` },
      cache: "no-store",
    });
    if (!pollRes.ok) {
      if (pollRes.status >= 500 || pollRes.status === 429) continue;
      throw new Error(`状态查询失败（HTTP ${pollRes.status}）`);
    }
    const st = (await pollRes.json()) as {
      status?: string;
      error?: { message?: string } | string;
    };
    if (st.status === "completed") {
      const dlRes = await fetch(`${state.baseUrl}/v1/videos/${encodeURIComponent(created.id)}/content`, {
        headers: { Authorization: `Bearer ${state.apiKey}` },
        cache: "no-store",
      });
      if (!dlRes.ok) {
        throw new Error(`下载成片失败（HTTP ${dlRes.status}）`);
      }
      const mp4Blob = await dlRes.blob();
      const assetUri = await storeBlobAsAsset(mp4Blob, "video", "mp4");
      const assetId = extractAssetId(assetUri) ?? created.id;
      job.status = "succeeded";
      job.artifactIds = { orig: assetId };
      job.previewUrls = { orig: assetUri };
      return;
    } else if (st.status === "failed" || st.status === "cancelled") {
      const msg = typeof st.error === "string" ? st.error : st.error?.message;
      throw new Error(msg || "上游视频生成失败");
    }
  }
  throw new Error("视频生成轮询超时（15 分钟）");
}

export async function submitBatchDirectH3(params: {
  graph: CanvasGraph;
  executionIntentId: string;
  idempotencyKey: string;
  nodeIds: string[];
}): Promise<
  | { ok: true; batch: AcceptedBatch }
  | { ok: false; uncertainReceipt: boolean; error: SubmitBatchError }
> {
  if (!currentLiveConfig) {
    return {
      ok: false,
      uncertainReceipt: false,
      error: { status: 503, code: "BFF_UNREACHABLE", message: "尚未连接 MiniMax-H3 实时算力，请先在「算力连接」中填写 API Key。" },
    };
  }

  const existingBatchId = idempotencyToBatchId.get(params.idempotencyKey);
  if (existingBatchId) {
    const existing = activeDirectBatches.get(existingBatchId);
    if (existing) return { ok: true, batch: structuredClone(existing.batch) };
  }

  const nodeMap = new Map(params.graph.nodes.map((n) => [n.id, n]));
  const jobs: AcceptedJob[] = [];
  for (const nid of params.nodeIds) {
    const node = nodeMap.get(nid);
    if (!node) continue;
    if (node.kind === "master") {
      return {
        ok: false,
        uncertainReceipt: false,
        error: {
          status: 400,
          code: "ROUTE_UNAVAILABLE",
          message: "直连 H3 算力模式暂不支持云端合片与 2K/4K 精修，请对单个或多个视频镜头直接点击「生成」。",
        },
      };
    }
    if (node.kind !== "video" && node.kind !== "image") continue;
    const digest = computeNodeInputDigest(params.graph, node);
    if (node.kind === "video") {
      const cfg = node.config as VideoNodeConfig;
      if (cfg.inlineEnhance !== "none" && !currentLiveCaps.enhanceEnabled) {
        return {
          ok: false,
          uncertainReceipt: false,
          error: {
            status: 400,
            code: "ROUTE_UNAVAILABLE",
            message: "当前 H3 集群专注原生 1080p 电影直出，2K/4K 精修已下线，请将精修设为「关闭（原生 1080p）」。",
          },
        };
      }
      const hasRefs = params.graph.edges.some((e) => e.target === nid && e.targetHandle === "reference");
      const route = routeForVideoTier(cfg.requestedTier, hasRefs);
      jobs.push({
        jobId: `live_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
        upstreamId: `pending_${node.id}`,
        nodeId: node.id,
        nodeAlias: node.alias,
        op: "video",
        enhanceMode: "none",
        inputDigest: digest,
        resolvedRoute: route,
        resolvedModel: modelForVideoTier(cfg.requestedTier, hasRefs),
        status: "running",
        artifactIds: {},
      });
    } else {
      jobs.push({
        jobId: `live_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
        upstreamId: `pending_${node.id}`,
        nodeId: node.id,
        nodeAlias: node.alias,
        op: "image",
        enhanceMode: "none",
        inputDigest: digest,
        resolvedRoute: "fast",
        resolvedModel: "minimax-h3-image",
        status: "running",
        artifactIds: {},
      });
    }
  }

  if (jobs.length === 0) {
    return {
      ok: false,
      uncertainReceipt: false,
      error: { status: 400, code: "INVALID_NODE_OP", message: "请选择至少一个图片或视频镜头再点击生成。" },
    };
  }

  const batchId = `h3live_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const batch: AcceptedBatch = {
    batchId,
    projectId: params.graph.projectId,
    executionIntentId: params.executionIntentId,
    idempotencyKey: params.idempotencyKey,
    requestDigest: jobs.map((j) => `${j.nodeId}:${j.inputDigest}`).join("|"),
    createdAt: Date.now(),
    jobs,
  };
  const state: DirectBatchState = {
    batch,
    baseUrl: currentLiveConfig.baseUrl,
    apiKey: currentLiveConfig.apiKey,
  };
  activeDirectBatches.set(batchId, state);
  idempotencyToBatchId.set(params.idempotencyKey, batchId);

  // Fire jobs in parallel (gateway's dual-TP4 pool handles concurrency=2 smoothly!)
  for (const job of batch.jobs) {
    const node = nodeMap.get(job.nodeId)!;
    void (async () => {
      try {
        if (node.kind === "image") {
          await runDirectImageJob(state, job, node.config as ImageNodeConfig);
        } else if (node.kind === "video") {
          await runDirectVideoJob(
            state,
            job,
            params.graph,
            node.id,
            node.config as VideoNodeConfig,
            params.idempotencyKey,
          );
        }
      } catch (e) {
        job.status = "failed";
        job.error = e instanceof Error ? e.message : "生成失败";
      }
    })();
  }

  return { ok: true, batch: structuredClone(batch) };
}

export function getBatchDirectH3(batchId: string): AcceptedBatch | null {
  const st = activeDirectBatches.get(batchId);
  return st ? structuredClone(st.batch) : null;
}

export async function resolveByIdempotencyDirectH3(
  idempotencyKey: string,
): Promise<{ ok: true; found: true; batch: AcceptedBatch } | { ok: true; found: false } | { ok: false; error: string }> {
  const bid = idempotencyToBatchId.get(idempotencyKey);
  if (bid) {
    const st = activeDirectBatches.get(bid);
    if (st) return { ok: true, found: true, batch: structuredClone(st.batch) };
  }
  return { ok: true, found: false };
}
