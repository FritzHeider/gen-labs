"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, Download, Loader2, Maximize2, X } from "lucide-react";
import {
  UPSCALE_FORMATS,
  UPSCALE_TIERS,
  UpscaleFormat,
  UpscaleTier,
  computeUpscaleTargetSize,
} from "@/lib/grids/upscale-plan";

/** One stored export as `GET /api/frames/{frameId}/upscale` lists it. */
export interface UpscaleItem {
  id: string;
  resolutionTier: string;
  format: string;
  faceEnhance: boolean;
  width: number;
  height: number;
  imageUrl: string;
  fileName: string;
  stale: boolean;
  createdAt: string;
}

export interface UpscalePanelTile {
  id: string;
  frameIndex: number;
  shotType?: string;
}

export interface UpscalePanelProps {
  tile: UpscalePanelTile;
  /** Width and height of the tile in any unit; only their ratio is used, to show target sizes. */
  aspect: { width: number; height: number };
  /** Called after an export was made, so the canvas can refresh its tile badges. */
  onExported: () => void;
  onClose: () => void;
}

const FORMAT_LABELS: Record<UpscaleFormat, string> = {
  png: "PNG (16-bit, lossless)",
  jpg: "JPEG (quality 95)",
  webp: "WebP (quality 95)",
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

/**
 * "Upscale / Export" for one tile: makes a 1K, 2K or 4K master in PNG, JPEG or WebP and lists the
 * tile's stored exports with a download link each. The tile itself is not changed.
 */
export default function UpscalePanel({ tile, aspect, onExported, onClose }: UpscalePanelProps) {
  const [tier, setTier] = useState<UpscaleTier>("4K");
  const [format, setFormat] = useState<UpscaleFormat>("png");
  const [faceEnhance, setFaceEnhance] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [items, setItems] = useState<UpscaleItem[] | null>(null);
  const alive = useRef(true);

  const loadItems = useCallback(async () => {
    try {
      const res = await fetch(`/api/frames/${encodeURIComponent(tile.id)}/upscale`);
      if (!res.ok) {
        throw new Error(await readError(res, "Could not load the exports of this tile"));
      }
      const json = await res.json();
      if (alive.current && Array.isArray(json.data)) {
        setItems(json.data as UpscaleItem[]);
      }
    } catch (err: unknown) {
      if (alive.current) setError(err instanceof Error ? err.message : String(err));
    }
  }, [tile.id]);

  useEffect(() => {
    alive.current = true;
    void loadItems();
    return () => {
      alive.current = false;
    };
  }, [loadItems]);

  const apply = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/frames/${encodeURIComponent(tile.id)}/upscale`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resolutionTier: tier, format, faceEnhance }),
      });
      if (!res.ok) {
        throw new Error(await readError(res, "Could not upscale the tile"));
      }
      const json = await res.json();
      if (!alive.current) return;
      setNotice(json.reused ? "This export already exists; it is listed below." : "Export ready.");
      await loadItems();
      onExported();
    } catch (err: unknown) {
      if (alive.current) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const fieldClass =
    "rounded-md bg-slate-950 border border-slate-800 px-2 py-1.5 text-xs text-slate-200 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:opacity-50";

  return (
    <form
      data-testid="upscale-panel"
      aria-label={`Upscale and export slot ${tile.frameIndex}`}
      onSubmit={(event) => {
        event.preventDefault();
        void apply();
      }}
      className="rounded-lg border border-sky-500/30 bg-slate-950/80 p-4 space-y-3"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
          <Maximize2 className="w-3.5 h-3.5 text-sky-400" />
          Upscale / Export — Slot {tile.frameIndex}
          {tile.shotType ? <span className="normal-case text-slate-500 font-normal">({tile.shotType})</span> : null}
        </h3>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close the upscale panel"
          className="p-1 rounded text-slate-400 hover:text-white cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <p className="text-[11px] text-slate-500">
        Makes a high-resolution master of this tile as a separate file. The tile in the grid stays as
        it is. Further formats of a size you already made are encoded without rendering again.
      </p>

      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1" role="radiogroup" aria-label="Resolution">
          <span className="block text-[11px] text-slate-400">Resolution</span>
          <div className="flex gap-1.5">
            {UPSCALE_TIERS.map((option) => {
              const size = computeUpscaleTargetSize(option, aspect.width, aspect.height);
              const selected = option === tier;
              return (
                <button
                  key={option}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={busy}
                  data-testid={`upscale-tier-${option}`}
                  onClick={() => setTier(option)}
                  className={`rounded-md border px-2.5 py-1 text-xs text-left cursor-pointer disabled:opacity-50 ${
                    selected
                      ? "bg-sky-600 border-sky-300 text-white"
                      : "bg-slate-900 border-slate-700 text-slate-200 hover:border-sky-400"
                  }`}
                >
                  <span className="font-semibold">{option}</span>
                  <span className="block font-mono text-[10px] opacity-80">
                    {size.width}×{size.height}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <label className="space-y-1 text-[11px] text-slate-400">
          <span className="block">Format</span>
          <select
            value={format}
            disabled={busy}
            data-testid="upscale-format"
            onChange={(event) => setFormat(event.target.value as UpscaleFormat)}
            className={fieldClass}
          >
            {UPSCALE_FORMATS.map((option) => (
              <option key={option} value={option}>
                {FORMAT_LABELS[option]}
              </option>
            ))}
          </select>
        </label>

        <label className="flex items-center gap-1.5 text-[11px] text-slate-300 pb-1.5">
          <input
            type="checkbox"
            checked={faceEnhance}
            disabled={busy}
            data-testid="upscale-face-enhance"
            onChange={(event) => setFaceEnhance(event.target.checked)}
            className="accent-sky-500"
          />
          Face restoration
        </label>

        <button
          type="submit"
          disabled={busy}
          data-testid="upscale-apply"
          className="ml-auto px-3 py-1.5 rounded-md bg-sky-600 hover:bg-sky-500 text-xs font-semibold text-white flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
        >
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Maximize2 className="w-3.5 h-3.5" />}
          {busy ? "Upscaling..." : `Make ${tier} ${format.toUpperCase()}`}
        </button>
      </div>

      {error && (
        <p role="alert" data-testid="upscale-error" className="text-xs text-rose-300 flex items-start gap-1.5">
          <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0 text-rose-400" />
          <span>{error}</span>
        </p>
      )}
      {notice && !error && (
        <p role="status" data-testid="upscale-notice" className="text-xs text-emerald-300">
          {notice}
        </p>
      )}

      <div className="space-y-1" data-testid="upscale-list">
        <h4 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          Exports of this tile{items ? ` (${items.length})` : ""}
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
                data-testid={`upscale-item-${item.id}`}
                className="flex items-center justify-between gap-2 text-[11px] text-slate-300 bg-slate-950 border border-slate-800 rounded px-2 py-1"
              >
                <span className="flex items-center gap-2 min-w-0">
                  <span className="font-semibold text-white">{item.resolutionTier}</span>
                  <span className="uppercase">{item.format}</span>
                  <span className="font-mono text-slate-500">
                    {item.width}×{item.height}
                  </span>
                  {item.faceEnhance && <span className="text-sky-300">face</span>}
                  {item.stale && (
                    <span
                      data-testid={`upscale-stale-${item.id}`}
                      title="The tile was changed after this export was made"
                      className="px-1 rounded bg-amber-500/20 border border-amber-500/40 text-amber-300"
                    >
                      stale
                    </span>
                  )}
                </span>
                <a
                  href={item.imageUrl}
                  download={item.fileName}
                  data-testid={`upscale-download-${item.id}`}
                  className="shrink-0 px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-200 flex items-center gap-1 hover:bg-slate-700"
                >
                  <Download className="w-3 h-3" />
                  Download
                </a>
              </li>
            ))}
          </ul>
        )}
      </div>
    </form>
  );
}
