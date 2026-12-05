"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, Download, Layers, Loader2, Maximize2, X } from "lucide-react";
import { DERIVED_OUTPUTS, DerivedOutput } from "@/lib/grids/derived-plan";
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

/** The depth map and cutout of a tile as `/api/frames/{frameId}/depth-and-cutout` returns them. */
export interface DerivedState {
  depth: { url: string; width: number; height: number; bitDepth: number; sourceBitDepth: number | null; fileName: string } | null;
  cutout: { url: string; width: number; height: number; fileName: string } | null;
}

function readDerivedState(json: unknown): DerivedState {
  const body = (json && typeof json === "object" ? json : {}) as Record<string, unknown>;
  const pick = (value: unknown) =>
    value && typeof value === "object" && typeof (value as { url?: unknown }).url === "string" ? value : null;
  return {
    depth: pick(body.depth) as DerivedState["depth"],
    cutout: pick(body.cutout) as DerivedState["cutout"],
  };
}

const DERIVED_LABELS: Record<DerivedOutput, string> = {
  depth: "Depth map (16-bit PNG)",
  cutout: "Subject cutout (transparent PNG)",
};

/** Light / dark squares behind the cutout preview, so transparent areas are visible. */
const CHECKERBOARD: React.CSSProperties = {
  backgroundColor: "#e2e8f0",
  backgroundImage: "repeating-conic-gradient(#94a3b8 0% 25%, #e2e8f0 0% 50%)",
  backgroundSize: "16px 16px",
};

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
 * tile's stored exports with a download link each; its "Depth & Cutout" section makes the tile's
 * depth map and transparent subject cutout. The tile itself is not changed.
 */
