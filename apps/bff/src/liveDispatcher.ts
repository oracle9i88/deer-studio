import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type {
  CanvasGraph,
  ImageNodeConfig,
  PlannedJob,
  SubmitBatchError,
  VideoNodeConfig,
} from "@deer-studio/core";
import { H3UpstreamClient, isValidRemoteJobId } from "./h3UpstreamClient";
import type { LiveJobSpec, LiveSpecBuilder, SqliteStudioStore, UnfinishedLiveJob } from "./store";

/** Largest BFF-owned image sent upstream as a first/last frame or reference. */
export const MAX_INPUT_IMAGE_BYTES = 20 * 1024 * 1024;

const ARTIFACT_URL_RE = /^\/api\/artifacts\/([A-Za-z0-9_.-]{1,128})\/content(?:\?.*)?$/;

/** Extracts the artifact id from a BFF artifact URL, or null for any other URL. */
export function artifactIdFromPreviewUrl(url: string | undefined): string | null {
  if (!url) return null;
  const m = ARTIFACT_URL_RE.exec(url);
  return m ? m[1]! : null;
}

export interface LiveDispatcherOptions {
  store: SqliteStudioStore;
  h3Client: H3UpstreamClient;
  artifactRootDir: string;
  /** Builds the URL the web app uses to display an artifact. */
  artifactUrl: (artifactId: string) => string;
  maxConcurrentJobs?: number;
  log?: (msg: string) => void;
}

/**
 * Runs live H3 jobs that the store has accepted. Jobs are read back from SQLite, so a BFF
 * restart resumes them: a submitted video is polled again by its remote id (or found through the
 * gateway's idempotency lookup) rather than submitted twice.
 */
export class LiveDispatcher {
  private readonly store: SqliteStudioStore;
  private readonly h3: H3UpstreamClient;
  private readonly root: string;
  private readonly artifactUrl: (artifactId: string) => string;
  private readonly maxConcurrent: number;
  private readonly log: (msg: string) => void;
  private readonly active = new Map<string, Promise<void>>();

  constructor(opts: LiveDispatcherOptions) {
    this.store = opts.store;
    this.h3 = opts.h3Client;
    this.root = opts.artifactRootDir;
    this.artifactUrl = opts.artifactUrl;
    this.maxConcurrent = Math.max(1, opts.maxConcurrentJobs ?? 4);
    this.log = opts.log ?? (() => {});
  }

  /** Returns a spec builder bound to the submitted graph, for `store.submitBatch`. */
  specBuilderFor(graph: CanvasGraph): LiveSpecBuilder {
    return (item) => this.buildSpec(graph, item);
  }

  private inputImageError(item: PlannedJob, what: string): { ok: false; error: SubmitBatchError } {
    return {
      ok: false,
      error: {
        status: 422,
        code: "INPUT_IMAGE_UNAVAILABLE",
        nodeId: item.nodeId,
        message: `节点「${item.nodeTitle}」的${what}不是本服务生成的图片，实机网关无法读取；请先在本服务上生成该图片后再试。`,
      },
    };
  }

  /** Resolves a connected image node to a BFF-owned image artifact with a file on disk. */
  private resolveInputImage(graph: CanvasGraph, sourceNodeId: string): string | null {
    const src = graph.nodes.find((n) => n.id === sourceNodeId);
    const artifactId = artifactIdFromPreviewUrl(src?.previewUrl);
    if (!artifactId) return null;
    const art = this.store.getArtifact(artifactId);
    if (!art || art.mediaKind !== "image" || !art.filePath) return null;
    return artifactId;
  }

