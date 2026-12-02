/* eslint-disable @next/next/no-img-element */
"use client";

import React, { useState, useEffect, useRef } from "react";
import {
  Sparkles,
  Layers,
  Film,
  Camera,
  Play,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Download,
  Maximize2,
} from "lucide-react";

interface GridSlotState {
  frameIndex: number;
  gridCoordinate: string;
  shotType?: string;
  lensAndCamera?: string;
  focalLengthMm?: number;
  aperture?: string;
  directorNote?: string;
  imageUrl?: string;
  status: "idle" | "generating" | "completed" | "error";
  latencyMs?: number;
}

const WORKFLOW_PRESETS = [
  { id: "cinematic_default", label: "Cinematic Default (Panavision / 35mm)" },
  { id: "youtube_thumbnail", label: "YouTube Thumbnail (High CTR / Expressive)" },
  { id: "narrative_storyboard", label: "Narrative Storyboard (9-Beat Arc)" },
  { id: "product_commercial", label: "Product Commercial (Hero / Macro / Studio)" },
  { id: "anime_animation", label: "Anime / Animation (Sakuga / Cel-Shaded)" },
  { id: "game_environment", label: "Game Environment (Level Design / Concept)" },
  { id: "architectural_viz", label: "Architectural Viz (Exterior / Interior Golden Hour)" },
];

const ASPECT_RATIOS = [
  { id: "16:9", label: "16:9 Landscape" },
  { id: "9:16", label: "9:16 Vertical / Shorts" },
  { id: "1:1", label: "1:1 Square" },
  { id: "2.39:1", label: "2.39:1 Anamorphic" },
];

const COLOR_LUTS = [
  { id: "Natural", label: "Natural Rec.709" },
  { id: "cinematic_teal_orange", label: "Cinematic Teal & Orange" },
  { id: "bleach_bypass", label: "Bleach Bypass (High Contrast)" },
  { id: "warm_vintage", label: "Warm Vintage (Kodak 250D)" },
  { id: "noir_monochrome", label: "Noir Monochrome (B&W)" },
];

const DEFAULT_COORDINATES = [
  "(0,0)", "(0,1)", "(0,2)",
  "(1,0)", "(1,1)", "(1,2)",
  "(2,0)", "(2,1)", "(2,2)",
];

