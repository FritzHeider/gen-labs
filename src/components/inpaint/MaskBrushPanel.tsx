/* eslint-disable @next/next/no-img-element */
"use client";

import React, { useCallback, useRef, useState } from "react";
import { AlertCircle, Brush, Eraser, Loader2, Trash2, X } from "lucide-react";
import { MASK_STROKE_STYLE } from "./mask-stroke";

export const BRUSH_MIN_PX = 4;
export const BRUSH_MAX_PX = 200;
export const MASK_BLUR_MAX_PX = 64;
export const EDIT_PROMPT_MAX_CHARS = 1000;

/**
 * How the white, opaque mask strokes are shown over the tile: translucent, with a rose outline so the
 * painted region can be told from the picture on light and on red tiles alike. Display only; the
 * exported mask is not affected.
 */
const MASK_CANVAS_STYLE: React.CSSProperties = {
  touchAction: "none",
  opacity: 0.6,
  filter: "drop-shadow(0 0 1px rgb(225, 29, 72)) drop-shadow(0 0 2px rgb(225, 29, 72))",
};

/** Body of `POST /api/grids/{gridId}/frames/{frameIndex}/inpaint` as the panel fills it. */
export interface InpaintRequest {
  /** PNG at the tile's pixel size: opaque white where the user painted, transparent elsewhere. */
  maskDataUrl: string;
  editPrompt: string;
  maskBlurPx: number;
}

export interface MaskBrushTile {
  frameIndex: number;
  shotType?: string;
  imageUrl?: string;
}

export interface MaskBrushPanelProps {
  tile: MaskBrushTile;
  /** True while a request for the grid is in flight. */
  busy: boolean;
  /** False when the grid cannot be changed right now. */
  enabled: boolean;
  /** The API's answer to the last inpaint that failed. */
  error: string | null;
  onApply: (request: InpaintRequest) => void;
  onClose: () => void;
}

interface Point {
  x: number;
  y: number;
}

/**
 * Brush mask editor for one tile: the user paints the region to change over the tile picture,
 * describes the change, and applies it. The mask canvas has the tile's own pixel size, so what is
 * painted is exactly what the server lets change; everything outside the strokes stays as it is.
 */
