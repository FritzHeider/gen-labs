/* eslint-disable @next/next/no-img-element */
"use client";

import React, { useCallback, useEffect, useState } from "react";
import { AlertCircle, FolderOpen, GitBranch, Loader2, Pin } from "lucide-react";

const MAX_PICKS = 9;
const MAX_TITLE_CHARS = 120;

interface ProjectGrid {
  id: string;
  userPrompt: string;
  status: string;
  aspectRatio: string;
  parentGridId: string | null;
  branchedFromSlot: number | null;
  createdAt: string;
  childCount: number;
  frames: Array<{ id: string; frameIndex: number; imageUrl: string; shotType: string }>;
}

export interface PinboardPanelProps {
  projectId: string;
  /** The grid shown on the canvas, marked in the list. */
  activeGridId: string | null;
  /** Changes whenever the list should be loaded again (a grid finished). */
  refreshKey: number;
  /** True while a grid is generating: opening and creating are disabled. */
  disabled: boolean;
  onOpenGrid: (gridId: string) => void;
  /** Creates the pinboard grid; rejects with the API's error text. */
  onCreate: (request: { sourceFrameIds: string[]; title?: string }) => Promise<void>;
}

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

/**
 * The project's grids with their tiles. A click on a tile of a completed grid pins it (up to 9,
 * across grids, in click order); "Create Best-Of Grid" builds a new grid from the pins. Each grid can
 * also be opened on the canvas.
 */
