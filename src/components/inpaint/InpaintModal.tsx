/* eslint-disable @next/next/no-img-element */
"use client";

import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import {
  AlertCircle,
  Brush,
  CheckCircle2,
  Contrast,
  Download,
  Eraser,
  Eye,
  Layers,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import type { GridSlotState } from "@/components/canvas/GridCanvas";
import type { DerivedState } from "@/components/canvas/UpscalePanel";
import type { DerivedOutput } from "@/lib/grids/derived-plan";
import {
  createDerivedInspectorReducer,
  createDerivedInspectorState,
  derivedTargetKey,
} from "@/lib/grids/derived-inspector";
import {
  INPAINT_BLUR_DEFAULT_PX,
  INPAINT_BLUR_MAX_PX,
  INPAINT_BLUR_MIN_PX,
  INPAINT_BRUSH_DEFAULT_PX,
  INPAINT_BRUSH_MAX_PX,
  INPAINT_BRUSH_MIN_PX,
  INPAINT_PARALLAX_DEFAULT_PX,
  INPAINT_PARALLAX_MAX_PX,
  INPAINT_PARALLAX_MIN_PX,
  INPAINT_PROMPT_MAX_CHARS,
  type InpaintRequest,
  buildInpaintRequestPayload,
  clampParallaxTilt,
  countMaskedRgbaPixels,
  displaceRgbaByDepth,
  invertMaskRgba,
  parseOptionalInpaintSeed,
} from "@/lib/grids/inpaint-mask";
import { MASK_STROKE_STYLE } from "./mask-stroke";

export interface InpaintModalProps {
  open: boolean;
  gridId: string | null;
  slots: GridSlotState[];
  initialFrameIndex: number;
  busy: boolean;
  enabled: boolean;
  error: string | null;
  onApply: (slot: GridSlotState, request: InpaintRequest) => void;
  onDerivedUpdated?: () => void;
  onClose: () => void;
}

interface Point {
  x: number;
  y: number;
}

interface ParallaxBuffers {
  width: number;
  height: number;
  colorRgba: Uint8ClampedArray;
  depthRgba: Uint8ClampedArray;
}

const BRUSH_PRESETS = [16, 40, 80, 140] as const;
const PARALLAX_MAX_EDGE_PX = 480;

const MASK_CANVAS_STYLE: React.CSSProperties = {
  touchAction: "none",
  opacity: 0.6,
  filter: "drop-shadow(0 0 1px rgb(225, 29, 72)) drop-shadow(0 0 2px rgb(225, 29, 72))",
};

const CHECKERBOARD_STYLE: React.CSSProperties = {
  backgroundColor: "#e2e8f0",
  backgroundImage: "repeating-conic-gradient(#94a3b8 0% 25%, #e2e8f0 0% 50%)",
  backgroundSize: "16px 16px",
};

const EMPTY_DERIVED: DerivedState = { depth: null, cutout: null };
const derivedInspectorReducer = createDerivedInspectorReducer<DerivedState>(EMPTY_DERIVED);

function readDerivedState(json: unknown): DerivedState {
  const body = (json && typeof json === "object" ? json : {}) as Record<string, unknown>;
  const pick = (value: unknown) =>
    value && typeof value === "object" && typeof (value as { url?: unknown }).url === "string" ? value : null;
  return {
    depth: pick(body.depth) as DerivedState["depth"],
    cutout: pick(body.cutout) as DerivedState["cutout"],
  };
}

async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const body: unknown = await res.json();
    if (body && typeof body === "object" && "error" in body && typeof body.error === "string") {
      return body.error;
    }
  } catch {
    // Non-JSON response; fall back to HTTP status
  }
  return `${fallback} (HTTP ${res.status})`;
}

