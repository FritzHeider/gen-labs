/* eslint-disable @next/next/no-img-element */
"use client";

import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  AlignCenter,
  AlignLeft,
  AlignRight,
  CheckCircle2,
  Eye,
  Monitor,
  RotateCcw,
  Smartphone,
  Sparkles,
  Sun,
  Type,
  X,
} from "lucide-react";
import type { GridSlotState } from "@/components/canvas/GridCanvas";
import {
  CROP_PAN_DEFAULT_PCT,
  HEADLINE_COLOR_SWATCHES,
  HEADLINE_FONT_DEFAULT_PX,
  HEADLINE_FONT_MAX_PX,
  HEADLINE_FONT_MIN_PX,
  HEADLINE_MAX_CHARS,
  HEADLINE_SNAP_PRESETS,
  type HeadlineAlign,
  type HeadlineBackdropMode,
  type NormalizedBox,
  PLATFORM_PRESETS,
  PLATFORM_PRESET_ORDER,
  type PlatformPresetId,
  type RgbColor,
  VISION_FILTERS,
  VISION_FILTER_ORDER,
  type VisionFilterId,
  clampCropPan,
  clampHeadlineFontSize,
  clampHeadlinePosition,
  detectSafeZoneCollisions,
  estimateHeadlineBoxNormalized,
  evaluateHeadlineWcag,
  suggestAccessibleTextStyle,
} from "@/lib/grids/thumbnail-preview";

export interface ThumbnailPreviewModalProps {
  open: boolean;
  slots: GridSlotState[];
  initialFrameIndex: number;
  projectTitle?: string;
  onClose: () => void;
}

const DEFAULT_SAMPLE_RGB: RgbColor = { r: 30, g: 41, b: 59 };
const DEFAULT_HEADLINE = "WATCH THIS FIRST";

/** Samples the average RGB color from an offscreen canvas buffer inside a normalized box. */
function sampleRegionRgbFromBuffer(
  buffer: { width: number; height: number; data: Uint8ClampedArray } | null,
  box: NormalizedBox
): RgbColor {
  if (!buffer || buffer.width <= 0 || buffer.height <= 0) return DEFAULT_SAMPLE_RGB;
  const x0 = Math.max(0, Math.floor(box.x * buffer.width));
  const y0 = Math.max(0, Math.floor(box.y * buffer.height));
  const x1 = Math.min(buffer.width, Math.max(x0 + 1, Math.ceil((box.x + box.width) * buffer.width)));
  const y1 = Math.min(buffer.height, Math.max(y0 + 1, Math.ceil((box.y + box.height) * buffer.height)));

  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let count = 0;

  for (let py = y0; py < y1; py += 1) {
    const rowOffset = py * buffer.width;
    for (let px = x0; px < x1; px += 1) {
      const idx = (rowOffset + px) * 4;
      sumR += buffer.data[idx];
      sumG += buffer.data[idx + 1];
      sumB += buffer.data[idx + 2];
      count += 1;
    }
  }

  if (count === 0) return DEFAULT_SAMPLE_RGB;
  return {
    r: Math.round(sumR / count),
    g: Math.round(sumG / count),
    b: Math.round(sumB / count),
  };
}

/**
 * Multi-Platform Safe-Zone, Draggable Typography & Colorblind Contrast Simulator (Task 9.5).
 * Supports YouTube Desktop (16:9), exact 168×94px YouTube Mobile, YouTube Shorts / TikTok (9:16),
 * and Instagram Reels (9:16), paired with real-time SVG <feColorMatrix> simulation for
 * Deuteranopia, Protanopia, Grayscale Value Check, and Low-Contrast Mobile Glare.
 */
