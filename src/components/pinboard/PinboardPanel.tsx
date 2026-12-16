/* eslint-disable @next/next/no-img-element */
"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  FolderOpen,
  GitBranch,
  Layers,
  ListTree,
  Loader2,
  Pin,
  X,
} from "lucide-react";
import {
  buildBranchingTree,
  flattenBranchTree,
  type BranchTreeGridInput,
  type BranchTreeRow,
} from "@/lib/grids/branching-tree";
import { ASPECT_RATIO_OPTIONS } from "@/lib/grids/preset-catalog";

const MAX_PICKS = 9;
const MAX_TITLE_CHARS = 120;

interface ProjectGrid extends BranchTreeGridInput {
  compositeGridUrl?: string | null;
  childCount: number;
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
  onCreate: (request: {
    sourceFrameIds: string[];
    title?: string;
    aspectRatio?: string;
  }) => Promise<void>;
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
 * Interactive Parent/Child Branching Tree + "Best-Of" Pinboard Aggregator.
 * Displays the project's multi-generation grid hierarchy (or flat list), lets creators expand/collapse
 * branches, jump directly to any generation on the canvas, pin up to 9 tiles in custom order, reorder
 * or remove pins in the sequence tray, choose a target aspect ratio, and synthesize a Best-Of grid.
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
  const [targetAspectRatio, setTargetAspectRatio] = useState<string>("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"tree" | "list">("tree");
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());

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
        list
          .filter((grid) => grid.status === "completed")
          .flatMap((grid) => grid.frames.map((frame) => frame.id))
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

  const frameLookup = useMemo(() => {
    const map = new Map<
      string,
      {
        frameId: string;
        frameIndex: number;
        imageUrl: string;
        shotType: string;
        gridId: string;
        gridPrompt: string;
      }
    >();
    for (const grid of grids) {
      for (const frame of grid.frames) {
        map.set(frame.id, {
          frameId: frame.id,
          frameIndex: frame.frameIndex,
          imageUrl: frame.imageUrl,
          shotType: frame.shotType,
          gridId: grid.id,
          gridPrompt: grid.userPrompt,
        });
      }
    }
    return map;
  }, [grids]);

  const tree = useMemo(
    () => buildBranchingTree(grids, activeGridId),
    [grids, activeGridId]
  );

  const treeRows = useMemo(
    () => flattenBranchTree(tree.roots, collapsedIds),
    [tree.roots, collapsedIds]
  );

