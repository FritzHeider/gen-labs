/* eslint-disable @next/next/no-img-element */
"use client";

import React, { useEffect, useRef, useState } from "react";
import { ArrowLeftRight } from "lucide-react";
import { clampSplitPercent, computeSplitPercentFromPointer } from "@/lib/grids/tile-inspector";

export interface BeforeAfterSliderProps {
  beforeUrl: string;
  afterUrl: string;
  beforeAlt?: string;
  afterAlt?: string;
  /** Corner / preset label of the picture left of the divider. */
  beforeLabel?: string;
  /** Corner / preset label of the picture right of the divider. */
  afterLabel?: string;
  initialSplitPercent?: number;
  compact?: boolean;
  testIdPrefix: string;
  afterImageTestId?: string;
  beforeImageTestId?: string;
  showPresets?: boolean;
  className?: string;
}

/**
 * Interactive A/B wipe comparator between two pictures of a tile: its previous render and its
 * current one, or its current render and a 2K / 4K upscale (`beforeUrl` left, `afterUrl` right;
 * `beforeLabel` / `afterLabel` name them). Supports pointer scrubbing, keyboard/range slider
 * input, and optional 0% / 50% / 100% preset buttons while isolating itself from HTML5 tile
 * drag-reorder.
 */
export default function BeforeAfterSlider({
  beforeUrl,
  afterUrl,
  beforeAlt = "Before render",
  afterAlt = "After render",
  beforeLabel = "Before",
  afterLabel = "After",
  initialSplitPercent = 50,
  compact = false,
  testIdPrefix,
  afterImageTestId,
  beforeImageTestId,
  showPresets = !compact,
  className = "",
}: BeforeAfterSliderProps) {
  const [splitPercent, setSplitPercent] = useState<number>(() =>
    clampSplitPercent(initialSplitPercent)
  );
  const stageRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);

  useEffect(() => {
    setSplitPercent(clampSplitPercent(initialSplitPercent));
  }, [beforeUrl, afterUrl, initialSplitPercent]);

  const updateFromClientX = (clientX: number) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return;
    setSplitPercent(computeSplitPercentFromPointer(clientX, rect.left, rect.width));
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest("button, input")) return;

    event.preventDefault();
    event.stopPropagation();
    draggingRef.current = true;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic pointer events in tests may not expose an active pointerId
    }
    updateFromClientX(event.clientX);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    event.stopPropagation();
    updateFromClientX(event.clientX);
  };

  const stopDragging = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    try {
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      // Ignore release errors for synthetic pointer events
    }
  };

  const stageContent = (
    <div
      ref={stageRef}
      data-testid={`${testIdPrefix}-slider`}
      data-no-tile-drag="true"
      data-split-percent={splitPercent}
      draggable={false}
      onDragStart={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={stopDragging}
      onPointerCancel={stopDragging}
      className={`relative w-full h-full overflow-hidden select-none touch-none cursor-ew-resize ${
        compact ? "" : "rounded-md border border-slate-700 bg-slate-950"
      }`}
    >
      <img
        src={afterUrl}
        alt={afterAlt}
        data-testid={afterImageTestId}
        draggable={false}
        className="absolute inset-0 w-full h-full object-cover select-none pointer-events-none"
      />
      <img
        src={beforeUrl}
        alt={beforeAlt}
        data-testid={beforeImageTestId}
        draggable={false}
        style={{ clipPath: `inset(0 ${100 - splitPercent}% 0 0)` }}
        className="absolute inset-0 w-full h-full object-cover select-none pointer-events-none"
      />

      {/* Wipe divider bar & circular knob */}
      <div
        aria-hidden="true"
        style={{ left: `${splitPercent}%` }}
        className="absolute inset-y-0 z-10 -translate-x-1/2 flex flex-col items-center justify-center pointer-events-none"
      >
        <div className="w-0.5 flex-1 bg-amber-300/95 shadow-[0_0_8px_rgba(0,0,0,0.9)]" />
        <div
          className={`rounded-full bg-amber-400 text-slate-950 border-2 border-slate-950 shadow-lg flex items-center justify-center shrink-0 ${
            compact ? "w-6 h-6" : "w-7 h-7"
          }`}
        >
          <ArrowLeftRight className={compact ? "w-3 h-3" : "w-3.5 h-3.5"} />
        </div>
        <div className="w-0.5 flex-1 bg-amber-300/95 shadow-[0_0_8px_rgba(0,0,0,0.9)]" />
      </div>

      {/* Before / After corner labels */}
      <span
        data-testid={`${testIdPrefix}-before-label`}
        className={`pointer-events-none absolute z-10 rounded bg-black/75 border border-amber-400/40 px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-wider text-amber-200 transition-opacity ${
          compact ? "bottom-11 left-2" : "top-2 left-2"
        } ${splitPercent < 12 ? "opacity-35" : "opacity-100"}`}
      >
        {beforeLabel}
      </span>
      <span
        data-testid={`${testIdPrefix}-after-label`}
        className={`pointer-events-none absolute z-10 rounded bg-black/75 border border-emerald-400/40 px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-wider text-emerald-200 transition-opacity ${
          compact ? "bottom-11 right-2" : "top-2 right-2"
        } ${splitPercent > 88 ? "opacity-35" : "opacity-100"}`}
      >
        {afterLabel}
      </span>

      {!showPresets && (
        <input
          type="range"
          min={0}
          max={100}
          step={1}
          value={splitPercent}
          aria-label="Before and after comparison position"
          data-testid={`${testIdPrefix}-range`}
          onChange={(event) => setSplitPercent(clampSplitPercent(Number(event.target.value)))}
          className="absolute bottom-9 left-3 right-3 z-20 h-1.5 opacity-0 focus:opacity-100 accent-amber-400 cursor-ew-resize"
        />
      )}
    </div>
  );

  if (!showPresets) {
    return compact ? (
      <div className={`absolute inset-0 z-0 ${className}`}>{stageContent}</div>
    ) : (
      <div className={`w-full h-full ${className}`}>{stageContent}</div>
    );
  }

  return (
    <div data-no-tile-drag="true" className={`flex flex-col gap-2 w-full h-full ${className}`}>
      <div className="relative flex-1 min-h-0 w-full">{stageContent}</div>
      <div className="flex items-center gap-2 rounded-md border border-slate-800 bg-slate-950/90 px-2.5 py-1.5 text-[11px]">
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            data-testid={`${testIdPrefix}-preset-0`}
            onClick={() => setSplitPercent(0)}
            className={`px-1.5 py-0.5 rounded border cursor-pointer transition ${
              splitPercent === 0
                ? "bg-emerald-600 border-emerald-300 text-white font-semibold"
                : "bg-slate-900 border-slate-700 text-slate-300 hover:border-emerald-400"
            }`}
          >
            {afterLabel} (0%)
          </button>
          <button
            type="button"
            data-testid={`${testIdPrefix}-preset-50`}
            onClick={() => setSplitPercent(50)}
            className={`px-1.5 py-0.5 rounded border cursor-pointer transition ${
              splitPercent === 50
                ? "bg-indigo-600 border-indigo-300 text-white font-semibold"
                : "bg-slate-900 border-slate-700 text-slate-300 hover:border-indigo-400"
            }`}
          >
            50 / 50
          </button>
          <button
            type="button"
            data-testid={`${testIdPrefix}-preset-100`}
            onClick={() => setSplitPercent(100)}
            className={`px-1.5 py-0.5 rounded border cursor-pointer transition ${
              splitPercent === 100
                ? "bg-amber-500/90 border-amber-300 text-slate-950 font-semibold"
                : "bg-slate-900 border-slate-700 text-slate-300 hover:border-amber-400"
            }`}
          >
            {beforeLabel} (100%)
          </button>
        </div>
        <input
          type="range"
          min={0}
          max={100}
          step={1}
          value={splitPercent}
          aria-label="Before and after comparison position"
          data-testid={`${testIdPrefix}-range`}
          onChange={(event) => setSplitPercent(clampSplitPercent(Number(event.target.value)))}
          className="flex-1 h-1.5 accent-amber-400 cursor-ew-resize"
        />
        <span className="font-mono text-[10px] text-slate-300 w-9 text-right shrink-0">
          {splitPercent}%
        </span>
      </div>
    </div>
  );
}
