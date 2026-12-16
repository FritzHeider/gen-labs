/* eslint-disable @next/next/no-img-element */
"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { AlertCircle, Eraser, Loader2, Lock, Pencil, Plus, Trash2, Wand2 } from "lucide-react";

export interface AssetSelection {
  assetId: string;
  /** Frame indexes (1..9) the asset appears in. */
  frames: number[];
}

interface AssetItem {
  id: string;
  name: string;
  category: string;
  referenceImageUrl: string;
  cutoutImageUrl: string | null;
  lockedVisualDna: string;
}

interface AssetLockerPanelProps {
  selection: AssetSelection[];
  onSelectionChange: (next: AssetSelection[]) => void;
  disabled?: boolean;
  /** Slot that will show the reference image as supplied, when a reference image is set. */
  anchorSlotWithReference?: number | null;
}

const MAX_SELECTED = 3;
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const ALL_FRAMES = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const HERO_FRAMES = [5];
const CORNER_FRAMES = [1, 3, 7, 9];

function framesEqual(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((val, idx) => val === b[idx]);
}

const CATEGORIES = [
  { id: "character", label: "Character" },
  { id: "mascot", label: "Mascot" },
  { id: "product", label: "Product / Prop" },
  { id: "environment", label: "Environment" },
  { id: "style_dna", label: "Style DNA" },
];

const CHECKERBOARD: React.CSSProperties = {
  backgroundImage:
    "linear-gradient(45deg, #334155 25%, transparent 25%), linear-gradient(-45deg, #334155 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #334155 75%), linear-gradient(-45deg, transparent 75%, #334155 75%)",
  backgroundSize: "12px 12px",
  backgroundPosition: "0 0, 0 6px, 6px -6px, -6px 0",
  backgroundColor: "#0f172a",
};

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function readApiError(res: Response, fallback: string): Promise<string> {
  try {
    const body: unknown = await res.json();
    if (body && typeof body === "object" && "error" in body && typeof body.error === "string") {
      const details =
        "details" in body && body.details && typeof body.details === "object"
          ? Object.values(body.details as Record<string, unknown>)
              .flat()
              .filter((item): item is string => typeof item === "string")
          : [];
      return details.length > 0 ? `${body.error}: ${details.join("; ")}` : body.error;
    }
  } catch {
    // The response body is not JSON; report the HTTP status instead
  }
  return `${fallback} (HTTP ${res.status})`;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("The file could not be read as an image"));
    };
    reader.onerror = () => reject(reader.error ?? new Error("The file could not be read"));
    reader.readAsDataURL(file);
  });
}

function formatStyleDna(dna: Record<string, unknown>): string {
  const lines: Array<[string, unknown]> = [
    ["Subject", dna.subject_dna],
    ["Environment", dna.environment_dna],
    ["Lighting", dna.lighting_and_lut],
    ["Lens", dna.lens_and_composition],
    ["Medium", dna.artistic_medium],
    ["Avoid", dna.negative_cues],
  ];
  return lines
    .filter(([, value]) => typeof value === "string" && value.trim().length > 0)
    .map(([label, value]) => `${label}: ${String(value).trim()}`)
    .join("\n");
}

