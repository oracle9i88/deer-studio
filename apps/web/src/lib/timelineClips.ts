import type { TimelineClip } from "@deer-studio/core";

export const MIN_CLIP_DURATION_SEC = 0.5;
export const MAX_CLIP_END_SEC = 30;

function roundTenth(n: number): number {
  return Number(n.toFixed(1));
}

export interface NormalizedTrimRange {
  trimStartSec: number;
  trimEndSec: number;
}

/**
 * Normalizes any clip's `[trimStartSec, trimEndSec]` so it ALWAYS satisfies
 * `0 <= trimStartSec < trimEndSec` with at least `MIN_CLIP_DURATION_SEC` (0.5s) duration.
 * Used identically by inline editing, clip duplication, and pre-export repair so every
 * exported `.deer.zip` / `.deer.json` is guaranteed to satisfy `exportImport.ts` Zod checks.
 */
export function normalizeClipTrimRange(
  rawStart: number,
  rawEnd: number,
  maxEndSec = MAX_CLIP_END_SEC,
): NormalizedTrimRange {
  const safeMax = Math.max(MIN_CLIP_DURATION_SEC, Number.isFinite(maxEndSec) ? maxEndSec : MAX_CLIP_END_SEC);
  const startFinite = Number.isFinite(rawStart) ? rawStart : 0;
  const endFinite = Number.isFinite(rawEnd) ? rawEnd : startFinite + MIN_CLIP_DURATION_SEC;

  let start = roundTenth(Math.max(0, startFinite));
  let end = roundTenth(Math.min(safeMax, Math.max(MIN_CLIP_DURATION_SEC, endFinite)));

  if (start > safeMax - MIN_CLIP_DURATION_SEC) {
    start = roundTenth(Math.max(0, safeMax - MIN_CLIP_DURATION_SEC));
  }
  if (end < start + MIN_CLIP_DURATION_SEC) {
    end = roundTenth(Math.min(safeMax, start + MIN_CLIP_DURATION_SEC));
    if (end - start < MIN_CLIP_DURATION_SEC) {
      start = roundTenth(Math.max(0, end - MIN_CLIP_DURATION_SEC));
    }
  }
  return { trimStartSec: start, trimEndSec: end };
}

/**
 * Computes a guaranteed-valid `[trimStartSec, trimEndSec]` when duplicating a timeline clip.
 * - For clips longer than 1.5s (e.g. `0..5s`, `0..4s`, `1..4s`): keeps the familiar +1s offset
 *   (`min(end - 1, start + 1)`) while strictly clamping `>= start` and `>= 0`.
 * - For short clips (`<= 1.5s`, e.g. `0..0.5s`, `0..1.0s`, `2.0..2.5s`): preserves the source's
 *   exact valid range `[start, end]` instead of ever producing a negative or inverted in-point!
 */
export function computeDuplicatedClipRange(
  src: Pick<TimelineClip, "trimStartSec" | "trimEndSec">,
): NormalizedTrimRange {
  const { trimStartSec: start, trimEndSec: end } = normalizeClipTrimRange(
    src.trimStartSec,
    src.trimEndSec,
  );
  const dur = roundTenth(end - start);
  if (dur <= 1.5) {
    return { trimStartSec: start, trimEndSec: end };
  }
  const shiftedStart = roundTenth(Math.max(start, Math.min(end - 1, start + 1)));
  return normalizeClipTrimRange(shiftedStart, end);
}

export interface InvalidTimelineClipIssue {
  clipIndex: number; // 1-indexed for user display
  clipId: string;
  label: string;
  reason: string;
}

/**
 * Checks whether any clip in a project graph violates portable bundle invariants
 * (`0 <= trimStartSec < trimEndSec`, finite values) BEFORE export.
 */
export function findInvalidTimelineClips(clips: TimelineClip[]): InvalidTimelineClipIssue[] {
  const issues: InvalidTimelineClipIssue[] = [];
  clips.forEach((clip, idx) => {
    if (!Number.isFinite(clip.trimStartSec) || !Number.isFinite(clip.trimEndSec)) {
      issues.push({
        clipIndex: idx + 1,
        clipId: clip.clipId,
        label: clip.label,
        reason: "入点或出点不是有效数字",
      });
      return;
    }
    if (clip.trimStartSec < 0) {
      issues.push({
        clipIndex: idx + 1,
        clipId: clip.clipId,
        label: clip.label,
        reason: `入点为 ${clip.trimStartSec}s（不能小于 0）`,
      });
      return;
    }
    if (clip.trimEndSec <= clip.trimStartSec) {
      issues.push({
        clipIndex: idx + 1,
        clipId: clip.clipId,
        label: clip.label,
        reason: `出点 (${clip.trimEndSec}s) 必须大于入点 (${clip.trimStartSec}s)`,
      });
    }
  });
  return issues;
}

/**
 * Repairs invalid timeline clips explicitly (preserving every already-valid clip untouched).
 */
export function repairInvalidTimelineClips(clips: TimelineClip[]): TimelineClip[] {
  return clips.map((clip, idx) => {
    const fixed = normalizeClipTrimRange(clip.trimStartSec, clip.trimEndSec);
    return {
      ...clip,
      order: idx,
      trimStartSec: fixed.trimStartSec,
      trimEndSec: fixed.trimEndSec,
    };
  });
}
