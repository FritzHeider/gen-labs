"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  Clapperboard,
  Copy,
  Download,
  FileCode2,
  FileText,
  Film,
  Loader2,
  Upload,
  Volume2,
  X,
} from "lucide-react";
import {
  AnimaticResolution,
  DEFAULT_ANIMATIC_FRAME_SECONDS,
  KEN_BURNS_MOTIONS,
  KEN_BURNS_MOTION_LABELS,
  KenBurnsMotion,
  MAX_FRAME_SECONDS,
  MIN_FRAME_SECONDS,
  NleFormat,
  NleMediaSource,
  computeAnimaticSize,
  formatTimecode24,
  quantizeDurationToFrames,
} from "@/lib/grids/animatic-plan";
import {
  buildAnimaticFrameOverrides,
  buildNleExportUrl,
  buildNlePreviewEntries,
  readExportError,
  requestGridExport,
  triggerBlobDownload,
} from "@/lib/grids/export-studio";
import { UpscaleRowLike, pickBestUpscale } from "@/lib/grids/upscale-plan";
import type { GridSlotState } from "./GridCanvas";

export interface ExportAnimaticModalProps {
  open: boolean;
  gridId: string | null;
  aspectRatio?: string;
  slots: GridSlotState[];
  upscalesByFrame?: Record<string, UpscaleRowLike[]>;
  defaultProjectTitle?: string;
  defaultStudioBrand?: string;
  onSwitchToPdf?: () => void;
  onClose: () => void;
}

type AudioMode = "none" | "foley" | "custom";

/**
 * Studio modal for rendering a 24fps Ken Burns MP4 animatic (silent, AI Ambient Foley, or
 * custom voiceover/audio), inspecting & downloading CMX 3600 .edl / Final Cut Pro .fcpxml
 * timelines, or triggering a 1-click PDF shot-list export.
 */