export default function AssetLockerPanel({
  selection,
  onSelectionChange,
  disabled = false,
  anchorSlotWithReference = null,
}: AssetLockerPanelProps) {
  const [assets, setAssets] = useState<AssetItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyAssetId, setBusyAssetId] = useState<string | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<string>("all");

  const [editingAssetId, setEditingAssetId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editCategory, setEditCategory] = useState("character");
  const [editDna, setEditDna] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);

  const [formOpen, setFormOpen] = useState(false);
  const [name, setName] = useState("");
  const [category, setCategory] = useState("character");
  const [dna, setDna] = useState("");
  const [imageDataUrl, setImageDataUrl] = useState("");
  const [creating, setCreating] = useState(false);
  const [extracting, setExtracting] = useState(false);

  const loadAssets = useCallback(async () => {
    const res = await fetch("/api/assets");
    if (!res.ok) {
      throw new Error(await readApiError(res, "Could not load the asset locker"));
    }
    const json = await res.json();
    setAssets(Array.isArray(json.data) ? (json.data as AssetItem[]) : []);
  }, []);

  useEffect(() => {
    let cancelled = false;
    loadAssets()
      .catch((err: unknown) => {
        if (!cancelled) setError(`Asset locker unavailable: ${describeError(err)}`);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [loadAssets]);

  const handleFile = async (file: File | undefined) => {
    setError(null);
    if (!file) {
      setImageDataUrl("");
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setImageDataUrl("");
      setError(`"${file.name}" is too large (limit 10 MB)`);
      return;
    }
    try {
      setImageDataUrl(await readFileAsDataUrl(file));
    } catch (err: unknown) {
      setImageDataUrl("");
      setError(describeError(err));
    }
  };

  const handleExtractDna = async () => {
    if (!imageDataUrl) {
      setError("Choose a reference image before extracting its DNA");
      return;
    }
    setExtracting(true);
    setError(null);
    try {
      const res = await fetch("/api/styles/extract-dna", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imageUrl: imageDataUrl, userNotes: name.trim() || undefined }),
      });
      if (!res.ok) {
        throw new Error(await readApiError(res, "DNA extraction failed"));
      }
      const json = await res.json();
      const text = formatStyleDna((json.data ?? {}) as Record<string, unknown>);
      if (!text) {
        throw new Error("DNA extraction returned no usable description");
      }
      setDna(text);
    } catch (err: unknown) {
      setError(describeError(err));
    } finally {
      setExtracting(false);
    }
  };

  const handleCreate = async () => {
    if (!name.trim() || !dna.trim() || !imageDataUrl) {
      setError("A name, a reference image and a visual DNA description are all required");
      return;
    }
    setCreating(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/assets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          category,
          referenceImageUrl: imageDataUrl,
          lockedVisualDna: dna.trim(),
        }),
      });
      if (!res.ok) {
        throw new Error(await readApiError(res, "Could not create the asset"));
      }
      const json = await res.json();
      const created = json.data as AssetItem;
      setAssets((prev) => [created, ...prev]);
      if (json.cutout?.status === "failed") {
        setError(`"${created.name}" was saved, but its background could not be removed: ${json.cutout.message}`);
      } else {
        setNotice(`"${created.name}" added to the locker`);
      }
      setName("");
      setDna("");
      setImageDataUrl("");
      setFormOpen(false);
    } catch (err: unknown) {
      setError(describeError(err));
    } finally {
      setCreating(false);
    }
  };

  const handleRemoveBackground = async (asset: AssetItem) => {
    setBusyAssetId(asset.id);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/assets/${encodeURIComponent(asset.id)}/remove-bg`, { method: "POST" });
      if (!res.ok) {
        throw new Error(await readApiError(res, "Background removal failed"));
      }
      const json = await res.json();
      const updated = json.data as AssetItem;
      setAssets((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      setNotice(`Background removed from "${updated.name}"`);
    } catch (err: unknown) {
      setError(describeError(err));
    } finally {
      setBusyAssetId(null);
    }
  };

  const handleDelete = async (asset: AssetItem) => {
    setBusyAssetId(asset.id);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/assets/${encodeURIComponent(asset.id)}`, { method: "DELETE" });
      if (!res.ok) {
        throw new Error(await readApiError(res, "Could not delete the asset"));
      }
      setAssets((prev) => prev.filter((item) => item.id !== asset.id));
      if (editingAssetId === asset.id) {
        setEditingAssetId(null);
      }
      if (selection.some((entry) => entry.assetId === asset.id)) {
        onSelectionChange(selection.filter((entry) => entry.assetId !== asset.id));
      }
    } catch (err: unknown) {
      setError(describeError(err));
    } finally {
      setBusyAssetId(null);
    }
  };

  const startEdit = (asset: AssetItem) => {
    setError(null);
    setNotice(null);
    setEditingAssetId(asset.id);
    setEditName(asset.name);
    setEditCategory(asset.category);
    setEditDna(asset.lockedVisualDna);
  };

  const handleSaveEdit = async (asset: AssetItem) => {
    const trimmedName = editName.trim();
    const trimmedDna = editDna.trim();
    if (!trimmedName || !trimmedDna) {
      setError("Asset name and visual DNA must not be empty");
      return;
    }

    const patch: Record<string, string> = {};
    if (trimmedName !== asset.name) patch.name = trimmedName;
    if (editCategory !== asset.category) patch.category = editCategory;
    if (trimmedDna !== asset.lockedVisualDna) patch.lockedVisualDna = trimmedDna;

    if (Object.keys(patch).length === 0) {
      setEditingAssetId(null);
      return;
    }

    setSavingEdit(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/assets/${encodeURIComponent(asset.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (!res.ok) {
        throw new Error(await readApiError(res, "Could not update the asset"));
      }
      const json = await res.json();
      const updated = json.data as AssetItem;
      setAssets((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      setEditingAssetId(null);
      setNotice(`Updated "${updated.name}"`);
    } catch (err: unknown) {
      setError(describeError(err));
    } finally {
      setSavingEdit(false);
    }
  };

  const setFramesPreset = (assetId: string, presetFrames: readonly number[]) => {
    setError(null);
    onSelectionChange(
      selection.map((item) =>
        item.assetId === assetId ? { ...item, frames: [...presetFrames] } : item
      )
    );
  };

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = { all: assets.length };
    for (const cat of CATEGORIES) counts[cat.id] = 0;
    for (const asset of assets) {
      counts[asset.category] = (counts[asset.category] ?? 0) + 1;
    }
    return counts;
  }, [assets]);

  const visibleAssets = useMemo(
    () =>
      categoryFilter === "all"
        ? assets
        : assets.filter((asset) => asset.category === categoryFilter),
    [assets, categoryFilter]
  );

  const toggleSelected = (asset: AssetItem) => {
    setError(null);
    if (selection.some((entry) => entry.assetId === asset.id)) {
      onSelectionChange(selection.filter((entry) => entry.assetId !== asset.id));
      return;
    }
    if (selection.length >= MAX_SELECTED) {
      setError(`A grid can lock at most ${MAX_SELECTED} assets. Deselect one before adding "${asset.name}".`);
      return;
    }
    onSelectionChange([...selection, { assetId: asset.id, frames: [...ALL_FRAMES] }]);
  };

  const toggleFrame = (assetId: string, frameIndex: number) => {
    setError(null);
    const entry = selection.find((item) => item.assetId === assetId);
    if (!entry) return;
    const has = entry.frames.includes(frameIndex);
    if (has && entry.frames.length === 1) {
      setError("A locked asset must appear in at least one frame. Deselect it to leave it out of the grid.");
      return;
    }
    const frames = has
      ? entry.frames.filter((index) => index !== frameIndex)
      : [...entry.frames, frameIndex].sort((a, b) => a - b);
    onSelectionChange(selection.map((item) => (item.assetId === assetId ? { ...item, frames } : item)));
  };

  const inputClass =
    "w-full rounded-lg bg-slate-950 border border-slate-800 px-3 py-2 text-sm text-slate-200 placeholder-slate-600 focus:outline-none focus:ring-2 focus:ring-indigo-500";

  return (
    <section
      data-testid="asset-locker-panel"
      className="bg-slate-900/80 rounded-xl border border-slate-800 p-5 space-y-4 shadow-xl"
    >
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-2">
          <Lock className="w-4 h-4 text-indigo-400" />
          Asset Locker
        </h2>
        <span data-testid="asset-selected-count" className="text-xs text-slate-400">
          {selection.length}/{MAX_SELECTED} locked
        </span>
      </div>

      {error && (
        <div
          role="alert"
          data-testid="asset-error"
          className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/20 text-rose-400 text-xs flex items-center gap-2 break-words"
        >
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {notice && !error && (
        <p role="status" className="text-xs text-emerald-400">
          {notice}
        </p>
      )}

      {loading ? (
        <p className="text-xs text-slate-400 flex items-center gap-2">
          <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading assets...
        </p>
      ) : assets.length === 0 ? (
        <p className="text-xs text-slate-500">
          No saved assets yet. Add a character, product or style to keep it consistent across frames.
        </p>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter assets by category">
            <button
              type="button"
              data-testid="asset-filter-all"
              aria-pressed={categoryFilter === "all"}
              onClick={() => setCategoryFilter("all")}
              className={`px-2 py-1 rounded-full text-[11px] border cursor-pointer transition ${
                categoryFilter === "all"
                  ? "bg-indigo-600 border-indigo-400 text-white font-medium"
                  : "bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200"
              }`}
            >
              All ({categoryCounts.all})
            </button>
            {CATEGORIES.map((cat) => (
              <button
                key={cat.id}
                type="button"
                data-testid={`asset-filter-${cat.id}`}
                aria-pressed={categoryFilter === cat.id}
                onClick={() => setCategoryFilter(cat.id)}
                className={`px-2 py-1 rounded-full text-[11px] border cursor-pointer transition ${
                  categoryFilter === cat.id
                    ? "bg-indigo-600 border-indigo-400 text-white font-medium"
                    : "bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200"
                }`}
              >
                {cat.label} ({categoryCounts[cat.id] ?? 0})
              </button>
            ))}
          </div>

          {visibleAssets.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-800 p-3 text-xs text-slate-500 flex items-center justify-between gap-2">
              <span>No assets in this category.</span>
              <button
                type="button"
                onClick={() => setCategoryFilter("all")}
                className="text-indigo-400 hover:text-indigo-300 underline cursor-pointer"
              >
                Show all
              </button>
            </div>
          ) : (
            <ul className="space-y-3">
              {visibleAssets.map((asset) => {
                const entry = selection.find((item) => item.assetId === asset.id);
                const busy = busyAssetId === asset.id;
                const isEditing = editingAssetId === asset.id;
                return (
                  <li
                    key={asset.id}
                    data-testid="asset-item"
                    data-asset-id={asset.id}
                    className={`rounded-lg border p-3 space-y-2 ${
                      entry ? "border-indigo-500/60 bg-indigo-500/5" : "border-slate-800 bg-slate-950/60"
                    }`}
                  >
                    <div className="flex items-start gap-3">
                      <img
                        src={asset.referenceImageUrl}
                        alt={`${asset.name} reference`}
                        className="w-14 h-14 rounded object-cover border border-slate-800 shrink-0"
                      />
                      {asset.cutoutImageUrl && (
                        <img
                          src={asset.cutoutImageUrl}
                          alt={`${asset.name} cutout`}
                          data-testid="asset-cutout"
                          style={CHECKERBOARD}
                          className="w-14 h-14 rounded object-contain border border-slate-800 shrink-0"
                        />
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium text-slate-200 truncate">{asset.name}</p>
                        <p className="text-[11px] uppercase tracking-wide text-slate-500">
                          {asset.category.replace("_", " ")}
                        </p>
                        <p className="text-xs text-slate-400 line-clamp-2 break-words" title={asset.lockedVisualDna}>
                          {asset.lockedVisualDna}
                        </p>
                      </div>
                    </div>

                    {isEditing && (
                      <div
                        data-testid="asset-edit-form"
                        className="rounded-lg border border-indigo-500/30 bg-slate-900/70 p-2.5 space-y-2"
                      >
                        <input
                          type="text"
                          data-testid="asset-edit-name"
                          value={editName}
                          maxLength={80}
                          disabled={savingEdit}
                          onChange={(e) => setEditName(e.target.value)}
                          placeholder="Asset name"
                          className={inputClass}
                        />
                        <select
                          data-testid="asset-edit-category"
                          value={editCategory}
                          disabled={savingEdit}
                          onChange={(e) => setEditCategory(e.target.value)}
                          className={inputClass}
                        >
                          {CATEGORIES.map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.label}
                            </option>
                          ))}
                        </select>
                        <textarea
                          data-testid="asset-edit-dna"
                          value={editDna}
                          disabled={savingEdit}
                          onChange={(e) => setEditDna(e.target.value)}
                          rows={3}
                          placeholder="Locked visual DNA"
                          className={`${inputClass} resize-none`}
                        />
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            data-testid="asset-edit-save"
                            disabled={savingEdit}
                            onClick={() => void handleSaveEdit(asset)}
                            className="text-xs px-3 py-1 rounded bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-50 flex items-center gap-1 cursor-pointer"
                          >
                            {savingEdit && <Loader2 className="w-3 h-3 animate-spin" />}
                            Save changes
                          </button>
                          <button
                            type="button"
                            data-testid="asset-edit-cancel"
                            disabled={savingEdit}
                            onClick={() => setEditingAssetId(null)}
                            className="text-xs px-2.5 py-1 rounded text-slate-400 hover:text-slate-200 cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2">
                      <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          data-testid="asset-select"
                          checked={Boolean(entry)}
                          disabled={disabled}
                          onChange={() => toggleSelected(asset)}
                          className="accent-indigo-500"
                        />
                        Lock into grid
                      </label>
                      <button
                        type="button"
                        data-testid={`asset-edit-${asset.id}`}
                        onClick={() => (isEditing ? setEditingAssetId(null) : startEdit(asset))}
                        disabled={busy || savingEdit}
                        aria-label={`Edit ${asset.name}`}
                        title="Edit asset name, category, or DNA"
                        className={`ml-auto text-xs px-2 py-1 rounded border cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1 ${
                          isEditing
                            ? "border-indigo-400 bg-indigo-500/20 text-indigo-200"
                            : "border-slate-700 text-slate-300 hover:bg-slate-800"
                        }`}
                      >
                        <Pencil className="w-3 h-3" />
                        Edit
                      </button>
                      <button
                        type="button"
                        data-testid="asset-remove-bg"
                        onClick={() => handleRemoveBackground(asset)}
                        disabled={busy}
                        className="text-xs px-2 py-1 rounded border border-slate-700 text-slate-300 hover:bg-slate-800 disabled:opacity-50 flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed"
                      >
                        {busy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Eraser className="w-3 h-3" />}
                        {asset.cutoutImageUrl ? "Redo cutout" : "Remove background"}
                      </button>
                      <button
                        type="button"
                        data-testid="asset-delete"
                        onClick={() => handleDelete(asset)}
                        disabled={busy}
                        aria-label={`Delete ${asset.name}`}
                        className="text-xs px-2 py-1 rounded border border-slate-700 text-rose-400 hover:bg-rose-500/10 disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>

                    {entry && (
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <p className="text-[11px] text-slate-400">
                            Appears in {entry.frames.length} of 9 frames
                          </p>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              data-testid="asset-preset-all"
                              disabled={disabled}
                              onClick={() => setFramesPreset(asset.id, ALL_FRAMES)}
                              className={`px-1.5 py-0.5 rounded text-[10px] border cursor-pointer disabled:opacity-40 ${
                                framesEqual(entry.frames, ALL_FRAMES)
                                  ? "bg-indigo-600/30 border-indigo-400 text-indigo-200"
                                  : "bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200"
                              }`}
                            >
                              All 9
                            </button>
                            <button
                              type="button"
                              data-testid="asset-preset-hero"
                              disabled={disabled}
                              onClick={() => setFramesPreset(asset.id, HERO_FRAMES)}
                              className={`px-1.5 py-0.5 rounded text-[10px] border cursor-pointer disabled:opacity-40 ${
                                framesEqual(entry.frames, HERO_FRAMES)
                                  ? "bg-indigo-600/30 border-indigo-400 text-indigo-200"
                                  : "bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200"
                              }`}
                            >
                              Hero (5)
                            </button>
                            <button
                              type="button"
                              data-testid="asset-preset-corners"
                              disabled={disabled}
                              onClick={() => setFramesPreset(asset.id, CORNER_FRAMES)}
                              className={`px-1.5 py-0.5 rounded text-[10px] border cursor-pointer disabled:opacity-40 ${
                                framesEqual(entry.frames, CORNER_FRAMES)
                                  ? "bg-indigo-600/30 border-indigo-400 text-indigo-200"
                                  : "bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200"
                              }`}
                            >
                              Corners
                            </button>
                          </div>
                        </div>
                        <div className="grid grid-cols-3 gap-1 w-28" data-testid="asset-frame-grid">
                          {ALL_FRAMES.map((frameIndex) => {
                            const on = entry.frames.includes(frameIndex);
                            return (
                              <button
                                key={frameIndex}
                                type="button"
                                data-testid={`asset-frame-${frameIndex}`}
                                aria-pressed={on}
                                aria-label={`Frame ${frameIndex}: ${on ? "present" : "absent"}`}
                                disabled={disabled}
                                onClick={() => toggleFrame(asset.id, frameIndex)}
                                className={`h-7 rounded text-[11px] font-medium border cursor-pointer disabled:cursor-not-allowed ${
                                  on
                                    ? "bg-indigo-600 border-indigo-500 text-white"
                                    : "bg-slate-950 border-slate-700 text-slate-500"
                                }`}
                              >
                                {frameIndex}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      {selection.length > 0 && anchorSlotWithReference !== null && (
        <p className="text-[11px] text-amber-400" data-testid="asset-anchor-hint">
          Frame {anchorSlotWithReference} shows your reference image exactly as supplied; asset rules apply to
          the other 8 frames.
        </p>
      )}

      {formOpen ? (
        <div className="space-y-3 rounded-lg border border-slate-800 p-3" data-testid="asset-form">
          <input
            type="text"
            data-testid="asset-name"
            value={name}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
            placeholder="Asset name (e.g. Captain Mara)"
            className={inputClass}
          />
          <select
            data-testid="asset-category"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            className={inputClass}
          >
            {CATEGORIES.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
          <input
            type="file"
            data-testid="asset-file"
            accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
            onChange={(e) => handleFile(e.target.files?.[0])}
            className="block w-full text-xs text-slate-400 file:mr-3 file:rounded file:border-0 file:bg-slate-800 file:px-3 file:py-1.5 file:text-slate-200"
          />
          {imageDataUrl && (
            <img src={imageDataUrl} alt="Selected reference" className="h-20 rounded border border-slate-800" />
          )}
          <textarea
            data-testid="asset-dna"
            value={dna}
            onChange={(e) => setDna(e.target.value)}
            rows={3}
            placeholder="Locked visual DNA: face, wardrobe, materials, colours..."
            className={`${inputClass} resize-none`}
          />
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              data-testid="asset-extract-dna"
              onClick={handleExtractDna}
              disabled={extracting || creating}
              className="text-xs px-3 py-1.5 rounded border border-slate-700 text-slate-200 hover:bg-slate-800 disabled:opacity-50 flex items-center gap-1.5 cursor-pointer disabled:cursor-not-allowed"
            >
              {extracting ? <Loader2 className="w-3 h-3 animate-spin" /> : <Wand2 className="w-3 h-3" />}
              Extract DNA from image
            </button>
            <button
              type="button"
              data-testid="asset-save"
              onClick={handleCreate}
              disabled={creating || extracting}
              className="text-xs px-3 py-1.5 rounded bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-50 flex items-center gap-1.5 cursor-pointer disabled:cursor-not-allowed"
            >
              {creating && <Loader2 className="w-3 h-3 animate-spin" />}
              Save asset
            </button>
            <button
              type="button"
              onClick={() => setFormOpen(false)}
              disabled={creating}
              className="text-xs px-3 py-1.5 rounded text-slate-400 hover:text-slate-200 cursor-pointer"
            >
              Cancel
            </button>
          </div>
          <p className="text-[11px] text-slate-500">
            Characters, mascots and products get their background removed automatically when saved.
          </p>
        </div>
      ) : (
        <button
          type="button"
          data-testid="asset-add"
          onClick={() => {
            setError(null);
            setFormOpen(true);
          }}
          className="w-full text-xs py-2 rounded-lg border border-dashed border-slate-700 text-slate-300 hover:bg-slate-800/60 flex items-center justify-center gap-1.5 cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" /> Add asset
        </button>
      )}
    </section>
  );
}
