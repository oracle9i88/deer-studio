import { mkdirSync, renameSync, rmSync } from "node:fs";
import { open } from "node:fs/promises";
import { dirname } from "node:path";
import type { AspectRatio, EnhanceMode, GatewayCapabilities } from "@deer-studio/core";

export interface H3GatewayClientConfig {
  baseUrl: string;
  /** Gateway Bearer key (NEVER logged or persisted to SQLite). */
  apiKey?: string;
  /** Poll interval in milliseconds for async video status checks. */
  pollIntervalMs?: number;
  /** How long one video job may take before it is failed, in milliseconds. */
  jobTimeoutMs?: number;
  /** Timeout for a single JSON request to the gateway, in milliseconds. */
  requestTimeoutMs?: number;
  /** Timeout for a single media download, in milliseconds. */
  downloadTimeoutMs?: number;
  /** Consecutive transient poll failures (network, 429, 5xx) tolerated before a job fails. */
  maxTransientPollErrors?: number;
  maxVideoBytes?: number;
  maxImageBytes?: number;
}

export interface H3SubmitVideoParams {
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
  /** Images are sent inline as `data:` URLs read from BFF-owned artifacts, never client URLs. */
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

/** Upstream job ids end up in URLs and logs; accept only plain identifiers. */
const REMOTE_JOB_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

export function isValidRemoteJobId(id: unknown): id is string {
  return typeof id === "string" && REMOTE_JOB_ID_RE.test(id);
}

/** Thrown for failures worth retrying (network errors, timeouts, 429, 5xx). */
export class H3TransientError extends Error {}

const VALID_RATIOS: AspectRatio[] = ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Live HTTP client bridging the Deer Studio BFF -> MiniMax-H3 Omni Gateway v1.7.0.
 * Every request has a timeout, downloads are streamed to disk with a size cap, and
 * Authorization headers or API keys are never logged.
 */
export class H3UpstreamClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly pollIntervalMs: number;
  private readonly jobTimeoutMs: number;
  private readonly requestTimeoutMs: number;
  private readonly downloadTimeoutMs: number;
  private readonly maxTransientPollErrors: number;
  readonly maxVideoBytes: number;
  readonly maxImageBytes: number;

  constructor(cfg: H3GatewayClientConfig) {
    this.baseUrl = cfg.baseUrl.replace(/\/+$/, "");
    this.apiKey = cfg.apiKey ?? "";
    this.pollIntervalMs = Math.max(20, cfg.pollIntervalMs ?? 1500);
    this.jobTimeoutMs = Math.max(1_000, cfg.jobTimeoutMs ?? 900_000);
    this.requestTimeoutMs = Math.max(100, cfg.requestTimeoutMs ?? 30_000);
    this.downloadTimeoutMs = Math.max(1_000, cfg.downloadTimeoutMs ?? 600_000);
    this.maxTransientPollErrors = Math.max(1, cfg.maxTransientPollErrors ?? 8);
    this.maxVideoBytes = cfg.maxVideoBytes ?? 2 * 1024 * 1024 * 1024;
    this.maxImageBytes = cfg.maxImageBytes ?? 64 * 1024 * 1024;
  }

  private authHeaders(): Record<string, string> {
    return this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {};
  }