export default function MaskBrushPanel({ tile, busy, enabled, error, onApply, onClose }: MaskBrushPanelProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastPoint = useRef<Point | null>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [imageFailed, setImageFailed] = useState(false);
  const [brushPx, setBrushPx] = useState(60);
  const [mode, setMode] = useState<"paint" | "erase">("paint");
  const [blurPx, setBlurPx] = useState(4);
  const [prompt, setPrompt] = useState("");
  const [paintedPixels, setPaintedPixels] = useState(0);

  const trimmedPrompt = prompt.trim();
  const hasPaint = paintedPixels > 0;
  const hint = imageFailed
    ? "The tile picture could not be loaded, so it cannot be masked."
    : !size
      ? null
      : !hasPaint
        ? "Paint over the region to change."
        : trimmedPrompt === ""
          ? "Describe what the painted region should become."
          : null;
  const canApply = Boolean(size) && hasPaint && trimmedPrompt !== "" && !busy && enabled;

  /** Counts painted pixels, so "nothing painted" is known after an erase as well. */
  const recount = useCallback(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context || canvas.width === 0 || canvas.height === 0) {
      setPaintedPixels(0);
      return;
    }
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    let count = 0;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] >= 128) count += 1;
    }
    setPaintedPixels(count);
  }, []);

  /** Pointer position in mask (tile) pixels. */
  const toCanvasPoint = (event: React.PointerEvent<HTMLCanvasElement>): Point | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    return {
      x: ((event.clientX - rect.left) * canvas.width) / rect.width,
      y: ((event.clientY - rect.top) * canvas.height) / rect.height,
    };
  };

  const strokeTo = (to: Point) => {
    const context = canvasRef.current?.getContext("2d");
    if (!context) return;
    const from = lastPoint.current ?? to;
    context.globalCompositeOperation = mode === "erase" ? "destination-out" : "source-over";
    context.strokeStyle = MASK_STROKE_STYLE;
    context.fillStyle = MASK_STROKE_STYLE;
    context.lineWidth = brushPx;
    context.lineCap = "round";
    context.lineJoin = "round";
    context.beginPath();
    context.arc(to.x, to.y, brushPx / 2, 0, Math.PI * 2);
    context.fill();
    context.beginPath();
    context.moveTo(from.x, from.y);
    context.lineTo(to.x, to.y);
    context.stroke();
    lastPoint.current = to;
  };

  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (busy || !size || (event.pointerType === "mouse" && event.button !== 0)) return;
    const point = toCanvasPoint(event);
    if (!point) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    lastPoint.current = null;
    strokeTo(point);
  };

  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (lastPoint.current === null || busy) return;
    const point = toCanvasPoint(event);
    if (point) strokeTo(point);
  };

  const endStroke = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (lastPoint.current === null) return;
    lastPoint.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    recount();
  };

  const clearMask = () => {
    const canvas = canvasRef.current;
    canvas?.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
    lastPoint.current = null;
    setPaintedPixels(0);
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const canvas = canvasRef.current;
    if (!canApply || !canvas) return;
    onApply({ maskDataUrl: canvas.toDataURL("image/png"), editPrompt: trimmedPrompt, maskBlurPx: blurPx });
  };

  const coverage = size && hasPaint ? (paintedPixels / (size.width * size.height)) * 100 : 0;
  const toggleClass = (selected: boolean) =>
    `px-2 py-1 rounded border text-[11px] flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 ${
      selected
        ? "bg-indigo-600 border-indigo-400 text-white"
        : "bg-slate-900 border-slate-700 text-slate-300 hover:border-indigo-500/60"
    }`;

  return (
    <form
      onSubmit={submit}
      data-testid="mask-brush-panel"
      aria-label={`Inpaint brush for slot ${tile.frameIndex}`}
      className="rounded-lg border border-rose-500/40 bg-slate-950 p-4 space-y-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200 flex items-center gap-1.5">
            <Brush className="w-3.5 h-3.5 text-rose-400" />
            Inpaint Brush — Slot {tile.frameIndex}
          </h3>
          <p className="text-[11px] text-slate-500 mt-0.5">
            {tile.shotType || "frame"}: paint the region to change. Only painted pixels are replaced; the rest of
            the tile stays exactly as it is.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close inpaint brush"
          data-testid="inpaint-close"
          className="p-1 rounded text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2">
          <div className="relative w-full overflow-hidden rounded-md border border-slate-800 bg-slate-900 select-none">
            {tile.imageUrl && !imageFailed ? (
              <img
                src={tile.imageUrl}
                alt={`Tile ${tile.frameIndex} to edit`}
                draggable={false}
                data-testid="inpaint-image"
                onLoad={(event) => {
                  const { naturalWidth, naturalHeight } = event.currentTarget;
                  if (naturalWidth > 0 && naturalHeight > 0) {
                    setSize({ width: naturalWidth, height: naturalHeight });
                  } else {
                    setImageFailed(true);
                  }
                }}
                onError={() => setImageFailed(true)}
                className="block w-full h-auto"
              />
            ) : (
              <div className="aspect-video flex items-center justify-center text-xs text-slate-500">
                No picture to edit
              </div>
            )}
            {size && (
              <canvas
                ref={canvasRef}
                width={size.width}
                height={size.height}
                data-testid="inpaint-canvas"
                aria-label="Mask canvas: drag to paint the region to change"
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={endStroke}
                onPointerCancel={endStroke}
                style={MASK_CANVAS_STYLE}
                className={`absolute inset-0 w-full h-full ${busy ? "cursor-wait" : "cursor-crosshair"}`}
              />
            )}
          </div>
          <p className="text-[10px] text-slate-500 mt-1 font-mono" data-testid="inpaint-coverage">
            {size ? `${size.width}×${size.height} px • masked ${coverage.toFixed(1)}%` : "Loading tile…"}
          </p>
        </div>

        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Brush mode">
            <button
              type="button"
              aria-pressed={mode === "paint"}
              disabled={busy}
              data-testid="inpaint-mode-paint"
              onClick={() => setMode("paint")}
              className={toggleClass(mode === "paint")}
            >
              <Brush className="w-3 h-3" />
              Paint
            </button>
            <button
              type="button"
              aria-pressed={mode === "erase"}
              disabled={busy}
              data-testid="inpaint-mode-erase"
              onClick={() => setMode("erase")}
              className={toggleClass(mode === "erase")}
            >
              <Eraser className="w-3 h-3" />
              Erase
            </button>
            <button
              type="button"
              disabled={busy || !hasPaint}
              data-testid="inpaint-clear"
              onClick={clearMask}
              className={toggleClass(false)}
            >
              <Trash2 className="w-3 h-3" />
              Clear
            </button>
          </div>

          <label className="block space-y-1 text-[11px] text-slate-400">
            <span className="flex justify-between">
              <span>Brush size</span>
              <span className="font-mono text-slate-200">{brushPx}px</span>
            </span>
            <input
              type="range"
              min={BRUSH_MIN_PX}
              max={BRUSH_MAX_PX}
              step={1}
              value={brushPx}
              disabled={busy}
              data-testid="inpaint-brush-size"
              onChange={(event) => setBrushPx(Number(event.target.value))}
              className="w-full accent-rose-500"
            />
          </label>

          <label className="block space-y-1 text-[11px] text-slate-400">
            <span className="flex justify-between">
              <span>Edge softness</span>
              <span className="font-mono text-slate-200">{blurPx}px</span>
            </span>
            <input
              type="range"
              min={0}
              max={MASK_BLUR_MAX_PX}
              step={1}
              value={blurPx}
              disabled={busy}
              data-testid="inpaint-blur"
              onChange={(event) => setBlurPx(Number(event.target.value))}
              className="w-full accent-rose-500"
            />
            <span className="block text-[10px] text-slate-500">
              Softens the mask the image model sees so the patch blends in. Pixels outside your strokes still do
              not change.
            </span>
          </label>

          <label className="block space-y-1 text-[11px] text-slate-400">
            <span>What should the painted region become?</span>
            <textarea
              value={prompt}
              rows={3}
              maxLength={EDIT_PROMPT_MAX_CHARS}
              disabled={busy}
              data-testid="inpaint-prompt"
              placeholder="e.g. a relaxed open hand with five fingers"
              onChange={(event) => setPrompt(event.target.value)}
              className="w-full rounded bg-slate-950 border border-slate-700 text-xs text-slate-100 px-2 py-1.5 focus:outline-none focus:border-rose-500 disabled:opacity-50 resize-y"
            />
          </label>
        </div>
      </div>

      {error && (
        <p role="alert" data-testid="inpaint-error" className="text-xs text-rose-300 flex items-start gap-1.5">
          <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0 text-rose-400" />
          <span>{error}</span>
        </p>
      )}

      <div className="flex items-center justify-end gap-3">
        {hint && (
          <span className="text-[11px] text-slate-500" data-testid="inpaint-hint">
            {hint}
          </span>
        )}
        <button
          type="submit"
          disabled={!canApply}
          data-testid="inpaint-apply"
          className="px-3 py-1.5 rounded-md bg-rose-600 hover:bg-rose-500 text-xs font-semibold text-white flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
        >
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Brush className="w-3.5 h-3.5" />}
          {busy ? "Inpainting..." : "Apply Inpaint"}
        </button>
      </div>
    </form>
  );
}
