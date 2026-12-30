import { createHmac, timingSafeEqual } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import {
  canvasGraphWireSchema,
  LOCAL_DEV_ACCESS_TOKEN,
  MIN_ACCESS_TOKEN_LENGTH,
  type CanvasGraph,
  type ChaosMode,
  type StandaloneEnhanceSpec,
} from "@deer-studio/core";
import type { H3UpstreamClient } from "./h3UpstreamClient";
import { LiveDispatcher } from "./liveDispatcher";
import { SqliteStudioStore } from "./store";

export interface BffServerOptions {
  /** `production` disables the local dev token and the offline `/advance` test endpoint. */
  mode?: "offline-mock" | "production";
  /** Allowed browser origins for CORS (NEVER wildcard '*'). */
  allowedOrigins?: string[];
  /**
   * Bearer token that unlocks the API (NEVER logged). Offline mode defaults to
   * `LOCAL_DEV_ACCESS_TOKEN`; production and live-gateway mode require a real one.
   */
  accessToken?: string;
  /** Enables deterministic `/api/batches/:id/advance` endpoint in offline-mock mode ONLY. */
  allowOfflineTestHelpers?: boolean;
  /** Live MiniMax-H3 Omni Gateway v1.7.0 client. When set, jobs run on the real gateway. */
  h3Client?: H3UpstreamClient;
  /** Whether the gateway's capabilities have been read; live submissions wait for it. */
  capabilitiesReady?: () => boolean;
  /** Directory storing downloaded live artifacts. */
  artifactRootDir?: string;
  maxConcurrentLiveJobs?: number;
}

/** Largest accepted request body; matches the 8 MiB portable manifest cap. */
export const MAX_BFF_BODY_BYTES = 8 * 1024 * 1024;

const DEFAULT_ORIGINS = [
  "http://127.0.0.1:4178",
  "http://localhost:4178",
  "http://127.0.0.1:5178",
  "http://localhost:5178",
];

const enhanceSpecSchema = z.object({
  sourceArtifactId: z.string().min(1),
  enhanceMode: z.enum(["1080p_master", "2k", "4k"]),
});

const chaosModeSchema = z.enum(["normal", "partial_batch_fail", "enhance_fail_keep_orig", "drop_receipt_after_accept"]);

const submitBatchBodySchema = z.object({
  graph: canvasGraphWireSchema,
  idempotencyKey: z.string().min(4).max(160),
  executionIntentId: z.string().min(1).max(128).optional(),
  nodeIds: z.array(z.string().min(1)).min(1),
  enhanceSpecs: z.record(z.string(), enhanceSpecSchema).optional(),
  chaosMode: chaosModeSchema.optional(),
});

const resolveBodySchema = z.object({
  op: z.enum(["batch", "merge"]),
  idempotencyKey: z.string().min(4).max(160),
});

const mergeBodySchema = z.object({
  projectId: z.string().min(1),
  idempotencyKey: z.string().min(4).max(160),
  executionIntentId: z.string().min(4).max(128),
  targetFps: z.union([z.literal(24), z.literal(25)]).optional(),
  clips: z
    .array(
      z.object({
        clipId: z.string().min(1),
        artifactId: z.string().min(1),
        artifactVariant: z.enum(["orig", "enhanced"]).default("orig"),
        trimStartSec: z.number().nonnegative(),
        trimEndSec: z.number().positive(),
        transitionType: z.enum(["cut", "xfade"]).optional(),
        transitionDurationSec: z.number().nonnegative().optional(),
      }),
    )
    .min(1),
  audioTrack: z
    .object({
      artifactId: z.string().min(1),
      label: z.string().optional(),
      startSec: z.number().nonnegative(),
      endSec: z.number().positive().optional(),
      volume: z.number().min(0).max(1),
    })
    .nullable()
    .optional(),
});

const advanceBodySchema = z.object({ chaosModeOverride: chaosModeSchema.optional() }).optional();

function parseBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader) return null;
  const m = /^Bearer\s+([^\s]+)$/i.exec(authHeader.trim());
  return m ? m[1]! : null;
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** Parses a single `bytes=start-end` range against a file size; null when absent. */
function parseRange(header: string | undefined, size: number): { start: number; end: number } | "invalid" | null {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === "" && m[2] === "")) return "invalid";
  let start: number;
  let end: number;
  if (m[1] === "") {
    const suffix = Number(m[2]);
    if (suffix === 0) return "invalid";
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start > end || start >= size) return "invalid";
  return { start, end };
}

/**
 * Builds the single-user Deer Studio BFF Hono app.
 * - Explicit route whitelist only; unknown routes are rejected, never proxied.
 * - One Bearer access token (compared in constant time, never logged).
 * - Artifact content is served through signed URLs so `<img>`/`<video>` can load it, with Range support.
 * - With a live H3 gateway: production rules always apply and upstream inputs come only from
 *   BFF-owned artifacts, never from URLs the client sends.
 */