  /** fetch with a timeout; network errors and timeouts become H3TransientError. */
  private async send(path: string, init: RequestInit, timeoutMs = this.requestTimeoutMs): Promise<Response> {
    try {
      return await fetch(`${this.baseUrl}${path}`, {
        ...init,
        headers: { ...this.authHeaders(), ...(init.headers as Record<string, string> | undefined) },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      const name = err instanceof Error ? err.name : "";
      const reason = name === "TimeoutError" || name === "AbortError" ? `timed out after ${timeoutMs}ms` : "network error";
      throw new H3TransientError(`H3 gateway ${path} ${reason}`);
    }
  }

  private static async failure(res: Response, what: string): Promise<Error> {
    const txt = await res.text().catch(() => "");
    const msg = `H3 gateway ${what} failed (HTTP ${res.status})${txt ? `: ${txt.slice(0, 300)}` : ""}`;
    return res.status === 429 || res.status >= 500 ? new H3TransientError(msg) : new Error(msg);
  }

  /**
   * Fetches live `/v1/capabilities` and maps it into the Deer Studio schema. Throws when the
   * response is unusable, so callers keep their fail-closed capabilities instead of guessing.
   */
  async fetchCapabilities(): Promise<GatewayCapabilities> {
    const res = await this.send("/v1/capabilities", { headers: { Accept: "application/json" } });
    if (!res.ok) throw await H3UpstreamClient.failure(res, "/v1/capabilities");
    const raw = (await res.json().catch(() => null)) as {
      version?: unknown;
      routes?: Record<string, unknown>;
      v170_features?: Record<string, unknown>;
      enhance?: {
        enabled?: unknown;
        model_name?: unknown;
        max_upload_mib?: unknown;
        verified_ratios?: unknown;
      };
    } | null;
    if (!raw || typeof raw !== "object" || !raw.routes || typeof raw.routes !== "object") {
      throw new Error("H3 gateway /v1/capabilities returned no route table");
    }
    const routes = raw.routes;
    const f = raw.v170_features;
    const verifiedRatios = Array.isArray(raw.enhance?.verified_ratios)
      ? (raw.enhance!.verified_ratios as unknown[]).filter((r): r is AspectRatio => VALID_RATIOS.includes(r as AspectRatio))
      : [];

    return {
      version: typeof raw.version === "string" ? raw.version : "unknown",
      routes: {
        fast: routes.fast === true,
        cinema: routes.cinema === true,
        looped: routes.looped === true,
        omni: routes.omni === true,
        ref: routes.ref === true,
      },
      v170Features: f
        ? {
            enabled: f.enabled === true,
            cleanAudioKvTail: f.clean_audio_kv_tail === true,
            earlyBlendF0Pin: f.early_blend_f0_pin === true,
            ref2vaMultiRef: f.ref2va_multi_ref === true,
            signageTextR1Guard: f.signage_text_r1_guard === true,
            grainStabilize: f.grain_stabilize === true,
          }
        : undefined,
      disallowedCombinations: [
        {
          code: "DISALLOWED_REF_PLUS_FL2VA",
          reason: "暂不支持主体参考(ref)与首尾帧(FL2VA)同时混传，请仅保留一种参考输入。",
        },
      ],
      enhance: {
        enabled: raw.enhance?.enabled === true,
        modelName: typeof raw.enhance?.model_name === "string" ? raw.enhance.model_name : "SeedVR2-7B-Sharp",
        maxUploadMiB: Number.isFinite(Number(raw.enhance?.max_upload_mib)) ? Number(raw.enhance?.max_upload_mib) : 50,
        verifiedRatios,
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

    const res = await this.send("/v1/videos", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw await H3UpstreamClient.failure(res, "submit");
    const job = (await res.json().catch(() => null)) as H3RemoteJob | null;
    if (!job || !isValidRemoteJobId(job.id)) {
      throw new Error("H3 gateway submit returned an invalid job id");
    }
    return job;
  }

  async resolveByIdempotency(idempotencyKey: string): Promise<{ found: boolean; job: H3RemoteJob | null }> {
    const res = await this.send("/v1/videos/resolve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idempotency_key: idempotencyKey }),
    });
    if (!res.ok) throw await H3UpstreamClient.failure(res, "/v1/videos/resolve");
    const data = (await res.json().catch(() => null)) as { found?: unknown; job?: H3RemoteJob | null } | null;
    if (!data || data.found !== true || !data.job) return { found: false, job: null };
    if (!isValidRemoteJobId(data.job.id)) throw new Error("H3 gateway resolve returned an invalid job id");
    return { found: true, job: data.job };
  }

  /**
   * Polls until the job completes. Transient failures (network, timeout, 429, 5xx) are retried
   * with backoff up to `maxTransientPollErrors` in a row; a definite upstream failure throws at once.
   */
  async waitForVideoCompletion(remoteJobId: string): Promise<H3RemoteJob> {
    if (!isValidRemoteJobId(remoteJobId)) throw new Error("invalid remote job id");
    const deadline = Date.now() + this.jobTimeoutMs;
    let transientErrors = 0;
    while (Date.now() < deadline) {
      try {
        const res = await this.send(`/v1/videos/${encodeURIComponent(remoteJobId)}`, {});
        if (!res.ok) throw await H3UpstreamClient.failure(res, "status check");
        const job = (await res.json().catch(() => null)) as H3RemoteJob | null;
        if (!job || typeof job.status !== "string") throw new H3TransientError("H3 gateway status check returned no status");
        transientErrors = 0;
        if (job.status === "completed") return job;
        if (job.status === "failed" || job.status === "cancelled" || job.status === "error") {
          const msg = typeof job.error === "string" ? job.error : job.error?.message ?? "unknown error";
          throw new Error(`H3 upstream generation failed: ${msg}`);
        }
        await sleep(this.pollIntervalMs);
      } catch (err) {
        if (!(err instanceof H3TransientError)) throw err;
        transientErrors += 1;
        if (transientErrors >= this.maxTransientPollErrors) {
          throw new Error(`${err.message} (${transientErrors} consecutive failures)`);
        }
        await sleep(Math.min(30_000, this.pollIntervalMs * 2 ** transientErrors));
      }
    }
    throw new Error(`H3 upstream generation timed out after ${Math.round(this.jobTimeoutMs / 1000)}s`);
  }

  async downloadVideoToFile(remoteJobId: string, destPath: string): Promise<number> {
    if (!isValidRemoteJobId(remoteJobId)) throw new Error("invalid remote job id");
    const res = await this.send(`/v1/videos/${encodeURIComponent(remoteJobId)}/content`, {}, this.downloadTimeoutMs);
    if (!res.ok) throw await H3UpstreamClient.failure(res, "content download");
    return streamResponseToFile(res, destPath, this.maxVideoBytes);
  }

  async generateImageToFile(params: {
    prompt: string;
    ratio: AspectRatio;
    seed?: number;
    referenceImage?: string;
    destPath: string;
  }): Promise<number> {
    const res = await this.send(
      "/v1/images/generations",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "minimax-h3-image",
          prompt: params.prompt,
          ratio: params.ratio,
          seed: params.seed,
          reference_image: params.referenceImage,
          response_format: "png",
        }),
      },
      this.downloadTimeoutMs,
    );
    if (!res.ok) throw await H3UpstreamClient.failure(res, "image generation");
    return streamResponseToFile(res, params.destPath, this.maxImageBytes);
  }
}

/**
 * Streams a response body to `destPath` through a `.part` file, refusing bodies over `maxBytes`
 * (checked against Content-Length first, then against the bytes actually received).
 */
export async function streamResponseToFile(res: Response, destPath: string, maxBytes: number): Promise<number> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`upstream file is larger than the ${maxBytes}-byte limit`);
  }
  if (!res.body) throw new Error("upstream response has no body");
  mkdirSync(dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.part`;
  const fh = await open(tmpPath, "w");
  let total = 0;
  try {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`upstream file is larger than the ${maxBytes}-byte limit`);
      }
      await fh.write(value);
    }
    await fh.close();
    if (total === 0) throw new Error("upstream returned an empty file");
    renameSync(tmpPath, destPath);
    return total;
  } catch (err) {
    await fh.close().catch(() => {});
    rmSync(tmpPath, { force: true });
    throw err;
  }
}