export default function StudioHomePage() {
  const [projectId, setProjectId] = useState<string>("");
  const [userPrompt, setUserPrompt] = useState(
    "Cinematic sci-fi explorer in textured hazard gear standing before an ancient humming monolith in a desolate obsidian canyon, anamorphic lens flares, volumetric fog, dramatic rim lighting"
  );
  const [workflowPreset, setWorkflowPreset] = useState("cinematic_default");
  const [aspectRatio, setAspectRatio] = useState("16:9");
  const [colorLut, setColorLut] = useState("Natural");
  const [referenceImageUrl, setReferenceImageUrl] = useState("");
  const [anchorSlot, setAnchorSlot] = useState(5);

  const [isGenerating, setIsGenerating] = useState(false);
  const [activeGridId, setActiveGridId] = useState<string | null>(null);
  const [generationStatus, setGenerationStatus] = useState<string>("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [compositeUrl, setCompositeUrl] = useState<string | null>(null);

  // Initialize 9 slots
  const [slots, setSlots] = useState<GridSlotState[]>(() =>
    Array.from({ length: 9 }, (_, i) => ({
      frameIndex: i + 1,
      gridCoordinate: DEFAULT_COORDINATES[i],
      status: "idle",
    }))
  );

  const eventSourceRef = useRef<EventSource | null>(null);

  // Bootstrap a default test project if none selected
  useEffect(() => {
    async function initProject() {
      try {
        const res = await fetch("/api/projects");
        if (res.ok) {
          const json = await res.json();
          if (json.data && json.data.length > 0) {
            setProjectId(json.data[0].id);
          }
        }
      } catch {
        // Ignored in offline preview
      }
    }
    initProject();
  }, []);

  const handleStartGeneration = async () => {
    if (!userPrompt.trim() && !referenceImageUrl.trim()) {
      setErrorMessage("Please enter a prompt or reference image URL");
      return;
    }

    setIsGenerating(true);
    setErrorMessage(null);
    setCompositeUrl(null);
    setGenerationStatus("Consulting AI Director & Planning 3×3 Grid...");

    // Reset slots to generating state
    setSlots((prev) =>
      prev.map((s) => ({
        ...s,
        status: "generating",
        imageUrl: undefined,
      }))
    );

    try {
      // If no project exists yet, generate with fallback or auto-create project
      const payload = {
        projectId: projectId || "default-studio-project",
        userPrompt: userPrompt.trim(),
        referenceImageUrl: referenceImageUrl.trim() || undefined,
        anchorSlot,
        workflowPreset,
        aspectRatio,
        colorLut,
      };

      const res = await fetch("/api/grids/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
        throw new Error(err.error || "Failed to start grid generation");
      }

      const data = await res.json();
      const gridId = data.gridId;
      setActiveGridId(gridId);
      setGenerationStatus("Director plan locked. Generating 9 tiles concurrently...");

      // Update slot metadata from plan
      if (data.plan && Array.isArray(data.plan.frames)) {
        setSlots((prev) =>
          prev.map((s, idx) => {
            const planned = data.plan.frames[idx];
            if (!planned) return s;
            return {
              ...s,
              shotType: planned.shot_type,
              lensAndCamera: planned.lens_and_camera,
              focalLengthMm: planned.focal_length_mm,
              aperture: planned.aperture,
              directorNote: planned.director_note,
            };
          })
        );
      }

      // Connect to Server-Sent Events stream
      if (eventSourceRef.current) {
        eventSourceRef.current.close();
      }

      const streamUrl = `/api/grids/${gridId}/stream`;
      const sse = new EventSource(streamUrl);
      eventSourceRef.current = sse;

      sse.addEventListener("tile_started", (e) => {
        try {
          const event = JSON.parse(e.data);
          setSlots((prev) =>
            prev.map((s) =>
              s.frameIndex === event.frameIndex ? { ...s, status: "generating" } : s
            )
          );
        } catch {}
      });

      sse.addEventListener("tile_completed", (e) => {
        try {
          const event = JSON.parse(e.data);
          setSlots((prev) =>
            prev.map((s) =>
              s.frameIndex === event.frameIndex
                ? {
                    ...s,
                    status: "completed",
                    imageUrl: event.imageUrl,
                    latencyMs: event.latencyMs,
                  }
                : s
            )
          );
        } catch {}
      });

      sse.addEventListener("composite_ready", (e) => {
        try {
          const event = JSON.parse(e.data);
          setCompositeUrl(event.compositeGridUrl);
          setGenerationStatus("Master 3×3 Contact Sheet Stitched!");
        } catch {}
      });

      sse.addEventListener("grid_completed", () => {
        setIsGenerating(false);
        setGenerationStatus("Grid Generation Complete (9/9 Tiles + Contact Sheet Ready)");
        sse.close();
      });

      sse.addEventListener("error", (e) => {
        try {
          // Check if data was attached
          const event = (e as MessageEvent).data ? JSON.parse((e as MessageEvent).data) : null;
          if (event && event.message) {
            setErrorMessage(event.message);
          }
        } catch {}
        setIsGenerating(false);
        sse.close();
      });

      sse.onerror = () => {
        // SSE closed
        setIsGenerating(false);
        sse.close();
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMessage(msg);
      setIsGenerating(false);
      setGenerationStatus("Error during generation");
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      {/* Top Studio Navbar */}
      <header className="border-b border-slate-800 bg-slate-900/60 backdrop-blur-md px-6 py-4 flex items-center justify-between sticky top-0 z-50">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-lg bg-indigo-600 flex items-center justify-center shadow-lg shadow-indigo-500/20">
            <Sparkles className="w-5 h-5 text-white" />
          </div>
          <div>
            <h1 className="text-lg font-bold tracking-tight text-white flex items-center gap-2">
              GridForge Studio <span className="text-xs px-2 py-0.5 rounded bg-indigo-500/20 text-indigo-400 font-semibold border border-indigo-500/30">V2</span>
            </h1>
            <p className="text-xs text-slate-400">3×3 Visual Ideation & AI Storyboard Engine</p>
          </div>
        </div>

        <div className="flex items-center gap-4 text-xs text-slate-400">
          <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-slate-800/80 border border-slate-700/60">
            <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
            <span>Real-time SSE Active</span>
          </div>
          <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-slate-800/80 border border-slate-700/60">
            <Film className="w-3.5 h-3.5 text-indigo-400" />
            <span>7 Director Presets</span>
          </div>
        </div>
      </header>

      {/* Main Studio Workspace */}
      <main className="flex-1 max-w-7xl w-full mx-auto p-6 grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left Column: Director Controls */}
        <div className="lg:col-span-4 space-y-6">
          <div className="bg-slate-900/80 rounded-xl border border-slate-800 p-5 space-y-4 shadow-xl">
            <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-2">
              <Camera className="w-4 h-4 text-indigo-400" />
              Director Prompt Engine
            </h2>

            {/* Prompt Textarea */}
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-slate-400">Cinematic Prompt</label>
              <textarea
                value={userPrompt}
                onChange={(e) => setUserPrompt(e.target.value)}
                rows={4}
                placeholder="Describe your scene, subject, lighting, and environment..."
                className="w-full rounded-lg bg-slate-950 border border-slate-800 px-3 py-2 text-sm text-slate-200 placeholder-slate-600 focus:outline-none focus:ring-2 focus:ring-indigo-500 transition resize-none"
              />
            </div>

            {/* Workflow Preset */}
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-slate-400">Workflow Preset</label>
              <select
                value={workflowPreset}
                onChange={(e) => setWorkflowPreset(e.target.value)}
                className="w-full rounded-lg bg-slate-950 border border-slate-800 px-3 py-2 text-sm text-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                {WORKFLOW_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>

            {/* Aspect Ratio & Color LUT Row */}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-slate-400">Aspect Ratio</label>
                <select
                  value={aspectRatio}
                  onChange={(e) => setAspectRatio(e.target.value)}
                  className="w-full rounded-lg bg-slate-950 border border-slate-800 px-3 py-2 text-sm text-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                >
                  {ASPECT_RATIOS.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-slate-400">.cube 3D LUT</label>
                <select
                  value={colorLut}
                  onChange={(e) => setColorLut(e.target.value)}
                  className="w-full rounded-lg bg-slate-950 border border-slate-800 px-3 py-2 text-sm text-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                >
                  {COLOR_LUTS.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Optional Reference Image & Anchor Slot */}
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-slate-400">Reference Image URL (Optional Anchor)</label>
              <input
                type="text"
                value={referenceImageUrl}
                onChange={(e) => setReferenceImageUrl(e.target.value)}
                placeholder="https://... or data:image/..."
                className="w-full rounded-lg bg-slate-950 border border-slate-800 px-3 py-2 text-sm text-slate-200 placeholder-slate-600 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            {referenceImageUrl && (
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-slate-400">Anchor Slot (1–9)</label>
                <input
                  type="number"
                  min={1}
                  max={9}
                  value={anchorSlot}
                  onChange={(e) => setAnchorSlot(Number(e.target.value))}
                  className="w-full rounded-lg bg-slate-950 border border-slate-800 px-3 py-2 text-sm text-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
            )}

            {/* Error Message Alert */}
            {errorMessage && (
              <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/20 text-rose-400 text-xs flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{errorMessage}</span>
              </div>
            )}

            {/* Generate Button */}
            <button
              onClick={handleStartGeneration}
              disabled={isGenerating}
              className="w-full py-3 px-4 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-medium text-sm flex items-center justify-center gap-2 shadow-lg shadow-indigo-600/30 transition cursor-pointer disabled:cursor-not-allowed"
            >
              {isGenerating ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Streaming 3×3 Grid...</span>
                </>
              ) : (
                <>
                  <Play className="w-4 h-4 fill-white" />
                  <span>Generate 3×3 Visual Grid</span>
                </>
              )}
            </button>

            {/* Status Indicator */}
            {generationStatus && (
              <p className="text-xs text-center text-slate-400 flex items-center justify-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-ping"></span>
                {generationStatus}
              </p>
            )}
          </div>
        </div>

        {/* Right Column: Progressive 3×3 Canvas & Contact Sheet */}
        <div className="lg:col-span-8 space-y-6">
          {/* 3×3 Grid Tiles Canvas */}
          <div className="bg-slate-900/80 rounded-xl border border-slate-800 p-5 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-2">
                <Layers className="w-4 h-4 text-indigo-400" />
                Live 3×3 Ideation Grid
              </h2>
              {activeGridId && (
                <span className="text-xs text-slate-500 font-mono">Grid #{activeGridId.slice(-8)}</span>
              )}
            </div>

            <div className="grid grid-cols-3 gap-3 bg-slate-950 p-3 rounded-lg border border-slate-800/80">
              {slots.map((slot) => (
                <div
                  key={slot.frameIndex}
                  className="relative aspect-video rounded-md overflow-hidden bg-slate-900 border border-slate-800 group hover:border-indigo-500/50 transition flex flex-col justify-between p-2 shadow-sm"
                >
                  {/* Slot Image Render */}
                  {slot.imageUrl ? (
                    <img
                      src={slot.imageUrl}
                      alt={`Tile ${slot.frameIndex}`}
                      className="absolute inset-0 w-full h-full object-cover"
                    />
                  ) : slot.status === "generating" ? (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-slate-900/90 text-slate-400 text-xs">
                      <Loader2 className="w-5 h-5 animate-spin text-indigo-400" />
                      <span>Slot {slot.frameIndex} Generating...</span>
                    </div>
                  ) : (
                    <div className="absolute inset-0 flex items-center justify-center text-slate-700 text-xs font-mono">
                      Slot {slot.frameIndex} {slot.gridCoordinate}
                    </div>
                  )}

                  {/* Slot Top Badges */}
                  <div className="relative z-10 flex items-center justify-between text-[10px] text-white">
                    <span className="px-1.5 py-0.5 rounded bg-black/60 backdrop-blur font-mono">
                      #{slot.frameIndex} {slot.gridCoordinate}
                    </span>
                    {slot.status === "completed" && (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 drop-shadow" />
                    )}
                  </div>

                  {/* Slot Bottom Annotation Overlay */}
                  <div className="relative z-10 bg-black/70 backdrop-blur p-1 rounded text-[10px] text-slate-300 truncate opacity-90 group-hover:opacity-100 transition">
                    <div className="font-semibold text-white truncate">
                      {slot.shotType || `Frame ${slot.frameIndex}`}
                    </div>
                    {slot.focalLengthMm && (
                      <div className="text-slate-400 font-mono text-[9px]">
                        {slot.focalLengthMm}mm • {slot.aperture || "f/2.8"}
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Stitched Master Contact Sheet */}
          {compositeUrl && (
            <div className="bg-slate-900/80 rounded-xl border border-slate-800 p-5 space-y-4 shadow-xl">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-2">
                  <Maximize2 className="w-4 h-4 text-emerald-400" />
                  Stitched 3×3 Contact Sheet Slate
                </h3>
                <a
                  href={compositeUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-xs text-indigo-400 hover:text-indigo-300 flex items-center gap-1.5 px-3 py-1 rounded bg-indigo-500/10 border border-indigo-500/20"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download Full Resolution</span>
                </a>
              </div>

              <div className="rounded-lg overflow-hidden border border-slate-800 bg-black">
                <img
                  src={compositeUrl}
                  alt="Stitched 3x3 Master Contact Sheet"
                  className="w-full h-auto object-contain max-h-[600px]"
                />
              </div>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
