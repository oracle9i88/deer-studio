export const GRAPH_SCHEMA_VERSION = 1 as const;

export type PortKind = "text" | "image" | "audio" | "video" | "camera";

export type TargetHandle =
  | "prompt"
  | "camera"
  | "reference"
  | "firstFrame"
  | "lastFrame"
  | "sourceAudio"
  | "clips"
  | "music";

export type StudioNodeKind =
  | "asset"
  | "script"
  | "camera"
  | "image"
  | "video"
  | "master";

export type ProductionStage =
  | "outline"
  | "style"
  | "grid"
  | "keyframe"
  | "video"
  | "master";

export type AspectRatio = "16:9" | "9:16" | "1:1" | "4:3" | "3:4" | "21:9";
export type VideoTier = "fast" | "cinema" | "looped" | "ref" | "omni";
export type EnhanceMode = "none" | "1080p_master" | "2k" | "4k";
export type ArtifactVariant = "orig" | "enhanced";

export type RunStatus =
  | "submitting"
  | "unknown"
  | "queued"
  | "running"
  | "downloading"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "expired";

export interface AssetNodeConfig {
  mediaKind: "image" | "audio" | "video" | "note";
  noteText?: string;
  assetId?: string;
  fileName?: string;
  durationSec?: number;
  width?: number;
  height?: number;
}

export interface ScriptNodeConfig {
  summary: string;
  characters: Array<{ id: string; name: string; visualTraits: string }>;
  shots: Array<{
    index: number;
    title: string;
    prompt: string;
    durationSec: number;
    characterIds: string[];
  }>;
}

export interface CameraNodeConfig {
  body: string;
  lens: string;
  focalLength: string;
  aperture: string;
  framing: string;
  movement: string;
  lighting: string;
  customSuffix: string;
}

export interface GridCellMeta {
  cellIndex: number; // 0..3 for 2x2
  title: string;
  prompt: string;
  selected: boolean;
  referenceNodeAliases: string[];
}

export interface ImageNodeConfig {
  prompt: string;
  ratio: AspectRatio;
  size: "1K" | "2K";
  isGrid: boolean;
  gridLayout?: "2x2";
  gridCells?: GridCellMeta[];
  seed?: number;
  /** Optional camera prompt override; when unset, upstream camera node compiles automatically. */
  cameraOverride?: string;
}

export interface VideoNodeConfig {
  prompt: string;
  requestedTier: VideoTier;
  seconds: number; // 4..15 (or <=30 for fast 540p)
  ratio: AspectRatio;
  resolution: "540p" | "768p" | "1080p";
  inlineEnhance: EnhanceMode;
  targetFps: 24 | 25;
  autoAntiBlur: boolean;
  /** v1.7.0 Early-Blend F0-Pin single-frame I2V lock (default true when firstFrame connected). */
  lockFirstFrame?: boolean;
  /** v1.7.0 Phase-2 Clean-Audio KV Tail (-48 dB studio floor, default true). */
  cleanAudioTail?: boolean;
  /** v1.7.0 Zero-blur temporal HF micro-grain stabilizer (default true). */
  grainStabilize?: boolean;
  seed?: number;
}

export interface MasterNodeConfig {
  targetFps: 24 | 25;
  enhanceMode: EnhanceMode;
  defaultTransitionSec: number;
}

export type NodeConfigByKind = {
  asset: AssetNodeConfig;
  script: ScriptNodeConfig;
  camera: CameraNodeConfig;
  image: ImageNodeConfig;
  video: VideoNodeConfig;
  master: MasterNodeConfig;
};

export interface CanvasNode<K extends StudioNodeKind = StudioNodeKind> {
  id: string;
  alias: string;
  kind: K;
  title: string;
  stage?: ProductionStage;
  groupId?: string;
  position: { x: number; y: number };
  config: NodeConfigByKind[K];
  /** Tracks the latest succeeded run that defines the node's active display outputs. */
  activeRunId?: string;
  /** Preview poster URL or assetId (never mounts <video> directly inside canvas nodes). */
  previewUrl?: string;
  enhancedPreviewUrl?: string;
  updatedAt: number;
}

export interface CanvasEdge {
  id: string;
  source: string;
  sourceHandle: PortKind;
  target: string;
  targetHandle: TargetHandle;
  order?: number;
}

/**
 * Editable timeline clip; supports referencing the SAME source artifact multiple times
 * with independent clipId and trim ranges.
 */
