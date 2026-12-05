"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, Download, Film, Loader2, Play, Trash2, X } from "lucide-react";
import {
  DEFAULT_MOTION_PRESET,
  DEFAULT_TRANSITION_DURATION,
  MAX_TRANSITION_NOTES_CHARS,
  MOTION_CURVES,
  MOTION_PRESETS,
  MOTION_PRESET_KEYS,
  MotionCurve,
  MotionPresetKey,
  TRANSITION_DURATIONS,
  TransitionDuration,
  sampleMotionCurve,
} from "@/lib/videos/motion-plan";

const POLL_INTERVAL_MS = 2000;

export interface TransitionPanelTile {
  id: string;
  frameIndex: number;
  shotType?: string;
  imageUrl: string;
}

export interface TransitionPanelProps {
  /** Start Frame [A]: the tile the panel was opened from. */
  tile: TransitionPanelTile;
  /** The other tiles of the grid that have a picture: the choices for End Frame [B]. */
  candidates: TransitionPanelTile[];
  onClose: () => void;
}

/** A transition as `GET /api/videos/transition/{id}` answers it (only the fields the panel shows). */
interface TransitionItem {
  id: string;
  status: "generating" | "completed" | "failed";
  endFrameId: string | null;
  endFrameIndex: number | null;
  durationSeconds: number;
  pacingStyle: string;
  motionCurve: MotionCurve | null;
  motionIntensity: number | null;
  cameraSentence: string | null;
  transitionNarrative: string | null;
  foleyPrompt: string | null;
  videoUrl: string | null;
  posterUrl: string | null;
  stale: boolean;
  error: string | null;
  createdAt: string;
}

const CURVE_LABELS: Record<MotionCurve, string> = {
  linear: "Linear",
  ease_in: "Ease in",
  ease_out: "Ease out",
  ease_in_out: "Ease in-out",
};

async function readError(res: Response, fallback: string): Promise<string> {
  try {
    const body: unknown = await res.json();
    if (body && typeof body === "object" && "error" in body && typeof body.error === "string") {
      return body.error;
    }
  } catch {
    // The response body is not JSON; report the HTTP status instead
  }
  return `${fallback} (HTTP ${res.status})`;
}

function readTransition(json: unknown): TransitionItem | null {
  if (json && typeof json === "object" && "transition" in json) {
    const transition = (json as { transition: unknown }).transition;
    if (transition && typeof transition === "object" && "id" in transition) return transition as TransitionItem;
  }
  return null;
}