  buildSpec(graph: CanvasGraph, item: PlannedJob): { ok: true; spec: LiveJobSpec } | { ok: false; error: SubmitBatchError } {
    const node = graph.nodes.find((n) => n.id === item.nodeId);
    if (!node || (item.op !== "video" && item.op !== "image")) {
      return {
        ok: false,
        error: {
          status: 422,
          code: "ROUTE_UNAVAILABLE",
          nodeId: item.nodeId,
          message: `实机网关暂不支持「${item.nodeTitle}」的${item.op === "merge" ? "合片" : "单独精修"}任务。`,
        },
      };
    }
    const incoming = graph.edges.filter((e) => e.target === node.id);

    if (item.op === "image") {
      const cfg = node.config as ImageNodeConfig;
      const refEdge = incoming.find((e) => e.targetHandle === "reference");
      let referenceArtifactId: string | undefined;
      if (refEdge) {
        referenceArtifactId = this.resolveInputImage(graph, refEdge.source) ?? undefined;
        if (!referenceArtifactId) return this.inputImageError(item, "参考图");
      }
      return { ok: true, spec: { kind: "image", prompt: cfg.prompt, ratio: cfg.ratio, seed: cfg.seed, referenceArtifactId } };
    }

    const cfg = node.config as VideoNodeConfig;
    let firstFrameArtifactId: string | undefined;
    let lastFrameArtifactId: string | undefined;
    const referenceArtifactIds: string[] = [];
    for (const edge of [...incoming].sort((a, b) => a.id.localeCompare(b.id))) {
      if (edge.targetHandle !== "firstFrame" && edge.targetHandle !== "lastFrame" && edge.targetHandle !== "reference") {
        continue;
      }
      const artifactId = this.resolveInputImage(graph, edge.source);
      const label = edge.targetHandle === "firstFrame" ? "首帧" : edge.targetHandle === "lastFrame" ? "尾帧" : "参考图";
      if (!artifactId) return this.inputImageError(item, label);
      if (edge.targetHandle === "firstFrame") firstFrameArtifactId = artifactId;
      else if (edge.targetHandle === "lastFrame") lastFrameArtifactId = artifactId;
      else referenceArtifactIds.push(artifactId);
    }
    return {
      ok: true,
      spec: {
        kind: "video",
        model: item.resolvedModel,
        prompt: cfg.prompt,
        seconds: item.durationSec ?? cfg.seconds,
        ratio: cfg.ratio,
        resolution: cfg.resolution,
        enhance: cfg.inlineEnhance,
        targetFps: cfg.targetFps,
        autoAntiBlur: cfg.autoAntiBlur,
        lockFirstFrame: cfg.lockFirstFrame ?? true,
        cleanAudioTail: cfg.cleanAudioTail ?? true,
        grainStabilize: cfg.grainStabilize ?? true,
        seed: cfg.seed,
        firstFrameArtifactId,
        lastFrameArtifactId,
        referenceArtifactIds: referenceArtifactIds.length > 0 ? referenceArtifactIds : undefined,
      },
    };
  }

  /** Reads a BFF-owned image artifact as a data URL for the upstream request. */
  private imageDataUrl(artifactId: string): string {
    const art = this.store.getArtifact(artifactId);
    if (!art || art.mediaKind !== "image" || !art.filePath) {
      throw new Error(`输入图片 ${artifactId} 已不可用`);
    }
    const path = join(this.root, art.filePath);
    if (statSync(path).size > MAX_INPUT_IMAGE_BYTES) {
      throw new Error(`输入图片 ${artifactId} 超过 ${MAX_INPUT_IMAGE_BYTES / 1024 / 1024} MB 上限`);
    }
    return `data:image/png;base64,${readFileSync(path).toString("base64")}`;
  }

