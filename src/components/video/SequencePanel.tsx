/* eslint-disable @next/next/no-img-element */
"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  Download,
  Film,
  Loader2,
  RefreshCw,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import {
  DEFAULT_MOTION_PRESET,
  DEFAULT_TRANSITION_DURATION,
  MAX_FOLEY_PROMPT_CHARS,
  MAX_SEQUENCE_FRAMES,
  MAX_TRANSITION_NOTES_CHARS,
  MIN_SEQUENCE_FRAMES,
  MOTION_CURVES,
  MOTION_PRESETS,
  MOTION_PRESET_KEYS,
  MotionCurve,
  MotionPresetKey,
  TRANSITION_DURATIONS,
  TransitionDuration,
} from "@/lib/videos/motion-plan";

const POLL_INTERVAL_MS = 2000;

export interface SequencePanelTile {
  id: string;
  frameIndex: number;
  shotType?: string;
  imageUrl: string;
}

export interface SequencePanelProps {
  projectId: string;
  tiles: SequencePanelTile[];
  refreshKey: number;
  disabled?: boolean;
}

interface SequenceItem {
  id: string;
  status: "generating" | "completed" | "failed";
  projectId: string;
  frameIds: string[];
  transitionIds: string[];
  durationPerClip: number;
  totalDuration: number;
  pacingStyle: string;
  motionCurve: MotionCurve | null;
  notes: string | null;
  generateFoleyAudio: boolean;
  foleyPrompt: string | null;
  videoUrl: string | null;
  posterUrl: string | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  hasAudio: boolean;
  bytes: number | null;
  stale: boolean;
  progress: {
    totalClips: number;
    completedClips: number;
    stage: string;
  } | null;
  error: string | null;
  foleyMeta: {
    provider: string;
    model: string;
    latencyMs: number;
    estimatedUsd: number;
  } | null;
  createdAt: string;
}

const CURVE_LABELS: Record<MotionCurve, string> = {
  linear: "Linear",
  ease_in: "Ease in",
  ease_out: "Ease out",
  ease_in_out: "Ease in-out",
};

function describeStage(progress: SequenceItem["progress"]): string {
  if (!progress) return "Preparing sequence…";
  switch (progress.stage) {
    case "queued":
      return "Queued…";
    case "rendering_clips":
      return `Rendering clip transitions (${progress.completedClips}/${progress.totalClips})…`;
    case "stitching":
      return "Concatenating MP4 clips…";
    case "generating_foley":
      return "Generating AI ambient Foley audio…";
    case "muxing_audio":
      return "Muxing Foley audio into MP4…";
    case "completed":
      return "Completed";
    default:
      return "Processing sequence…";
  }
}

async function readError(res: Response, fallback: string): Promise<string> {
  try {
    const body: unknown = await res.json();
    if (body && typeof body === "object" && "error" in body && typeof body.error === "string") {
      return body.error;
    }
  } catch {
    // Non-JSON response
  }
  return `${fallback} (HTTP ${res.status})`;
}

function readSequence(json: unknown): SequenceItem | null {
  if (json && typeof json === "object" && "sequence" in json) {
    const seq = (json as { sequence: unknown }).sequence;
    if (seq && typeof seq === "object" && "id" in seq) return seq as SequenceItem;
  }
  return null;
}

/**
 * Multi-Clip Video Sequence Stitcher & AI Ambient Foley panel (task 6.2).
 * Lets the creator queue ordered keyframes from the active grid, configure pacing and Foley audio,
 * poll the background stitcher, preview the resulting MP4, and download or re-render sequences.
 */
