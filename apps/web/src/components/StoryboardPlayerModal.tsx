import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Edit3,
  Pause,
  Play,
  RotateCcw,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import {
  buildStoryboardPlaybackPlan,
  samplePlaybackFrameAt,
} from "@/lib/storyboardPlayback";
import { useStudioStore } from "@/store/useStudioStore";

function formatTimecode(sec: number): string {
  const safe = Math.max(0, sec);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  return `${String(mins).padStart(2, "0")}:${rem.toFixed(1).padStart(4, "0")}`;
}

export const StoryboardPlayerModal: React.FC<{
  open: boolean;
  onClose: () => void;
  onEditShot?: (nodeId: string) => void;
}> = ({ open, onClose, onEditShot }) => {
  const { graph, resolvedAssetUrls, selectNode } = useStudioStore();

  const plan = useMemo(
    () => buildStoryboardPlaybackPlan(graph, resolvedAssetUrls),
    [graph, resolvedAssetUrls],
  );

  const [currentTime, setCurrentTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(true);
  const [muted, setMuted] = useState(false);

  const rafRef = useRef<number | null>(null);
  const lastTsRef = useRef<number | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const lastNoteStepRef = useRef<number>(-1);

  // Reset cleanly when opened or timeline shrinks below playhead
  useEffect(() => {
    if (!open) {
      setIsPlaying(false);
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      return;
    }
    setCurrentTime(0);
    setIsPlaying(plan.totalDurationSec > 0);
    lastTsRef.current = null;
    lastNoteStepRef.current = -1;
  }, [open, plan.totalDurationSec]);

  // Subtle music-box chime preview when user attached sample audioTrack (100% offline Web Audio)
  const playMusicBoxNote = (stepIdx: number, volume: number) => {
    if (muted || !plan.hasAudioTrack || typeof window === "undefined") return;
    const AudioCtx =
      window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    try {
      if (!audioCtxRef.current) audioCtxRef.current = new AudioCtx();
      const ctx = audioCtxRef.current;
      if (ctx.state === "suspended") void ctx.resume();
      // Gentle pentatonic music-box melody (C5, E5, G5, B5, A5, G5, E5, D5)
      const freqs = [523.25, 659.25, 783.99, 987.77, 880.0, 783.99, 659.25, 587.33];
      const freq = freqs[stepIdx % freqs.length]!;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now);
      const peak = Math.max(0.01, Math.min(0.14, volume * 0.14));
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(peak, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.55);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.58);
    } catch {
      // Audio playback blocked by autoplay policy — non-fatal
    }
  };

  useEffect(() => {
    if (!open || !isPlaying || plan.totalDurationSec <= 0) {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      lastTsRef.current = null;
      return;
    }

    const tick = (ts: number) => {
      if (lastTsRef.current === null) lastTsRef.current = ts;
      const dt = Math.min(0.1, (ts - lastTsRef.current) / 1000);
      lastTsRef.current = ts;

      setCurrentTime((prev) => {
        const next = prev + dt;
        const step = Math.floor(next / 0.65);
        if (step !== lastNoteStepRef.current) {
          lastNoteStepRef.current = step;
          playMusicBoxNote(step, plan.audioVolume);
        }
        if (next >= plan.totalDurationSec) {
          setIsPlaying(false);
          return plan.totalDurationSec;
        }
        return next;
      });
      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, [open, isPlaying, plan.totalDurationSec, plan.hasAudioTrack, plan.audioVolume, muted]);

  useEffect(() => {
    return () => {
      if (audioCtxRef.current) {
        void audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
    };
  }, []);

  if (!open) return null;

  const frame = samplePlaybackFrameAt(plan, currentTime);
  const activeSeg = frame.incoming && frame.incomingOpacity > 0.5 ? frame.incoming : frame.primary;

  const jumpToSegment = (idx: number) => {
    const seg = plan.segments[idx];
    if (!seg) return;
    setCurrentTime(seg.timelineStartSec);
    lastNoteStepRef.current = Math.floor(seg.timelineStartSec / 0.65);
  };

  const handleTogglePlay = () => {
    if (plan.totalDurationSec <= 0) return;
    if (!isPlaying && currentTime >= plan.totalDurationSec - 0.05) {
      setCurrentTime(0);
    }
    setIsPlaying((v) => !v);
  };

  const handleEditCurrentShot = () => {
    if (!activeSeg) return;
    selectNode(activeSeg.sourceNodeId);
    onClose();
    onEditShot?.(activeSeg.sourceNodeId);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-2.5 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="本地分镜样片预览播放器"
    >
      <div className="w-full max-w-[780px] max-h-[92dvh] rounded-xl bg-[#101513] border border-[#2c3933] shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-4 py-3 border-b border-[#242f2a] flex items-center justify-between gap-2 shrink-0">
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold text-[#f1f4f2] truncate">
              分镜样片预览 · {graph.title}
            </h2>
            <p className="text-[12px] text-[#98a8a0] truncate">
              按当前时间线实际裁点与叠化顺序播放（改文字仅更新字幕描述，画面为内置样例）
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭播放器"
            className="p-1.5 rounded-md text-[#98a8a0] hover:text-[#f1f4f2] hover:bg-[#19201d] cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Viewport */}
        <div className="p-3 sm:p-4 space-y-3 overflow-y-auto flex-1">
          {plan.segments.length === 0 ? (
            <div className="aspect-video rounded-lg bg-[#0b0e0d] border border-[#242f2a] flex flex-col items-center justify-center p-6 text-center space-y-2">
              <p className="text-[14px] text-[#f1f4f2]">当前时间线还没有片段</p>
              <p className="text-[13px] text-[#98a8a0]">
                请在分镜页将镜头「追加到时间线」后再播放样片预览。
              </p>
            </div>
          ) : (
            <>
              <div className="relative aspect-video rounded-lg bg-[#050706] border border-[#242f2a] overflow-hidden select-none">
                {/* Primary / Outgoing Layer with subtle slow push-in motion */}
                {frame.primary?.imageUrl && (
                  <img
                    src={frame.primary.imageUrl}
                    alt={frame.primary.label}
                    className="absolute inset-0 w-full h-full object-cover will-change-transform"
                    style={{
                      transform: `scale(${1 + frame.primaryProgress * 0.045})`,
                    }}
                  />
                )}

                {/* Incoming Crossfade Layer */}
                {frame.incoming?.imageUrl && frame.incomingOpacity > 0 && (
                  <img
                    src={frame.incoming.imageUrl}
                    alt={frame.incoming.label}
                    className="absolute inset-0 w-full h-full object-cover will-change-transform"
                    style={{
                      opacity: frame.incomingOpacity,
                      transform: `scale(${1 + (1 - frame.incomingOpacity) * 0.015})`,
                    }}
                  />
                )}

                {/* Top Overlay Badges */}
                <div className="absolute top-2.5 left-2.5 right-2.5 flex items-center justify-between gap-2 pointer-events-none">
                  <span className="px-2.5 py-1 rounded bg-black/75 border border-white/15 text-[12px] text-[#f1f4f2] font-medium truncate">
                    {activeSeg
                      ? `第 ${activeSeg.index + 1}/${plan.segments.length} 段 · ${activeSeg.label}（${activeSeg.trimStartSec.toFixed(1)}–${activeSeg.trimEndSec.toFixed(1)}s）`
                      : "样片预览"}
                  </span>
                  <span className="px-2 py-1 rounded bg-[#231910]/90 border border-[#df9e42]/50 text-[11px] text-[#f6c478] shrink-0">
                    样片预览 · 不扣费
                  </span>
                </div>

                {/* Bottom Live Edited Description Subtitle */}
                {activeSeg && (
                  <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/55 to-transparent px-3.5 pt-8 pb-3">
                    <p className="text-[13px] sm:text-[14px] text-[#f1f4f2] leading-snug line-clamp-2">
                      {activeSeg.promptText || "（该镜头尚未填写分镜描述）"}
                    </p>
                  </div>
                )}
              </div>

              {/* Timeline Scrubber & Segment Pills */}
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <span className="text-[12px] text-[#df9e42] tabular-nums w-14">
                    {formatTimecode(currentTime)}
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={Math.max(0.1, plan.totalDurationSec)}
                    step={0.05}
                    value={Math.min(currentTime, plan.totalDurationSec)}
                    onChange={(e) => {
                      setIsPlaying(false);
                      setCurrentTime(Number(e.target.value));
                    }}
                    aria-label="分镜预览时间轴进度"
                    className="flex-1 accent-[#df9e42] cursor-pointer"
                  />
                  <span className="text-[12px] text-[#98a8a0] tabular-nums w-14 text-right">
                    {formatTimecode(plan.totalDurationSec)}
                  </span>
                </div>

                {/* Clickable Clip Bar reflecting exact durations */}
                <div className="flex gap-1.5 overflow-x-auto pb-1">
                  {plan.segments.map((seg) => {
                    const isCurrent = activeSeg?.clipId === seg.clipId;
                    return (
                      <button
                        key={seg.clipId}
                        type="button"
                        onClick={() => jumpToSegment(seg.index)}
                        className={`px-2.5 py-1.5 rounded-md border text-left text-[12px] shrink-0 transition-colors cursor-pointer ${
                          isCurrent
                            ? "bg-[#221c12] border-[#df9e42] text-[#f1f4f2]"
                            : "bg-[#151c19] border-[#242f2a] text-[#98a8a0] hover:text-[#f1f4f2]"
                        }`}
                      >
                        <div className="font-medium truncate max-w-[130px]">
                          {seg.index + 1}. {seg.label}
                        </div>
                        <div className="text-[11px] opacity-80 tabular-nums">
                          {seg.clipDurationSec.toFixed(1)}s
                          {seg.transitionDurationSec > 0
                            ? ` · 叠化 ${seg.transitionDurationSec}s`
                            : " · 硬切"}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Transport Controls */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => jumpToSegment(Math.max(0, (activeSeg?.index ?? 0) - 1))}
                    aria-label="上一段"
                    className="p-2 rounded-md bg-[#161d1a] border border-[#242f2a] text-[#f1f4f2] hover:bg-[#1e2723] cursor-pointer"
                  >
                    <SkipBack className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={handleTogglePlay}
                    className="flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#df9e42] text-[#0b0e0d] text-[14px] font-semibold hover:bg-[#eab05c] cursor-pointer"
                  >
                    {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                    <span>{isPlaying ? "暂停" : currentTime >= plan.totalDurationSec - 0.05 ? "重播" : "播放"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCurrentTime(0);
                      setIsPlaying(true);
                    }}
                    aria-label="从头重播"
                    className="p-2 rounded-md bg-[#161d1a] border border-[#242f2a] text-[#c5d0ca] hover:text-[#f1f4f2] cursor-pointer"
                  >
                    <RotateCcw className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      jumpToSegment(Math.min(plan.segments.length - 1, (activeSeg?.index ?? 0) + 1))
                    }
                    aria-label="下一段"
                    className="p-2 rounded-md bg-[#161d1a] border border-[#242f2a] text-[#f1f4f2] hover:bg-[#1e2723] cursor-pointer"
                  >
                    <SkipForward className="w-4 h-4" />
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  {plan.hasAudioTrack && (
                    <button
                      type="button"
                      onClick={() => setMuted((m) => !m)}
                      className="flex items-center gap-1 px-2.5 py-2 rounded-md bg-[#161d1a] border border-[#242f2a] text-[12px] text-[#c5d0ca] cursor-pointer"
                      title={plan.audioLabel ?? "示例配乐提示音"}
                    >
                      {muted ? <VolumeX className="w-4 h-4 text-[#98a8a0]" /> : <Volume2 className="w-4 h-4 text-[#df9e42]" />}
                      <span>{muted ? "已静音" : "示例配乐"}</span>
                    </button>
                  )}

                  {activeSeg && (
                    <button
                      type="button"
                      onClick={handleEditCurrentShot}
                      className="flex items-center gap-1.5 px-3 py-2 rounded-md bg-[#19201d] border border-[#34433c] text-[13px] text-[#f1f4f2] hover:bg-[#222c27] cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5 text-[#df9e42]" />
                      <span>编辑当前镜头</span>
                    </button>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