export default function PinboardPanel({
  projectId,
  activeGridId,
  refreshKey,
  disabled,
  onOpenGrid,
  onCreate,
}: PinboardPanelProps) {
  const [grids, setGrids] = useState<ProjectGrid[]>([]);
  const [loading, setLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [picks, setPicks] = useState<string[]>([]);
  const [title, setTitle] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const load = useCallback(async (forProjectId: string, isCurrent: () => boolean) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(forProjectId)}/grids`);
      if (!res.ok) {
        throw new Error(await readError(res, "Could not load the project's grids"));
      }
      const json = await res.json();
      if (!isCurrent()) return;
      const list: ProjectGrid[] = Array.isArray(json.data) ? json.data : [];
      setGrids(list);
      setListError(null);
      // A pin whose frame is gone (or whose grid is no longer completed) is dropped
      const pinnable = new Set(
        list.filter((grid) => grid.status === "completed").flatMap((grid) => grid.frames.map((frame) => frame.id))
      );
      setPicks((current) => current.filter((frameId) => pinnable.has(frameId)));
    } catch (err: unknown) {
      if (isCurrent()) setListError(err instanceof Error ? err.message : String(err));
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!projectId) return;
    let current = true;
    void load(projectId, () => current);
    return () => {
      current = false;
    };
  }, [projectId, refreshKey, load]);

  const togglePick = (frameId: string) => {
    setCreateError(null);
    setPicks((current) =>
      current.includes(frameId)
        ? current.filter((id) => id !== frameId)
        : current.length >= MAX_PICKS
          ? current
          : [...current, frameId]
    );
  };

  const create = async () => {
    if (picks.length === 0 || creating || disabled) return;
    setCreating(true);
    setCreateError(null);
    try {
      const text = title.trim();
      await onCreate({ sourceFrameIds: picks, title: text.length > 0 ? text : undefined });
      setPicks([]);
      setTitle("");
    } catch (err: unknown) {
      setCreateError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  };

  const completed = grids.filter((grid) => grid.status === "completed" && grid.frames.length === 9);
  const openSlots = MAX_PICKS - picks.length;

  return (
    <section
      data-testid="pinboard-panel"
      className="bg-slate-900/80 rounded-xl border border-slate-800 p-5 space-y-4 shadow-xl"
    >
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-2">
          <Pin className="w-4 h-4 text-amber-400" />
          Project Grids & Best-Of Pinboard
        </h2>
        {loading && (
          <span className="text-xs text-slate-400 flex items-center gap-1.5" role="status">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" />
            Loading grids...
          </span>
        )}
      </div>

      {listError && (
        <p role="alert" className="text-xs text-rose-300 flex items-start gap-1.5">
          <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0 text-rose-400" />
          <span>{listError}</span>
        </p>
      )}

      {!listError && !loading && completed.length === 0 && (
        <p className="text-xs text-slate-500">
          No completed grid in this project yet. Finished grids appear here; their tiles can be pinned
          into a Best-Of grid.
        </p>
      )}

      {completed.length > 0 && (
        <>
          <p className="text-[11px] text-slate-500">
            Click tiles to pin them (up to 9, from any grids). They fill the new grid in the order you
            pick them; with fewer than 9, the director plans the remaining slots around them.
          </p>

          <ul className="space-y-3 max-h-[28rem] overflow-y-auto pr-1">
            {completed.map((grid) => (
              <li
                key={grid.id}
                data-testid={`project-grid-${grid.id}`}
                className={`rounded-lg border p-3 space-y-2 bg-slate-950 ${
                  grid.id === activeGridId ? "border-indigo-500/60" : "border-slate-800"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-xs text-slate-200 truncate" title={grid.userPrompt}>
                      {grid.userPrompt}
                    </p>
                    <p className="text-[10px] text-slate-500 font-mono flex items-center gap-1.5">
                      #{grid.id.slice(-8)} • {grid.aspectRatio} • {new Date(grid.createdAt).toLocaleString()}
                      {grid.parentGridId && (
                        <span className="flex items-center gap-0.5 text-emerald-400">
                          <GitBranch className="w-3 h-3" />
                          branch of slot {grid.branchedFromSlot}
                        </span>
                      )}
                      {grid.childCount > 0 && <span>• {grid.childCount} branch{grid.childCount === 1 ? "" : "es"}</span>}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onOpenGrid(grid.id)}
                    disabled={disabled || creating || grid.id === activeGridId}
                    data-testid={`project-grid-open-${grid.id}`}
                    className="shrink-0 px-2 py-1 rounded bg-slate-800 border border-slate-700 text-[11px] text-slate-200 flex items-center gap-1 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                  >
                    <FolderOpen className="w-3 h-3" />
                    {grid.id === activeGridId ? "On canvas" : "Open"}
                  </button>
                </div>
                <div className="grid grid-cols-9 gap-1">
                  {grid.frames.map((frame) => {
                    const order = picks.indexOf(frame.id);
                    const picked = order >= 0;
                    return (
                      <button
                        key={frame.id}
                        type="button"
                        onClick={() => togglePick(frame.id)}
                        disabled={creating || (!picked && openSlots === 0)}
                        aria-pressed={picked}
                        aria-label={`${picked ? "Unpin" : "Pin"} slot ${frame.frameIndex}: ${frame.shotType}`}
                        title={frame.shotType}
                        data-testid={`pinboard-frame-${frame.id}`}
                        className={`relative aspect-square rounded overflow-hidden border cursor-pointer disabled:cursor-not-allowed disabled:opacity-40 ${
                          picked ? "border-amber-400 ring-2 ring-amber-400/60" : "border-slate-800 hover:border-amber-400/60"
                        }`}
                      >
                        <img src={frame.imageUrl} alt="" className="absolute inset-0 w-full h-full object-cover" />
                        {picked && (
                          <span className="absolute top-0.5 left-0.5 min-w-4 h-4 px-1 rounded bg-amber-400 text-black text-[10px] font-bold flex items-center justify-center">
                            {order + 1}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </li>
            ))}
          </ul>

          <div className="flex items-end gap-3 flex-wrap">
            <label className="flex-1 min-w-48 block space-y-1 text-[11px] text-slate-400">
              <span>Title of the Best-Of grid (optional)</span>
              <input
                type="text"
                value={title}
                maxLength={MAX_TITLE_CHARS}
                disabled={creating}
                data-testid="pinboard-title"
                placeholder={`Best-Of Pinboard (${picks.length} frame${picks.length === 1 ? "" : "s"})`}
                onChange={(event) => setTitle(event.target.value)}
                className="w-full rounded-md bg-slate-950 border border-slate-800 px-2 py-1.5 text-xs text-slate-200 placeholder-slate-600 focus:outline-none focus:ring-2 focus:ring-amber-500 disabled:opacity-50"
              />
            </label>
            <span className="text-[11px] text-slate-400 pb-2" data-testid="pinboard-count">
              {picks.length} of {MAX_PICKS} pinned
            </span>
            <button
              type="button"
              onClick={() => setPicks([])}
              disabled={creating || picks.length === 0}
              className="px-3 py-1.5 rounded-md bg-slate-800 border border-slate-700 text-xs text-slate-200 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              Clear
            </button>
            <button
              type="button"
              onClick={() => void create()}
              disabled={disabled || creating || picks.length === 0}
              data-testid="pinboard-create"
              className="px-3 py-1.5 rounded-md bg-amber-500 hover:bg-amber-400 text-xs font-semibold text-black flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              {creating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Pin className="w-3.5 h-3.5" />}
              {creating ? "Creating..." : "Create Best-Of Grid"}
            </button>
          </div>

          {createError && (
            <p role="alert" data-testid="pinboard-error" className="text-xs text-rose-300 flex items-start gap-1.5">
              <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0 text-rose-400" />
              <span>{createError}</span>
            </p>
          )}
        </>
      )}
    </section>
  );
}