export default function SequencePanel({
  projectId,
  tiles,
  refreshKey,
  disabled = false,
}: SequencePanelProps) {
  const [queue, setQueue] = useState<SequencePanelTile[]>([]);
  const [durationPerClip, setDurationPerClip] = useState<TransitionDuration>(DEFAULT_TRANSITION_DURATION);
  const [pacingStyle, setPacingStyle] = useState<MotionPresetKey>(DEFAULT_MOTION_PRESET);
  const [motionCurve, setMotionCurve] = useState<MotionCurve | "preset">("preset");
  const [notes, setNotes] = useState("");
  const [generateFoleyAudio, setGenerateFoleyAudio] = useState(false);
  const [foleyPrompt, setFoleyPrompt] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [current, setCurrent] = useState<SequenceItem | null>(null);
  const [items, setItems] = useState<SequenceItem[]>([]);

  const alive = useRef(true);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const sortedTiles = useMemo(
    () => [...tiles].sort((a, b) => a.frameIndex - b.frameIndex),
    [tiles]
  );

  // Keep queued tile previews synced when active grid tiles are regenerated/inpainted
  useEffect(() => {
    const byId = new Map(sortedTiles.map((tile) => [tile.id, tile]));
    setQueue((prev) => prev.map((entry) => byId.get(entry.id) ?? entry));
  }, [sortedTiles]);

  const loadSequences = useCallback(async () => {
    if (!projectId) return [];
    try {
      const res = await fetch(`/api/videos/sequence?projectId=${encodeURIComponent(projectId)}`);
      if (!res.ok) {
        throw new Error(await readError(res, "Could not load video sequences"));
      }
      const json: unknown = await res.json();
      const list =
        json && typeof json === "object" && "sequences" in json && Array.isArray(json.sequences)
          ? (json.sequences as SequenceItem[])
          : [];
      if (alive.current) {
        setItems(list);
        setCurrent((shown) => {
          if (shown) {
            const refreshed = list.find((item) => item.id === shown.id);
            if (refreshed) return refreshed;
          }
          return list[0] ?? null;
        });
      }
      return list;
    } catch (err: unknown) {
      if (alive.current) setError(err instanceof Error ? err.message : String(err));
      return [];
    }
  }, [projectId]);

  const poll = useCallback(
    (id: string) => {
      if (pollTimer.current) clearTimeout(pollTimer.current);
      const tick = async () => {
        if (!alive.current) return;
        try {
          const res = await fetch(`/api/videos/sequence/${encodeURIComponent(id)}`);
          if (!res.ok) {
            throw new Error(await readError(res, "Could not read video sequence status"));
          }
          const seq = readSequence(await res.json());
          if (!alive.current) return;
          if (seq) {
            setCurrent(seq);
            if (seq.status !== "generating") {
              void loadSequences();
              return;
            }
          }
        } catch (err: unknown) {
          if (!alive.current) return;
          setError(err instanceof Error ? err.message : String(err));
          setCurrent((shown) =>
            shown && shown.id === id ? { ...shown, status: "failed", error: null } : shown
          );
          return;
        }
        pollTimer.current = setTimeout(tick, POLL_INTERVAL_MS);
      };
      pollTimer.current = setTimeout(tick, POLL_INTERVAL_MS);
    },
    [loadSequences]
  );

  useEffect(() => {
    alive.current = true;
    void loadSequences().then((list) => {
      const running = list.find((item) => item.status === "generating");
      if (running && alive.current) {
        setCurrent(running);
        poll(running.id);
      }
    });
    return () => {
      alive.current = false;
      if (pollTimer.current) clearTimeout(pollTimer.current);
    };
  }, [loadSequences, poll, refreshKey]);

  const appendTile = (tile: SequencePanelTile) => {
    setError(null);
    setQueue((prev) => {
      if (prev.length >= MAX_SEQUENCE_FRAMES) return prev;
      if (prev[prev.length - 1]?.id === tile.id) return prev;
      return [...prev, tile];
    });
  };

  const removeQueueAt = (index: number) => {
    setError(null);
    setQueue((prev) => {
      const next = prev.filter((_, idx) => idx !== index);
      // Collapse any newly adjacent duplicates so the queue always satisfies frameIds[i] !== frameIds[i+1]
      return next.filter((item, idx) => idx === 0 || item.id !== next[idx - 1].id);
    });
  };

  const fillKeyBeats = () => {
    setError(null);
    const preferredSlots = [1, 4, 5, 9];
    const bySlot = new Map(sortedTiles.map((tile) => [tile.frameIndex, tile]));
    const picked = preferredSlots
      .map((slot) => bySlot.get(slot))
      .filter((tile): tile is SequencePanelTile => Boolean(tile));
    setQueue(picked);
  };

  const fillAll = () => {
    setError(null);
    setQueue(sortedTiles.slice(0, MAX_SEQUENCE_FRAMES));
  };

  const generating = submitting || current?.status === "generating";

  const submitSequence = async (
    payload: {
      frameIds: string[];
      durationPerClip: TransitionDuration;
      pacingStyle: MotionPresetKey;
      motionCurve: MotionCurve | "preset";
      notes: string;
      generateFoleyAudio: boolean;
      foleyPrompt: string;
    },
    force: boolean
  ) => {
    if (generating || disabled || payload.frameIds.length < MIN_SEQUENCE_FRAMES) return;
    setError(null);
    setSubmitting(true);
    try {
      const trimmedNotes = payload.notes.trim();
      const trimmedFoley = payload.foleyPrompt.trim();
      const res = await fetch("/api/videos/sequence", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          frameIds: payload.frameIds,
          durationPerClip: payload.durationPerClip,
          pacingStyle: payload.pacingStyle,
          ...(payload.motionCurve !== "preset" ? { motionCurve: payload.motionCurve } : {}),
          ...(trimmedNotes ? { notes: trimmedNotes } : {}),
          generateFoleyAudio: payload.generateFoleyAudio,
          ...(payload.generateFoleyAudio && trimmedFoley ? { foleyPrompt: trimmedFoley } : {}),
          ...(force ? { force: true } : {}),
        }),
      });
      if (!res.ok) {
        throw new Error(await readError(res, "The sequence could not be started"));
      }
      const seq = readSequence(await res.json());
      if (!alive.current || !seq) return;
      setCurrent(seq);
      if (seq.status === "generating") {
        poll(seq.id);
      }
      void loadSequences();
    } catch (err: unknown) {
      if (alive.current) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (alive.current) setSubmitting(false);
    }
  };

  const removeSequence = async (id: string) => {
    setError(null);
    try {
      const res = await fetch(`/api/videos/sequence/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        throw new Error(await readError(res, "The sequence could not be deleted"));
      }
      if (!alive.current) return;
      setCurrent((shown) => (shown?.id === id ? null : shown));
      await loadSequences();
    } catch (err: unknown) {
      if (alive.current) setError(err instanceof Error ? err.message : String(err));
    }
  };

  const clipCount = Math.max(0, queue.length - 1);
  const estimatedDuration = clipCount * durationPerClip;
  const failure = error ?? (current?.status === "failed" ? current.error : null);
  const fieldClass =
    "rounded-md bg-slate-950 border border-slate-800 px-2.5 py-1.5 text-xs text-slate-200 placeholder-slate-600 focus:outline-none focus:ring-2 focus:ring-amber-500 disabled:opacity-50";

  return (
    <section
      data-testid="sequence-panel"
      aria-label="Multi-Clip Video Sequence Stitcher"
      className="bg-slate-900/80 rounded-xl border border-slate-800 p-5 space-y-4 shadow-xl"
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <h3 className="text-sm font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-2">
          <Film className="w-4 h-4 text-amber-400" />
          Multi-Clip Sequence Stitcher &amp; AI Foley
        </h3>
        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            data-testid="sequence-preset-key-beats"
            disabled={generating || disabled || sortedTiles.length < 2}
            onClick={fillKeyBeats}
            className="px-2 py-1 rounded text-[11px] bg-slate-800 border border-slate-700 text-slate-300 hover:bg-slate-700 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
          >
            1 → 4 → 5 → 9
          </button>
          <button
            type="button"
            data-testid="sequence-preset-all"
            disabled={generating || disabled || sortedTiles.length < 2}
            onClick={fillAll}
            className="px-2 py-1 rounded text-[11px] bg-slate-800 border border-slate-700 text-slate-300 hover:bg-slate-700 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
          >
            All ({sortedTiles.length})
          </button>
          {queue.length > 0 && (
            <button
              type="button"
              data-testid="sequence-clear"
              disabled={generating}
              onClick={() => setQueue([])}
              className="px-2 py-1 rounded text-[11px] bg-slate-800 border border-slate-700 text-slate-400 hover:text-slate-200 disabled:opacity-40 cursor-pointer"
            >
              Clear
            </button>
          )}
        </div>
      </div>

      {/* Active grid frame picker */}
      <div className="space-y-2">
        <p className="text-xs text-slate-400">
          Click completed frames in playback order (2–{MAX_SEQUENCE_FRAMES} frames; consecutive frames must differ).
        </p>
        {sortedTiles.length < 2 ? (
          <p className="text-xs text-slate-500 italic">
            Generate or open a grid with at least 2 completed frames to stitch a video sequence.
          </p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {sortedTiles.map((tile) => {
              const isDuplicateNext = queue[queue.length - 1]?.id === tile.id;
              const tileDisabled =
                generating || disabled || queue.length >= MAX_SEQUENCE_FRAMES || isDuplicateNext;
              return (
                <button
                  key={tile.id}
                  type="button"
                  data-testid={`sequence-add-frame-${tile.frameIndex}`}
                  disabled={tileDisabled}
                  onClick={() => appendTile(tile)}
                  title={
                    isDuplicateNext
                      ? "Choose a different frame next"
                      : `Add slot ${tile.frameIndex}${tile.shotType ? ` (${tile.shotType})` : ""}`
                  }
                  className="relative w-20 h-12 rounded-md overflow-hidden border border-slate-700 hover:border-amber-400 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition"
                >
                  <img
                    src={tile.imageUrl}
                    alt={`Slot ${tile.frameIndex}`}
                    className="w-full h-full object-cover"
                    draggable={false}
                  />
                  <span className="absolute bottom-0 left-0 bg-black/75 px-1.5 py-0.5 text-[10px] font-mono text-slate-200">
                    #{tile.frameIndex}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Ordered sequence queue */}
      {queue.length > 0 && (
        <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3 space-y-2">
          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <span className="font-medium text-slate-300">
              Sequence Queue ({queue.length} frames · {clipCount} clip{clipCount === 1 ? "" : "s"} ·{" "}
              {estimatedDuration}s)
            </span>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            {queue.map((item, idx) => (
              <React.Fragment key={`${item.id}-${idx}`}>
                {idx > 0 && <ArrowRight className="w-3.5 h-3.5 text-slate-600 shrink-0" />}
                <div className="relative group flex items-center gap-1.5 rounded border border-slate-700 bg-slate-900 pr-1.5 overflow-hidden">
                  <img
                    src={item.imageUrl}
                    alt={`Queue step ${idx + 1}: slot ${item.frameIndex}`}
                    className="w-10 h-7 object-cover"
                    draggable={false}
                  />
                  <span className="text-[11px] font-mono text-slate-200">#{item.frameIndex}</span>
                  <button
                    type="button"
                    disabled={generating}
                    aria-label={`Remove slot ${item.frameIndex} at step ${idx + 1}`}
                    onClick={() => removeQueueAt(idx)}
                    className="text-slate-500 hover:text-rose-400 disabled:opacity-40 cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              </React.Fragment>
            ))}
          </div>
        </div>
      )}

      {/* Sequence parameters form */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submitSequence(
            {
              frameIds: queue.map((item) => item.id),
              durationPerClip,
              pacingStyle,
              motionCurve,
              notes,
              generateFoleyAudio,
              foleyPrompt,
            },
            false
          );
        }}
        className="space-y-3"
      >
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="space-y-1">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Duration / Clip
            </span>
            <div className="flex gap-1.5">
              {TRANSITION_DURATIONS.map((dur) => (
                <button
                  key={dur}
                  type="button"
                  data-testid={`sequence-duration-${dur}`}
                  disabled={generating}
                  onClick={() => setDurationPerClip(dur)}
                  className={`flex-1 py-1.5 rounded-md text-xs font-medium border cursor-pointer disabled:opacity-50 ${
                    durationPerClip === dur
                      ? "bg-amber-500/20 border-amber-500 text-amber-300"
                      : "bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {dur}s
                </button>
              ))}
            </div>
          </div>

          <label className="space-y-1 block">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Pacing Style
            </span>
            <select
              data-testid="sequence-pacing-select"
              value={pacingStyle}
              disabled={generating}
              onChange={(e) => setPacingStyle(e.target.value as MotionPresetKey)}
              className={`w-full ${fieldClass}`}
            >
              {MOTION_PRESET_KEYS.map((key) => (
                <option key={key} value={key}>
                  {MOTION_PRESETS[key].label}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1 block">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Motion Curve
            </span>
            <select
              data-testid="sequence-curve-select"
              value={motionCurve}
              disabled={generating}
              onChange={(e) => setMotionCurve(e.target.value as MotionCurve | "preset")}
              className={`w-full ${fieldClass}`}
            >
              <option value="preset">
                Preset default ({CURVE_LABELS[MOTION_PRESETS[pacingStyle].curve]})
              </option>
              {MOTION_CURVES.map((c) => (
                <option key={c} value={c}>
                  {CURVE_LABELS[c]}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-start">
          <label className="space-y-1 block">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Director Notes (Optional)
            </span>
            <input
              type="text"
              value={notes}
              disabled={generating}
              maxLength={MAX_TRANSITION_NOTES_CHARS}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Camera pacing or continuity notes across clips…"
              className={`w-full ${fieldClass}`}
            />
          </label>

          <div className="space-y-2 pt-1">
            <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer select-none">
              <input
                type="checkbox"
                data-testid="sequence-foley-checkbox"
                checked={generateFoleyAudio}
                disabled={generating}
                onChange={(e) => setGenerateFoleyAudio(e.target.checked)}
                className="rounded border-slate-700 bg-slate-950 text-amber-500 focus:ring-amber-500"
              />
              <Volume2 className="w-3.5 h-3.5 text-amber-400" />
              <span>Generate AI Ambient Foley / SFX Audio</span>
            </label>

            {generateFoleyAudio && (
              <input
                type="text"
                data-testid="sequence-foley-prompt"
                value={foleyPrompt}
                disabled={generating}
                maxLength={MAX_FOLEY_PROMPT_CHARS}
                onChange={(e) => setFoleyPrompt(e.target.value)}
                placeholder="Optional custom Foley prompt (blank = auto-synthesize from shot transitions)"
                className={`w-full ${fieldClass}`}
              />
            )}
          </div>
        </div>

        {failure && (
          <div
            role="alert"
            data-testid="sequence-error"
            className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/20 text-rose-400 text-xs flex items-center gap-2 break-words"
          >
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{failure}</span>
          </div>
        )}

        <button
          type="submit"
          data-testid="sequence-submit"
          disabled={generating || disabled || queue.length < MIN_SEQUENCE_FRAMES}
          className="px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-2 cursor-pointer disabled:cursor-not-allowed transition"
        >
          {generating ? (
            <>
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>{describeStage(current?.progress ?? null)}</span>
            </>
          ) : (
            <>
              <Film className="w-3.5 h-3.5" />
              <span>
                Stitch {clipCount > 0 ? `${clipCount}-Clip ` : ""}Sequence
                {estimatedDuration > 0 ? ` (${estimatedDuration}s)` : ""}
              </span>
            </>
          )}
        </button>
      </form>

      {/* Active / Selected Sequence Player */}
      {current && current.status === "completed" && current.videoUrl && (
        <div className="rounded-lg border border-slate-800 bg-slate-950/90 p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 flex-wrap text-[11px]">
              <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-200 font-mono">
                {current.totalDuration}s · {current.fps ?? 24} fps
              </span>
              {current.width && current.height && (
                <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono">
                  {current.width}×{current.height}
                </span>
              )}
              <span
                data-testid="sequence-audio-badge"
                className={`px-2 py-0.5 rounded flex items-center gap-1 font-medium ${
                  current.hasAudio
                    ? "bg-emerald-500/15 border border-emerald-500/30 text-emerald-300"
                    : "bg-slate-800 text-slate-400"
                }`}
              >
                {current.hasAudio ? (
                  <>
                    <Volume2 className="w-3 h-3" /> Foley Audio
                  </>
                ) : (
                  <>
                    <VolumeX className="w-3 h-3" /> Silent
                  </>
                )}
              </span>
              {current.stale && (
                <span
                  data-testid="sequence-stale-badge"
                  className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-amber-300 font-medium"
                >
                  Stale (source frame updated)
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                data-testid="sequence-rerender"
                disabled={generating || disabled}
                onClick={() =>
                  void submitSequence(
                    {
                      frameIds: current.frameIds,
                      durationPerClip: (current.durationPerClip === 3 ? 3 : 5) as TransitionDuration,
                      pacingStyle: (MOTION_PRESET_KEYS.includes(current.pacingStyle as MotionPresetKey)
                        ? current.pacingStyle
                        : DEFAULT_MOTION_PRESET) as MotionPresetKey,
                      motionCurve: current.motionCurve ?? "preset",
                      notes: current.notes ?? "",
                      generateFoleyAudio: current.generateFoleyAudio,
                      foleyPrompt: current.foleyPrompt ?? "",
                    },
                    true
                  )
                }
                className="px-2.5 py-1 rounded bg-slate-800 border border-slate-700 text-slate-200 hover:bg-slate-700 text-[11px] flex items-center gap-1 disabled:opacity-40 cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" />
                Re-render
              </button>
              <a
                data-testid="sequence-download"
                href={current.videoUrl}
                download={`sequence-${current.id}.mp4`}
                className="px-2.5 py-1 rounded bg-amber-500/15 border border-amber-500/30 text-amber-300 hover:bg-amber-500/25 text-[11px] flex items-center gap-1"
              >
                <Download className="w-3 h-3" />
                Download MP4
              </a>
            </div>
          </div>

          <video
            data-testid="sequence-player"
            src={current.videoUrl}
            poster={current.posterUrl ?? undefined}
            controls
            loop
            playsInline
            className="w-full rounded-lg border border-slate-800 bg-black max-h-[380px]"
          />

          {current.foleyPrompt && (
            <p className="text-[11px] text-slate-400">
              <span className="font-semibold text-slate-300">Foley Prompt:</span> {current.foleyPrompt}
            </p>
          )}
        </div>
      )}

      {/* Project Sequences History */}
      {items.length > 0 && (
        <div className="space-y-1.5">
          <h4 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Rendered Sequences ({items.length})
          </h4>
          <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
            {items.map((item) => {
              const selected = current?.id === item.id;
              return (
                <div
                  key={item.id}
                  className={`flex items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-xs ${
                    selected
                      ? "border-amber-500/50 bg-amber-500/10 text-slate-100"
                      : "border-slate-800 bg-slate-950/70 text-slate-300"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setCurrent(item);
                      if (item.status === "generating") poll(item.id);
                    }}
                    className="flex-1 text-left flex items-center gap-2 min-w-0 cursor-pointer"
                  >
                    <span className="font-mono text-[11px] text-slate-400 shrink-0">
                      #{item.id.slice(-6)}
                    </span>
                    <span className="truncate">
                      {item.frameIds.length} frames ({item.totalDuration}s · {item.pacingStyle})
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-medium shrink-0 ${
                        item.status === "completed"
                          ? "bg-emerald-500/15 text-emerald-300"
                          : item.status === "failed"
                            ? "bg-rose-500/15 text-rose-300"
                            : "bg-amber-500/15 text-amber-300"
                      }`}
                    >
                      {item.status}
                    </span>
                    {item.hasAudio && (
                      <span className="text-[10px] text-emerald-400 shrink-0">+Foley</span>
                    )}
                    {item.stale && (
                      <span className="text-[10px] text-amber-400 shrink-0">Stale</span>
                    )}
                  </button>
                  <button
                    type="button"
                    data-testid={`sequence-delete-${item.id}`}
                    disabled={item.status === "generating"}
                    aria-label={`Delete sequence ${item.id}`}
                    onClick={() => void removeSequence(item.id)}
                    className="p-1 text-slate-500 hover:text-rose-400 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
