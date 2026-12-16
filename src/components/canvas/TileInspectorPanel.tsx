/* eslint-disable @next/next/no-img-element */
"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  Aperture,
  Brush,
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Compass,
  Copy,
  Info,
  Maximize2,
  Monitor,
  Orbit,
  Tag,
  X,
} from "lucide-react";
import {
  formatResolutionLabel,
  formatSphericalRig,
  parseVideoHandoffTags,
  planTileComparisons,
  type TileComparisonKind,
  type UpscaleComparisonRow,
} from "@/lib/grids/tile-inspector";
import type { ApprovalStatus } from "@/lib/review/types";
import BeforeAfterSlider from "./BeforeAfterSlider";
import type { GridSlotState } from "./GridCanvas";

export interface TileInspectorPanelProps {
  tile: GridSlotState;
  aspectCss: string;
  /** Stored upscale exports of this tile; a current 2K / 4K one adds the "Original vs upscale" wipe. */
  upscales?: readonly UpscaleComparisonRow[];
  approvalStatus?: ApprovalStatus;
  canNavigatePrev?: boolean;
  canNavigateNext?: boolean;
  onNavigatePrev?: () => void;
  onNavigateNext?: () => void;
  onOpenRig?: () => void;
  onOpenSpatialStage?: () => void;
  onOpenInpaint?: () => void;
  onOpenUpscale?: () => void;
  onOpenPreview?: () => void;
  onClose: () => void;
}

const APPROVAL_LABELS: Record<ApprovalStatus, { label: string; style: string }> = {
  pending: {
    label: "Pending review",
    style: "bg-slate-800 border-slate-700 text-slate-300",
  },
  approved: {
    label: "Approved",
    style: "bg-emerald-600/20 border-emerald-400/50 text-emerald-200",
  },
  revision_needed: {
    label: "Revision needed",
    style: "bg-amber-600/20 border-amber-400/50 text-amber-200",
  },
};

/**
 * Per-tile Seed, Optics & Prompt Inspector panel rendered below the 3×3 canvas.
 * Integrates the interactive A/B wipe slider whenever the tile has a previous render or a current
 * 2K / 4K upscale; with both, a toggle picks which pair is compared.
 */