export default function ExportAnimaticModal({
  open,
  gridId,
  aspectRatio = "16:9",
  slots,
  upscalesByFrame = {},
  defaultProjectTitle,
  defaultStudioBrand,
  onSwitchToPdf,
  onClose,
}: ExportAnimaticModalProps) {
  const orderedSlotIndexes = useMemo(
    () => [...slots].sort((a, b) => a.frameIndex - b.frameIndex).map((s) => s.frameIndex),
    [slots]
  );

  const [durationPerFrame, setDurationPerFrame] = useState<number>(DEFAULT_ANIMATIC_FRAME_SECONDS);
  const [resolution, setResolution] = useState<AnimaticResolution>("720p");
  const [defaultMotion, setDefaultMotion] = useState<KenBurnsMotion>("auto");
  const [projectTitle, setProjectTitle] = useState(defaultProjectTitle || "");
  const [mediaSource, setMediaSource] = useState<NleMediaSource>("tiles");
  const [selectedFrames, setSelectedFrames] = useState<number[]>(orderedSlotIndexes);
  const [frameMotions, setFrameMotions] = useState<Record<number, KenBurnsMotion>>({});
  const [audioMode, setAudioMode] = useState<AudioMode>("none");
  const [foleyPrompt, setFoleyPrompt] = useState("");
  const [audioUrl, setAudioUrl] = useState("");
  const [busyMode, setBusyMode] = useState<"mp4" | "edl" | "fcpxml" | "pdf" | "inspect" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [previewVideoUrl, setPreviewVideoUrl] = useState<string | null>(null);
  const [inspectedNle, setInspectedNle] = useState<{ format: NleFormat; content: string } | null>(null);
  const [copiedNle, setCopiedNle] = useState(false);
  const audioFileRef = useRef<HTMLInputElement | null>(null);
  const previewUrlRef = useRef<string | null>(null);
  const activeGridIdRef = useRef<string | null>(gridId);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setInspectedNle(null);
    setCopiedNle(false);
    if (defaultProjectTitle) setProjectTitle(defaultProjectTitle);
    setSelectedFrames(orderedSlotIndexes.length > 0 ? orderedSlotIndexes : [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  }, [open, defaultProjectTitle, orderedSlotIndexes]);

  // The rendered preview, per-frame moves and audio belong to one grid: drop them when another grid is shown
  useEffect(() => {
    activeGridIdRef.current = gridId;
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
    setPreviewVideoUrl(null);
    setFrameMotions({});
    setAudioMode("none");
    setFoleyPrompt("");
    setAudioUrl("");
    if (audioFileRef.current) audioFileRef.current.value = "";
    setInspectedNle(null);
    setError(null);
  }, [gridId]);

  useEffect(() => {
    return () => {
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && busyMode === null) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, busyMode, onClose]);

  const validDuration = Number.isFinite(durationPerFrame)
    ? Math.min(MAX_FRAME_SECONDS, Math.max(MIN_FRAME_SECONDS, durationPerFrame))
    : DEFAULT_ANIMATIC_FRAME_SECONDS;
  const framesPerClip = quantizeDurationToFrames(validDuration);
  const activeCount = Math.max(1, selectedFrames.length);
  const totalTimelineFrames = activeCount * framesPerClip;
  const totalSeconds = totalTimelineFrames / 24;
  const targetDimensions = computeAnimaticSize(aspectRatio, resolution);

  const nlePreviewEntries = useMemo(
    () =>
      buildNlePreviewEntries(
        slots.map((slot) => ({
          frameIndex: slot.frameIndex,
          shotType: slot.shotType,
          imageUrl: slot.imageUrl,
          animaticMotionCue: slot.animaticMotionCue,
          bestUpscale:
            slot.id && slot.imageUrl
              ? pickBestUpscale(upscalesByFrame[slot.id] ?? [], slot.imageUrl)
              : null,
        })),
        selectedFrames,
        validDuration,
        mediaSource,
        defaultMotion,
        frameMotions
      ),
    [slots, upscalesByFrame, selectedFrames, validDuration, mediaSource, defaultMotion, frameMotions]
  );

  if (!open || !gridId) return null;

  const nleFrameIndexes =
    selectedFrames.length > 0 && selectedFrames.length < orderedSlotIndexes.length
      ? selectedFrames
      : undefined;

  const toggleFrame = (frameIndex: number) => {
    setSelectedFrames((prev) => {
      if (prev.includes(frameIndex)) {
        if (prev.length <= 1) return prev;
        return prev.filter((item) => item !== frameIndex);
      }
      return [...prev, frameIndex].sort((a, b) => a - b);
    });
  };

  const handleAudioFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setError(null);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setAudioUrl(reader.result);
      }
    };
    reader.onerror = () => {
      setError("Could not read the selected audio file");
    };
    reader.readAsDataURL(file);
  };

  const handleDownloadMp4 = async () => {
    if (busyMode) return;
    setBusyMode("mp4");
    setError(null);
    try {
      const overrides = buildAnimaticFrameOverrides(selectedFrames, frameMotions, defaultMotion);

      const payload: Record<string, unknown> = {
        frameIndexes: selectedFrames,
        durationPerFrame: validDuration,
        defaultMotion,
        resolution,
        generateFoleyAudio: audioMode === "foley",
      };
      if (overrides.length > 0) {
        payload.frameOverrides = overrides;
      }
      if (audioMode === "foley" && foleyPrompt.trim()) {
        payload.foleyPrompt = foleyPrompt.trim();
      }
      if (audioMode === "custom" && audioUrl.trim()) {
        payload.audioUrl = audioUrl.trim();
      }

      const result = await requestGridExport(gridId, "mp4", {
        body: payload,
        autoDownload: false,
      });
      triggerBlobDownload(result.blob, result.fileName);

      // The grid was switched while this render ran: its MP4 is not a preview of the grid now shown
      if (activeGridIdRef.current !== gridId) return;

      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
      }
      const nextPreviewUrl = URL.createObjectURL(result.blob);
      previewUrlRef.current = nextPreviewUrl;
      setPreviewVideoUrl(nextPreviewUrl);
    } catch (err: unknown) {
      if (activeGridIdRef.current !== gridId) return;
      setError(err instanceof Error ? err.message : "Failed to render Ken Burns animatic");
    } finally {
      setBusyMode(null);
    }
  };

  const handleDownloadNle = async (format: NleFormat) => {
    if (busyMode) return;
    setBusyMode(format);
    setError(null);
    try {
      await requestGridExport(gridId, format, {
        durationPerFrame: validDuration,
        mediaSource,
        title: projectTitle.trim() || defaultProjectTitle,
        frameIndexes: nleFrameIndexes,
      });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : `Failed to export .${format} timeline`);
    } finally {
      setBusyMode(null);
    }
  };

  const handleInspectNle = async (format: NleFormat) => {
    if (busyMode) return;
    if (inspectedNle?.format === format) {
      setInspectedNle(null);
      return;
    }
    setBusyMode("inspect");
    setError(null);
    setCopiedNle(false);
    try {
      const url = buildNleExportUrl(gridId, {
        format,
        durationPerFrame: validDuration,
        mediaSource,
        title: projectTitle.trim() || defaultProjectTitle,
        frameIndexes: nleFrameIndexes,
      });
      const res = await fetch(url);
      if (!res.ok) {
        setError(await readExportError(res, `Failed to load .${format} preview`));
        return;
      }
      const content = await res.text();
      setInspectedNle({ format, content });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : `Failed to load .${format} preview`);
    } finally {
      setBusyMode(null);
    }
  };

  const handleCopyInspectedNle = async () => {
    if (!inspectedNle) return;
    try {
      await navigator.clipboard.writeText(inspectedNle.content);
      setCopiedNle(true);
      setTimeout(() => setCopiedNle(false), 1800);
    } catch {
      setError("Clipboard copy failed in this browser context");
    }
  };

  const handleQuickPdf = async () => {
    if (busyMode) return;
    setBusyMode("pdf");
    setError(null);
    try {
      await requestGridExport(gridId, "pdf", {
        title: projectTitle.trim() || defaultProjectTitle,
        studioBrand: defaultStudioBrand,
      });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to generate PDF shot-list");
    } finally {
      setBusyMode(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[55] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Export Ken Burns MP4 Animatic and NLE Timeline"
      data-testid="export-animatic-modal"
      onClick={(event) => {
        if (event.target === event.currentTarget && busyMode === null) {
          onClose();
        }
      }}
    >
      <div className="w-full max-w-3xl rounded-xl bg-slate-900 border border-slate-700 shadow-2xl overflow-hidden text-slate-100">
        <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-slate-800 bg-slate-950/80 flex-wrap">
          <div className="flex items-center gap-3 flex-wrap">
            <div className="flex items-center gap-2">
              <Clapperboard className="w-4 h-4 text-amber-400" />
              <h3 className="text-sm font-semibold tracking-wide">Export Studio</h3>
            </div>
            <div className="flex items-center gap-1 rounded-lg bg-slate-900 border border-slate-800 p-0.5 text-[11px]">
              {onSwitchToPdf && (
                <button
                  type="button"
                  data-testid="export-tab-pdf"
                  disabled={busyMode !== null}
                  onClick={onSwitchToPdf}
                  className="px-2.5 py-1 rounded-md text-slate-400 hover:text-slate-100 hover:bg-slate-800/80 disabled:opacity-40 flex items-center gap-1 cursor-pointer"
                >
                  <FileText className="w-3 h-3 text-cyan-400" />
                  PDF &amp; Sheet
                </button>
              )}
              <button
                type="button"
                data-testid="export-tab-animatic"
                className="px-2.5 py-1 rounded-md bg-amber-500/20 border border-amber-500/40 text-amber-200 font-semibold flex items-center gap-1"
              >
                <Clapperboard className="w-3 h-3" />
                Animatic &amp; NLE
              </button>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={busyMode !== null}
            aria-label="Close animatic export modal"
            data-testid="export-animatic-close"
            className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-white disabled:opacity-40 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 max-h-[82vh] overflow-y-auto text-xs">
          {error && (
            <div
              role="alert"
              data-testid="export-animatic-error"
              className="flex items-start gap-2 rounded-lg border border-rose-500/40 bg-rose-950/60 px-3 py-2.5 text-rose-200"
            >
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="space-y-1">
              <span className="text-slate-400 font-medium block">Duration / Frame (sec)</span>
              <input
                type="number"
                min={MIN_FRAME_SECONDS}
                max={MAX_FRAME_SECONDS}
                step={0.5}
                value={durationPerFrame}
                onChange={(e) => setDurationPerFrame(Number(e.target.value))}
                data-testid="animatic-duration-per-frame"
                className="w-full rounded-md bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-slate-100 focus:outline-none focus:border-amber-400"
              />
            </label>

            <label className="space-y-1">
              <span className="text-slate-400 font-medium block">MP4 Resolution</span>
              <select
                value={resolution}
                onChange={(e) => setResolution(e.target.value as AnimaticResolution)}
                data-testid="animatic-resolution"
                className="w-full rounded-md bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-slate-100 focus:outline-none focus:border-amber-400"
              >
                <option value="720p">
                  720p ({computeAnimaticSize(aspectRatio, "720p").width}×{computeAnimaticSize(aspectRatio, "720p").height})
                </option>
                <option value="1080p">
                  1080p ({computeAnimaticSize(aspectRatio, "1080p").width}×{computeAnimaticSize(aspectRatio, "1080p").height})
                </option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-slate-400 font-medium block">Default Ken Burns Move</span>
              <select
                value={defaultMotion}
                onChange={(e) => setDefaultMotion(e.target.value as KenBurnsMotion)}
                data-testid="animatic-default-motion"
                className="w-full rounded-md bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-slate-100 focus:outline-none focus:border-amber-400"
              >
                {KEN_BURNS_MOTIONS.map((motion) => (
                  <option key={motion} value={motion}>
                    {KEN_BURNS_MOTION_LABELS[motion]}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2 text-[11px] font-mono text-slate-300">
            <span>
              Runtime: <strong className="text-amber-300">{totalSeconds.toFixed(2)}s</strong> ({totalTimelineFrames}{" "}
              frames @ 24fps)
            </span>
            <span>
              TC Out: <strong className="text-cyan-300">{formatTimecode24(totalTimelineFrames)}</strong> • Output:{" "}
              {targetDimensions.width}×{targetDimensions.height}
            </span>
          </div>

          <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-950/60 p-3">
            <div className="flex items-center justify-between">
              <span className="text-slate-300 font-medium">Included Frames &amp; Per-Frame Motion</span>
              <button
                type="button"
                onClick={() => setSelectedFrames(orderedSlotIndexes)}
                className="text-[11px] text-cyan-400 hover:text-cyan-300 cursor-pointer"
              >
                Select All ({orderedSlotIndexes.length})
              </button>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {[...slots]
                .sort((a, b) => a.frameIndex - b.frameIndex)
                .map((slot) => {
                  const selected = selectedFrames.includes(slot.frameIndex);
                  const motionValue = frameMotions[slot.frameIndex] ?? "auto";
                  return (
                    <div
                      key={slot.id ?? slot.frameIndex}
                      className={`rounded-md border p-2 space-y-1.5 ${
                        selected
                          ? "border-amber-500/50 bg-slate-900"
                          : "border-slate-800 bg-slate-950/40 opacity-50"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => toggleFrame(slot.frameIndex)}
                        aria-pressed={selected}
                        data-testid={`animatic-frame-toggle-${slot.frameIndex}`}
                        className="w-full flex items-center justify-between text-left font-medium text-slate-200 cursor-pointer"
                      >
                        <span className="truncate">
                          #{slot.frameIndex} {slot.shotType || "Frame"}
                        </span>
                        <span
                          className={`text-[10px] px-1.5 py-0.5 rounded ${
                            selected ? "bg-amber-500/20 text-amber-300" : "bg-slate-800 text-slate-400"
                          }`}
                        >
                          {selected ? "ON" : "OFF"}
                        </span>
                      </button>
                      <select
                        value={motionValue}
                        disabled={!selected}
                        onChange={(e) =>
                          setFrameMotions((prev) => ({
                            ...prev,
                            [slot.frameIndex]: e.target.value as KenBurnsMotion,
                          }))
                        }
                        aria-label={`Motion for frame ${slot.frameIndex}`}
                        data-testid={`animatic-frame-motion-${slot.frameIndex}`}
                        className="w-full rounded bg-slate-950 border border-slate-700 px-1.5 py-1 text-[11px] text-slate-200 disabled:opacity-40"
                      >
                        {KEN_BURNS_MOTIONS.map((motion) => (
                          <option key={motion} value={motion}>
                            {motion === "auto" ? "Use Default / Auto" : KEN_BURNS_MOTION_LABELS[motion]}
                          </option>
                        ))}
                      </select>
                    </div>
                  );
                })}
            </div>
          </div>

          <div className="space-y-2.5 rounded-lg border border-slate-800 bg-slate-950/60 p-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="space-y-1">
                <span className="text-slate-300 font-medium flex items-center gap-1.5">
                  <Volume2 className="w-3.5 h-3.5 text-amber-400" />
                  Animatic Audio Track
                </span>
                <select
                  value={audioMode}
                  onChange={(e) => setAudioMode(e.target.value as AudioMode)}
                  data-testid="animatic-audio-mode"
                  className="w-full rounded-md bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-slate-100 focus:outline-none focus:border-amber-400"
                >
                  <option value="none">Silent (Video Only)</option>
                  <option value="foley">AI Ambient Foley / SFX</option>
                  <option value="custom">Custom Voiceover / Music Track</option>
                </select>
              </label>

              <label className="space-y-1">
                <span className="text-slate-300 font-medium block">NLE Timeline Title &amp; Media Source</span>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={projectTitle}
                    onChange={(e) => setProjectTitle(e.target.value)}
                    placeholder="Timeline title"
                    data-testid="animatic-project-title"
                    className="flex-1 min-w-0 rounded-md bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-slate-100 focus:outline-none focus:border-amber-400"
                  />
                  <select
                    value={mediaSource}
                    onChange={(e) => setMediaSource(e.target.value as NleMediaSource)}
                    aria-label="NLE clip media source"
                    data-testid="animatic-nle-media-source"
                    className="rounded-md bg-slate-900 border border-slate-700 px-2 py-1.5 text-slate-100 focus:outline-none focus:border-amber-400"
                  >
                    <option value="tiles">Grid Tiles</option>
                    <option value="best">Best Upscales</option>
                  </select>
                </div>
              </label>
            </div>

            {audioMode === "foley" && (
              <label className="space-y-1 block">
                <span className="text-slate-400 block">
                  Optional Foley Prompt (leave blank to auto-synthesize from each frame&apos;s motion cues)
                </span>
                <input
                  type="text"
                  value={foleyPrompt}
                  onChange={(e) => setFoleyPrompt(e.target.value)}
                  placeholder="e.g., Distant coastal wind, crashing waves, soft footsteps on stone"
                  data-testid="animatic-foley-prompt"
                  className="w-full rounded-md bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-slate-100 focus:outline-none focus:border-amber-400"
                />
              </label>
            )}

            {audioMode === "custom" && (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-400">Custom Voiceover / Music URL or File (WAV, MP3, AAC, M4A)</span>
                  <div className="flex items-center gap-2">
                    <input
                      ref={audioFileRef}
                      type="file"
                      accept="audio/*"
                      onChange={handleAudioFileChange}
                      data-testid="animatic-audio-file"
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => audioFileRef.current?.click()}
                      className="px-2 py-1 rounded bg-slate-800 border border-slate-700 hover:bg-slate-700 text-slate-200 flex items-center gap-1 cursor-pointer"
                    >
                      <Upload className="w-3 h-3" />
                      Upload Audio
                    </button>
                    {audioUrl && (
                      <button
                        type="button"
                        onClick={() => {
                          setAudioUrl("");
                          if (audioFileRef.current) audioFileRef.current.value = "";
                        }}
                        className="px-2 py-1 rounded bg-slate-800 border border-slate-700 hover:bg-slate-700 text-slate-300 cursor-pointer"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>
                <input
                  type="text"
                  value={audioUrl}
                  onChange={(e) => setAudioUrl(e.target.value)}
                  placeholder="https://... or /media/... or data:audio/..."
                  data-testid="animatic-audio-url"
                  className="w-full rounded-md bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-slate-100 font-mono text-[11px] focus:outline-none focus:border-amber-400"
                />
              </div>
            )}
          </div>

          {/* 24fps NLE Clip & Timecode Preview Table + Live EDL/FCPXML Inspector */}
          <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-950/60 p-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="text-slate-300 font-medium flex items-center gap-1.5">
                <FileCode2 className="w-3.5 h-3.5 text-cyan-400" />
                24fps NLE Edit Decision Preview ({nlePreviewEntries.length} clips)
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleInspectNle("edl")}
                  disabled={busyMode !== null}
                  data-testid="animatic-nle-inspect-edl"
                  className={`px-2 py-1 rounded text-[11px] font-mono border cursor-pointer disabled:opacity-50 ${
                    inspectedNle?.format === "edl"
                      ? "bg-cyan-500/20 border-cyan-400 text-cyan-200"
                      : "bg-slate-900 border-slate-700 text-slate-300 hover:bg-slate-800"
                  }`}
                >
                  Inspect .EDL
                </button>
                <button
                  type="button"
                  onClick={() => void handleInspectNle("fcpxml")}
                  disabled={busyMode !== null}
                  data-testid="animatic-nle-inspect-fcpxml"
                  className={`px-2 py-1 rounded text-[11px] font-mono border cursor-pointer disabled:opacity-50 ${
                    inspectedNle?.format === "fcpxml"
                      ? "bg-cyan-500/20 border-cyan-400 text-cyan-200"
                      : "bg-slate-900 border-slate-700 text-slate-300 hover:bg-slate-800"
                  }`}
                >
                  Inspect .FCPXML
                </button>
              </div>
            </div>

            <div
              data-testid="animatic-nle-preview"
              className="max-h-40 overflow-y-auto rounded border border-slate-800 bg-slate-950"
            >
              <table className="w-full text-left border-collapse text-[11px]">
                <thead className="sticky top-0 bg-slate-900 text-slate-400 font-mono">
                  <tr>
                    <th className="px-2 py-1 border-b border-slate-800">#</th>
                    <th className="px-2 py-1 border-b border-slate-800">Clip Name</th>
                    <th className="px-2 py-1 border-b border-slate-800">TC In</th>
                    <th className="px-2 py-1 border-b border-slate-800">TC Out</th>
                    <th className="px-2 py-1 border-b border-slate-800">Motion</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {nlePreviewEntries.map((entry) => (
                    <tr key={`${entry.eventNumber}-${entry.slot}`} className="text-slate-300">
                      <td className="px-2 py-1 font-mono text-slate-400">{entry.eventNumber}</td>
                      <td className="px-2 py-1 font-mono text-cyan-200 truncate max-w-[200px]">
                        {entry.clipName}
                      </td>
                      <td className="px-2 py-1 font-mono">{entry.tcIn}</td>
                      <td className="px-2 py-1 font-mono">{entry.tcOut}</td>
                      <td className="px-2 py-1 text-slate-400">{entry.motionLabel}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {inspectedNle && (
              <div className="space-y-1.5 pt-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-mono text-cyan-300 uppercase">
                    Live .{inspectedNle.format} Source
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopyInspectedNle()}
                    data-testid="animatic-nle-copy"
                    className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 hover:bg-slate-700 text-slate-200 flex items-center gap-1 cursor-pointer"
                  >
                    {copiedNle ? (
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
                  data-testid="animatic-nle-raw-preview"
                  data-format={inspectedNle.format}
                  className="max-h-40 overflow-auto rounded border border-slate-800 bg-black p-2.5 text-[10px] font-mono text-slate-200 whitespace-pre"
                >
                  {inspectedNle.content}
                </pre>
              </div>
            )}
          </div>

          {previewVideoUrl && (
            <div className="rounded-lg border border-slate-800 bg-black p-2 space-y-1.5">
              <div className="text-[11px] text-slate-400 font-medium">
                Rendered Animatic Preview (24fps H.264)
              </div>
              <video
                src={previewVideoUrl}
                controls
                playsInline
                data-testid="animatic-preview-player"
                className="w-full max-h-64 rounded bg-black"
              />
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5 border-t border-slate-800 bg-slate-950/80 text-xs">
          <button
            type="button"
            onClick={handleQuickPdf}
            disabled={busyMode !== null}
            data-testid="animatic-export-pdf-submit"
            className="px-3 py-2 rounded-md bg-slate-800 border border-slate-700 hover:bg-slate-700 text-slate-100 font-medium flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
          >
            {busyMode === "pdf" ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-cyan-400" />
            ) : (
              <FileText className="w-3.5 h-3.5 text-cyan-400" />
            )}
            1-Click PDF
          </button>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => handleDownloadNle("edl")}
              disabled={busyMode !== null}
              data-testid="animatic-export-edl-submit"
              className="px-3 py-2 rounded-md bg-slate-800 border border-slate-700 hover:bg-slate-700 text-slate-100 font-medium flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              {busyMode === "edl" ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-cyan-400" />
              ) : (
                <Download className="w-3.5 h-3.5 text-cyan-400" />
              )}
              Download .EDL
            </button>

            <button
              type="button"
              onClick={() => handleDownloadNle("fcpxml")}
              disabled={busyMode !== null}
              data-testid="animatic-export-fcpxml-submit"
              className="px-3 py-2 rounded-md bg-slate-800 border border-slate-700 hover:bg-slate-700 text-slate-100 font-medium flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              {busyMode === "fcpxml" ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-cyan-400" />
              ) : (
                <Download className="w-3.5 h-3.5 text-cyan-400" />
              )}
              Download .FCPXML
            </button>

            <button
              type="button"
              onClick={handleDownloadMp4}
              disabled={busyMode !== null}
              data-testid="animatic-export-mp4-submit"
              className="px-3.5 py-2 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              {busyMode === "mp4" ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Film className="w-3.5 h-3.5" />
              )}
              Render &amp; Download MP4
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