/** The motion curve as a small graph: time runs left to right, progress bottom to top. */
function CurveGraph({ curve }: { curve: MotionCurve }) {
  const size = 56;
  const pad = 4;
  const points = sampleMotionCurve(curve, 24)
    .map(({ t, value }) => `${(pad + t * (size - 2 * pad)).toFixed(2)},${(size - pad - value * (size - 2 * pad)).toFixed(2)}`)
    .join(" ");
  return (
    <svg
      data-testid="transition-curve-graph"
      data-curve={curve}
      role="img"
      aria-label={`Motion curve: ${CURVE_LABELS[curve]}`}
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      className="shrink-0 rounded border border-slate-800 bg-slate-950"
    >
      <line x1={pad} y1={size - pad} x2={size - pad} y2={pad} stroke="#334155" strokeWidth="1" strokeDasharray="2 3" />
      <polyline points={points} fill="none" stroke="#f59e0b" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * "Animate to Frame": renders the Image-to-Video transition from this tile (Start Frame [A]) to
 * another tile of the grid (End Frame [B]) with a motion preset, and plays the result. The panel
 * talks to `/api/videos/transition` itself; a transition changes no tile, so the grid is not locked.
 */
export default function TransitionPanel({ tile, candidates, onClose }: TransitionPanelProps) {
  const [endFrameId, setEndFrameId] = useState<string | null>(null);
  const [preset, setPreset] = useState<MotionPresetKey>(DEFAULT_MOTION_PRESET);
  const [curve, setCurve] = useState<MotionCurve | "preset">("preset");
  const [duration, setDuration] = useState<TransitionDuration>(DEFAULT_TRANSITION_DURATION);
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [current, setCurrent] = useState<TransitionItem | null>(null);
  const [items, setItems] = useState<TransitionItem[] | null>(null);
  const alive = useRef(true);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadItems = useCallback(async () => {
    try {
      const res = await fetch(`/api/videos/transition?frameId=${encodeURIComponent(tile.id)}`);
      if (!res.ok) {
        throw new Error(await readError(res, "Could not load the transitions of this tile"));
      }
      const json: unknown = await res.json();
      const list =
        json && typeof json === "object" && "transitions" in json && Array.isArray(json.transitions)
          ? (json.transitions as TransitionItem[])
          : [];
      if (alive.current) setItems(list);
      return list;
    } catch (err: unknown) {
      if (alive.current) setError(err instanceof Error ? err.message : String(err));
      return [];
    }
  }, [tile.id]);

  /** Asks for the transition's state every 2 s until it is completed or failed. */
  const poll = useCallback(
    (id: string) => {
      if (pollTimer.current) clearTimeout(pollTimer.current);
      const tick = async () => {
        if (!alive.current) return;
        try {
          const res = await fetch(`/api/videos/transition/${encodeURIComponent(id)}`);
          if (!res.ok) {
            throw new Error(await readError(res, "Could not read the transition"));
          }
          const transition = readTransition(await res.json());
          if (!alive.current) return;
          if (transition) {
            setCurrent(transition);
            if (transition.status !== "generating") {
              void loadItems();
              return;
            }
          }
        } catch (err: unknown) {
          if (!alive.current) return;
          setError(err instanceof Error ? err.message : String(err));
          setCurrent((shown) => (shown && shown.id === id ? { ...shown, status: "failed", error: null } : shown));
          return;
        }
        pollTimer.current = setTimeout(tick, POLL_INTERVAL_MS);
      };
      pollTimer.current = setTimeout(tick, POLL_INTERVAL_MS);
    },
    [loadItems]
  );

  useEffect(() => {
    alive.current = true;
    void loadItems().then((list) => {
      // A render started before the panel was closed is followed again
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
  }, [loadItems, poll]);

  const generating = submitting || current?.status === "generating";
  const shownCurve: MotionCurve = curve === "preset" ? MOTION_PRESETS[preset].curve : curve;
  const endTile = candidates.find((candidate) => candidate.id === endFrameId);

  const generate = async (force: boolean) => {
    if (generating || !endFrameId) return;
    setError(null);
    setSubmitting(true);
    try {
      const text = notes.trim();
      const res = await fetch("/api/videos/transition", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          startFrameId: tile.id,
          endFrameId,
          durationSeconds: duration,
          pacingStyle: preset,
          ...(curve !== "preset" ? { motionCurve: curve } : {}),
          ...(text ? { notes: text } : {}),
          ...(force ? { force: true } : {}),
        }),
      });
      if (!res.ok) {
        throw new Error(await readError(res, "The transition could not be started"));
      }
      const transition = readTransition(await res.json());
      if (!alive.current || !transition) return;
      setCurrent(transition);
      if (transition.status === "generating") poll(transition.id);
      void loadItems();
    } catch (err: unknown) {
      if (alive.current) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (alive.current) setSubmitting(false);
    }
  };

  const removeItem = async (id: string) => {
    setError(null);
    try {
      const res = await fetch(`/api/videos/transition/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (!res.ok) {
        throw new Error(await readError(res, "The transition could not be deleted"));
      }
      if (!alive.current) return;
      setCurrent((shown) => (shown?.id === id ? null : shown));
      await loadItems();
    } catch (err: unknown) {
      if (alive.current) setError(err instanceof Error ? err.message : String(err));
    }
  };

  const fieldClass =
    "rounded-md bg-slate-950 border border-slate-800 px-2 py-1.5 text-xs text-slate-200 placeholder-slate-600 focus:outline-none focus:ring-2 focus:ring-amber-500 disabled:opacity-50";
  const failure = error ?? (current?.status === "failed" ? current.error : null);

  return (
    <form
      data-testid="transition-panel"
      aria-label={`Animate from slot ${tile.frameIndex}`}
      onSubmit={(event) => {
        event.preventDefault();
        void generate(false);
      }}
      className="rounded-lg border border-amber-500/30 bg-slate-950/80 p-4 space-y-3"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
          <Film className="w-3.5 h-3.5 text-amber-400" />
          Animate to Frame — Start [A] Slot {tile.frameIndex}
          {tile.shotType ? <span className="normal-case text-slate-500 font-normal">({tile.shotType})</span> : null}
        </h3>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close transition panel"
          className="rounded p-1 text-slate-400 hover:text-slate-200 hover:bg-slate-800 cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <fieldset className="space-y-1" disabled={generating}>
        <legend className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">End Frame [B]</legend>
        {candidates.length === 0 ? (
          <p className="text-[11px] text-slate-500">No other tile of this grid has a picture.</p>
        ) : (
          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="End frame">
            {candidates.map((candidate) => {
              const selected = candidate.id === endFrameId;
              return (
                <button
                  key={candidate.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  aria-label={`End frame: slot ${candidate.frameIndex}`}
                  title={candidate.shotType}
                  data-testid={`transition-end-${candidate.frameIndex}`}
                  onClick={() => setEndFrameId(candidate.id)}
                  className={`relative w-16 h-10 overflow-hidden rounded border-2 cursor-pointer disabled:cursor-not-allowed ${
                    selected ? "border-amber-400" : "border-slate-700 hover:border-slate-500"
                  }`}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={candidate.imageUrl} alt="" className="w-full h-full object-cover" draggable={false} />
                  <span className="absolute bottom-0 left-0 bg-black/70 px-1 text-[9px] font-mono text-slate-200">
                    {candidate.frameIndex}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </fieldset>

      <div className="flex flex-wrap items-end gap-3">
        <label className="space-y-1 text-[11px] text-slate-400">
          <span className="block font-semibold uppercase tracking-wider">Motion preset</span>
          <select
            data-testid="transition-preset"
            value={preset}
            disabled={generating}
            onChange={(event) => setPreset(event.target.value as MotionPresetKey)}
            className={fieldClass}
          >
            {MOTION_PRESET_KEYS.map((key) => (
              <option key={key} value={key}>
                {MOTION_PRESETS[key].label} (intensity {MOTION_PRESETS[key].minIntensity}–{MOTION_PRESETS[key].maxIntensity})
              </option>
            ))}
          </select>
        </label>

        <label className="space-y-1 text-[11px] text-slate-400">
          <span className="block font-semibold uppercase tracking-wider">Motion curve</span>
          <select
            data-testid="transition-curve"
            value={curve}
            disabled={generating}
            onChange={(event) => setCurve(event.target.value as MotionCurve | "preset")}
            className={fieldClass}
          >
            <option value="preset">From preset ({CURVE_LABELS[MOTION_PRESETS[preset].curve]})</option>
            {MOTION_CURVES.map((value) => (
              <option key={value} value={value}>
                {CURVE_LABELS[value]}
              </option>
            ))}
          </select>
        </label>

        <CurveGraph curve={shownCurve} />

        <div className="space-y-1 text-[11px] text-slate-400">
          <span className="block font-semibold uppercase tracking-wider">Duration</span>
          <div className="flex gap-1" role="radiogroup" aria-label="Clip duration">
            {TRANSITION_DURATIONS.map((seconds) => (
              <button
                key={seconds}
                type="button"
                role="radio"
                aria-checked={duration === seconds}
                data-testid={`transition-duration-${seconds}`}
                disabled={generating}
                onClick={() => setDuration(seconds)}
                className={`px-2.5 py-1.5 rounded-md border text-xs cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                  duration === seconds
                    ? "bg-amber-600 border-amber-300 text-white"
                    : "bg-slate-950 border-slate-800 text-slate-300 hover:border-slate-600"
                }`}
              >
                {seconds} s
              </button>
            ))}
          </div>
        </div>
      </div>

      <p className="text-[11px] text-slate-500" data-testid="transition-preset-note">
        {MOTION_PRESETS[preset].pacing}.
      </p>

      <label className="block space-y-1 text-[11px] text-slate-400">
        <span className="block font-semibold uppercase tracking-wider">Director notes (optional)</span>
        <input
          type="text"
          data-testid="transition-notes"
          value={notes}
          maxLength={MAX_TRANSITION_NOTES_CHARS}
          disabled={generating}
          onChange={(event) => setNotes(event.target.value)}
          placeholder="e.g. keep the subject centred, rain keeps falling"
          className={`w-full ${fieldClass}`}
        />
      </label>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="submit"
          data-testid="transition-generate"
          disabled={generating || !endFrameId}
          className="px-3 py-1.5 rounded-md bg-amber-600 hover:bg-amber-500 text-xs font-semibold text-white flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
        >
          {generating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
          {generating
            ? "Rendering..."
            : endTile
              ? `Generate ${tile.frameIndex} → ${endTile.frameIndex}`
              : "Pick an end frame"}
        </button>
        {current?.status === "completed" && !generating && endFrameId === current.endFrameId && (
          <button
            type="button"
            data-testid="transition-regenerate"
            onClick={() => void generate(true)}
            className="px-3 py-1.5 rounded-md bg-slate-800 border border-slate-700 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer"
          >
            Render again
          </button>
        )}
        {current && (
          <span role="status" data-testid="transition-status" data-status={current.status} className="text-[11px] text-slate-400">
            {current.status === "generating"
              ? "The video model is rendering; this takes a few minutes."
              : current.status === "completed"
                ? `Ready: ${current.durationSeconds} s clip`
                : "The render failed."}
          </span>
        )}
      </div>

      {failure && (
        <p role="alert" data-testid="transition-error" className="text-xs text-rose-300 flex items-start gap-1.5">
          <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0 text-rose-400" />
          <span>{failure}</span>
        </p>
      )}

      {current?.status === "completed" && current.videoUrl && (
        <div className="space-y-2" data-testid="transition-result">
          <video
            key={current.videoUrl}
            data-testid="transition-player"
            src={current.videoUrl}
            poster={current.posterUrl ?? undefined}
            controls
            loop
            muted
            playsInline
            preload="auto"
            className="w-full max-w-xl rounded border border-slate-800 bg-black"
          />
          {current.stale && (
            <p data-testid="transition-stale" className="text-[11px] text-amber-300">
              A tile of this pair changed since the clip was rendered; generate it again for the new picture.
            </p>
          )}
          <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 text-[11px] text-slate-300">
            <dt className="text-slate-500">Camera</dt>
            <dd data-testid="transition-camera">
              {current.cameraSentence}
              {current.motionIntensity !== null ? ` (intensity ${current.motionIntensity}/10)` : ""}
            </dd>
            <dt className="text-slate-500">Narrative</dt>
            <dd data-testid="transition-narrative">{current.transitionNarrative}</dd>
            <dt className="text-slate-500">Foley</dt>
            <dd data-testid="transition-foley">{current.foleyPrompt}</dd>
          </dl>
          <a
            href={current.videoUrl}
            download={`transition_${tile.frameIndex}-to-${current.endFrameIndex ?? "x"}_${current.durationSeconds}s.mp4`}
            data-testid="transition-download"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-slate-800 border border-slate-700 hover:bg-slate-700 text-xs text-slate-200"
          >
            <Download className="w-3.5 h-3.5" />
            Download MP4
          </a>
        </div>
      )}

      <div className="space-y-1" data-testid="transition-list">
        <h4 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          Transitions from this tile{items ? ` (${items.length})` : ""}
        </h4>
        {items === null ? (
          <p className="text-[11px] text-slate-500">Loading...</p>
        ) : items.length === 0 ? (
          <p className="text-[11px] text-slate-500">None yet.</p>
        ) : (
          <ul className="space-y-1 max-h-40 overflow-y-auto pr-1">
            {items.map((item) => (
              <li
                key={item.id}
                data-testid={`transition-item-${item.id}`}
                data-status={item.status}
                className="flex items-center justify-between gap-2 text-[11px] text-slate-300 bg-slate-950 border border-slate-800 rounded px-2 py-1"
              >
                <button
                  type="button"
                  disabled={item.status !== "completed"}
                  onClick={() => setCurrent(item)}
                  title={item.status === "completed" ? "Show this clip" : undefined}
                  className="min-w-0 truncate text-left enabled:hover:text-white enabled:cursor-pointer"
                >
                  {tile.frameIndex} → {item.endFrameIndex ?? "deleted frame"} · {item.durationSeconds} s ·{" "}
                  {isPresetKey(item.pacingStyle) ? MOTION_PRESETS[item.pacingStyle].label : item.pacingStyle}
                  <span className="ml-2 text-slate-500">
                    {item.status === "generating" ? "rendering" : item.status === "failed" ? "failed" : item.stale ? "stale" : "ready"}
                  </span>
                </button>
                <button
                  type="button"
                  aria-label="Delete this transition"
                  data-testid={`transition-delete-${item.id}`}
                  disabled={item.status === "generating"}
                  onClick={() => void removeItem(item.id)}
                  className="shrink-0 rounded p-0.5 text-slate-400 hover:text-rose-300 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </form>
  );
}

function isPresetKey(value: string): value is MotionPresetKey {
  return (MOTION_PRESET_KEYS as readonly string[]).includes(value);
}