export default function UpscalePanel({ tile, aspect, onExported, onClose }: UpscalePanelProps) {
  const [tier, setTier] = useState<UpscaleTier>("4K");
  const [format, setFormat] = useState<UpscaleFormat>("png");
  const [faceEnhance, setFaceEnhance] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [items, setItems] = useState<UpscaleItem[] | null>(null);
  const [derivedOutputs, setDerivedOutputs] = useState<Record<DerivedOutput, boolean>>({ depth: true, cutout: true });
  const [derived, setDerived] = useState<DerivedState>({ depth: null, cutout: null });
  const [derivedBusy, setDerivedBusy] = useState(false);
  const [derivedError, setDerivedError] = useState<string | null>(null);
  const alive = useRef(true);

  const loadDerived = useCallback(async () => {
    try {
      const res = await fetch(`/api/frames/${encodeURIComponent(tile.id)}/depth-and-cutout`);
      if (!res.ok) {
        throw new Error(await readError(res, "Could not load the depth map and cutout of this tile"));
      }
      const json: unknown = await res.json();
      if (alive.current) setDerived(readDerivedState(json));
    } catch (err: unknown) {
      if (alive.current) setDerivedError(err instanceof Error ? err.message : String(err));
    }
  }, [tile.id]);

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
    void loadDerived();
    return () => {
      alive.current = false;
    };
  }, [loadItems, loadDerived]);

  const selectedOutputs = DERIVED_OUTPUTS.filter((output) => derivedOutputs[output]);

  const applyDerived = async () => {
    if (derivedBusy || selectedOutputs.length === 0) return;
    setDerivedBusy(true);
    setDerivedError(null);
    try {
      const res = await fetch(`/api/frames/${encodeURIComponent(tile.id)}/depth-and-cutout`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ outputs: selectedOutputs }),
      });
      let json: unknown = null;
      try {
        json = await res.json();
      } catch {
        // Not JSON: reported through the status below
      }
      if (!alive.current) return;
      const body = (json && typeof json === "object" ? json : {}) as Record<string, unknown>;
      // A failed request can still carry the output that worked (the other one failed)
      if ("depth" in body || "cutout" in body) {
        const next = readDerivedState(body);
        setDerived((current) => ({ depth: next.depth ?? current.depth, cutout: next.cutout ?? current.cutout }));
        onExported();
      }
      if (!res.ok) {
        throw new Error(
          typeof body.error === "string" ? body.error : `Could not make the depth map and cutout (HTTP ${res.status})`
        );
      }
    } catch (err: unknown) {
      if (alive.current) setDerivedError(err instanceof Error ? err.message : String(err));
    } finally {
      if (alive.current) setDerivedBusy(false);
    }
  };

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

      <div className="space-y-2 border-t border-slate-800 pt-3" data-testid="depth-cutout-section">
        <h4 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
          <Layers className="w-3.5 h-3.5 text-violet-400" />
          Depth &amp; Cutout
        </h4>
        <p className="text-[11px] text-slate-500">
          A greyscale depth map for parallax and displacement, and the subject on a transparent
          background for thumbnails. Both match the tile&apos;s size and belong to the picture the
          tile shows now.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          {DERIVED_OUTPUTS.map((output) => (
            <label key={output} className="flex items-center gap-1.5 text-[11px] text-slate-300">
              <input
                type="checkbox"
                checked={derivedOutputs[output]}
                disabled={derivedBusy}
                data-testid={`depth-cutout-${output}`}
                onChange={(event) => setDerivedOutputs((current) => ({ ...current, [output]: event.target.checked }))}
                className="accent-violet-500"
              />
              {DERIVED_LABELS[output]}
            </label>
          ))}
          <button
            type="button"
            disabled={derivedBusy || selectedOutputs.length === 0}
            data-testid="depth-cutout-apply"
            onClick={() => void applyDerived()}
            className="ml-auto px-3 py-1.5 rounded-md bg-violet-600 hover:bg-violet-500 text-xs font-semibold text-white flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            {derivedBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Layers className="w-3.5 h-3.5" />}
            {derivedBusy ? "Extracting..." : "Extract"}
          </button>
        </div>

        {derivedError && (
          <p role="alert" data-testid="depth-cutout-error" className="text-xs text-rose-300 flex items-start gap-1.5">
            <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0 text-rose-400" />
            <span>{derivedError}</span>
          </p>
        )}

        {(derived.depth || derived.cutout) && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {derived.depth && (
              <figure className="space-y-1">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={derived.depth.url}
                  alt={`Depth map of slot ${tile.frameIndex}`}
                  data-testid="depth-preview"
                  className="w-full rounded border border-slate-800 bg-black"
                />
                <figcaption className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
                  <span>
                    Depth · {derived.depth.width}×{derived.depth.height} · 16-bit file
                    {derived.depth.sourceBitDepth && derived.depth.sourceBitDepth < 16
                      ? ` (${derived.depth.sourceBitDepth}-bit source)`
                      : ""}
                  </span>
                  <a
                    href={derived.depth.url}
                    download={derived.depth.fileName}
                    data-testid="depth-download"
                    className="shrink-0 px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-200 flex items-center gap-1 hover:bg-slate-700"
                  >
                    <Download className="w-3 h-3" />
                    Download
                  </a>
                </figcaption>
              </figure>
            )}
            {derived.cutout && (
              <figure className="space-y-1">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={derived.cutout.url}
                  alt={`Subject cutout of slot ${tile.frameIndex}`}
                  data-testid="cutout-preview"
                  style={CHECKERBOARD}
                  className="w-full rounded border border-slate-800"
                />
                <figcaption className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
                  <span>
                    Cutout · {derived.cutout.width}×{derived.cutout.height} · transparent PNG
                  </span>
                  <a
                    href={derived.cutout.url}
                    download={derived.cutout.fileName}
                    data-testid="cutout-download"
                    className="shrink-0 px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-200 flex items-center gap-1 hover:bg-slate-700"
                  >
                    <Download className="w-3 h-3" />
                    Download
                  </a>
                </figcaption>
              </figure>
            )}
          </div>
        )}
      </div>
    </form>
  );
}