  const toggleCollapse = (gridId: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(gridId)) next.delete(gridId);
      else next.add(gridId);
      return next;
    });
  };

  const expandAll = () => {
    setCollapsedIds(new Set());
  };

  const collapseAll = () => {
    const parentIds = new Set<string>();
    const visit = (nodes: typeof tree.roots) => {
      for (const node of nodes) {
        if (node.children.length > 0) {
          parentIds.add(node.grid.id);
          visit(node.children);
        }
      }
    };
    visit(tree.roots);
    setCollapsedIds(parentIds);
  };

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

  const movePick = (frameId: string, delta: -1 | 1) => {
    setCreateError(null);
    setPicks((current) => {
      const idx = current.indexOf(frameId);
      if (idx < 0) return current;
      const target = idx + delta;
      if (target < 0 || target >= current.length) return current;
      const copy = [...current];
      const [item] = copy.splice(idx, 1);
      copy.splice(target, 0, item);
      return copy;
    });
  };

  const removePick = (frameId: string) => {
    setCreateError(null);
    setPicks((current) => current.filter((id) => id !== frameId));
  };

  const create = async () => {
    if (picks.length === 0 || creating || disabled) return;
    setCreating(true);
    setCreateError(null);
    try {
      const text = title.trim();
      await onCreate({
        sourceFrameIds: picks,
        title: text.length > 0 ? text : undefined,
        aspectRatio: targetAspectRatio || undefined,
      });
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

  const renderGridCard = (
    grid: ProjectGrid,
    treeMeta?: { row: BranchTreeRow<ProjectGrid> }
  ) => {
    const isCompleted = grid.status === "completed" && grid.frames.length === 9;
    const isActive = grid.id === activeGridId;
    const onActivePath = Boolean(treeMeta?.row.node.onActivePath);
    const depth = treeMeta?.row.node.depth ?? 0;
    const hasChildren = Boolean(treeMeta?.row.hasChildren);
    const isCollapsed = Boolean(treeMeta?.row.isCollapsed);

    return (
      <li
        key={grid.id}
        data-testid={`project-grid-${grid.id}`}
        data-tree-depth={treeMeta ? depth : undefined}
        style={treeMeta && depth > 0 ? { marginLeft: `${Math.min(depth, 4) * 20}px` } : undefined}
        className={`rounded-lg border p-3 space-y-2 bg-slate-950 transition ${
          isActive
            ? "border-indigo-500/80 ring-1 ring-indigo-500/40"
            : onActivePath
              ? "border-emerald-500/50"
              : "border-slate-800"
        } ${treeMeta && depth > 0 ? "border-l-2 border-l-emerald-500/60" : ""}`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-start gap-2 min-w-0">
            {treeMeta && hasChildren && (
              <button
                type="button"
                onClick={() => toggleCollapse(grid.id)}
                aria-expanded={!isCollapsed}
                aria-label={isCollapsed ? "Expand child branches" : "Collapse child branches"}
                data-testid={`tree-toggle-${grid.id}`}
                className="mt-0.5 p-1 rounded bg-slate-900 border border-slate-700 text-slate-300 hover:bg-slate-800 shrink-0 cursor-pointer"
              >
                {isCollapsed ? (
                  <ChevronRight className="w-3 h-3" />
                ) : (
                  <ChevronDown className="w-3 h-3" />
                )}
              </button>
            )}
            <div className="min-w-0">
              <p className="text-xs text-slate-200 truncate" title={grid.userPrompt}>
                {grid.userPrompt}
              </p>
              <p className="text-[10px] text-slate-500 font-mono flex items-center gap-1.5 flex-wrap">
                <span>
                  #{grid.id.slice(-8)} • {grid.aspectRatio} •{" "}
                  {new Date(grid.createdAt).toLocaleString()}
                </span>
                {(grid.parentGridId || grid.branchedFromSlot !== null) && (
                  <span className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded bg-emerald-500/10 border border-emerald-500/30 text-emerald-300">
                    <GitBranch className="w-2.5 h-2.5" />
                    Slot #{grid.branchedFromSlot ?? "?"}
                  </span>
                )}
                {grid.childCount > 0 && (
                  <span className="text-slate-400">
                    • {grid.childCount} branch{grid.childCount === 1 ? "" : "es"}
                  </span>
                )}
                {!isCompleted && (
                  <span
                    className={`px-1.5 py-0.2 rounded border uppercase text-[9px] ${
                      grid.status === "failed"
                        ? "bg-rose-500/10 border-rose-500/30 text-rose-300"
                        : "bg-amber-500/10 border-amber-500/30 text-amber-300"
                    }`}
                  >
                    {grid.status}
                  </span>
                )}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onOpenGrid(grid.id)}
            disabled={disabled || creating || isActive}
            data-testid={`project-grid-open-${grid.id}`}
            className="shrink-0 px-2 py-1 rounded bg-slate-800 border border-slate-700 text-[11px] text-slate-200 flex items-center gap-1 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            <FolderOpen className="w-3 h-3" />
            {isActive ? "On canvas" : "Open"}
          </button>
        </div>

        {isCompleted ? (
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
                    picked
                      ? "border-amber-400 ring-2 ring-amber-400/60"
                      : "border-slate-800 hover:border-amber-400/60"
                  }`}
                >
                  <img
                    src={frame.imageUrl}
                    alt=""
                    className="absolute inset-0 w-full h-full object-cover"
                  />
                  {picked && (
                    <span className="absolute top-0.5 left-0.5 min-w-4 h-4 px-1 rounded bg-amber-400 text-black text-[10px] font-bold flex items-center justify-center">
                      {order + 1}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        ) : (
          <p className="text-[11px] text-slate-500 italic">
            {grid.status === "generating"
              ? "Tiles are generating — open on canvas to watch live progress."
              : "Grid did not complete — tiles unavailable for pinning."}
          </p>
        )}
      </li>
    );
  };

  return (
    <section
      data-testid="pinboard-panel"
      className="bg-slate-900/80 rounded-xl border border-slate-800 p-5 space-y-4 shadow-xl"
    >
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2.5 flex-wrap">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-2">
            <Pin className="w-4 h-4 text-amber-400" />
            Branching Tree &amp; Best-Of Pinboard
          </h2>
          {grids.length > 0 && (
            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-950 border border-slate-800 text-slate-400">
              {tree.totalNodes} grid{tree.totalNodes === 1 ? "" : "s"} • {tree.branchNodes} branch
              {tree.branchNodes === 1 ? "" : "es"}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {loading && (
            <span className="text-xs text-slate-400 flex items-center gap-1.5" role="status">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" />
              Loading grids...
            </span>
          )}
          {grids.length > 0 && (
            <>
              <div
                className="inline-flex rounded-md border border-slate-800 bg-slate-950 p-0.5"
                role="group"
                aria-label="Grid list view mode"
              >
                <button
                  type="button"
                  data-testid="pinboard-view-tree"
                  aria-pressed={viewMode === "tree"}
                  onClick={() => setViewMode("tree")}
                  className={`px-2 py-1 rounded text-[11px] flex items-center gap-1 cursor-pointer ${
                    viewMode === "tree"
                      ? "bg-indigo-600 text-white font-medium"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  <ListTree className="w-3 h-3" />
                  Tree
                </button>
                <button
                  type="button"
                  data-testid="pinboard-view-list"
                  aria-pressed={viewMode === "list"}
                  onClick={() => setViewMode("list")}
                  className={`px-2 py-1 rounded text-[11px] flex items-center gap-1 cursor-pointer ${
                    viewMode === "list"
                      ? "bg-indigo-600 text-white font-medium"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  <Layers className="w-3 h-3" />
                  List
                </button>
              </div>
              {viewMode === "tree" && tree.branchNodes > 0 && (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    data-testid="pinboard-tree-expand-all"
                    onClick={expandAll}
                    className="px-2 py-1 rounded bg-slate-950 border border-slate-800 text-[10px] text-slate-300 hover:bg-slate-800 cursor-pointer"
                  >
                    Expand all
                  </button>
                  <button
                    type="button"
                    data-testid="pinboard-tree-collapse-all"
                    onClick={collapseAll}
                    className="px-2 py-1 rounded bg-slate-950 border border-slate-800 text-[10px] text-slate-300 hover:bg-slate-800 cursor-pointer"
                  >
                    Collapse all
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {listError && (
        <p role="alert" className="text-xs text-rose-300 flex items-start gap-1.5">
          <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0 text-rose-400" />
          <span>{listError}</span>
        </p>
      )}

      {!listError && !loading && grids.length === 0 && (
        <p className="text-xs text-slate-500">
          No grids in this project yet. Generate a grid or branch from any tile to build your
          branching tree and Best-Of pinboard.
        </p>
      )}

      {grids.length > 0 && (
        <>
          <p className="text-[11px] text-slate-500">
            Click tiles across any completed parent or child branch to pin them (up to 9). Reorder
            selected frames in the tray below; with fewer than 9, the director plans the remaining
            slots around them.
          </p>

          {viewMode === "tree" ? (
            <ul
              data-testid="branch-tree"
              className="space-y-2.5 max-h-[30rem] overflow-y-auto pr-1"
            >
              {treeRows.map((row) => renderGridCard(row.node.grid, { row }))}
            </ul>
          ) : completed.length === 0 ? (
            <p className="text-xs text-slate-500">No completed grids available in list view yet.</p>
          ) : (
            <ul
              data-testid="pinboard-list"
              className="space-y-3 max-h-[30rem] overflow-y-auto pr-1"
            >
              {completed.map((grid) => renderGridCard(grid))}
            </ul>
          )}

          {/* Ordered Pinned Sequence Tray */}
          {completed.length > 0 && (
            <div
              data-testid="pinboard-tray"
              className="rounded-lg border border-slate-800 bg-slate-950/70 p-3 space-y-2.5"
            >
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="font-semibold uppercase tracking-wider text-slate-400">
                  Pinned Sequence Tray
                </span>
                <span className="text-slate-400 font-mono" data-testid="pinboard-count">
                  {picks.length} of {MAX_PICKS} pinned
                </span>
              </div>
              {picks.length === 0 ? (
                <p className="text-[11px] text-slate-500">
                  No tiles pinned yet. Click any tile above to add it to your Best-Of sequence.
                </p>
              ) : (
                <div className="flex items-stretch gap-2 overflow-x-auto pb-1">
                  {picks.map((frameId, idx) => {
                    const info = frameLookup.get(frameId);
                    return (
                      <div
                        key={frameId}
                        data-testid={`pinboard-tray-item-${frameId}`}
                        className="w-28 shrink-0 rounded-md border border-amber-500/40 bg-slate-900 p-1.5 space-y-1.5"
                      >
                        <div className="relative aspect-video rounded overflow-hidden bg-black border border-slate-800">
                          {info?.imageUrl && (
                            <img
                              src={info.imageUrl}
                              alt={info.shotType || `Pinned frame ${idx + 1}`}
                              className="w-full h-full object-cover"
                            />
                          )}
                          <span className="absolute top-0.5 left-0.5 px-1 rounded bg-amber-400 text-black text-[9px] font-bold">
                            #{idx + 1}
                          </span>
                          <button
                            type="button"
                            onClick={() => removePick(frameId)}
                            disabled={creating}
                            aria-label={`Remove pinned frame ${idx + 1}`}
                            data-testid={`pinboard-tray-remove-${frameId}`}
                            className="absolute top-0.5 right-0.5 p-0.5 rounded bg-black/80 text-slate-200 hover:text-rose-400 cursor-pointer disabled:opacity-40"
                          >
                            <X className="w-2.5 h-2.5" />
                          </button>
                        </div>
                        <p
                          className="text-[10px] text-slate-300 truncate"
                          title={info?.shotType ?? frameId}
                        >
                          {info ? `S${info.frameIndex}: ${info.shotType}` : frameId}
                        </p>
                        <div className="flex items-center justify-between gap-1">
                          <button
                            type="button"
                            onClick={() => movePick(frameId, -1)}
                            disabled={creating || idx === 0}
                            aria-label={`Move pinned frame ${idx + 1} left`}
                            data-testid={`pinboard-tray-left-${frameId}`}
                            className="flex-1 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-300 hover:bg-slate-700 flex items-center justify-center disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                          >
                            <ArrowLeft className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => movePick(frameId, 1)}
                            disabled={creating || idx === picks.length - 1}
                            aria-label={`Move pinned frame ${idx + 1} right`}
                            data-testid={`pinboard-tray-right-${frameId}`}
                            className="flex-1 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-300 hover:bg-slate-700 flex items-center justify-center disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                          >
                            <ArrowRight className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {completed.length > 0 && (
            <div className="flex items-end gap-3 flex-wrap">
              <label className="flex-1 min-w-44 block space-y-1 text-[11px] text-slate-400">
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

              <label className="w-44 block space-y-1 text-[11px] text-slate-400">
                <span>Target Aspect Ratio</span>
                <select
                  value={targetAspectRatio}
                  disabled={creating}
                  data-testid="pinboard-aspect-select"
                  onChange={(event) => setTargetAspectRatio(event.target.value)}
                  className="w-full rounded-md bg-slate-950 border border-slate-800 px-2 py-1.5 text-xs text-slate-200 focus:outline-none focus:ring-2 focus:ring-amber-500 disabled:opacity-50"
                >
                  <option value="">Inherit from 1st pick</option>
                  {ASPECT_RATIO_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              <button
                type="button"
                data-testid="pinboard-clear"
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
                {creating ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Pin className="w-3.5 h-3.5" />
                )}
                {creating ? "Creating..." : "Create Best-Of Grid"}
              </button>
            </div>
          )}

          {createError && (
            <p
              role="alert"
              data-testid="pinboard-error"
              className="text-xs text-rose-300 flex items-start gap-1.5"
            >
              <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0 text-rose-400" />
              <span>{createError}</span>
            </p>
          )}
        </>
      )}
    </section>
  );
}