export interface TimelineClip {
  clipId: string;
  sourceNodeId: string;
  artifactId?: string;
  artifactVariant: ArtifactVariant;
  label: string;
  trimStartSec: number;
  trimEndSec: number;
  order: number;
  transitionAfter: {
    type: "cut" | "xfade";
    durationSec: number;
  };
}

/**
 * Single audio track in M1 to match the merge backend 1-to-1 (never silently drops extra tracks).
 */
export interface TimelineAudioTrack {
  trackId: string;
  sourceNodeId?: string;
  assetId?: string;
  label: string;
  startSec: number;
  endSec?: number;
  volume: number; // 0..1
}

export interface ProjectTimeline {
  clips: TimelineClip[];
  audioTrack: TimelineAudioTrack | null;
}

export interface CanvasGraph {
  schemaVersion: typeof GRAPH_SCHEMA_VERSION;
  projectId: string;
  title: string;
  /** Increments on ANY graph change (including layout). */
  revision: number;
  /** Increments ONLY when creative content, edges, or timeline change (never on pure x/y drag). */
  contentRevision: number;
  /** Increments on viewport or node x/y position changes. */
  layoutRevision: number;
  viewport: { x: number; y: number; zoom: number };
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  timeline: ProjectTimeline;
  createdAt: number;
  updatedAt: number;
}

export interface MediaArtifactMeta {
  artifactId: string;
  ownerTenantId: string;
  nodeId?: string;
  runId?: string;
  variant: ArtifactVariant;
  mediaKind: "image" | "video" | "audio";
  mimeType: string;
  fileName: string;
  bytes: number;
  sha256: string;
  width?: number;
  height?: number;
  durationSec?: number;
  fps?: number;
  modelName?: string;
  pinned: boolean; // Pinned originals / inputs / unbacked-up masters cannot be LRU-evicted
  localUrl?: string;
  createdAt: number;
}

export interface FeeReservation {
  reservationId: string;
  feeKind: "image" | "video_base" | "enhance" | "merge";
  weightedMs: number;
  phase: "reserved" | "settled" | "released";
  settledAt?: number;
  releasedAt?: number;
}

export interface NodeRun {
  runId: string;
  nodeId: string;
  nodeAlias: string;
  op: "image" | "video" | "enhance" | "merge";
  intentId: string;
  idempotencyKey: string;
  batchId?: string;
  approvalId?: string;
  tenantId: string;
  /** Deterministic content digest of node config + upstream outputs at submission time. */
  inputDigest: string;
  /** Graph contentRevision at submission time. */
  inputRevision: number;
  resolvedRoute: string;
  resolvedModel: string;
  quotedWeightedMs: number;
  reservations: FeeReservation[];
  remoteJobId?: string;
  upstreamId?: string;
  status: RunStatus;
  progress: number; // 0..100
  artifactIds: { orig?: string; enhanced?: string };
  previewUrls?: { orig?: string; enhanced?: string };
  error?: string;
  staleReason?: string;
  createdAt: number;
  updatedAt: number;
}

export interface GatewayCapabilities {
  version: string;
  routes: {
    fast: boolean;
    cinema: boolean;
    looped?: boolean;
    omni: boolean;
    ref: boolean;
  };
  v170Features?: {
    enabled: boolean;
    cleanAudioKvTail: boolean;
    earlyBlendF0Pin: boolean;
    ref2vaMultiRef: boolean;
    signageTextR1Guard: boolean;
    grainStabilize: boolean;
  };
  disallowedCombinations: Array<{
    code: string;
    reason: string;
  }>;
  enhance: {
    enabled: boolean;
    modelName: string;
    maxUploadMiB: number;
    verifiedRatios: AspectRatio[];
  };
  artifactTtlHours: number;
  priceVersion: string;
}

export const PORT_COMPATIBILITY: Record<TargetHandle, PortKind> = {
  prompt: "text",
  camera: "camera",
  reference: "image",
  firstFrame: "image",
  lastFrame: "image",
  sourceAudio: "audio",
  clips: "video",
  music: "audio",
};

export const TARGET_HANDLE_MAX_INPUTS: Record<TargetHandle, number> = {
  prompt: 1,
  camera: 1,
  reference: 4,
  firstFrame: 1,
  lastFrame: 1,
  sourceAudio: 1,
  clips: 20,
  music: 1,
};
