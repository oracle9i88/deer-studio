import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import {
  canvasGraphWireSchema,
  inspectApiKeySafely,
  type AcceptedBatch,
  type CanvasGraph,
  type ChaosMode,
  type ImageNodeConfig,
  type StandaloneEnhanceSpec,
  type VideoNodeConfig,
} from "@deer-studio/core";
import type { H3UpstreamClient } from "./h3UpstreamClient";
import { SqliteBffStore } from "./sqliteLedger";

export interface BffServerOptions {
  /** Runtime mode: `production` disables demo tokens and offline `/advance` test endpoint. */
  mode?: "offline-mock" | "production";
  /** Allowed browser origins for CORS (NEVER wildcard '*' with credentials). */
  allowedOrigins?: string[];
  /** Bearer tokens -> tenantId mapping (NEVER logged in plaintext). */
  tokenTenantMap?: Record<string, string>;
  /** Enables deterministic `/api/batches/:id/advance` endpoint in offline-mock mode ONLY. */
  allowOfflineTestHelpers?: boolean;
  /** Optional live MiniMax-H3 Omni Gateway v1.7.0 upstream client. */
  h3Client?: H3UpstreamClient;
  /** Tenant-scoped local directory storing downloaded live artifacts. */
  artifactRootDir?: string;
}

/** Largest accepted request body; matches the 8 MiB portable manifest cap. */
export const MAX_BFF_BODY_BYTES = 8 * 1024 * 1024;

const DEFAULT_ORIGINS = [
  "http://127.0.0.1:4178",
  "http://localhost:4178",
  "http://127.0.0.1:5178",
  "http://localhost:5178",
];

export const WHITELISTED_LLM_PROVIDERS = [
  { id: "default-deepseek-v4-pro", label: "DeepSeek-V4-Pro（已登记白名单集群）" },
  { id: "default-deepseek-flash", label: "DeepSeek-V4.1-Flash（已登记白名单集群）" },
  { id: "default-kimi-k31", label: "Kimi-K3.1-Pro（夜间超长文白名单集群）" },
] as const;

// Offline M1b synthetic demo credentials ONLY — automatically excluded when mode === "production"!
export const OFFLINE_DEMO_TOKENS: Record<string, string> = {
  "sk-deer-alpha-demo": "tenant_alpha",
  "sk-deer-beta-demo": "tenant_beta",
};

const enhanceSpecSchema = z.object({
  sourceArtifactId: z.string().min(1),
  enhanceMode: z.enum(["1080p_master", "2k", "4k"]),
});

const quoteBodySchema = z.object({
  graph: canvasGraphWireSchema,
  nodeIds: z.array(z.string().min(1)).min(1),
  enhanceSpecs: z.record(z.string(), enhanceSpecSchema).optional(),
});

const approvalBodySchema = z.object({
  quoteId: z.string().min(1),
  executionIntentId: z.string().min(1).max(128).optional(),
});

const submitBatchBodySchema = z.object({
  graph: canvasGraphWireSchema,
  approvalId: z.string().min(1).optional(),
  quoteToken: z.string().min(1).optional(),
  idempotencyKey: z.string().min(4).max(160),
  executionIntentId: z.string().min(1).max(128).optional(),
  nodeIds: z.array(z.string().min(1)).min(1),
  enhanceSpecs: z.record(z.string(), enhanceSpecSchema).optional(),
  chaosMode: z
    .enum(["normal", "partial_batch_fail", "enhance_fail_keep_orig", "drop_receipt_after_accept"])
    .optional(),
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

const providerVerifyBodySchema = z.object({
  providerId: z.string().min(1),
  apiKey: z.string().min(1),
  customBaseUrl: z.string().optional(),
});

const advanceBodySchema = z
  .object({
    chaosModeOverride: z
      .enum(["normal", "partial_batch_fail", "enhance_fail_keep_orig", "drop_receipt_after_accept"])
      .optional(),
  })
  .optional();

function parseBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader) return null;
  const m = /^Bearer\s+([^\s]+)$/i.exec(authHeader.trim());
  return m ? m[1]! : null;
}

type BffEnv = { Variables: { tenantId: string } };

