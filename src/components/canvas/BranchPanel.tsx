"use client";

import React, { useState } from "react";
import { AlertCircle, GitBranch, Loader2, X } from "lucide-react";

const MAX_PROMPT_CHARS = 2000;
const SLOTS = [1, 2, 3, 4, 5, 6, 7, 8, 9];

/** Body of `POST /api/grids/{gridId}/frames/{frameIndex}/branch` as the panel fills it. */
export interface BranchRequest {
  userPrompt?: string;
  anchorSlot: number;
}

export interface BranchPanelTile {
  frameIndex: number;
  shotType?: string;
}

export interface BranchPanelProps {
  tile: BranchPanelTile;
  /** True while the branch request is in flight. */
  busy: boolean;
  /** False when the grid cannot be branched right now. */
  enabled: boolean;
  /** The API's answer to the last branch that failed. */
  error: string | null;
  onApply: (request: BranchRequest) => void;
  onClose: () => void;
}

/**
 * "Expand from This Frame": starts a new 3×3 grid that keeps this tile in its anchor slot and
 * explores 8 new angles of the same moment.
 */
export default function BranchPanel({ tile, busy, enabled, error, onApply, onClose }: BranchPanelProps) {
  const [prompt, setPrompt] = useState("");
  const [anchorSlot, setAnchorSlot] = useState(5);

  const fieldClass =
    "w-full rounded-md bg-slate-950 border border-slate-800 px-2 py-1.5 text-xs text-slate-200 placeholder-slate-600 focus:outline-none focus:ring-2 focus:ring-emerald-500 disabled:opacity-50";

  return (
    <form
      data-testid="branch-panel"
      aria-label={`Expand from slot ${tile.frameIndex}`}
      onSubmit={(event) => {
        event.preventDefault();
        if (busy || !enabled) return;
        const text = prompt.trim();
        onApply({ userPrompt: text.length > 0 ? text : undefined, anchorSlot });
      }}
      className="rounded-lg border border-emerald-500/30 bg-slate-950/80 p-4 space-y-3"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
          <GitBranch className="w-3.5 h-3.5 text-emerald-400" />
          Expand from This Frame — Slot {tile.frameIndex}
          {tile.shotType ? <span className="normal-case text-slate-500 font-normal">({tile.shotType})</span> : null}
        </h3>
        <button
          type="button"
          onClick={onClose}
          disabled={busy}
          aria-label="Close the branch panel"
          className="p-1 rounded text-slate-400 hover:text-white disabled:opacity-40 cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <p className="text-[11px] text-slate-500">
        A new grid is started. This tile is copied unchanged into its anchor slot; the director plans 8
        new angles of the same moment around it. The current grid stays as it is.
      </p>

      <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
        <label className="sm:col-span-3 block space-y-1 text-[11px] text-slate-400">
          <span>What to explore (optional)</span>
          <textarea
            value={prompt}
            rows={2}
            maxLength={MAX_PROMPT_CHARS}
            disabled={busy}
            data-testid="grid-branch-prompt"
            placeholder="Leave empty to keep the grid's prompt, e.g. closer on the hands, reverse angles"
            onChange={(event) => setPrompt(event.target.value)}
            className={`${fieldClass} resize-y`}
          />
        </label>
        <label className="block space-y-1 text-[11px] text-slate-400">
          <span>Anchor slot in the new grid</span>
          <select
            value={anchorSlot}
            disabled={busy}
            data-testid="grid-branch-anchor"
            onChange={(event) => setAnchorSlot(Number(event.target.value))}
            className={fieldClass}
          >
            {SLOTS.map((slot) => (
              <option key={slot} value={slot}>
                Slot {slot}
                {slot === 5 ? " (centre)" : ""}
              </option>
            ))}
          </select>
        </label>
      </div>

      {error && (
        <p role="alert" data-testid="grid-branch-error" className="text-xs text-rose-300 flex items-start gap-1.5">
          <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0 text-rose-400" />
          <span>{error}</span>
        </p>
      )}

      <div className="flex items-center justify-end gap-2">
        <button
          type="submit"
          disabled={busy || !enabled}
          data-testid="grid-branch-apply"
          className="px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
        >
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <GitBranch className="w-3.5 h-3.5" />}
          {busy ? "Planning the new grid..." : "Start Branched Grid"}
        </button>
      </div>
    </form>
  );
}