  /** Starts unfinished live jobs, up to the concurrency cap. Safe to call repeatedly. */
  kick(): void {
    let unfinished: UnfinishedLiveJob[];
    try {
      unfinished = this.store.listUnfinishedLiveJobs();
    } catch (err) {
      // The store may already be closed during shutdown.
      this.log(`[deer-studio-bff] live dispatch skipped: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    for (const job of unfinished) {
      if (this.active.size >= this.maxConcurrent) return;
      if (this.active.has(job.jobId)) continue;
      const run = this.runJob(job)
        .catch((err) => {
          const message = err instanceof Error ? err.message : String(err);
          try {
            this.store.failLiveJob({ jobId: job.jobId, errorMessage: message });
          } catch {
            // Store closed during shutdown: the job stays unfinished and resumes on the next start.
          }
          this.log(`[deer-studio-bff] live job ${job.jobId} failed: ${message}`);
        })
        .finally(() => {
          this.active.delete(job.jobId);
          this.kick();
        });
      this.active.set(job.jobId, run);
    }
  }

  /** Resolves once every job started so far has finished (used by tests and shutdown). */
  async idle(): Promise<void> {
    while (this.active.size > 0) {
      await Promise.allSettled([...this.active.values()]);
    }
  }

  private async runJob(job: UnfinishedLiveJob): Promise<void> {
    const spec = job.spec;
    if (spec.kind === "image") {
      this.store.markLiveJobRunning(job.jobId, null);
      const artifactId = `art_img_${job.jobId}`;
      const filePath = `${artifactId}.png`;
      await this.h3.generateImageToFile({
        prompt: spec.prompt,
        ratio: spec.ratio,
        seed: spec.seed,
        referenceImage: spec.referenceArtifactId ? this.imageDataUrl(spec.referenceArtifactId) : undefined,
        destPath: join(this.root, filePath),
      });
      this.store.completeLiveJob({
        jobId: job.jobId,
        upstreamId: `img_${job.jobId}`,
        artifactId,
        mediaKind: "image",
        filePath,
        previewUrl: this.artifactUrl(artifactId),
      });
      return;
    }

    let remoteJobId = job.remoteJobId;
    if (!remoteJobId) {
      // After a restart the gateway may already hold this job: look it up before submitting.
      const prior = await this.h3.resolveByIdempotency(job.jobId).catch(() => ({ found: false, job: null }));
      remoteJobId = prior.found && prior.job ? prior.job.id : null;
    }
    if (!remoteJobId) {
      const submitted = await this.h3.submitVideo({
        model: spec.model,
        prompt: spec.prompt,
        seconds: spec.seconds,
        ratio: spec.ratio,
        resolution: spec.resolution,
        enhance: spec.enhance,
        targetFps: spec.targetFps,
        autoAntiBlur: spec.autoAntiBlur,
        lockFirstFrame: spec.lockFirstFrame,
        cleanAudioTail: spec.cleanAudioTail,
        grainStabilize: spec.grainStabilize,
        idempotencyKey: job.jobId,
        seed: spec.seed,
        firstFrame: spec.firstFrameArtifactId ? this.imageDataUrl(spec.firstFrameArtifactId) : undefined,
        lastFrame: spec.lastFrameArtifactId ? this.imageDataUrl(spec.lastFrameArtifactId) : undefined,
        referenceImages: spec.referenceArtifactIds?.map((id) => this.imageDataUrl(id)),
      });
      remoteJobId = submitted.id;
    }
    if (!isValidRemoteJobId(remoteJobId)) throw new Error("H3 gateway returned an invalid job id");
    this.store.markLiveJobRunning(job.jobId, remoteJobId);

    const completed = await this.h3.waitForVideoCompletion(remoteJobId);
    // Our own job id names the file; the upstream id never reaches the filesystem.
    const artifactId = `art_vid_${job.jobId}`;
    const filePath = `${artifactId}.mp4`;
    await this.h3.downloadVideoToFile(completed.id && isValidRemoteJobId(completed.id) ? completed.id : remoteJobId, join(this.root, filePath));
    this.store.completeLiveJob({
      jobId: job.jobId,
      upstreamId: remoteJobId,
      artifactId,
      mediaKind: "video",
      filePath,
      previewUrl: this.artifactUrl(artifactId),
    });
  }
}
