import type { CanvasGraph, ImageNodeConfig, VideoNodeConfig } from "@deer-studio/core";

export interface PlaybackSegment {
  index: number;
  clipId: string;
  sourceNodeId: string;
  label: string;
  promptText: string;
  artifactVariant: "orig" | "enhanced";
  imageUrl: string | null;
  trimStartSec: number;
  trimEndSec: number;
  clipDurationSec: number;
  timelineStartSec: number;
  timelineEndSec: number;
  transitionType: "cut" | "xfade";
  transitionDurationSec: number;
}

export interface StoryboardPlaybackPlan {
  segments: PlaybackSegment[];
  totalDurationSec: number;
  hasAudioTrack: boolean;
  audioLabel: string | null;
  audioVolume: number;
}

export interface SampledPlaybackFrame {
  timeSec: number;
  totalDurationSec: number;
  primary: PlaybackSegment | null;
  primaryProgress: number; // 0..1 within clip
  incoming: PlaybackSegment | null;
  incomingOpacity: number; // 0..1 during xfade overlap
}

/**
 * Builds an exact timeline playback plan directly from `graph.timeline.clips` and `graph.nodes`.
 * Honors every clip's `trimStartSec`, `trimEndSec`, `transitionAfter` (`xfade` overlap),
 * `artifactVariant`, and live edited shot description so any timeline or prompt edit
 * immediately reflects in the local storyboard preview player.
 */
export function buildStoryboardPlaybackPlan(
  graph: CanvasGraph,
  resolvedAssetUrls: Record<string, string> = {},
): StoryboardPlaybackPlan {
  const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
  const sortedClips = [...graph.timeline.clips].sort((a, b) => a.order - b.order);
  const segments: PlaybackSegment[] = [];

  const resolveUrl = (raw?: string): string | null => {
    if (!raw) return null;
    return resolvedAssetUrls[raw] ?? raw;
  };

  let cursor = 0;

  for (let i = 0; i < sortedClips.length; i++) {
    const clip = sortedClips[i]!;
    const node = nodeMap.get(clip.sourceNodeId);
    const clipDurationSec = Math.max(0.5, Number((clip.trimEndSec - clip.trimStartSec).toFixed(3)));
    const isLast = i === sortedClips.length - 1;
    const rawOverlap =
      !isLast && clip.transitionAfter.type === "xfade" ? clip.transitionAfter.durationSec : 0;
    const nextClip = !isLast ? sortedClips[i + 1] : undefined;
    const nextDuration = nextClip
      ? Math.max(0.5, Number((nextClip.trimEndSec - nextClip.trimStartSec).toFixed(3)))
      : 0;
    // Clamp transition overlap strictly so it never exceeds half of either adjacent clip
    const safeOverlap = isLast
      ? 0
      : Math.max(0, Math.min(rawOverlap, clipDurationSec * 0.45, nextDuration * 0.45));

    let promptText = "";
    if (node?.kind === "video") {
      promptText = (node.config as VideoNodeConfig).prompt ?? "";
    } else if (node?.kind === "image") {
      promptText = (node.config as ImageNodeConfig).prompt ?? "";
    }

    const rawImg =
      clip.artifactVariant === "enhanced" && node?.enhancedPreviewUrl
        ? node.enhancedPreviewUrl
        : node?.previewUrl;

    const timelineStartSec = Number(cursor.toFixed(3));
    const timelineEndSec = Number((cursor + clipDurationSec).toFixed(3));

    segments.push({
      index: i,
      clipId: clip.clipId,
      sourceNodeId: clip.sourceNodeId,
      label: clip.label || node?.title || `片段 ${i + 1}`,
      promptText,
      artifactVariant: clip.artifactVariant,
      imageUrl: resolveUrl(rawImg),
      trimStartSec: clip.trimStartSec,
      trimEndSec: clip.trimEndSec,
      clipDurationSec,
      timelineStartSec,
      timelineEndSec,
      transitionType: safeOverlap > 0 ? "xfade" : "cut",
      transitionDurationSec: Number(safeOverlap.toFixed(3)),
    });

    cursor = timelineEndSec - safeOverlap;
  }

  const totalDurationSec =
    segments.length > 0 ? segments[segments.length - 1]!.timelineEndSec : 0;

  return {
    segments,
    totalDurationSec,
    hasAudioTrack: Boolean(graph.timeline.audioTrack),
    audioLabel: graph.timeline.audioTrack?.label ?? null,
    audioVolume: graph.timeline.audioTrack?.volume ?? 0.75,
  };
}

/**
 * Samples the active clip and crossfade opacity at any timeline timestamp `tSec`.
 */
export function samplePlaybackFrameAt(
  plan: StoryboardPlaybackPlan,
  tSec: number,
): SampledPlaybackFrame {
  if (plan.segments.length === 0 || plan.totalDurationSec <= 0) {
    return {
      timeSec: 0,
      totalDurationSec: 0,
      primary: null,
      primaryProgress: 0,
      incoming: null,
      incomingOpacity: 0,
    };
  }

  const clamped = Math.max(0, Math.min(tSec, plan.totalDurationSec));

  // Find active segments covering `clamped`
  const covering = plan.segments.filter(
    (seg) => clamped >= seg.timelineStartSec && clamped <= seg.timelineEndSec,
  );

  if (covering.length >= 2) {
    const outgoing = covering[0]!;
    const incoming = covering[1]!;
    const overlapLen = Math.max(0.001, outgoing.timelineEndSec - incoming.timelineStartSec);
    const alpha = Math.max(0, Math.min(1, (clamped - incoming.timelineStartSec) / overlapLen));
    const progress = Math.max(
      0,
      Math.min(1, (clamped - outgoing.timelineStartSec) / Math.max(0.001, outgoing.clipDurationSec)),
    );
    return {
      timeSec: clamped,
      totalDurationSec: plan.totalDurationSec,
      primary: outgoing,
      primaryProgress: progress,
      incoming,
      incomingOpacity: Number(alpha.toFixed(4)),
    };
  }

  const active = covering[0] ?? plan.segments[plan.segments.length - 1]!;
  const progress = Math.max(
    0,
    Math.min(1, (clamped - active.timelineStartSec) / Math.max(0.001, active.clipDurationSec)),
  );
  return {
    timeSec: clamped,
    totalDurationSec: plan.totalDurationSec,
    primary: active,
    primaryProgress: progress,
    incoming: null,
    incomingOpacity: 0,
  };
}