export default function ThumbnailPreviewModal({
  open,
  slots,
  initialFrameIndex,
  projectTitle,
  onClose,
}: ThumbnailPreviewModalProps) {
  const rawUid = useId();
  const filterPrefix = useMemo(() => `gf_thumb_${rawUid.replace(/[^a-zA-Z0-9_-]/g, "_")}`, [rawUid]);

  const [activeFrameIndex, setActiveFrameIndex] = useState<number>(initialFrameIndex);
  const [prevOpen, setPrevOpen] = useState<boolean>(open);
  const [prevInitialFrame, setPrevInitialFrame] = useState<number>(initialFrameIndex);
  const [presetId, setPresetId] = useState<PlatformPresetId>("youtube_desktop");
  const [visionId, setVisionId] = useState<VisionFilterId>("normal");
  const [showSafeZones, setShowSafeZones] = useState<boolean>(true);
  const [cropPanPct, setCropPanPct] = useState<number>(CROP_PAN_DEFAULT_PCT);

  // Draggable Headline Typography state
  const [headlineText, setHeadlineText] = useState<string>(DEFAULT_HEADLINE);
  const [headlinePos, setHeadlinePos] = useState<{ x: number; y: number }>({ x: 0.34, y: 0.36 });
  const [fontSizePx, setFontSizePx] = useState<number>(HEADLINE_FONT_DEFAULT_PX);
  const [textColorHex, setTextColorHex] = useState<string>("#FFFFFF");
  const [backdropMode, setBackdropMode] = useState<HeadlineBackdropMode>("pill");
  const [textAlign, setTextAlign] = useState<HeadlineAlign>("left");
  const [uppercase, setUppercase] = useState<boolean>(true);
  const [draggingHeadline, setDraggingHeadline] = useState<boolean>(false);

  const [stageWidthPx, setStageWidthPx] = useState<number>(640);
  const [pixelBuffer, setPixelBuffer] = useState<{
    width: number;
    height: number;
    data: Uint8ClampedArray;
  } | null>(null);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const dragOriginRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    startX: number;
    startY: number;
  } | null>(null);

  if (open !== prevOpen || (open && initialFrameIndex !== prevInitialFrame)) {
    setPrevOpen(open);
    setPrevInitialFrame(initialFrameIndex);
    if (open) {
      const target = slots.find((slot) => slot.frameIndex === initialFrameIndex) ?? slots[0];
      setActiveFrameIndex(target?.frameIndex ?? 1);
    }
  }

  const activeSlot = useMemo(
    () => slots.find((slot) => slot.frameIndex === activeFrameIndex) ?? slots[0],
    [slots, activeFrameIndex]
  );

  const activePreset = PLATFORM_PRESETS[presetId];
  const activeVision = VISION_FILTERS[visionId];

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

  // Track rendered stage width so typography scales consistently with box math & 168×94 miniature
  useEffect(() => {
    if (!open) return;
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0) setStageWidthPx(rect.width);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [open, presetId]);

  // Sample offscreen pixels whenever active tile image, aspect mode, or 9:16 crop pan changes
  const activeImageUrl = activeSlot?.imageUrl ?? null;
  useEffect(() => {
    if (!open || !activeImageUrl) {
      setPixelBuffer(null);
      return;
    }
    let cancelled = false;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      if (cancelled || img.naturalWidth <= 0 || img.naturalHeight <= 0) return;
      const sampleW = activePreset.isVertical ? 72 : 128;
      const sampleH = activePreset.isVertical ? 128 : 72;
      const canvas = document.createElement("canvas");
      canvas.width = sampleW;
      canvas.height = sampleH;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const srcRatio = img.naturalWidth / img.naturalHeight;
      const dstRatio = sampleW / sampleH;
      let sx = 0;
      let sy = 0;
      let sw = img.naturalWidth;
      let sh = img.naturalHeight;

      if (srcRatio > dstRatio) {
        sw = img.naturalHeight * dstRatio;
        sx = ((img.naturalWidth - sw) * (activePreset.isVertical ? cropPanPct : 50)) / 100;
      } else if (srcRatio < dstRatio) {
        sh = img.naturalWidth / dstRatio;
        sy = (img.naturalHeight - sh) * 0.5;
      }

      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sampleW, sampleH);
      const imageData = ctx.getImageData(0, 0, sampleW, sampleH);
      if (!cancelled) {
        setPixelBuffer({ width: sampleW, height: sampleH, data: imageData.data });
      }
    };
    img.onerror = () => {
      if (!cancelled) setPixelBuffer(null);
    };
    img.src = activeImageUrl;
    return () => {
      cancelled = true;
    };
  }, [open, activeImageUrl, activePreset.isVertical, cropPanPct]);

  const headlineBox = useMemo(
    () =>
      estimateHeadlineBoxNormalized({
        text: headlineText,
        x: headlinePos.x,
        y: headlinePos.y,
        fontSizePx,
        uppercase,
        isVertical: activePreset.isVertical,
      }),
    [headlineText, headlinePos.x, headlinePos.y, fontSizePx, uppercase, activePreset.isVertical]
  );

  const collisions = useMemo(
    () => (headlineText.trim() ? detectSafeZoneCollisions(headlineBox, presetId) : []),
    [headlineBox, headlineText, presetId]
  );

  const backgroundSampleRgb = useMemo(
    () => sampleRegionRgbFromBuffer(pixelBuffer, headlineBox),
    [pixelBuffer, headlineBox]
  );

  const wcag = useMemo(
    () =>
      evaluateHeadlineWcag({
        textColorHex,
        backdropMode,
        backgroundSampleRgb,
        filterId: visionId,
        fontSizePx,
      }),
    [textColorHex, backdropMode, backgroundSampleRgb, visionId, fontSizePx]
  );

  const onHeadlinePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.setPointerCapture(event.pointerId);
      dragOriginRef.current = {
        pointerId: event.pointerId,
        startClientX: event.clientX,
        startClientY: event.clientY,
        startX: headlinePos.x,
        startY: headlinePos.y,
      };
      setDraggingHeadline(true);
    },
    [headlinePos.x, headlinePos.y]
  );

  const onHeadlinePointerMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const origin = dragOriginRef.current;
    const stageEl = stageRef.current;
    if (!origin || origin.pointerId !== event.pointerId || !stageEl) return;
    const rect = stageEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const dx = (event.clientX - origin.startClientX) / rect.width;
    const dy = (event.clientY - origin.startClientY) / rect.height;
    setHeadlinePos(clampHeadlinePosition(origin.startX + dx, origin.startY + dy));
  }, []);

  const onHeadlinePointerUp = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const origin = dragOriginRef.current;
    if (!origin || origin.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    dragOriginRef.current = null;
    setDraggingHeadline(false);
  }, []);

  const handleBoostContrast = () => {
    const suggested = suggestAccessibleTextStyle(backgroundSampleRgb, visionId);
    setTextColorHex(suggested.textColorHex);
    setBackdropMode(suggested.backdropMode);
  };

  const handleResetHeadline = () => {
    setHeadlineText(DEFAULT_HEADLINE);
    setHeadlinePos({ x: 0.34, y: 0.36 });
    setFontSizePx(HEADLINE_FONT_DEFAULT_PX);
    setTextColorHex("#FFFFFF");
    setBackdropMode("pill");
    setTextAlign("left");
    setUppercase(true);
    setCropPanPct(CROP_PAN_DEFAULT_PCT);
  };

  if (!open || !activeSlot) return null;

  const activeFilterDomId = `${filterPrefix}_${visionId}`;
  const activeCssFilter = visionId === "normal" ? undefined : `url(#${activeFilterDomId})`;
  const refStageWidth = activePreset.isVertical ? 360 : 640;
  const stageScale = stageWidthPx / refStageWidth;
  const renderedStageFontPx = Math.max(10, Math.round(fontSizePx * (activePreset.isVertical ? 0.72 : 1) * stageScale));
  const mobileExactScale = 168 / 640;
  const renderedMobileFontPx = Math.max(6, Number((fontSizePx * mobileExactScale).toFixed(1)));

  const buildHeadlineTextStyle = (scaledFontPx: number): React.CSSProperties => ({
    color: textColorHex,
    fontSize: `${scaledFontPx}px`,
    lineHeight: 1.08,
    textAlign,
    textTransform: uppercase ? "uppercase" : "none",
    backgroundColor: backdropMode === "pill" ? "rgba(9, 9, 11, 0.88)" : "transparent",
    textShadow:
      backdropMode === "outline"
        ? "0 2px 0 #000, 0 -2px 0 #000, 2px 0 0 #000, -2px 0 0 #000, 0 4px 12px rgba(0,0,0,0.85)"
        : backdropMode === "none"
          ? "0 2px 6px rgba(0,0,0,0.55)"
          : undefined,
  });

  const renderPlatformChrome = (compactMobile: boolean) => {
    if (presetId === "youtube_desktop" || presetId === "youtube_mobile") {
      return (
        <>
          {presetId === "youtube_desktop" && (
            <div className="pointer-events-none absolute top-[5%] right-[3%] flex items-center gap-1">
              <span className="px-1.5 py-0.5 rounded bg-black/80 text-[9px] font-semibold text-white">
                Watch later
              </span>
              <span className="px-1.5 py-0.5 rounded bg-black/80 text-[9px] font-semibold text-white">
                Queue
              </span>
            </div>
          )}
          <span
            className={`pointer-events-none absolute right-[3%] bottom-[5%] rounded bg-black/85 font-mono font-semibold text-white ${
              compactMobile ? "px-1 py-[1px] text-[9px] leading-tight" : "px-1.5 py-0.5 text-[11px]"
            }`}
          >
            12:34
          </span>
        </>
      );
    }

    if (presetId === "shorts_tiktok") {
      return (
        <>
          <div className="pointer-events-none absolute inset-x-0 top-0 h-[13%] px-3 pt-2 flex items-start justify-between text-[10px] font-semibold text-white/90 bg-gradient-to-b from-black/65 to-transparent">
            <span>9:41</span>
            <span className="px-2 py-0.5 rounded-full bg-black/45 border border-white/15 text-[9px]">
              Following • For You
            </span>
            <span>5G</span>
          </div>
          <div className="pointer-events-none absolute right-2 bottom-[22%] flex flex-col items-center gap-2 text-[9px] font-semibold text-white">
            <span className="w-7 h-7 rounded-full bg-white/20 border border-white/50 flex items-center justify-center">
              +
            </span>
            <span className="px-1.5 py-1 rounded bg-black/50">142K</span>
            <span className="px-1.5 py-1 rounded bg-black/50">2.4K</span>
            <span className="px-1.5 py-1 rounded bg-black/50">Share</span>
          </div>
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[24%] px-3 pb-3 flex flex-col justify-end gap-1 bg-gradient-to-t from-black/85 via-black/45 to-transparent text-white">
            <div className="text-[11px] font-bold">@gridforge.studio</div>
            <div className="text-[10px] text-white/90 line-clamp-2 max-w-[78%]">
              {activeSlot.shotType || "Scene"} • {projectTitle || "Storyframe Breakdown"} #filmmaking
            </div>
            <div className="text-[9px] font-mono text-white/75">♫ Original Audio — Studio Mix</div>
          </div>
        </>
      );
    }

    return (
      <>
        <div className="pointer-events-none absolute inset-x-0 top-0 h-[12%] px-3 pt-2 flex items-center justify-between text-[11px] font-bold text-white bg-gradient-to-b from-black/65 to-transparent">
          <span>Reels</span>
          <span className="px-2 py-0.5 rounded bg-black/40 border border-white/20 text-[9px] font-mono">
            CAM
          </span>
        </div>
        <div className="pointer-events-none absolute right-2 bottom-[23%] flex flex-col items-center gap-2 text-[9px] font-semibold text-white">
          <span className="px-1.5 py-1 rounded bg-black/50">♥ 89K</span>
          <span className="px-1.5 py-1 rounded bg-black/50">💬 912</span>
          <span className="px-1.5 py-1 rounded bg-black/50">↗ Send</span>
        </div>
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[22%] px-3 pb-3 flex flex-col justify-end gap-1 bg-gradient-to-t from-black/85 via-black/45 to-transparent text-white">
          <div className="text-[11px] font-semibold">@gridforge.studio • Follow</div>
          <div className="text-[10px] text-white/85 truncate max-w-[80%]">
            {activeSlot.directorNote || activeSlot.shotType || "Visual frame preview"}
          </div>
          <div className="text-[9px] font-mono text-white/75">♪ Trending Reel Audio</div>
        </div>
      </>
    );
  };

  return (
    <div
      data-testid="thumbnail-preview-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="thumbnail-preview-title"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto"
    >
      {/* Hidden SVG Color Matrix definitions matching pure TypeScript WCAG evaluation */}
      <svg className="sr-only" aria-hidden="true" width="0" height="0">
        <defs>
          {VISION_FILTER_ORDER.filter((id) => id !== "normal").map((id) => (
            <filter key={id} id={`${filterPrefix}_${id}`} colorInterpolationFilters="sRGB">
              <feColorMatrix type="matrix" values={VISION_FILTERS[id].matrix.join(" ")} />
            </filter>
          ))}
        </defs>
      </svg>

      <div className="w-full max-w-6xl max-h-[94vh] overflow-y-auto rounded-xl border border-amber-500/40 bg-slate-950 shadow-2xl flex flex-col">
        {/* Modal Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-slate-800 bg-slate-900/70 flex-wrap">
          <div className="flex items-center gap-2.5 flex-wrap">
            <Monitor className="w-4 h-4 text-amber-400" />
            <h2 id="thumbnail-preview-title" className="text-sm font-semibold text-white">
              Thumbnail Safe-Zone &amp; Colorblind Simulator
            </h2>
            <span className="px-2 py-0.5 rounded bg-amber-950/60 border border-amber-500/40 font-mono text-[11px] text-amber-200">
              Slot #{activeSlot.frameIndex} {activeSlot.gridCoordinate}
            </span>
            {activeSlot.shotType && (
              <span className="text-xs text-slate-400 hidden sm:inline">• {activeSlot.shotType}</span>
            )}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {/* 1–9 Slot Switcher */}
            <div className="flex items-center gap-1" role="group" aria-label="Switch active slot">
              {slots.map((slot) => {
                const isSelected = slot.frameIndex === activeSlot.frameIndex;
                return (
                  <button
                    key={slot.id ?? slot.frameIndex}
                    type="button"
                    data-testid={`thumbnail-slot-${slot.frameIndex}`}
                    disabled={!slot.imageUrl}
                    onClick={() => setActiveFrameIndex(slot.frameIndex)}
                    className={`w-6 h-6 rounded font-mono text-[11px] border cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${
                      isSelected
                        ? "bg-amber-600 border-amber-300 text-white font-semibold"
                        : "bg-slate-900 border-slate-700 text-slate-300 hover:border-amber-400"
                    }`}
                    title={`Switch to Slot #${slot.frameIndex}`}
                  >
                    {slot.frameIndex}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              data-testid="thumbnail-close"
              onClick={onClose}
              aria-label="Close Thumbnail Preview Simulator"
              className="p-1.5 rounded-md bg-slate-900 border border-slate-700 text-slate-300 hover:bg-slate-800 hover:text-white cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Platform Preset & Vision Filter Strip */}
        <div className="px-5 py-3 border-b border-slate-800/80 bg-slate-950 flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 flex-wrap" role="group" aria-label="Platform safe-zone presets">
              {PLATFORM_PRESET_ORDER.map((id) => {
                const preset = PLATFORM_PRESETS[id];
                const active = presetId === id;
                const Icon = preset.isVertical || id === "youtube_mobile" ? Smartphone : Monitor;
                return (
                  <button
                    key={id}
                    type="button"
                    data-testid={`thumbnail-preset-${id}`}
                    aria-pressed={active}
                    onClick={() => setPresetId(id)}
                    className={`px-2.5 py-1.5 rounded-md border text-xs flex items-center gap-1.5 cursor-pointer transition ${
                      active
                        ? "bg-amber-600/25 border-amber-400 text-amber-100 font-semibold"
                        : "bg-slate-900 border-slate-800 text-slate-300 hover:border-slate-600"
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {preset.label}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              data-testid="thumbnail-toggle-safezones"
              aria-pressed={showSafeZones}
              onClick={() => setShowSafeZones((prev) => !prev)}
              className={`px-2.5 py-1.5 rounded-md border text-xs flex items-center gap-1.5 cursor-pointer ${
                showSafeZones
                  ? "bg-rose-600/20 border-rose-400/60 text-rose-200"
                  : "bg-slate-900 border-slate-800 text-slate-300"
              }`}
            >
              <Eye className="w-3.5 h-3.5" />
              Safe-Zones {showSafeZones ? "On" : "Off"}
            </button>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap" role="group" aria-label="Accessibility and contrast filters">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mr-1 flex items-center gap-1">
              <Sun className="w-3.5 h-3.5 text-cyan-400" />
              Vision Filter:
            </span>
            {VISION_FILTER_ORDER.map((id) => {
              const filter = VISION_FILTERS[id];
              const active = visionId === id;
              return (
                <button
                  key={id}
                  type="button"
                  data-testid={`thumbnail-vision-${id}`}
                  aria-pressed={active}
                  title={filter.description}
                  onClick={() => setVisionId(id)}
                  className={`px-2.5 py-1 rounded border text-[11px] cursor-pointer transition ${
                    active
                      ? "bg-cyan-600/25 border-cyan-400 text-cyan-100 font-semibold"
                      : "bg-slate-900 border-slate-800 text-slate-300 hover:border-slate-600"
                  }`}
                >
                  {filter.shortLabel}
                </button>
              );
            })}
            <span className="text-[11px] text-slate-400 ml-auto hidden lg:inline">{activeVision.description}</span>
          </div>
        </div>

        {/* Main 2-Column Body */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 p-5 items-start">
          {/* Left Pane: Live Multi-Platform Preview Stage */}
          <div className="lg:col-span-7 space-y-4">
            <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
              <span>{activePreset.description}</span>
              <span className="font-mono text-[11px] text-slate-500 shrink-0">
                Drag headline directly on frame
              </span>
            </div>

            {activePreset.isVertical && (
              <div className="rounded-lg border border-slate-800 bg-slate-900/60 px-3 py-2 flex items-center gap-3">
                <label
                  htmlFor="thumbnail-crop-pan-input"
                  className="text-[11px] font-semibold uppercase tracking-wider text-slate-300 shrink-0"
                >
                  9:16 Crop Pan ({cropPanPct}%)
                </label>
                <input
                  id="thumbnail-crop-pan-input"
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={cropPanPct}
                  data-testid="thumbnail-crop-pan"
                  onChange={(event) => setCropPanPct(clampCropPan(Number(event.target.value)))}
                  className="w-full accent-amber-500 cursor-pointer"
                />
              </div>
            )}

            {/* Primary Interactive Stage */}
            <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 flex flex-col items-center gap-3">
              <div
                ref={stageRef}
                data-testid="thumbnail-stage"
                data-platform-preset={presetId}
                data-vision-filter={visionId}
                style={{
                  aspectRatio: activePreset.aspectRatioCss,
                  filter: activeCssFilter,
                }}
                className={`relative overflow-hidden rounded-lg border border-slate-700 bg-slate-950 select-none ${
                  activePreset.isVertical ? "w-[290px] sm:w-[320px]" : "w-full max-w-[640px]"
                }`}
              >
                {activeSlot.imageUrl ? (
                  <img
                    src={activeSlot.imageUrl}
                    alt={`Slot ${activeSlot.frameIndex} thumbnail preview`}
                    crossOrigin="anonymous"
                    draggable={false}
                    style={{
                      objectPosition: activePreset.isVertical ? `${cropPanPct}% 50%` : "50% 50%",
                    }}
                    className="absolute inset-0 w-full h-full object-cover"
                  />
                ) : (
                  <div className="absolute inset-0 flex items-center justify-center text-xs text-slate-500 font-mono">
                    No tile image available
                  </div>
                )}

                {/* Platform Overlay Chrome (Timestamp / Engagement Rail / Captions) */}
                {renderPlatformChrome(false)}

                {/* Safe-Zone Bounding Overlays */}
                {showSafeZones &&
                  activePreset.safeZones.map((zone) => {
                    const colliding = collisions.some((c) => c.id === zone.id);
                    return (
                      <div
                        key={zone.id}
                        data-testid={`thumbnail-safezone-${zone.id}`}
                        style={{
                          left: `${zone.x * 100}%`,
                          top: `${zone.y * 100}%`,
                          width: `${zone.width * 100}%`,
                          height: `${zone.height * 100}%`,
                        }}
                        className={`pointer-events-none absolute border border-dashed flex items-start justify-start p-1 ${
                          colliding
                            ? "border-rose-400 bg-rose-500/35"
                            : zone.severity === "blocked"
                              ? "border-rose-400/70 bg-rose-500/15"
                              : "border-amber-400/70 bg-amber-500/10"
                        }`}
                      >
                        <span className="px-1 py-0.5 rounded bg-black/75 text-[9px] font-mono text-rose-100 leading-none truncate max-w-full">
                          {zone.label}
                        </span>
                      </div>
                    );
                  })}

                {/* Draggable Headline Typography Layer */}
                {headlineText.trim().length > 0 && (
                  <div
                    role="button"
                    tabIndex={0}
                    data-testid="thumbnail-headline-layer"
                    aria-label="Draggable headline typography overlay"
                    onPointerDown={onHeadlinePointerDown}
                    onPointerMove={onHeadlinePointerMove}
                    onPointerUp={onHeadlinePointerUp}
                    onPointerCancel={onHeadlinePointerUp}
                    style={{
                      left: `${headlinePos.x * 100}%`,
                      top: `${headlinePos.y * 100}%`,
                      transform: "translate(-50%, -50%)",
                      maxWidth: "86%",
                      touchAction: "none",
                      ...buildHeadlineTextStyle(renderedStageFontPx),
                    }}
                    className={`absolute z-20 px-2.5 py-1 rounded font-black tracking-tight select-none cursor-grab active:cursor-grabbing ${
                      draggingHeadline ? "ring-2 ring-amber-400" : "hover:ring-1 hover:ring-white/60"
                    } ${collisions.length > 0 ? "ring-2 ring-rose-500" : ""}`}
                  >
                    {headlineText}
                  </div>
                )}
              </div>

              {/* YouTube Desktop Card Metadata Context */}
              {presetId === "youtube_desktop" && (
                <div className="w-full max-w-[640px] flex items-start gap-3 px-1 text-left">
                  <div className="w-8 h-8 rounded-full bg-amber-500/20 border border-amber-400/40 shrink-0 flex items-center justify-center text-[11px] font-bold text-amber-200">
                    GF
                  </div>
                  <div className="min-w-0 space-y-0.5">
                    <div className="text-sm font-semibold text-white truncate">
                      {projectTitle || activeSlot.shotType || "GridForge Studio Production"}
                    </div>
                    <div className="text-xs text-slate-400">GridForge Studio • 128K views • 2 hours ago</div>
                  </div>
                </div>
              )}

              {/* Exact 168×94px YouTube Mobile Card Miniature */}
              {presetId === "youtube_mobile" && (
                <div className="w-full max-w-[640px] rounded-lg border border-slate-800 bg-slate-950 p-3 space-y-2">
                  <div className="flex items-center justify-between text-[11px] text-slate-400 font-mono">
                    <span>Exact 168×94px Mobile Feed Render</span>
                    <span>168px × 94px (actual CSS size)</span>
                  </div>
                  <div className="flex items-start gap-3 bg-zinc-950 rounded-md p-2 border border-slate-800/80">
                    <div
                      data-testid="thumbnail-mobile-exact"
                      style={{
                        width: 168,
                        height: 94,
                        filter: activeCssFilter,
                      }}
                      className="relative shrink-0 overflow-hidden rounded bg-slate-900 border border-slate-700"
                    >
                      {activeSlot.imageUrl && (
                        <img
                          src={activeSlot.imageUrl}
                          alt="Exact 168x94 mobile preview"
                          crossOrigin="anonymous"
                          draggable={false}
                          className="absolute inset-0 w-full h-full object-cover"
                        />
                      )}
                      {renderPlatformChrome(true)}
                      {headlineText.trim().length > 0 && (
                        <div
                          style={{
                            left: `${headlinePos.x * 100}%`,
                            top: `${headlinePos.y * 100}%`,
                            transform: "translate(-50%, -50%)",
                            maxWidth: "86%",
                            ...buildHeadlineTextStyle(renderedMobileFontPx),
                          }}
                          className="pointer-events-none absolute z-10 px-1 py-[1px] rounded-[2px] font-black tracking-tight truncate"
                        >
                          {headlineText}
                        </div>
                      )}
                    </div>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="text-xs font-semibold text-white line-clamp-2 leading-snug">
                        {projectTitle || activeSlot.shotType || "GridForge Mobile Thumbnail Check"}
                      </div>
                      <div className="text-[11px] text-slate-400">GridForge Studio</div>
                      <div className="text-[10px] text-slate-500">42K views • 1h ago</div>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Tile Safe-Zone Notes from AI Director */}
            <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-3 space-y-1">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Director Safe-Zone Notes (Slot #{activeSlot.frameIndex})
              </div>
              <p data-testid="thumbnail-safe-zone-notes" className="text-xs text-slate-200 leading-relaxed">
                {activeSlot.safeZoneNotes || "No frame-specific safe-zone notes recorded."}
              </p>
            </div>
          </div>

          {/* Right Pane: Draggable Typography & WCAG Contrast Inspector */}
          <div data-testid="thumbnail-controls-pane" className="lg:col-span-5 space-y-4">
            {/* Safe-Zone Collision Warning */}
            {collisions.length > 0 ? (
              <div
                data-testid="thumbnail-collision-warning"
                role="alert"
                className="rounded-lg border border-rose-500/60 bg-rose-950/60 p-3 text-xs text-rose-100 flex items-start gap-2"
              >
                <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <div className="font-semibold">Safe-Zone Collision Detected</div>
                  <div className="text-rose-200/90">
                    Headline overlaps: {collisions.map((z) => z.label).join(", ")}. Drag headline or use a snap preset.
                  </div>
                </div>
              </div>
            ) : (
              <div className="rounded-lg border border-emerald-500/35 bg-emerald-950/30 p-2.5 text-xs text-emerald-200 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>Headline clears all {activePreset.shortLabel} blocked UI overlays.</span>
              </div>
            )}

            {/* Headline Typography Controls */}
            <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-4 space-y-3.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
                  <Type className="w-3.5 h-3.5 text-amber-400" />
                  Headline Typography
                </h3>
                <button
                  type="button"
                  data-testid="thumbnail-reset-headline"
                  onClick={handleResetHeadline}
                  className="px-2 py-1 rounded bg-slate-800 border border-slate-700 text-[11px] text-slate-300 hover:bg-slate-700 cursor-pointer flex items-center gap-1"
                >
                  <RotateCcw className="w-3 h-3" />
                  Reset
                </button>
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="thumbnail-headline-text"
                  className="text-[11px] font-medium text-slate-400 block"
                >
                  Overlay Headline Text
                </label>
                <input
                  id="thumbnail-headline-text"
                  type="text"
                  maxLength={HEADLINE_MAX_CHARS}
                  value={headlineText}
                  data-testid="thumbnail-headline-input"
                  onChange={(event) => setHeadlineText(event.target.value)}
                  placeholder="Enter thumbnail hook text..."
                  className="w-full rounded-md bg-slate-950 border border-slate-700 px-3 py-1.5 text-sm text-white focus:outline-none focus:border-amber-400"
                />
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <label htmlFor="thumbnail-font-size-input" className="font-medium text-slate-400">
                    Font Size
                  </label>
                  <span className="font-mono text-slate-200">{fontSizePx}px</span>
                </div>
                <input
                  id="thumbnail-font-size-input"
                  type="range"
                  min={HEADLINE_FONT_MIN_PX}
                  max={HEADLINE_FONT_MAX_PX}
                  step={1}
                  value={fontSizePx}
                  data-testid="thumbnail-font-size"
                  onChange={(event) => setFontSizePx(clampHeadlineFontSize(Number(event.target.value)))}
                  className="w-full accent-amber-500 cursor-pointer"
                />
              </div>

              {/* Color Picker & Swatches */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-medium text-slate-400">Text Color</span>
                  <span className="font-mono text-slate-300">{textColorHex.toUpperCase()}</span>
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  <input
                    type="color"
                    aria-label="Headline text color"
                    data-testid="thumbnail-color-input"
                    value={textColorHex}
                    onChange={(event) => setTextColorHex(event.target.value.toUpperCase())}
                    className="w-8 h-7 rounded bg-slate-950 border border-slate-700 cursor-pointer p-0.5"
                  />
                  {HEADLINE_COLOR_SWATCHES.map((swatch) => (
                    <button
                      key={swatch.hex}
                      type="button"
                      data-testid={`thumbnail-swatch-${swatch.hex.slice(1)}`}
                      title={`${swatch.label} (${swatch.hex})`}
                      onClick={() => setTextColorHex(swatch.hex)}
                      style={{ backgroundColor: swatch.hex }}
                      className={`w-6 h-6 rounded border cursor-pointer ${
                        textColorHex.toUpperCase() === swatch.hex
                          ? "border-amber-400 ring-2 ring-amber-400/50"
                          : "border-slate-600"
                      }`}
                      aria-label={`Set text color ${swatch.label}`}
                    />
                  ))}
                </div>
              </div>

              {/* Backdrop Plate & Alignment */}
              <div className="grid grid-cols-2 gap-2.5">
                <div className="space-y-1">
                  <span className="text-[11px] font-medium text-slate-400 block">Backdrop</span>
                  <div className="flex rounded-md border border-slate-800 bg-slate-950 p-0.5 gap-0.5">
                    {(["none", "pill", "outline"] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        data-testid={`thumbnail-backdrop-${mode}`}
                        onClick={() => setBackdropMode(mode)}
                        className={`flex-1 px-1.5 py-1 rounded text-[11px] capitalize cursor-pointer ${
                          backdropMode === mode
                            ? "bg-amber-600 text-white font-semibold"
                            : "text-slate-300 hover:bg-slate-800"
                        }`}
                      >
                        {mode}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1">
                  <span className="text-[11px] font-medium text-slate-400 block">Alignment &amp; Case</span>
                  <div className="flex items-center gap-1">
                    {(
                      [
                        { id: "left", Icon: AlignLeft },
                        { id: "center", Icon: AlignCenter },
                        { id: "right", Icon: AlignRight },
                      ] as const
                    ).map(({ id, Icon }) => (
                      <button
                        key={id}
                        type="button"
                        data-testid={`thumbnail-align-${id}`}
                        onClick={() => setTextAlign(id)}
                        aria-label={`Align ${id}`}
                        className={`p-1.5 rounded border cursor-pointer ${
                          textAlign === id
                            ? "bg-amber-600/30 border-amber-400 text-amber-200"
                            : "bg-slate-950 border-slate-800 text-slate-400 hover:text-white"
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5" />
                      </button>
                    ))}
                    <button
                      type="button"
                      data-testid="thumbnail-uppercase-toggle"
                      aria-pressed={uppercase}
                      onClick={() => setUppercase((prev) => !prev)}
                      className={`ml-auto px-2 py-1 rounded border font-mono text-[11px] cursor-pointer ${
                        uppercase
                          ? "bg-amber-600/30 border-amber-400 text-amber-200 font-semibold"
                          : "bg-slate-950 border-slate-800 text-slate-400"
                      }`}
                    >
                      AA
                    </button>
                  </div>
                </div>
              </div>

              {/* Quick Safe-Zone Snap Presets */}
              <div className="space-y-1.5">
                <span className="text-[11px] font-medium text-slate-400 block">Quick Position Snap</span>
                <div className="flex flex-wrap gap-1.5">
                  {HEADLINE_SNAP_PRESETS.map((snap) => (
                    <button
                      key={snap.id}
                      type="button"
                      data-testid={`thumbnail-snap-${snap.id}`}
                      onClick={() => {
                        setHeadlinePos({ x: snap.x, y: snap.y });
                        setTextAlign(snap.align);
                      }}
                      className="px-2 py-1 rounded bg-slate-950 border border-slate-800 text-[11px] text-slate-200 hover:border-amber-400 cursor-pointer"
                    >
                      {snap.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* WCAG Legibility & Colorblind Contrast Card */}
            <div
              data-testid="thumbnail-wcag-card"
              className="rounded-lg border border-slate-800 bg-slate-900/70 p-4 space-y-3"
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                  WCAG Contrast ({activeVision.shortLabel})
                </h3>
                <span
                  data-testid="thumbnail-wcag-badge"
                  className={`px-2 py-0.5 rounded border font-mono text-[11px] font-semibold ${
                    wcag.grade === "AAA" || wcag.grade === "AA"
                      ? "bg-emerald-600/25 border-emerald-400 text-emerald-200"
                      : wcag.grade === "AA Large"
                        ? "bg-amber-600/25 border-amber-400 text-amber-200"
                        : "bg-rose-600/25 border-rose-400 text-rose-200"
                  }`}
                >
                  {wcag.grade}
                </span>
              </div>

              <div className="flex items-center justify-between gap-3 rounded-md border border-slate-800 bg-slate-950 p-3">
                <div className="flex items-center gap-2.5">
                  <div
                    style={{
                      backgroundColor: wcag.simulatedBackgroundHex,
                      color: wcag.simulatedTextHex,
                    }}
                    className="w-14 h-9 rounded border border-slate-700 flex items-center justify-center font-black text-sm"
                  >
                    Aa
                  </div>
                  <div className="text-[11px] font-mono text-slate-400 space-y-0.5">
                    <div>FG {wcag.simulatedTextHex}</div>
                    <div>BG {wcag.simulatedBackgroundHex}</div>
                  </div>
                </div>
                <div className="text-right">
                  <div data-testid="thumbnail-wcag-ratio" className="font-mono text-lg font-bold text-white">
                    {wcag.ratio.toFixed(2)}:1
                  </div>
                  <div className="text-[10px] text-slate-400">
                    {wcag.passesAa ? "Passes AA (≥4.5:1)" : wcag.passesAaLarge ? "Large AA (≥3.0:1)" : "Below 3.0:1"}
                  </div>
                </div>
              </div>

              {!wcag.passesAa && (
                <div className="flex items-center gap-1.5 text-[11px] text-amber-300">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>Low legibility under {activeVision.shortLabel}. Add a dark pill or boost contrast.</span>
                </div>
              )}

              <button
                type="button"
                data-testid="thumbnail-boost-contrast"
                onClick={handleBoostContrast}
                className="w-full px-3 py-2 rounded-md bg-cyan-600/20 border border-cyan-400/50 text-xs font-semibold text-cyan-100 hover:bg-cyan-600/35 cursor-pointer flex items-center justify-center gap-1.5"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Boost Accessible Contrast
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