function triggerFileDownload(url: string, fileName: string): void {
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load image for parallax preview: ${src}`));
    img.src = src;
  });
}

/**
 * Modal Brush-Mask Inpainting Canvas & Cutout/Depth Inspector (Task 9.4).
 * Left pane provides an HTML5 brush-mask canvas with paint/erase/invert/clear controls,
 * adjustable brush size & edge softness, optional seed, and live brush cursor preview.
 * Right pane provides 2.5D depth-parallax preview and 1-click transparent cutout download.
 */
export default function InpaintModal({
  open,
  gridId,
  slots,
  initialFrameIndex,
  busy,
  enabled,
  error,
  onApply,
  onDerivedUpdated,
  onClose,
}: InpaintModalProps) {
  const [activeFrameIndex, setActiveFrameIndex] = useState<number>(initialFrameIndex);
  const [brushPx, setBrushPx] = useState<number>(INPAINT_BRUSH_DEFAULT_PX);
  const [mode, setMode] = useState<"paint" | "erase">("paint");
  const [blurPx, setBlurPx] = useState<number>(INPAINT_BLUR_DEFAULT_PX);
  const [seedText, setSeedText] = useState<string>("");
  const [editPrompt, setEditPrompt] = useState<string>("");
  const [imageSize, setImageSize] = useState<{ width: number; height: number } | null>(null);
  const [imageFailed, setImageFailed] = useState<boolean>(false);
  const [paintedPixels, setPaintedPixels] = useState<number>(0);
  const [hoverPct, setHoverPct] = useState<{ x: number; y: number } | null>(null);
  const [inpaintNotice, setInpaintNotice] = useState<string | null>(null);

  // Derived Depth & Cutout Inspector state
  const [derivedInspector, dispatchDerived] = useReducer(
    derivedInspectorReducer,
    EMPTY_DERIVED,
    createDerivedInspectorState
  );

  // 2.5D Depth-Parallax state
  const [tilt, setTilt] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [parallaxIntensity, setParallaxIntensity] = useState<number>(INPAINT_PARALLAX_DEFAULT_PX);
  const [autoOrbit, setAutoOrbit] = useState<boolean>(false);
  const [parallaxReady, setParallaxReady] = useState<boolean>(false);
  const [parallaxError, setParallaxError] = useState<string | null>(null);

  const imgRef = useRef<HTMLImageElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastPointRef = useRef<Point | null>(null);
  const parallaxCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const parallaxBuffersRef = useRef<ParallaxBuffers | null>(null);
  const slotsRef = useRef(slots);
  slotsRef.current = slots;
  const prevBusyRef = useRef<boolean>(false);
  const derivedLoadIdRef = useRef<number>(0);
  const derivedTargetRef = useRef<string | null>(null);

  const activeSlot = useMemo(
    () => slots.find((slot) => slot.frameIndex === activeFrameIndex) ?? slots[0],
    [slots, activeFrameIndex]
  );

  // Sync active frame index when modal opens
  useEffect(() => {
    if (!open) return;
    const target =
      slotsRef.current.find((slot) => slot.frameIndex === initialFrameIndex) ?? slotsRef.current[0];
    setActiveFrameIndex(target?.frameIndex ?? 1);
    setInpaintNotice(null);
  }, [open, gridId, initialFrameIndex]);

  // Surface brief completion notice when inpaint finishes without error
  useEffect(() => {
    if (prevBusyRef.current && !busy && !error && open) {
      setInpaintNotice("Inpainted region applied.");
    }
    prevBusyRef.current = busy;
  }, [busy, error, open]);

  // Reset mask state when active frame or its image changes
  const activeSlotId = activeSlot?.id ?? null;
  const activeImageUrl = activeSlot?.imageUrl ?? null;

  useEffect(() => {
    if (!open) return;
    lastPointRef.current = null;
    setHoverPct(null);
    setPaintedPixels(0);
    setImageFailed(false);
    setEditPrompt("");
    setSeedText("");
    setTilt({ x: 0, y: 0 });
    setAutoOrbit(false);
    setParallaxReady(false);
    setParallaxError(null);
    parallaxBuffersRef.current = null;

    const canvas = canvasRef.current;
    if (canvas) {
      canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
    }

    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
      setImageSize({ width: img.naturalWidth, height: img.naturalHeight });
    } else {
      setImageSize(null);
    }
  }, [open, activeSlotId, activeImageUrl]);

  // Close modal on Escape
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  // Depth & cutout outputs belong to one tile holding one picture. The inspector state is
  // keyed on that pair, so a tile switch, a reopen or an inpaint can never leave another
  // tile's outputs (or a stuck busy flag) behind.
  const derivedTarget = open ? derivedTargetKey(activeSlotId, activeImageUrl) : null;
  derivedTargetRef.current = derivedTarget;
  // Outputs that are still held for a previous target must not be rendered for this one
  // during the single render before the load effect clears them.
  const derivedIsCurrent = derivedInspector.target === derivedTarget;
  const derived = derivedIsCurrent ? derivedInspector.derived : EMPTY_DERIVED;
  const derivedLoading = derivedIsCurrent ? derivedInspector.loading : derivedTarget !== null;
  const derivedError = derivedIsCurrent ? derivedInspector.error : null;
  const derivedBusy = derivedInspector.busy;
  const derivedReloadNonce = derivedInspector.reloadNonce;

  // Load depth & cutout status for the active frame
  useEffect(() => {
    const loadId = ++derivedLoadIdRef.current;
    dispatchDerived({ type: "load-started", target: derivedTarget, loadId });
    if (!derivedTarget || !activeSlotId) return;

    void (async () => {
      try {
        const res = await fetch(`/api/frames/${encodeURIComponent(activeSlotId)}/depth-and-cutout`);
        if (!res.ok) {
          throw new Error(await readErrorMessage(res, "Could not load depth map and cutout"));
        }
        const json: unknown = await res.json();
        dispatchDerived({ type: "load-succeeded", loadId, derived: readDerivedState(json) });
      } catch (err: unknown) {
        dispatchDerived({
          type: "load-failed",
          loadId,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    })();
  }, [derivedTarget, activeSlotId, derivedReloadNonce]);

  // Build offscreen RGB + Depth buffers whenever both tile image and depth map are available
  const depthUrl = derived.depth?.url ?? null;
  useEffect(() => {
    if (!open || !activeImageUrl || !depthUrl) {
      parallaxBuffersRef.current = null;
      setParallaxReady(false);
      return;
    }
    let cancelled = false;
    setParallaxError(null);

    void (async () => {
      try {
        const [colorImg, depthImg] = await Promise.all([
          loadHtmlImage(activeImageUrl),
          loadHtmlImage(depthUrl),
        ]);
        if (cancelled) return;

        const naturalW = colorImg.naturalWidth || 480;
        const naturalH = colorImg.naturalHeight || 270;
        const scale = Math.min(1, PARALLAX_MAX_EDGE_PX / Math.max(naturalW, naturalH));
        const width = Math.max(16, Math.round(naturalW * scale));
        const height = Math.max(16, Math.round(naturalH * scale));

        const offColor = document.createElement("canvas");
        offColor.width = width;
        offColor.height = height;
        const colorCtx = offColor.getContext("2d");
        if (!colorCtx) throw new Error("2D canvas context unavailable");
        colorCtx.drawImage(colorImg, 0, 0, width, height);
        const colorRgba = colorCtx.getImageData(0, 0, width, height).data;

        const offDepth = document.createElement("canvas");
        offDepth.width = width;
        offDepth.height = height;
        const depthCtx = offDepth.getContext("2d");
        if (!depthCtx) throw new Error("2D canvas context unavailable");
        depthCtx.drawImage(depthImg, 0, 0, width, height);
        const depthRgba = depthCtx.getImageData(0, 0, width, height).data;

        if (cancelled) return;
        parallaxBuffersRef.current = { width, height, colorRgba, depthRgba };
        setParallaxReady(true);
      } catch (err: unknown) {
        if (!cancelled) {
          parallaxBuffersRef.current = null;
          setParallaxReady(false);
          setParallaxError(err instanceof Error ? err.message : String(err));
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [open, activeImageUrl, depthUrl]);

  // Render 2.5D depth-parallax frame onto the preview canvas whenever tilt or intensity changes
  useEffect(() => {
    if (!open || !parallaxReady) return;
    const buffers = parallaxBuffersRef.current;
    const canvas = parallaxCanvasRef.current;
    if (!buffers || !canvas) return;

    if (canvas.width !== buffers.width || canvas.height !== buffers.height) {
      canvas.width = buffers.width;
      canvas.height = buffers.height;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const displaced = displaceRgbaByDepth(
      buffers.colorRgba,
      buffers.depthRgba,
      buffers.width,
      buffers.height,
      tilt.x,
      tilt.y,
      parallaxIntensity
    );
    const outImage = new ImageData(new Uint8ClampedArray(displaced), buffers.width, buffers.height);
    ctx.putImageData(outImage, 0, 0);
  }, [open, parallaxReady, tilt, parallaxIntensity]);

  // Auto-Orbit animation loop for 2.5D parallax preview
  useEffect(() => {
    if (!open || !autoOrbit || !parallaxReady) return;
    let rafId = 0;
    const startMs = performance.now();

    const tick = (nowMs: number) => {
      const elapsedSec = (nowMs - startMs) / 1000;
      setTilt(
        clampParallaxTilt(Math.cos(elapsedSec * 1.4) * 0.85, Math.sin(elapsedSec * 1.1) * 0.65)
      );
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [open, autoOrbit, parallaxReady]);

  const recount = useCallback(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context || canvas.width === 0 || canvas.height === 0) {
      setPaintedPixels(0);
      return;
    }
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    setPaintedPixels(countMaskedRgbaPixels(data));
  }, []);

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

  const updateHoverFromPointer = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) {
      setHoverPct(null);
      return;
    }
    const xPct = Math.min(100, Math.max(0, ((event.clientX - rect.left) / rect.width) * 100));
    const yPct = Math.min(100, Math.max(0, ((event.clientY - rect.top) / rect.height) * 100));
    setHoverPct({ x: xPct, y: yPct });
  };

  const strokeTo = (to: Point) => {
    const context = canvasRef.current?.getContext("2d");
    if (!context) return;
    const from = lastPointRef.current ?? to;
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
    lastPointRef.current = to;
  };

  const handleCanvasPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (busy || !imageSize || (event.pointerType === "mouse" && event.button !== 0)) return;
    const point = toCanvasPoint(event);
    if (!point) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    updateHoverFromPointer(event);
    lastPointRef.current = null;
    setInpaintNotice(null);
    strokeTo(point);
  };

  const handleCanvasPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    updateHoverFromPointer(event);
    if (lastPointRef.current === null || busy) return;
    const point = toCanvasPoint(event);
    if (point) strokeTo(point);
  };

  const endStroke = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (lastPointRef.current === null) return;
    lastPointRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    recount();
  };

  const handleClearMask = () => {
    const canvas = canvasRef.current;
    canvas?.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
    lastPointRef.current = null;
    setPaintedPixels(0);
    setInpaintNotice(null);
  };

  const handleInvertMask = () => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context || canvas.width === 0 || canvas.height === 0 || busy) return;
    const imageData = context.getImageData(0, 0, canvas.width, canvas.height);
    const selected = invertMaskRgba(imageData.data);
    context.putImageData(imageData, 0, 0);
    setPaintedPixels(selected);
    setInpaintNotice(null);
  };

  const extractDerivedOutputs = useCallback(
    async (outputs: DerivedOutput[]): Promise<DerivedState | null> => {
      if (!activeSlotId || !derivedTarget || derivedBusy || outputs.length === 0) return null;
      const target = derivedTarget;
      dispatchDerived({ type: "extract-started" });

      let stored: DerivedState | null = null;
      let failure: string | null = null;
      try {
        const res = await fetch(`/api/frames/${encodeURIComponent(activeSlotId)}/depth-and-cutout`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ outputs }),
        });

        let json: unknown = null;
        try {
          json = await res.json();
        } catch {
          // Handled via status error below
        }

        const body = (json && typeof json === "object" ? json : {}) as Record<string, unknown>;
        if ("depth" in body || "cutout" in body) {
          stored = readDerivedState(body);
        }
        if (!res.ok) {
          failure =
            typeof body.error === "string" ? body.error : `Could not extract depth and cutout (HTTP ${res.status})`;
        }
      } catch (err: unknown) {
        failure = err instanceof Error ? err.message : String(err);
      }

      // Always settle: the busy flag is released even when the user has moved to another
      // tile, and the reducer only shows the outputs if their tile is still on screen.
      dispatchDerived({ type: "extract-settled", target, derived: stored, error: failure });
      if (stored) {
        // The outputs are stored server-side whichever tile is shown now; keep badges in sync.
        onDerivedUpdated?.();
      }
      if (failure !== null || derivedTargetRef.current !== target) return null;
      return stored ?? EMPTY_DERIVED;
    },
    [activeSlotId, derivedTarget, derivedBusy, onDerivedUpdated]
  );

  const handleOneClickCutoutDownload = async () => {
    // While the tile's status is still loading it is unknown whether a cutout already
    // exists, so neither download nor a fresh (billed) extraction is started yet.
    if (derivedBusy || derivedLoading) return;
    if (derived.cutout) {
      triggerFileDownload(derived.cutout.url, derived.cutout.fileName);
      return;
    }
    const next = await extractDerivedOutputs(["cutout"]);
    if (next?.cutout) {
      triggerFileDownload(next.cutout.url, next.cutout.fileName);
    }
  };

  if (!open || !activeSlot) return null;

  const parsedSeed = parseOptionalInpaintSeed(seedText);
  const seedInvalid = seedText.trim() !== "" && parsedSeed === null;
  const trimmedPrompt = editPrompt.trim();
  const hasPaint = paintedPixels > 0;
  const coverage = imageSize && hasPaint ? (paintedPixels / (imageSize.width * imageSize.height)) * 100 : 0;
  const displayError = seedInvalid
    ? "Seed must be a whole number between 0 and 2147483647."
    : error;

  const hint = imageFailed
    ? "The tile picture could not be loaded, so it cannot be masked."
    : !imageSize
      ? null
      : !hasPaint
        ? "Paint over the region to change (or click Invert Mask)."
        : trimmedPrompt === ""
          ? "Describe what the painted region should become."
          : null;

  const canApply = Boolean(imageSize) && hasPaint && trimmedPrompt !== "" && !seedInvalid && !busy && enabled;

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const canvas = canvasRef.current;
    if (!canApply || !canvas) return;
    setInpaintNotice(null);
    onApply(
      activeSlot,
      buildInpaintRequestPayload({
        maskDataUrl: canvas.toDataURL("image/png"),
        editPrompt: trimmedPrompt,
        maskBlurPx: blurPx,
        seed: parsedSeed,
      })
    );
  };

  const handleParallaxPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!parallaxReady) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    if (autoOrbit) setAutoOrbit(false);
    const nx = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    const ny = ((event.clientY - rect.top) / rect.height) * 2 - 1;
    setTilt(clampParallaxTilt(nx, ny));
  };

  const toggleClass = (selected: boolean) =>
    `px-2.5 py-1.5 rounded-md border text-xs flex items-center gap-1.5 cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 ${
      selected
        ? "bg-rose-600 border-rose-400 text-white font-medium"
        : "bg-slate-900 border-slate-700 text-slate-300 hover:border-rose-400/70 hover:text-white"
    }`;

  return (
    <div
      data-testid="inpaint-modal"
      role="dialog"
      aria-modal="true"
      aria-label={`Inpaint brush and depth/cutout inspector for slot ${activeSlot.frameIndex}`}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-3 sm:p-6"
    >
      <div className="w-full max-w-6xl max-h-[94vh] flex flex-col rounded-xl border border-slate-700 bg-slate-950 text-slate-100 shadow-2xl overflow-hidden">
        {/* Modal Header */}
        <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-slate-800 bg-slate-900/90 flex-wrap">
          <div className="flex items-center gap-2.5 flex-wrap">
            <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-white">
              <Brush className="w-4 h-4 text-rose-400" />
              Inpaint Brush &amp; Depth / Cutout Inspector
            </span>
            <span
              data-testid="inpaint-active-badge"
              className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 font-mono text-[11px] text-rose-300"
            >
              Slot #{activeSlot.frameIndex} • {activeSlot.gridCoordinate} • {activeSlot.shotType || "frame"} • v
              {activeSlot.version ?? 1}
            </span>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <div className="flex items-center gap-1" role="group" aria-label="Select grid tile slot">
              {slots.map((slot) => {
                const selected = slot.frameIndex === activeSlot.frameIndex;
                return (
                  <button
                    key={slot.id ?? slot.frameIndex}
                    type="button"
                    data-testid={`inpaint-slot-${slot.frameIndex}`}
                    disabled={busy || !slot.imageUrl}
                    onClick={() => setActiveFrameIndex(slot.frameIndex)}
                    title={`Slot #${slot.frameIndex}: ${slot.shotType || "frame"}`}
                    className={`px-2 py-1 rounded text-[11px] font-mono border cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                      selected
                        ? "bg-rose-600 border-rose-400 text-white font-semibold"
                        : "bg-slate-950 border-slate-800 text-slate-400 hover:text-white hover:border-slate-600"
                    }`}
                  >
                    {slot.frameIndex}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close inpaint modal"
              data-testid="inpaint-close"
              className="p-1.5 rounded-md bg-slate-800 border border-slate-700 text-slate-300 hover:text-white hover:bg-slate-700 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Main 2-Pane Split Layout */}
        <div className="grid grid-cols-1 lg:grid-cols-12 flex-1 min-h-0 overflow-y-auto">
          {/* Left Pane: Brush-Mask Inpainting Canvas */}
          <form
            onSubmit={handleSubmit}
            data-testid="mask-brush-panel"
            className="lg:col-span-7 flex flex-col p-4 space-y-4 border-b lg:border-b-0 lg:border-r border-slate-800"
          >
            {/* Brush Tool Strip */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Brush tools">
                <button
                  type="button"
                  aria-pressed={mode === "paint"}
                  disabled={busy}
                  data-testid="inpaint-mode-paint"
                  onClick={() => setMode("paint")}
                  className={toggleClass(mode === "paint")}
                >
                  <Brush className="w-3.5 h-3.5" />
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
                  <Eraser className="w-3.5 h-3.5" />
                  Erase
                </button>
                <button
                  type="button"
                  disabled={busy || !imageSize}
                  data-testid="inpaint-invert"
                  onClick={handleInvertMask}
                  title="Swap masked and unmasked pixels"
                  className="px-2.5 py-1.5 rounded-md border border-slate-700 bg-slate-900 text-xs text-slate-200 hover:border-amber-400 hover:text-white flex items-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <Contrast className="w-3.5 h-3.5 text-amber-400" />
                  Invert Mask
                </button>
                <button
                  type="button"
                  disabled={busy || !hasPaint}
                  data-testid="inpaint-clear"
                  onClick={handleClearMask}
                  className="px-2.5 py-1.5 rounded-md border border-slate-700 bg-slate-900 text-xs text-slate-300 hover:border-slate-500 hover:text-white flex items-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Clear
                </button>
              </div>

              <span className="text-[11px] text-slate-400 font-mono" data-testid="inpaint-coverage">
                {imageSize ? `${imageSize.width}×${imageSize.height} px • masked ${coverage.toFixed(1)}%` : "Loading tile…"}
              </span>
            </div>

            {/* HTML5 Brush Canvas Over Tile */}
            <div className="relative w-full overflow-hidden rounded-lg border border-slate-800 bg-slate-900 select-none">
              {activeSlot.imageUrl && !imageFailed ? (
                <img
                  ref={imgRef}
                  src={activeSlot.imageUrl}
                  alt={`Tile ${activeSlot.frameIndex} to edit`}
                  draggable={false}
                  data-testid="inpaint-image"
                  onLoad={(event) => {
                    const { naturalWidth, naturalHeight } = event.currentTarget;
                    if (naturalWidth > 0 && naturalHeight > 0) {
                      setImageSize({ width: naturalWidth, height: naturalHeight });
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

              {imageSize && (
                <canvas
                  ref={canvasRef}
                  width={imageSize.width}
                  height={imageSize.height}
                  data-testid="inpaint-canvas"
                  aria-label="Mask canvas: drag to paint the region to change"
                  onPointerEnter={updateHoverFromPointer}
                  onPointerDown={handleCanvasPointerDown}
                  onPointerMove={handleCanvasPointerMove}
                  onPointerUp={endStroke}
                  onPointerCancel={endStroke}
                  onPointerLeave={() => setHoverPct(null)}
                  style={MASK_CANVAS_STYLE}
                  className={`absolute inset-0 w-full h-full ${busy ? "cursor-wait" : "cursor-crosshair"}`}
                />
              )}

              {imageSize && hoverPct && !busy && (
                <div
                  data-testid="inpaint-brush-cursor"
                  aria-hidden="true"
                  style={{
                    left: `${hoverPct.x}%`,
                    top: `${hoverPct.y}%`,
                    width: `${(brushPx / imageSize.width) * 100}%`,
                    aspectRatio: "1 / 1",
                    transform: "translate(-50%, -50%)",
                  }}
                  className={`pointer-events-none absolute rounded-full border-2 shadow-sm ${
                    mode === "erase"
                      ? "border-cyan-300 border-dashed bg-cyan-400/10"
                      : "border-rose-300 bg-rose-400/15"
                  }`}
                />
              )}
            </div>

            {/* Brush Size, Blur & Seed Controls */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1.5">
                <label className="block text-[11px] text-slate-400">
                  <span className="flex justify-between">
                    <span>Brush size</span>
                    <span className="font-mono text-slate-200">{brushPx}px</span>
                  </span>
                  <input
                    type="range"
                    min={INPAINT_BRUSH_MIN_PX}
                    max={INPAINT_BRUSH_MAX_PX}
                    step={1}
                    value={brushPx}
                    disabled={busy}
                    data-testid="inpaint-brush-size"
                    onChange={(event) => setBrushPx(Number(event.target.value))}
                    className="w-full accent-rose-500 mt-1"
                  />
                </label>
                <div className="flex items-center gap-1 flex-wrap">
                  {BRUSH_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      disabled={busy}
                      data-testid={`inpaint-brush-preset-${preset}`}
                      onClick={() => setBrushPx(preset)}
                      className={`px-1.5 py-0.5 rounded text-[10px] font-mono border cursor-pointer disabled:opacity-50 ${
                        brushPx === preset
                          ? "bg-rose-600/30 border-rose-400 text-rose-200"
                          : "bg-slate-900 border-slate-800 text-slate-400 hover:text-white"
                      }`}
                    >
                      {preset}px
                    </button>
                  ))}
                </div>
              </div>

              <label className="block space-y-1.5 text-[11px] text-slate-400">
                <span className="flex justify-between">
                  <span>Edge softness</span>
                  <span className="font-mono text-slate-200">{blurPx}px</span>
                </span>
                <input
                  type="range"
                  min={INPAINT_BLUR_MIN_PX}
                  max={INPAINT_BLUR_MAX_PX}
                  step={1}
                  value={blurPx}
                  disabled={busy}
                  data-testid="inpaint-blur"
                  onChange={(event) => setBlurPx(Number(event.target.value))}
                  className="w-full accent-rose-500 mt-1"
                />
                <span className="block text-[10px] text-slate-500 leading-tight">
                  Softens mask edges for seamless blending; unmasked pixels stay bit-exact.
                </span>
              </label>

              <label className="block space-y-1.5 text-[11px] text-slate-400">
                <span>Seed (optional)</span>
                <input
                  type="text"
                  inputMode="numeric"
                  value={seedText}
                  disabled={busy}
                  placeholder="Auto random"
                  data-testid="inpaint-seed"
                  onChange={(event) => setSeedText(event.target.value)}
                  className="w-full rounded-md bg-slate-900 border border-slate-700 text-xs font-mono text-slate-100 px-2.5 py-1.5 focus:outline-none focus:border-rose-400 disabled:opacity-50"
                />
                <span className="block text-[10px] text-slate-500 leading-tight">
                  Whole number 0–2,147,483,647 for reproducible fills.
                </span>
              </label>
            </div>

            {/* Edit Prompt */}
            <label className="block space-y-1.5 text-[11px] text-slate-400">
              <span>What should the masked region become?</span>
              <textarea
                value={editPrompt}
                rows={2}
                maxLength={INPAINT_PROMPT_MAX_CHARS}
                disabled={busy}
                data-testid="inpaint-prompt"
                placeholder="e.g. replace the neon sign with a weathered brass lantern"
                onChange={(event) => setEditPrompt(event.target.value)}
                className="w-full rounded-md bg-slate-900 border border-slate-700 text-xs text-slate-100 px-2.5 py-2 focus:outline-none focus:border-rose-400 disabled:opacity-50 resize-y"
              />
            </label>

            {displayError && (
              <p role="alert" data-testid="inpaint-error" className="text-xs text-rose-300 flex items-start gap-1.5">
                <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0 text-rose-400" />
                <span>{displayError}</span>
              </p>
            )}

            {inpaintNotice && !displayError && (
              <p role="status" data-testid="inpaint-notice" className="text-xs text-emerald-300 flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
                <span>{inpaintNotice}</span>
              </p>
            )}

            <div className="flex items-center justify-between gap-3 pt-1 mt-auto">
              {hint ? (
                <span className="text-[11px] text-slate-400" data-testid="inpaint-hint">
                  {hint}
                </span>
              ) : (
                <span className="text-[11px] text-slate-500">
                  Locked style DNA preserved • Undoable via Cmd/Ctrl+Z
                </span>
              )}
              <button
                type="submit"
                disabled={!canApply}
                data-testid="inpaint-apply"
                className="shrink-0 px-3.5 py-2 rounded-md bg-rose-600 hover:bg-rose-500 text-xs font-semibold text-white flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Brush className="w-3.5 h-3.5" />}
                {busy ? "Inpainting..." : "Apply Inpaint"}
              </button>
            </div>
          </form>

          {/* Right Pane: 2.5D Depth-Parallax & Cutout Inspector */}
          <div
            data-testid="inpaint-inspector-pane"
            className="lg:col-span-5 flex flex-col p-4 space-y-4 bg-slate-900/40"
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200 flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5 text-violet-400" />
                  Cutout &amp; 2.5D Depth Inspector
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Extract 16-bit depth for live parallax and transparent PNG cutouts.
                </p>
              </div>
              <button
                type="button"
                disabled={derivedBusy || !activeSlotId}
                data-testid="inpaint-extract-both"
                onClick={() => void extractDerivedOutputs(["depth", "cutout"])}
                className="px-2.5 py-1.5 rounded-md bg-violet-600 hover:bg-violet-500 text-[11px] font-semibold text-white flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                {derivedBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Layers className="w-3 h-3" />}
                {derivedBusy ? "Extracting..." : "Extract Both"}
              </button>
            </div>

            {derivedError && (
              <p role="alert" data-testid="inpaint-derived-error" className="text-xs text-rose-300 flex items-start gap-1.5">
                <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0 text-rose-400" />
                <span>{derivedError}</span>
              </p>
            )}

            {/* 2.5D Depth-Parallax Preview */}
            <div className="rounded-lg border border-slate-800 bg-slate-950 p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-cyan-300 flex items-center gap-1.5">
                  <Eye className="w-3.5 h-3.5" />
                  2.5D Depth-Parallax Preview
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={!parallaxReady}
                    data-testid="inpaint-parallax-auto"
                    aria-pressed={autoOrbit}
                    onClick={() => setAutoOrbit((current) => !current)}
                    className={`px-2 py-1 rounded border text-[11px] flex items-center gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                      autoOrbit
                        ? "bg-cyan-600 border-cyan-400 text-white font-medium"
                        : "bg-slate-900 border-slate-700 text-slate-300 hover:border-cyan-400"
                    }`}
                  >
                    {autoOrbit ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                    {autoOrbit ? "Pause Orbit" : "Auto-Orbit"}
                  </button>
                  <button
                    type="button"
                    disabled={!parallaxReady}
                    data-testid="inpaint-parallax-reset"
                    onClick={() => {
                      setAutoOrbit(false);
                      setTilt({ x: 0, y: 0 });
                    }}
                    className="px-2 py-1 rounded border border-slate-700 bg-slate-900 text-[11px] text-slate-300 hover:text-white flex items-center gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Reset
                  </button>
                </div>
              </div>

              <div
                data-testid="inpaint-parallax-stage"
                onPointerMove={handleParallaxPointerMove}
                onPointerLeave={() => {
                  if (!autoOrbit) setTilt({ x: 0, y: 0 });
                }}
                className="relative w-full aspect-video rounded-md overflow-hidden border border-slate-800 bg-black flex items-center justify-center select-none"
              >
                {derived.depth ? (
                  <>
                    <canvas
                      ref={parallaxCanvasRef}
                      data-testid="inpaint-parallax-canvas"
                      aria-label="2.5D depth-parallax interactive preview. Move pointer to tilt."
                      className="w-full h-full object-contain"
                    />
                    {!parallaxReady && !parallaxError && (
                      <div className="absolute inset-0 flex items-center justify-center bg-black/60 text-xs text-slate-300 gap-2">
                        <Loader2 className="w-4 h-4 animate-spin text-cyan-400" />
                        Building 2.5D depth stage…
                      </div>
                    )}
                    {parallaxError && (
                      <div className="absolute inset-0 flex items-center justify-center bg-black/80 px-4 text-center text-xs text-rose-300">
                        {parallaxError}
                      </div>
                    )}
                  </>
                ) : (
                  <div className="flex flex-col items-center justify-center gap-2.5 px-4 text-center">
                    <p className="text-xs text-slate-400">
                      {derivedLoading
                        ? "Checking for 16-bit depth map..."
                        : "Generate a 16-bit depth map to preview interactive 2.5D parallax."}
                    </p>
                    {!derivedLoading && (
                      <button
                        type="button"
                        disabled={derivedBusy || !activeSlotId}
                        data-testid="inpaint-extract-depth"
                        onClick={() => void extractDerivedOutputs(["depth"])}
                        className="px-3 py-1.5 rounded-md bg-cyan-600 hover:bg-cyan-500 text-xs font-semibold text-white flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                      >
                        {derivedBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Eye className="w-3.5 h-3.5" />}
                        Generate Depth Map
                      </button>
                    )}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between gap-3 flex-wrap">
                <label className="flex items-center gap-2 text-[11px] text-slate-400 flex-1 min-w-[160px]">
                  <span className="shrink-0">Depth shift</span>
                  <input
                    type="range"
                    min={INPAINT_PARALLAX_MIN_PX}
                    max={INPAINT_PARALLAX_MAX_PX}
                    step={1}
                    value={parallaxIntensity}
                    disabled={!parallaxReady}
                    data-testid="inpaint-parallax-intensity"
                    onChange={(event) => setParallaxIntensity(Number(event.target.value))}
                    className="w-full accent-cyan-500"
                  />
                  <span className="font-mono text-slate-200 w-8 text-right">{parallaxIntensity}px</span>
                </label>
                <span data-testid="inpaint-parallax-readout" className="text-[10px] font-mono text-slate-400">
                  Tilt ({tilt.x.toFixed(2)}, {tilt.y.toFixed(2)})
                </span>
              </div>

              {derived.depth && (
                <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-800/80">
                  <div className="flex items-center gap-2 min-w-0">
                    <img
                      src={derived.depth.url}
                      alt={`16-bit depth map of slot ${activeSlot.frameIndex}`}
                      data-testid="inpaint-depth-preview"
                      className="w-14 h-9 object-cover rounded border border-slate-700 bg-black shrink-0"
                    />
                    <div className="text-[11px] text-slate-400 truncate">
                      <div className="text-slate-200 font-medium">16-bit Depth Map</div>
                      <div className="font-mono text-[10px] text-slate-500">
                        {derived.depth.width}×{derived.depth.height} px
                      </div>
                    </div>
                  </div>
                  <a
                    href={derived.depth.url}
                    download={derived.depth.fileName}
                    data-testid="inpaint-depth-download"
                    className="shrink-0 px-2.5 py-1 rounded bg-slate-800 border border-slate-700 text-[11px] text-slate-200 hover:bg-slate-700 flex items-center gap-1"
                  >
                    <Download className="w-3 h-3" />
                    Depth PNG
                  </a>
                </div>
              )}
            </div>

            {/* 1-Click Transparent Cutout Download Section */}
            <div
              data-testid="inpaint-cutout-section"
              className="rounded-lg border border-slate-800 bg-slate-950 p-3 space-y-2.5"
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-emerald-300 flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5" />
                  Transparent Subject Cutout
                </span>
                <button
                  type="button"
                  disabled={derivedBusy || derivedLoading || !activeSlotId}
                  data-testid="inpaint-cutout-oneclick"
                  onClick={() => void handleOneClickCutoutDownload()}
                  className="px-2.5 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-[11px] font-semibold text-white flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                >
                  {derivedBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Download className="w-3 h-3" />}
                  {derived.cutout ? "Download Cutout PNG" : "1-Click Cutout Download"}
                </button>
              </div>

              {derived.cutout ? (
                <div className="space-y-2">
                  <div className="rounded-md overflow-hidden border border-slate-800" style={CHECKERBOARD_STYLE}>
                    <img
                      src={derived.cutout.url}
                      alt={`Transparent cutout of slot ${activeSlot.frameIndex}`}
                      data-testid="inpaint-cutout-preview"
                      className="w-full max-h-44 object-contain mx-auto"
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
                    <span className="font-mono">
                      RGBA Cutout • {derived.cutout.width}×{derived.cutout.height} px
                    </span>
                    <a
                      href={derived.cutout.url}
                      download={derived.cutout.fileName}
                      data-testid="inpaint-cutout-download"
                      className="shrink-0 px-2.5 py-1 rounded bg-slate-800 border border-slate-700 text-slate-200 hover:bg-slate-700 flex items-center gap-1"
                    >
                      <Download className="w-3 h-3" />
                      Save PNG
                    </a>
                  </div>
                </div>
              ) : (
                <p className="text-[11px] text-slate-500">
                  {derivedLoading
                    ? "Checking for transparent cutout..."
                    : "Click \"1-Click Cutout Download\" to isolate the subject (BRIA-RMBG RGBA PNG) and save it immediately."}
                </p>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
