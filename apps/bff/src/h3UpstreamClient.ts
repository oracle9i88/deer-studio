import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { AspectRatio, EnhanceMode, GatewayCapabilities } from "@deer-studio/core";

export interface H3GatewayClientConfig {
  baseUrl: string;
  /** Default gateway Bearer key (NEVER logged or persisted to SQLite). */
  defaultApiKey?: string;
  /** Optional tenantId -> gateway Bearer key map for multi-tenant isolation. */
  tenantApiKeys?: Record<string, string>;
  /** Poll interval in milliseconds for async video status checks. */
  pollIntervalMs?: number;
  /** Per-job timeout in milliseconds. */
  timeoutMs?: number;
}

export interface H3SubmitVideoParams {
  tenantId: string;
  model: string;
  prompt: string;
  seconds: number;
  ratio: AspectRatio;
  resolution: "540p" | "768p" | "1080p";
  enhance: EnhanceMode;
  targetFps: 24 | 25;
  autoAntiBlur: boolean;
  lockFirstFrame: boolean;
  cleanAudioTail: boolean;
  grainStabilize: boolean;
  idempotencyKey: string;
  seed?: number;
  firstFrame?: string;
  lastFrame?: string;
  referenceImages?: string[];
}

export interface H3RemoteJob {
  id: string;
  status: string;
  route?: string;
  model?: string;
  upstream_id?: string;
  idempotency_key?: string;
  error?: { message?: string } | string;
  meta?: Record<string, unknown>;
}

/**
 * Live HTTP client bridging Deer Studio SQLite BFF -> MiniMax-H3 Omni Gateway v1.7.0.
 * Strictly avoids logging Authorization headers or raw API keys.
 */
export class H3UpstreamClient {
  private readonly baseUrl: string;
  private readonly defaultApiKey: string;
  private readonly tenantApiKeys: Record<string, string>;
  private readonly pollIntervalMs: number;
  private readonly timeoutMs: number;

  constructor(cfg: H3GatewayClientConfig) {
    this.baseUrl = cfg.baseUrl.replace(/\/+$/, "");
    this.defaultApiKey = cfg.defaultApiKey ?? "";
    this.tenantApiKeys = { ...(cfg.tenantApiKeys ?? {}) };
    this.pollIntervalMs = Math.max(250, cfg.pollIntervalMs ?? 1500);
    this.timeoutMs = Math.max(10_000, cfg.timeoutMs ?? 900_000);
  }

  private authHeaders(tenantId?: string): Record<string, string> {
    const key = (tenantId && this.tenantApiKeys[tenantId]) || this.defaultApiKey;
    return key ? { Authorization: `Bearer ${key}` } : {};
  }