export function createBffApp(store: SqliteStudioStore, options: BffServerOptions = {}) {
  const h3Client = options.h3Client;
  const live = Boolean(h3Client);
  // A live gateway always runs under production rules, whatever mode was asked for.
  const mode = live ? "production" : (options.mode ?? "offline-mock");
  const accessToken = options.accessToken ?? (mode === "production" ? "" : LOCAL_DEV_ACCESS_TOKEN);
  if (mode === "production" && (accessToken.length < MIN_ACCESS_TOKEN_LENGTH || accessToken === LOCAL_DEV_ACCESS_TOKEN)) {
    throw new Error(
      `A production or live-gateway BFF needs its own access token of at least ${MIN_ACCESS_TOKEN_LENGTH} characters (DEER_BFF_ACCESS_TOKEN).`,
    );
  }
  const allowedOrigins = new Set(options.allowedOrigins ?? DEFAULT_ORIGINS);
  const allowOfflineTestHelpers = mode === "production" ? false : (options.allowOfflineTestHelpers ?? true);
  const capabilitiesReady = options.capabilitiesReady ?? (() => true);
  const artifactRootDir = resolve(options.artifactRootDir ?? "./data/artifacts");
  const urlSecret = store.getArtifactUrlSecret();

  const signArtifact = (artifactId: string) =>
    createHmac("sha256", urlSecret).update(`artifact:${artifactId}`).digest("hex").slice(0, 32);
  const artifactUrl = (artifactId: string) =>
    `/api/artifacts/${encodeURIComponent(artifactId)}/content?t=${signArtifact(artifactId)}`;

  const dispatcher = h3Client
    ? new LiveDispatcher({
        store,
        h3Client,
        artifactRootDir,
        artifactUrl,
        maxConcurrentJobs: options.maxConcurrentLiveJobs,
        log: (msg) => console.warn(msg),
      })
    : null;
  // Resume live jobs a previous process accepted but did not finish.
  dispatcher?.kick();

  const app = new Hono();

  // Strict CORS origin check (no wildcard '*')
  app.use("/api/*", async (c, next) => {
    const origin = c.req.header("Origin");
    if (origin) {
      if (!allowedOrigins.has(origin)) {
        return c.json({ ok: false, code: "CORS_ORIGIN_FORBIDDEN", message: "请求来源不在 BFF 允许列表内。" }, 403);
      }
      c.header("Access-Control-Allow-Origin", origin);
      c.header("Vary", "Origin");
      c.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      c.header("Access-Control-Allow-Headers", "Authorization, Content-Type, Range");
      c.header("Access-Control-Expose-Headers", "Content-Range, Accept-Ranges, Content-Length");
    }
    if (c.req.method === "OPTIONS") {
      return c.body(null, 204);
    }
    await next();
  });

  // Reject oversized bodies before any JSON parsing (runs after CORS so the 413 stays readable).
  app.use(
    "/api/*",
    bodyLimit({
      maxSize: MAX_BFF_BODY_BYTES,
      onError: (c) => c.json({ ok: false, code: "PAYLOAD_TOO_LARGE", message: "请求体超过 BFF 8 MB 上限。" }, 413),
    }),
  );

  // Public health & capabilities endpoints (no secrets; instanceId lets the web app pin its jobs to this store).
  app.get("/api/health", (c) =>
    c.json({
      ok: true,
      service: "deer-studio-bff",
      mode,
      instanceId: store.getInstanceId(),
      schemaVersion: store.getSchemaVersion(),
      storage: "sqlite-wal",
      liveGateway: live,
      capabilitiesSynced: !live || capabilitiesReady(),
      version: "0.4.0",
    }),
  );

  app.get("/api/capabilities", (c) => c.json({ ok: true, capabilities: store.getCapabilities() }));

  const requireAccess: MiddlewareHandler = async (c, next) => {
    const token = parseBearerToken(c.req.header("Authorization"));
    if (!token || !safeEqual(token, accessToken)) {
      return c.json({ ok: false, code: "UNAUTHORIZED", message: "缺少或无效的 BFF 访问令牌，请在引擎配置中填写。" }, 401);
    }
    await next();
  };

  // Artifact content: a signed URL (for <img>/<video>) or the Bearer token.
  app.get("/api/artifacts/:artifactId/content", (c) => {
    const unavailable = () => c.json({ ok: false, code: "MEDIA_UNAVAILABLE", message: "所选素材不可用。" }, 404);
    const artifactId = c.req.param("artifactId");
    if (!/^[A-Za-z0-9_.-]{1,128}$/.test(artifactId)) return unavailable();
    const sig = c.req.query("t");
    const bearer = parseBearerToken(c.req.header("Authorization"));
    const authorized = (sig && safeEqual(sig, signArtifact(artifactId))) || (bearer && safeEqual(bearer, accessToken));
    if (!authorized) return unavailable();

    const art = store.getArtifact(artifactId);
    if (!art?.filePath) return unavailable();
    const filePath = resolve(artifactRootDir, art.filePath);
    const rel = relative(artifactRootDir, filePath);
    if (rel.startsWith("..") || isAbsolute(rel) || !existsSync(filePath)) return unavailable();

    const size = statSync(filePath).size;
    const contentType = art.mediaKind === "image" ? "image/png" : art.mediaKind === "audio" ? "audio/mpeg" : "video/mp4";
    const headers: Record<string, string> = {
      "Content-Type": contentType,
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, max-age=3600",
      "X-Content-Type-Options": "nosniff",
    };
    const range = parseRange(c.req.header("Range"), size);
    if (range === "invalid") {
      return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${size}` } });
    }
    const file = Bun.file(filePath);
    if (range) {
      return new Response(file.slice(range.start, range.end + 1), {
        status: 206,
        headers: {
          ...headers,
          "Content-Range": `bytes ${range.start}-${range.end}/${size}`,
          "Content-Length": String(range.end - range.start + 1),
        },
      });
    }
    return new Response(file, { status: 200, headers: { ...headers, "Content-Length": String(size) } });
  });

  app.use("/api/batches", requireAccess);
  app.use("/api/batches/*", requireAccess);
  app.use("/api/jobs/resolve", requireAccess);
  app.use("/api/merge/jobs", requireAccess);
  app.use("/api/merge/jobs/*", requireAccess);

  app.post("/api/batches", async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = submitBatchBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, code: "INVALID_REQUEST", message: "批次提交请求格式无效或缺少幂等键。" }, 400);
    }
    if (live && !capabilitiesReady()) {
      return c.json(
        {
          ok: false,
          error: { status: 409, code: "GATEWAY_NOT_READY", message: "正在读取 H3 网关能力，暂不受理新任务，请稍后重试。" },
        },
        409,
      );
    }
    const graph = parsed.data.graph as unknown as CanvasGraph;
    const res = store.submitBatch({
      graph,
      idempotencyKey: parsed.data.idempotencyKey,
      executionIntentId: parsed.data.executionIntentId,
      nodeIds: parsed.data.nodeIds,
      enhanceSpecs: parsed.data.enhanceSpecs as Record<string, StandaloneEnhanceSpec> | undefined,
      chaosMode: mode === "production" ? "normal" : (parsed.data.chaosMode as ChaosMode | undefined),
      executor: dispatcher ? "live" : "offline",
      buildLiveSpec: dispatcher?.specBuilderFor(graph),
    });
    if (!res.ok) {
      return c.json({ ok: false, error: res.error }, res.error.status);
    }
    dispatcher?.kick();
    return c.json({ ok: true, batch: res.batch, replayed: res.replayed }, res.replayed ? 200 : 201);
  });

  app.get("/api/batches/:batchId", (c) => {
    const batch = store.getBatch(c.req.param("batchId"));
    if (!batch) {
      return c.json({ ok: false, code: "BATCH_NOT_FOUND", message: "批次不存在。" }, 404);
    }
    return c.json({ ok: true, batch });
  });

  app.post("/api/batches/:batchId/advance", async (c) => {
    if (!allowOfflineTestHelpers) {
      return c.json({ ok: false, code: "ROUTE_NOT_WHITELISTED", message: "接口未开放。" }, 404);
    }
    const raw = await c.req.json().catch(() => ({}));
    const parsed = advanceBodySchema.safeParse(raw);
    const batch = store.advanceBatch({
      batchId: c.req.param("batchId"),
      chaosModeOverride: parsed.success ? (parsed.data?.chaosModeOverride as ChaosMode | undefined) : undefined,
    });
    if (!batch) {
      return c.json({ ok: false, code: "BATCH_NOT_FOUND", message: "批次不存在。" }, 404);
    }
    return c.json({ ok: true, batch });
  });

  app.post("/api/jobs/resolve", async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = resolveBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, code: "INVALID_REQUEST", message: "核对请求格式无效。" }, 400);
    }
    return c.json({ ok: true, ...store.resolveByIdempotency(parsed.data) });
  });

  app.post("/api/merge/jobs", async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = mergeBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, code: "INVALID_REQUEST", message: "合片请求参数无效或缺少幂等/意图标识。" }, 400);
    }
    const res = store.createMergeJob(parsed.data);
    if (!res.ok) {
      return c.json({ ok: false, code: res.code, message: res.message }, res.status);
    }
    return c.json({ ok: true, job: res.job, replayed: res.replayed }, res.replayed ? 200 : 201);
  });

  app.get("/api/merge/jobs", (c) => c.json({ ok: true, jobs: store.listMergeJobs() }));

  app.get("/api/merge/jobs/:mergeJobId", (c) => {
    const job = store.getMergeJob(c.req.param("mergeJobId"));
    if (!job) {
      return c.json({ ok: false, code: "MERGE_JOB_NOT_FOUND", message: "合片任务不存在。" }, 404);
    }
    return c.json({ ok: true, job });
  });

  // Explicit reject-all fallback — NEVER proxy unknown routes!
  app.all("*", (c) =>
    c.json({ ok: false, code: "ROUTE_NOT_WHITELISTED", message: "请求的接口不在 Deer Studio BFF 显式白名单内。" }, 404),
  );

  return Object.assign(app, { liveDispatcher: dispatcher });
}