export default function TileInspectorPanel({
  tile,
  aspectCss,
  upscales,
  approvalStatus = tile.approvalStatus ?? "pending",
  canNavigatePrev = true,
  canNavigateNext = true,
  onNavigatePrev,
  onNavigateNext,
  onOpenRig,
  onOpenSpatialStage,
  onOpenInpaint,
  onOpenUpscale,
  onOpenPreview,
  onClose,
}: TileInspectorPanelProps) {
  const [copiedField, setCopiedField] = useState<"seed" | "prompt" | null>(null);
  const [comparisonKind, setComparisonKind] = useState<TileComparisonKind | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const copyValue = async (field: "seed" | "prompt", text: string) => {
    try {
      await navigator.clipboard?.writeText(text);
    } catch {
      // Clipboard write may fail in restricted environments; still give brief feedback if supported
    }
    setCopiedField(field);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedField(null);
    }, 1500);
  };

  const resolutionLabel = formatResolutionLabel(tile.width, tile.height);
  const handoffTags = parseVideoHandoffTags(tile.videoHandoffTags);
  const comparisons = planTileComparisons(tile, upscales);
  // The first offered wipe until the user picks one; a pick the tile stops offering falls back too
  const comparison = comparisons.find((entry) => entry.kind === comparisonKind) ?? comparisons[0] ?? null;
  const hasComparison = comparison !== null;
  const hasNumericSeed = typeof tile.seed === "number" && Number.isFinite(tile.seed);
  const approvalMeta = APPROVAL_LABELS[approvalStatus];

  return (
    <section
      data-testid="tile-inspector-panel"
      aria-label={`Tile inspector for slot ${tile.frameIndex}`}
      className="rounded-lg border border-cyan-500/40 bg-slate-950/95 p-4 space-y-4 shadow-lg"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-3 flex-wrap border-b border-slate-800 pb-3">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-cyan-300">
            <Info className="w-4 h-4" />
            Tile Inspector
          </span>
          <span className="px-2 py-0.5 rounded bg-slate-900 border border-slate-700 font-mono text-xs text-white">
            Slot #{tile.frameIndex} {tile.gridCoordinate}
          </span>
          {tile.isAnchorReference && (
            <span className="px-2 py-0.5 rounded bg-indigo-600/25 border border-indigo-400/50 text-[11px] font-medium text-indigo-200">
              Anchor
            </span>
          )}
          <span className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 font-mono text-[11px] text-slate-300">
            v{tile.version ?? 1}
          </span>
          <span className={`px-2 py-0.5 rounded border text-[11px] font-medium ${approvalMeta.style}`}>
            {approvalMeta.label}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {onNavigatePrev && (
            <button
              type="button"
              data-testid="inspector-prev"
              onClick={onNavigatePrev}
              disabled={!canNavigatePrev}
              aria-label="Inspect previous slot"
              title="Previous slot"
              className="px-2 py-1 rounded bg-slate-900 border border-slate-700 text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer flex items-center gap-1"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              Prev
            </button>
          )}
          {onNavigateNext && (
            <button
              type="button"
              data-testid="inspector-next"
              onClick={onNavigateNext}
              disabled={!canNavigateNext}
              aria-label="Inspect next slot"
              title="Next slot"
              className="px-2 py-1 rounded bg-slate-900 border border-slate-700 text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer flex items-center gap-1"
            >
              Next
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            data-testid="inspector-close"
            onClick={onClose}
            aria-label="Close tile inspector"
            className="p-1 rounded bg-slate-900 border border-slate-700 text-slate-300 hover:bg-slate-800 hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Main Content: Preview Stage + Optics & Metadata */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* Left: Preview / A-B Comparator */}
        <div className="lg:col-span-5 space-y-2">
          <div
            style={{ aspectRatio: aspectCss }}
            className={`w-full relative ${hasComparison ? "min-h-[220px]" : "rounded-md overflow-hidden border border-slate-800 bg-slate-900"}`}
          >
            {comparison ? (
              <BeforeAfterSlider
                key={comparison.kind}
                beforeUrl={comparison.beforeUrl}
                afterUrl={comparison.afterUrl}
                beforeAlt={
                  comparison.kind === "upscale"
                    ? `Slot ${tile.frameIndex} current render`
                    : `Slot ${tile.frameIndex} previous render`
                }
                afterAlt={
                  comparison.kind === "upscale"
                    ? `Slot ${tile.frameIndex} ${comparison.afterLabel} upscale`
                    : `Slot ${tile.frameIndex} current render`
                }
                beforeLabel={comparison.beforeLabel}
                afterLabel={comparison.afterLabel}
                beforeImageTestId="inspector-ab-before-image"
                afterImageTestId="inspector-ab-after-image"
                testIdPrefix="inspector-ab"
                showPresets={true}
              />
            ) : tile.imageUrl ? (
              <img
                src={tile.imageUrl}
                alt={`Slot ${tile.frameIndex} preview`}
                data-testid="inspector-preview-image"
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="w-full h-full flex items-center justify-center text-xs text-slate-500 font-mono">
                No image rendered yet
              </div>
            )}
          </div>

          {comparisons.length > 1 && comparison && (
            <div
              role="group"
              aria-label="Pictures to compare"
              data-testid="inspector-ab-kind"
              className="flex items-center gap-1 text-[11px]"
            >
              {comparisons.map((entry) => (
                <button
                  key={entry.kind}
                  type="button"
                  aria-pressed={entry.kind === comparison.kind}
                  data-testid={`inspector-ab-kind-${entry.kind}`}
                  onClick={() => setComparisonKind(entry.kind)}
                  className={`px-2 py-0.5 rounded border cursor-pointer transition ${
                    entry.kind === comparison.kind
                      ? "bg-amber-500/90 border-amber-300 text-slate-950 font-semibold"
                      : "bg-slate-900 border-slate-700 text-slate-300 hover:border-amber-400"
                  }`}
                >
                  {entry.kind === "upscale"
                    ? `Original vs ${entry.afterLabel} upscale`
                    : "Previous vs current render"}
                </button>
              ))}
            </div>
          )}

          <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400 font-mono px-1">
            <span>
              Resolution:{" "}
              <strong data-testid="inspector-resolution" className="text-slate-200 font-semibold">
                {resolutionLabel ?? "—"}
              </strong>
            </span>
            {tile.latencyMs !== undefined && (
              <span>
                Render:{" "}
                <strong className="text-emerald-300 font-semibold">
                  {tile.latencyMs >= 1000
                    ? `${(tile.latencyMs / 1000).toFixed(1)}s`
                    : `${Math.round(tile.latencyMs)}ms`}
                </strong>
              </span>
            )}
          </div>
        </div>

        {/* Right: Optics, Seed, Direction & Prompt */}
        <div className="lg:col-span-7 space-y-3">
          {/* Optics & Seed Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div className="rounded-md border border-slate-800 bg-slate-900/70 p-2.5 space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                  Seed
                </span>
                <button
                  type="button"
                  data-testid="inspector-copy-seed"
                  disabled={!hasNumericSeed}
                  onClick={() => {
                    if (hasNumericSeed) void copyValue("seed", String(tile.seed));
                  }}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-[10px] text-slate-200 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                >
                  {copiedField === "seed" ? (
                    <>
                      <Check className="w-3 h-3 text-emerald-400" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      Copy
                    </>
                  )}
                </button>
              </div>
              <div data-testid="inspector-seed" className="font-mono text-xs text-cyan-200 break-all">
                {hasNumericSeed ? String(tile.seed) : "Random / Unset"}
              </div>
            </div>

            <div className="rounded-md border border-slate-800 bg-slate-900/70 p-2.5 space-y-1">
              <span className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold block">
                Shot Type
              </span>
              <div data-testid="inspector-shot-type" className="text-xs text-white font-medium">
                {tile.shotType || "—"}
              </div>
            </div>

            <div className="rounded-md border border-slate-800 bg-slate-900/70 p-2.5 space-y-1">
              <span className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold flex items-center gap-1">
                <Camera className="w-3 h-3 text-indigo-400" />
                Lens &amp; Camera
              </span>
              <div data-testid="inspector-lens" className="text-xs text-slate-200">
                {tile.lensAndCamera || "—"}
              </div>
            </div>

            <div className="rounded-md border border-slate-800 bg-slate-900/70 p-2.5 space-y-1">
              <span className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold flex items-center gap-1">
                <Aperture className="w-3 h-3 text-amber-400" />
                Focal Length &amp; Aperture
              </span>
              <div data-testid="inspector-optics" className="font-mono text-xs text-slate-200">
                {tile.focalLengthMm ? `${tile.focalLengthMm}mm` : "—"} • {tile.aperture || "—"}
              </div>
            </div>

            <div className="sm:col-span-2 rounded-md border border-slate-800 bg-slate-900/70 p-2.5 space-y-1">
              <span className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold flex items-center gap-1">
                <Compass className="w-3 h-3 text-emerald-400" />
                3D Spherical Rig
              </span>
              <div data-testid="inspector-angles" className="font-mono text-xs text-emerald-200">
                {formatSphericalRig(tile.cameraAzimuthDeg, tile.cameraElevationDeg)}
              </div>
            </div>
          </div>

          {/* Direction & Notes */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div className="rounded-md border border-slate-800 bg-slate-900/70 p-2.5 space-y-1">
              <span className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold block">
                Director Note
              </span>
              <p data-testid="inspector-director-note" className="text-xs text-slate-200 leading-relaxed">
                {tile.directorNote || "—"}
              </p>
            </div>

            <div className="rounded-md border border-slate-800 bg-slate-900/70 p-2.5 space-y-1">
              <span className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold block">
                Safe-Zone Notes
              </span>
              <p data-testid="inspector-safe-zone" className="text-xs text-slate-200 leading-relaxed">
                {tile.safeZoneNotes || "—"}
              </p>
            </div>

            <div className="rounded-md border border-slate-800 bg-slate-900/70 p-2.5 space-y-1">
              <span className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold block">
                Animatic Motion Cue
              </span>
              <p data-testid="inspector-motion-cue" className="text-xs text-slate-200 leading-relaxed">
                {tile.animaticMotionCue || "—"}
              </p>
            </div>

            <div className="rounded-md border border-slate-800 bg-slate-900/70 p-2.5 space-y-1.5">
              <span className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold flex items-center gap-1">
                <Tag className="w-3 h-3 text-cyan-400" />
                Video Handoff Tags
              </span>
              <div data-testid="inspector-handoff-tags" className="flex flex-wrap gap-1">
                {handoffTags.length > 0 ? (
                  handoffTags.map((tag) => (
                    <span
                      key={tag}
                      className="px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 font-mono text-[10px] text-cyan-200"
                    >
                      {tag}
                    </span>
                  ))
                ) : (
                  <span className="text-xs text-slate-400">—</span>
                )}
              </div>
            </div>
          </div>

          {/* Generation Prompt */}
          <div className="rounded-md border border-slate-800 bg-slate-900/70 p-2.5 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                Generation Prompt
              </span>
              <button
                type="button"
                data-testid="inspector-copy-prompt"
                disabled={!tile.generationPrompt}
                onClick={() => {
                  if (tile.generationPrompt) void copyValue("prompt", tile.generationPrompt);
                }}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-[10px] text-slate-200 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                {copiedField === "prompt" ? (
                  <>
                    <Check className="w-3 h-3 text-emerald-400" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3" />
                    Copy
                  </>
                )}
              </button>
            </div>
            <pre
              data-testid="inspector-prompt"
              className="max-h-28 overflow-y-auto whitespace-pre-wrap break-words font-mono text-[11px] text-slate-200 bg-slate-950/80 rounded border border-slate-800/80 p-2"
            >
              {tile.generationPrompt || "—"}
            </pre>
          </div>

          {/* Quick Action Handoffs */}
          <div className="flex items-center gap-2 flex-wrap pt-1">
            {onOpenRig && (
              <button
                type="button"
                data-testid="inspector-open-rig"
                onClick={onOpenRig}
                className="px-2.5 py-1.5 rounded-md bg-indigo-600/20 border border-indigo-400/50 text-xs text-indigo-200 hover:bg-indigo-600/35 cursor-pointer flex items-center gap-1.5"
              >
                <Camera className="w-3.5 h-3.5" />
                Camera Rig
              </button>
            )}
            {onOpenSpatialStage && (
              <button
                type="button"
                data-testid="inspector-open-stage3d"
                onClick={onOpenSpatialStage}
                className="px-2.5 py-1.5 rounded-md bg-cyan-600/20 border border-cyan-400/50 text-xs text-cyan-200 hover:bg-cyan-600/35 cursor-pointer flex items-center gap-1.5"
              >
                <Orbit className="w-3.5 h-3.5" />
                3D Spatial Stage
              </button>
            )}
            {onOpenInpaint && tile.imageUrl && (
              <button
                type="button"
                data-testid="inspector-open-inpaint"
                onClick={onOpenInpaint}
                className="px-2.5 py-1.5 rounded-md bg-rose-600/20 border border-rose-400/50 text-xs text-rose-200 hover:bg-rose-600/35 cursor-pointer flex items-center gap-1.5"
              >
                <Brush className="w-3.5 h-3.5" />
                Inpaint Brush
              </button>
            )}
            {onOpenUpscale && tile.imageUrl && (
              <button
                type="button"
                data-testid="inspector-open-upscale"
                onClick={onOpenUpscale}
                className="px-2.5 py-1.5 rounded-md bg-sky-600/20 border border-sky-400/50 text-xs text-sky-200 hover:bg-sky-600/35 cursor-pointer flex items-center gap-1.5"
              >
                <Maximize2 className="w-3.5 h-3.5" />
                Upscale / Export
              </button>
            )}
            {onOpenPreview && tile.imageUrl && (
              <button
                type="button"
                data-testid="inspector-open-preview"
                onClick={onOpenPreview}
                className="px-2.5 py-1.5 rounded-md bg-amber-600/20 border border-amber-400/50 text-xs text-amber-200 hover:bg-amber-600/35 cursor-pointer flex items-center gap-1.5"
              >
                <Monitor className="w-3.5 h-3.5" />
                Safe-Zone Preview
              </button>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