/**
 * Builds the Deer Studio M1b Whitelist BFF Hono app.
 * Security invariants enforced by construction:
 * - Zero wildcard reverse proxy (explicit route whitelist only).
 * - Tenant identity derived EXCLUSIVELY from Authorization Bearer token (never request body).
 * - Zero credential logging (no Authorization header / apiKey ever printed or stored in DB).
 * - Production guard: `mode === "production"` strips demo tokens and disables `/advance`.
 * - SSRF guard: BYOK provider verification accepts ONLY declared provider IDs; arbitrary/private URLs rejected.
 */
export function createBffApp(store: SqliteBffStore, options: BffServerOptions = {}) {
  const mode = options.mode ?? "offline-mock";
  const allowedOrigins = new Set(options.allowedOrigins ?? DEFAULT_ORIGINS);
  const tokenMap =
    mode === "production"
      ? (options.tokenTenantMap ?? {})
      : (options.tokenTenantMap ?? OFFLINE_DEMO_TOKENS);
  const allowOfflineTestHelpers = mode === "production" ? false : (options.allowOfflineTestHelpers ?? true);
  const h3Client = options.h3Client;
  const artifactRootDir = resolve(options.artifactRootDir ?? "./data/artifacts");

  const dispatchBatchToLiveH3 = (tenantId: string, graph: CanvasGraph, batch: AcceptedBatch) => {
    if (!h3Client) return;
    const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
    for (const job of batch.jobs) {
      if (job.status === "succeeded" || job.status === "failed") continue;
      const node = nodeMap.get(job.nodeId);
      if (!node) continue;

      void (async () => {
        try {
          if (job.op === "video" && node.kind === "video") {
            const cfg = node.config as VideoNodeConfig;
            const incoming = graph.edges.filter((e) => e.target === node.id);
            let firstFrame: string | undefined;
            let lastFrame: string | undefined;
            const referenceImages: string[] = [];
            for (const edge of incoming) {
              const src = nodeMap.get(edge.source);
              const url = src?.previewUrl;
              if (!url) continue;
              if (edge.targetHandle === "firstFrame") firstFrame = url;
              else if (edge.targetHandle === "lastFrame") lastFrame = url;
              else if (edge.targetHandle === "reference") referenceImages.push(url);
            }
            const submitted = await h3Client.submitVideo({
              tenantId,
              model: job.resolvedModel,
              prompt: cfg.prompt,
              seconds: cfg.seconds,
              ratio: cfg.ratio,
              resolution: cfg.resolution,
              enhance: cfg.inlineEnhance,
              targetFps: cfg.targetFps,
              autoAntiBlur: cfg.autoAntiBlur,
              lockFirstFrame: cfg.lockFirstFrame ?? true,
              cleanAudioTail: cfg.cleanAudioTail ?? true,
              grainStabilize: cfg.grainStabilize ?? true,
              idempotencyKey: job.jobId,
              seed: cfg.seed,
              firstFrame,
              lastFrame,
              referenceImages: referenceImages.length > 0 ? referenceImages : undefined,
            });
            const completed = await h3Client.waitForVideoCompletion(tenantId, submitted.id);
            const artifactId = `art_h3_${completed.id}`;
            const destPath = join(artifactRootDir, tenantId, `${artifactId}.mp4`);
            await h3Client.downloadVideoToFile(tenantId, completed.id, destPath);
            store.settleLiveJob({
              tenantId,
              batchId: batch.batchId,
              jobId: job.jobId,
              upstreamId: completed.id,
              artifactId,
              mediaKind: "video",
              previewUrl: `/api/artifacts/${encodeURIComponent(artifactId)}/content`,
              durationSec: cfg.seconds,
              aspectRatio: cfg.ratio,
            });
          } else if (job.op === "image" && node.kind === "image") {
            const cfg = node.config as ImageNodeConfig;
            const artifactId = `art_img_${job.jobId}`;
            const destPath = join(artifactRootDir, tenantId, `${artifactId}.png`);
            await h3Client.generateImageToFile({
              tenantId,
              prompt: cfg.prompt,
              ratio: cfg.ratio,
              seed: cfg.seed,
              destPath,
            });
            store.settleLiveJob({
              tenantId,
              batchId: batch.batchId,
              jobId: job.jobId,
              upstreamId: `img_${job.jobId}`,
              artifactId,
              mediaKind: "image",
              previewUrl: `/api/artifacts/${encodeURIComponent(artifactId)}/content`,
              aspectRatio: cfg.ratio,
            });
          }
        } catch (err) {
          store.failLiveJob({
            tenantId,
            batchId: batch.batchId,
            jobId: job.jobId,
            errorMessage: err instanceof Error ? err.message : String(err),
          });
        }
      })();
    }
  };

  const app = new Hono<BffEnv>();

  // Strict CORS origin check (no wildcard '*')
  app.use("/api/*", async (c, next) => {
    const origin = c.req.header("Origin");
    if (origin) {
      if (!allowedOrigins.has(origin)) {
        return c.json(
          { ok: false, code: "CORS_ORIGIN_FORBIDDEN", message: "请求来源不在 BFF 允许列表内。" },
          403,
        );
      }
      c.header("Access-Control-Allow-Origin", origin);
      c.header("Vary", "Origin");
      c.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      c.header("Access-Control-Allow-Headers", "Authorization, Content-Type");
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
      onError: (c) =>
        c.json({ ok: false, code: "PAYLOAD_TOO_LARGE", message: "请求体超过 BFF 8 MB 上限。" }, 413),
    }),
  );

  // Public health & capabilities endpoints (zero secrets; exposes persistent ledgerInstanceId for strict P0-1 affinity!)
  app.get("/api/health", (c) =>
    c.json({
      ok: true,
      service: "deer-studio-bff",
      mode,
      ledgerInstanceId: store.getLedgerInstanceId(),
      schemaVersion: store.getSchemaVersion(),
      storage: "sqlite-wal",
      version: "0.3.0-m1b-offline",
    }),
  );

  app.get("/api/capabilities", (c) =>
    c.json({
      ok: true,
      capabilities: store.getCapabilities(),
      allowedLlmProviders: WHITELISTED_LLM_PROVIDERS,
    }),
  );

  // Authenticated tenant middleware for all stateful/billing endpoints
  const requireTenant: MiddlewareHandler<BffEnv> = async (c, next) => {
    const token = parseBearerToken(c.req.header("Authorization"));
    // Own-property lookup only: tokens such as "constructor" or "__proto__" must never
    // resolve to Object.prototype members and slip past authentication.
    const tenantId = token && Object.hasOwn(tokenMap, token) ? tokenMap[token] : undefined;
    if (typeof tenantId !== "string" || !tenantId) {
      return c.json(
        { ok: false, code: "UNAUTHORIZED", message: "缺少或无效的访问令牌，请在引擎配置中验证。" },
        401,
      );
    }
    c.set("tenantId", tenantId);
    await next();
  };

  app.use("/api/usage", requireTenant);
  app.use("/api/ledger", requireTenant);
  app.use("/api/quote", requireTenant);
  app.use("/api/approvals", requireTenant);
  app.use("/api/batches", requireTenant);
  app.use("/api/batches/*", requireTenant);
  app.use("/api/jobs/resolve", requireTenant);
  app.use("/api/merge/jobs", requireTenant);
  app.use("/api/merge/jobs/*", requireTenant);
  app.use("/api/artifacts/*", requireTenant);
  app.use("/api/providers/verify", requireTenant);

  app.get("/api/artifacts/:artifactId/content", (c) => {
    const tenantId = c.get("tenantId");
    const artifactId = c.req.param("artifactId");
    if (!/^[A-Za-z0-9_.-]+$/.test(artifactId)) {
      return c.json({ ok: false, code: "MEDIA_UNAVAILABLE", message: "所选素材不可用或无权访问。" }, 404);
    }
    const owner = store.getArtifactOwner(tenantId, artifactId);
    if (!owner) {
      return c.json({ ok: false, code: "MEDIA_UNAVAILABLE", message: "所选素材不可用或无权访问。" }, 404);
    }
    const ext = owner.mediaKind === "image" ? "png" : "mp4";
    const filePath = join(artifactRootDir, tenantId, `${artifactId}.${ext}`);
    if (!existsSync(filePath)) {
      return c.json({ ok: false, code: "MEDIA_UNAVAILABLE", message: "素材文件暂不可用。" }, 404);
    }
    const bytes = readFileSync(filePath);
    return new Response(bytes, {
      status: 200,
      headers: {
        "Content-Type": owner.mediaKind === "image" ? "image/png" : "video/mp4",
        "Cache-Control": "private, max-age=3600",
      },
    });
  });

  app.get("/api/usage", (c) => {
    const tenantId = c.get("tenantId");
    const usage = store.getTenantUsage(tenantId);
    if (!usage) {
      return c.json({ ok: false, code: "TENANT_NOT_FOUND", message: "租户不存在。" }, 404);
    }
    return c.json({ ok: true, usage });
  });

  app.get("/api/ledger", (c) => {
    const tenantId = c.get("tenantId");
    return c.json({ ok: true, entries: store.getLedger(tenantId) });
  });

  app.post("/api/quote", async (c) => {
    const tenantId = c.get("tenantId");
    const raw = await c.req.json().catch(() => null);
    const parsed = quoteBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        { ok: false, code: "INVALID_REQUEST", message: "询价请求体格式无效。" },
        400,
      );
    }
    const res = store.createQuote({
      graph: parsed.data.graph as unknown as CanvasGraph,
      nodeIds: parsed.data.nodeIds,
      tenantId,
      enhanceSpecs: parsed.data.enhanceSpecs as Record<string, StandaloneEnhanceSpec> | undefined,
    });
    if (!res.ok) {
      const httpStatus =
        res.error.code === "EMPTY_BATCH" || res.error.code === "INVALID_NODE_OP" ? 400 : 422;
      return c.json({ ok: false, error: res.error }, httpStatus);
    }
    return c.json({ ok: true, quote: res.quote });
  });

  app.post("/api/approvals", async (c) => {
    const tenantId = c.get("tenantId");
    const raw = await c.req.json().catch(() => null);
    const parsed = approvalBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        { ok: false, code: "INVALID_REQUEST", message: "审批请求缺少有效的 quoteId。" },
        400,
      );
    }
    const res = store.approveQuote({
      quoteId: parsed.data.quoteId,
      tenantId,
      executionIntentId: parsed.data.executionIntentId,
    });
    if (!res.ok) {
      return c.json({ ok: false, error: res.error }, res.error.status as 400 | 403 | 410);
    }
    return c.json({ ok: true, approval: res.approval });
  });

  app.post("/api/batches", async (c) => {
    const tenantId = c.get("tenantId");
    const raw = await c.req.json().catch(() => null);
    const parsed = submitBatchBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        { ok: false, code: "INVALID_REQUEST", message: "批次提交请求格式无效或缺少幂等键。" },
        400,
      );
    }
    const res = store.submitBatch({
      graph: parsed.data.graph as unknown as CanvasGraph,
      tenantId,
      approvalId: parsed.data.approvalId,
      quoteToken: parsed.data.quoteToken,
      idempotencyKey: parsed.data.idempotencyKey,
      executionIntentId: parsed.data.executionIntentId,
      nodeIds: parsed.data.nodeIds,
      enhanceSpecs: parsed.data.enhanceSpecs as Record<string, StandaloneEnhanceSpec> | undefined,
      chaosMode: mode === "production" ? "normal" : (parsed.data.chaosMode as ChaosMode | undefined),
    });
    if (!res.ok) {
      const httpStatus = res.error.code === "RECEIPT_DROPPED_SIMULATED" ? 503 : res.error.status;
      return c.json({ ok: false, error: res.error }, httpStatus);
    }
    if (h3Client) {
      dispatchBatchToLiveH3(tenantId, parsed.data.graph as unknown as CanvasGraph, res.batch);
    }
    return c.json({ ok: true, batch: res.batch }, 201);
  });

  app.get("/api/batches/:batchId", (c) => {
    const tenantId = c.get("tenantId");
    const batchId = c.req.param("batchId");
    const batch = store.getBatch(tenantId, batchId);
    if (!batch) {
      return c.json({ ok: false, code: "BATCH_NOT_FOUND", message: "批次不存在或无权访问。" }, 404);
    }
    return c.json({ ok: true, batch });
  });

  app.post("/api/batches/:batchId/advance", async (c) => {
    if (!allowOfflineTestHelpers) {
      return c.json({ ok: false, code: "ROUTE_NOT_WHITELISTED", message: "接口未开放。" }, 404);
    }
    const tenantId = c.get("tenantId");
    const batchId = c.req.param("batchId");
    const raw = await c.req.json().catch(() => ({}));
    const parsed = advanceBodySchema.safeParse(raw);
    const batch = store.advanceBatch({
      tenantId,
      batchId,
      chaosModeOverride: parsed.success ? (parsed.data?.chaosModeOverride as ChaosMode | undefined) : undefined,
    });
    if (!batch) {
      return c.json({ ok: false, code: "BATCH_NOT_FOUND", message: "批次不存在或无权访问。" }, 404);
    }
    return c.json({ ok: true, batch });
  });

  app.post("/api/jobs/resolve", async (c) => {
    const tenantId = c.get("tenantId");
    const raw = await c.req.json().catch(() => null);
    const parsed = resolveBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, code: "INVALID_REQUEST", message: "核对请求格式无效。" }, 400);
    }
    const res = store.resolveByIdempotency({
      tenantId,
      op: parsed.data.op,
      idempotencyKey: parsed.data.idempotencyKey,
    });
    return c.json({ ok: true, ...res });
  });

  app.post("/api/merge/jobs", async (c) => {
    const tenantId = c.get("tenantId");
    const raw = await c.req.json().catch(() => null);
    const parsed = mergeBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, code: "INVALID_REQUEST", message: "合片请求参数无效或缺少幂等/意图标识。" }, 400);
    }
    const res = store.createMergeJob(tenantId, parsed.data);
    if (!res.ok) {
      return c.json({ ok: false, code: res.code, message: res.message }, res.status);
    }
    return c.json({ ok: true, job: res.job, replayed: res.replayed }, res.replayed ? 200 : 201);
  });

  app.get("/api/merge/jobs", (c) => {
    const tenantId = c.get("tenantId");
    return c.json({ ok: true, jobs: store.listMergeJobs(tenantId) });
  });

  app.get("/api/merge/jobs/:mergeJobId", (c) => {
    const tenantId = c.get("tenantId");
    const mergeJobId = c.req.param("mergeJobId");
    const job = store.getMergeJob(tenantId, mergeJobId);
    if (!job) {
      return c.json({ ok: false, code: "MERGE_JOB_NOT_FOUND", message: "合片任务不存在或无权访问。" }, 404);
    }
    return c.json({ ok: true, job });
  });

  // Strict BYOK SSRF-safe whitelist provider check (zero arbitrary URL proxy, zero key logging!)
  app.post("/api/providers/verify", async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = providerVerifyBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, code: "INVALID_REQUEST", message: "服务商检验参数无效。" }, 400);
    }
    if (parsed.data.customBaseUrl) {
      return c.json(
        {
          ok: false,
          code: "PROVIDER_NOT_WHITELISTED",
          message: "首版 BYOK 仅支持官方白名单服务商，禁止自定义或内网地址（防 SSRF）。",
        },
        403,
      );
    }
    const provider = WHITELISTED_LLM_PROVIDERS.find((p) => p.id === parsed.data.providerId);
    if (!provider) {
      return c.json(
        {
          ok: false,
          code: "PROVIDER_NOT_WHITELISTED",
          message: "所选模型服务商不在 BFF 白名单内。",
        },
        403,
      );
    }
    const inspected = inspectApiKeySafely(parsed.data.apiKey);
    if (!inspected.cleaned || inspected.cleaned.length < 8) {
      return c.json(
        {
          ok: false,
          code: "KEY_FORMAT_INVALID",
          maskedPreview: inspected.maskedPreview,
          confusableHints: inspected.confusableHints,
          message: "密钥格式无效或长度不足。",
        },
        400,
      );
    }
    return c.json({
      ok: true,
      mode,
      providerId: provider.id,
      providerLabel: provider.label,
      maskedPreview: inspected.maskedPreview,
      confusableHints: inspected.confusableHints,
      message: "离线白名单校验通过（未发起外网请求，未记录明文密钥）。",
    });
  });

  // Explicit reject-all fallback — NEVER proxy unknown routes!
  app.all("*", (c) =>
    c.json(
      {
        ok: false,
        code: "ROUTE_NOT_WHITELISTED",
        message: "请求的接口不在 Deer Studio BFF 显式白名单内。",
      },
      404,
    ),
  );

  return app;
}