  /** Fetches live `/v1/capabilities` from h3_omni_gateway_v170.py and maps into Deer Studio schema. */
  async fetchCapabilities(): Promise<GatewayCapabilities> {
    const res = await fetch(`${this.baseUrl}/v1/capabilities`, {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) {
      throw new Error(`H3 gateway /v1/capabilities failed (HTTP ${res.status})`);
    }
    const raw = (await res.json()) as {
      version?: string;
      price_version?: string;
      routes?: Record<string, boolean>;
      v170_features?: {
        enabled?: boolean;
        clean_audio_kv_tail?: boolean;
        early_blend_f0_pin?: boolean;
        ref2va_multi_ref?: boolean;
        signage_text_r1_guard?: boolean;
        grain_stabilize?: boolean;
      };
      enhance?: {
        enabled?: boolean;
        model_name?: string;
        max_upload_mib?: number;
        verified_ratios?: AspectRatio[];
      };
    };

    return {
      version: raw.version ?? "1.7.0",
      priceVersion: raw.price_version ?? "2026-12-28.v1.7.0",
      routes: {
        fast: Boolean(raw.routes?.fast),
        cinema: Boolean(raw.routes?.cinema),
        looped: Boolean(raw.routes?.looped),
        omni: Boolean(raw.routes?.omni),
        ref: Boolean(raw.routes?.ref),
      },
      v170Features: raw.v170_features
        ? {
            enabled: Boolean(raw.v170_features.enabled),
            cleanAudioKvTail: Boolean(raw.v170_features.clean_audio_kv_tail),
            earlyBlendF0Pin: Boolean(raw.v170_features.early_blend_f0_pin),
            ref2vaMultiRef: Boolean(raw.v170_features.ref2va_multi_ref),
            signageTextR1Guard: Boolean(raw.v170_features.signage_text_r1_guard),
            grainStabilize: Boolean(raw.v170_features.grain_stabilize),
          }
        : undefined,
      disallowedCombinations: [
        {
          code: "DISALLOWED_REF_PLUS_FL2VA",
          reason: "暂不支持主体参考(ref)与首尾帧(FL2VA)同时混传，请仅保留一种参考输入。",
        },
      ],
      enhance: {
        enabled: Boolean(raw.enhance?.enabled),
        modelName: raw.enhance?.model_name ?? "SeedVR2-7B-Sharp",
        maxUploadMiB: Number(raw.enhance?.max_upload_mib ?? 50),
        verifiedRatios: raw.enhance?.verified_ratios ?? ["16:9"],
      },
      artifactTtlHours: 72,
    };
  }

  async submitVideo(params: H3SubmitVideoParams): Promise<H3RemoteJob> {
    const body: Record<string, unknown> = {
      model: params.model,
      prompt: params.prompt,
      seconds: params.seconds,
      ratio: params.ratio,
      resolution: params.resolution,
      enhance: params.enhance,
      target_fps: params.targetFps,
      auto_antiblur: params.autoAntiBlur,
      lock_first_frame: params.lockFirstFrame,
      clean_audio_tail: params.cleanAudioTail,
      grain_stabilize: params.grainStabilize,
      idempotency_key: params.idempotencyKey,
    };
    if (params.seed !== undefined) body.seed = params.seed;
    if (params.firstFrame) body.first_frame = params.firstFrame;
    if (params.lastFrame) body.last_frame = params.lastFrame;
    if (params.referenceImages && params.referenceImages.length > 0) {
      body.reference_images = params.referenceImages;
    }

    const res = await fetch(`${this.baseUrl}/v1/videos`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...this.authHeaders(params.tenantId),
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      throw new Error(`H3 gateway submit failed (HTTP ${res.status}): ${txt.slice(0, 300)}`);
    }
    return (await res.json()) as H3RemoteJob;
  }

  async resolveByIdempotency(
    tenantId: string,
    idempotencyKey: string,
  ): Promise<{ found: boolean; job: H3RemoteJob | null }> {
    const res = await fetch(`${this.baseUrl}/v1/videos/resolve`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...this.authHeaders(tenantId),
      },
      body: JSON.stringify({ idempotency_key: idempotencyKey }),
    });
    if (!res.ok) {
      throw new Error(`H3 gateway /v1/videos/resolve failed (HTTP ${res.status})`);
    }
    return (await res.json()) as { found: boolean; job: H3RemoteJob | null };
  }

  async waitForVideoCompletion(tenantId: string, remoteJobId: string): Promise<H3RemoteJob> {
    const deadline = Date.now() + this.timeoutMs;
    while (Date.now() < deadline) {
      const res = await fetch(`${this.baseUrl}/v1/videos/${encodeURIComponent(remoteJobId)}`, {
        headers: this.authHeaders(tenantId),
      });
      if (!res.ok) {
        throw new Error(`H3 gateway status check failed (HTTP ${res.status})`);
      }
      const job = (await res.json()) as H3RemoteJob;
      if (job.status === "completed") return job;
      if (job.status === "failed" || job.status === "cancelled" || job.status === "error") {
        const msg = typeof job.error === "string" ? job.error : job.error?.message ?? "unknown error";
        throw new Error(`H3 upstream generation failed: ${msg}`);
      }
      await new Promise((resolve) => setTimeout(resolve, this.pollIntervalMs));
    }
    throw new Error(`H3 upstream generation timed out after ${Math.round(this.timeoutMs / 1000)}s`);
  }

  async downloadVideoToFile(tenantId: string, remoteJobId: string, destPath: string): Promise<number> {
    const res = await fetch(`${this.baseUrl}/v1/videos/${encodeURIComponent(remoteJobId)}/content`, {
      headers: this.authHeaders(tenantId),
    });
    if (!res.ok) {
      throw new Error(`H3 gateway content download failed (HTTP ${res.status})`);
    }
    const buf = new Uint8Array(await res.arrayBuffer());
    mkdirSync(dirname(destPath), { recursive: true });
    writeFileSync(destPath, buf);
    return buf.byteLength;
  }

  async generateImageToFile(params: {
    tenantId: string;
    prompt: string;
    ratio: AspectRatio;
    seed?: number;
    referenceImage?: string;
    destPath: string;
  }): Promise<number> {
    const res = await fetch(`${this.baseUrl}/v1/images/generations`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...this.authHeaders(params.tenantId),
      },
      body: JSON.stringify({
        model: "minimax-h3-image",
        prompt: params.prompt,
        ratio: params.ratio,
        seed: params.seed,
        reference_image: params.referenceImage,
        response_format: "png",
      }),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      throw new Error(`H3 gateway image generation failed (HTTP ${res.status}): ${txt.slice(0, 300)}`);
    }
    const buf = new Uint8Array(await res.arrayBuffer());
    mkdirSync(dirname(params.destPath), { recursive: true });
    writeFileSync(params.destPath, buf);
    return buf.byteLength;
  }
}
