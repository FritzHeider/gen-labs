"use client";

import React, { useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Clapperboard,
  Eye,
  FileText,
  Layers,
  Loader2,
  Play,
  X,
} from "lucide-react";
import type { AssetSelection } from "@/components/assets/AssetLockerPanel";
import CubeLutSelector from "@/components/studio/CubeLutSelector";
import {
  ASPECT_RATIO_OPTIONS,
  BUILT_IN_WORKFLOW_PRESETS,
  CUSTOM_PRESET_PREFIX,
  CustomWorkflowPresetDto,
} from "@/lib/grids/preset-catalog";
import {
  ScriptImportSettings,
  breakdownSettingsKey,
  buildScriptImportRequestBody,
  isPreviewCurrent,
} from "@/lib/scripts/script-import-request";

const SAMPLE_SCRIPTS = {
  screenplay: `INT. OBSERVATORY LAB - NIGHT
Rain hammers tall arched windows. ELENA (30s, hazard parka) studies a pulsing holographic star map while alarms chime softly.
ELENA: "We have forty seconds before the orbital relay drops."
She grabs a brass calibration key and sprints toward the airlock.

EXT. OBSIDIAN RIDGE - DAWN
Elena emerges into violet dawn mist beneath a towering black monolith humming with amber light.
ELENA: "Target locked. Sending the first pulse now."`,
  youtube: `[HOOK]
Did you know 90% of AI storyboards break character continuity on cut two? Here is the exact 3-step studio rig fix.

[CHAPTER 1]
Step one: lock your subject DNA and lens geometry before rendering a single frame. Watch how a 35mm establishing shot flows into an 85mm reaction close-up.

[CTA]
Hit subscribe and grab the full 9-beat storyboard template linked below!`,
  commercial: `VISUAL: Sleek matte-black espresso machine gleaming under warm tungsten rim light on dark slate.
VO: "Crafted for mornings that refuse compromise."
SFX: Crisp steam hiss and rich espresso crema pour in slow motion.
SUPER: AURA BREW PRO — STUDIO EDITION`,
};

export interface ScriptPreviewBeat {
  beat_index: number;
  beat_title: string;
  visual_action: string;
  dialogue_cue: string;
  camera_suggestion: string;
  mood: string;
}

export interface ScriptPreviewScene {
  scene_index: number;
  scene_title: string;
  scene_summary: string;
  location_and_time: string;
  dialogue_or_vo: string;
  beats: ScriptPreviewBeat[];
}

export interface ScriptPlanOnlyResponse {
  success: true;
  planOnly: true;
  scriptTitle: string;
  detectedFormat: "screenplay" | "youtube" | "commercial";
  globalContinuity: {
    subject_dna: string;
    environment_dna: string;
    lighting_and_lut: string;
    visual_style: string;
  };
  scenes: ScriptPreviewScene[];
}

export interface ScriptGeneratedGridItem {
  gridId: string;
  sceneIndex: number;
  sceneTitle: string;
  sceneSummary: string;
  dialogueOrVo: string;
  locationAndTime: string;
  streamUrl: string;
  status: string;
  workflowPreset: string;
  aspectRatio: string;
  beats: ScriptPreviewBeat[];
  plan?: {
    frames?: Array<{
      frame_index: number;
      shot_type?: string;
      lens_and_camera?: string;
      focal_length_mm?: number;
      aperture?: string;
      director_note?: string;
    }>;
  };
}

export interface ScriptGridsCreatedPayload {
  breakdownId: string;
  scriptTitle: string;
  detectedFormat: "screenplay" | "youtube" | "commercial";
  globalContinuity: {
    subject_dna: string;
    environment_dna: string;
    lighting_and_lut: string;
    visual_style: string;
  };
  totalGrids: number;
  grids: ScriptGeneratedGridItem[];
}

export interface ScriptImporterModalProps {
  open: boolean;
  projectId: string;
  ensureProject: () => Promise<string>;
  customPresets: CustomWorkflowPresetDto[];
  assetSelection: AssetSelection[];
  disabled?: boolean;
  onOpenCustomPresetBuilder?: () => void;
  onClose: () => void;
  onGridsCreated: (payload: ScriptGridsCreatedPayload) => void;
}

async function readApiError(res: Response, fallback: string): Promise<string> {
  try {
    const body: unknown = await res.json();
    if (body && typeof body === "object" && "error" in body && typeof body.error === "string") {
      return body.error;
    }
  } catch {
    // Non-JSON response
  }
  return `${fallback} (HTTP ${res.status})`;
}

export default function ScriptImporterModal({
  open,
  projectId,
  ensureProject,
  customPresets,
  assetSelection,
  disabled,
  onOpenCustomPresetBuilder,
  onClose,
  onGridsCreated,
}: ScriptImporterModalProps) {
  const [scriptText, setScriptText] = useState("");
  const [scriptFormat, setScriptFormat] = useState<"auto" | "screenplay" | "youtube" | "commercial">("auto");
  const [maxGrids, setMaxGrids] = useState(3);
  const [workflowPreset, setWorkflowPreset] = useState("narrative_storyboard");
  const [aspectRatio, setAspectRatio] = useState("16:9");
  const [colorLut, setColorLut] = useState("Natural");
  const [customLutUrl, setCustomLutUrl] = useState("");

  const [previewResult, setPreviewResult] = useState<{
    breakdown: ScriptPlanOnlyResponse;
    settingsKey: string;
  } | null>(null);
  const [selectedSceneIndexes, setSelectedSceneIndexes] = useState<number[]>([]);
  const [busyMode, setBusyMode] = useState<"preview" | "generate" | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const isBusy = busyMode !== null || Boolean(disabled);
  const trimmedLength = scriptText.trim().length;

  const invalidatePreview = () => {
    setPreviewResult(null);
    setSelectedSceneIndexes([]);
  };

  const resolvedWorkflowPreset =
    workflowPreset.startsWith(CUSTOM_PRESET_PREFIX) &&
    !customPresets.some((p) => `${CUSTOM_PRESET_PREFIX}${p.id}` === workflowPreset)
      ? "narrative_storyboard"
      : workflowPreset;

  const settings: ScriptImportSettings = {
    scriptText,
    scriptFormat,
    maxGrids,
    workflowPreset: resolvedWorkflowPreset,
    aspectRatio,
    colorLut,
    customLutUrl,
    assetSelection,
  };

  // A preview is tied to the settings its breakdown was built from. Once the preset, aspect ratio,
  // color LUT or Asset Locker selection differ, it is hidden and no longer sent with Generate.
  const previewState = previewResult ? { ...previewResult, selectedSceneIndexes } : null;
  const preview = isPreviewCurrent(previewState, settings) ? previewState.breakdown : null;
  const previewIsStale = previewResult !== null && preview === null;

  const handlePreview = async () => {
    if (isBusy) return;
    if (trimmedLength < 20) {
      setError("Please paste at least 20 characters of script text to preview a breakdown.");
      return;
    }

    setBusyMode("preview");
    setError(null);
    try {
      const activeProjectId = projectId || (await ensureProject());
      const res = await fetch("/api/scripts/parse-to-grids", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildScriptImportRequestBody(activeProjectId, settings, true, null)),
      });
      if (!res.ok) {
        throw new Error(await readApiError(res, "Could not preview script breakdown"));
      }
      const data = (await res.json()) as ScriptPlanOnlyResponse;
      setPreviewResult({ breakdown: data, settingsKey: breakdownSettingsKey(settings) });
      setSelectedSceneIndexes(data.scenes.map((scene) => scene.scene_index));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMode(null);
    }
  };

  const handleGenerate = async () => {
    if (isBusy) return;
    if (trimmedLength < 20) {
      setError("Please paste at least 20 characters of script text before generating grids.");
      return;
    }
    if (preview && selectedSceneIndexes.length === 0) {
      setError("Select at least one scene to generate.");
      return;
    }

    setBusyMode("generate");
    setError(null);
    try {
      const activeProjectId = projectId || (await ensureProject());
      const res = await fetch("/api/scripts/parse-to-grids", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildScriptImportRequestBody(activeProjectId, settings, false, previewState)),
      });
      if (!res.ok) {
        throw new Error(await readApiError(res, "Could not generate script grids"));
      }
      const data = (await res.json()) as ScriptGridsCreatedPayload;
      onGridsCreated(data);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMode(null);
    }
  };

  const toggleScene = (sceneIndex: number) => {
    setError(null);
    setSelectedSceneIndexes((prev) =>
      prev.includes(sceneIndex)
        ? prev.filter((idx) => idx !== sceneIndex)
        : [...prev, sceneIndex].sort((a, b) => a - b)
    );
  };

  const fieldClass =
    "w-full rounded-lg bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:opacity-50";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="AI Script-to-Grid Importer"
      data-testid="script-importer-modal"
      className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div className="bg-slate-900 border border-slate-700/80 rounded-2xl shadow-2xl w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-800 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-indigo-500/20 border border-indigo-500/30 flex items-center justify-center">
              <Clapperboard className="w-4 h-4 text-indigo-400" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-white">AI Script-to-Grid Breakdown</h2>
              <p className="text-[11px] text-slate-400">
                Paste a screenplay, YouTube script, or commercial VO to generate sequential 9-beat storyboard grids
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busyMode !== null}
            aria-label="Close script importer"
            data-testid="script-importer-close"
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {/* Quick-Fill Sample Scripts */}
          <div className="flex items-center justify-between flex-wrap gap-2">
            <span className="text-xs font-medium text-slate-400 flex items-center gap-1.5">
              <FileText className="w-3.5 h-3.5 text-indigo-400" />
              Script Source ({trimmedLength.toLocaleString()} / 30,000 chars)
            </span>
            <div className="flex items-center gap-2 text-[11px]">
              <span className="text-slate-500">Quick-fill sample:</span>
              <button
                type="button"
                disabled={isBusy}
                data-testid="script-sample-screenplay"
                onClick={() => {
                  setScriptText(SAMPLE_SCRIPTS.screenplay);
                  setScriptFormat("screenplay");
                  setError(null);
                  invalidatePreview();
                }}
                className="px-2 py-1 rounded bg-slate-800 border border-slate-700 text-slate-300 hover:bg-slate-700 cursor-pointer disabled:opacity-50"
              >
                Screenplay
              </button>
              <button
                type="button"
                disabled={isBusy}
                data-testid="script-sample-youtube"
                onClick={() => {
                  setScriptText(SAMPLE_SCRIPTS.youtube);
                  setScriptFormat("youtube");
                  setError(null);
                  invalidatePreview();
                }}
                className="px-2 py-1 rounded bg-slate-800 border border-slate-700 text-slate-300 hover:bg-slate-700 cursor-pointer disabled:opacity-50"
              >
                YouTube Script
              </button>
              <button
                type="button"
                disabled={isBusy}
                data-testid="script-sample-commercial"
                onClick={() => {
                  setScriptText(SAMPLE_SCRIPTS.commercial);
                  setScriptFormat("commercial");
                  setError(null);
                  invalidatePreview();
                }}
                className="px-2 py-1 rounded bg-slate-800 border border-slate-700 text-slate-300 hover:bg-slate-700 cursor-pointer disabled:opacity-50"
              >
                Commercial VO
              </button>
            </div>
          </div>

          <textarea
            value={scriptText}
            onChange={(e) => {
              setScriptText(e.target.value);
              setError(null);
              invalidatePreview();
            }}
            rows={7}
            disabled={isBusy}
            data-testid="script-text-input"
            placeholder="Paste screenplay scenes (INT./EXT.), YouTube chapters ([HOOK], [B-ROLL], [CTA]), or commercial voiceover cues (VO:, VISUAL:, SFX:)..."
            className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3.5 py-2.5 text-xs font-mono text-slate-200 placeholder-slate-600 focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-y disabled:opacity-50"
          />

          {/* Configuration Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <label className="space-y-1 text-[11px] text-slate-400">
              <span>Script Format</span>
              <select
                value={scriptFormat}
                disabled={isBusy}
                data-testid="script-format-select"
                onChange={(e) => {
                  setScriptFormat(e.target.value as typeof scriptFormat);
                  invalidatePreview();
                }}
                className={fieldClass}
              >
                <option value="auto">Auto-Detect</option>
                <option value="screenplay">Screenplay</option>
                <option value="youtube">YouTube Video</option>
                <option value="commercial">Commercial VO</option>
              </select>
            </label>

            <label className="space-y-1 text-[11px] text-slate-400">
              <span>Max Sequential Grids</span>
              <select
                value={maxGrids}
                disabled={isBusy}
                data-testid="script-max-grids-select"
                onChange={(e) => {
                  setMaxGrids(Number(e.target.value));
                  invalidatePreview();
                }}
                className={fieldClass}
              >
                {[1, 2, 3, 4, 5, 6].map((count) => (
                  <option key={count} value={count}>
                    Up to {count} Grid{count === 1 ? "" : "s"} ({count * 9} beats)
                  </option>
                ))}
              </select>
            </label>

            <div className="space-y-1 text-[11px] text-slate-400 col-span-2 sm:col-span-1">
              <div className="flex items-center justify-between gap-2">
                <span>Workflow Preset</span>
                {onOpenCustomPresetBuilder && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={onOpenCustomPresetBuilder}
                    data-testid="script-open-custom-preset-builder"
                    className="text-[10px] text-indigo-400 hover:text-indigo-300 cursor-pointer disabled:opacity-50"
                  >
                    + Custom
                  </button>
                )}
              </div>
              <select
                value={resolvedWorkflowPreset}
                disabled={isBusy}
                data-testid="script-preset-select"
                onChange={(e) => setWorkflowPreset(e.target.value)}
                className={fieldClass}
              >
                <optgroup label="Built-in presets">
                  {BUILT_IN_WORKFLOW_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </optgroup>
                {customPresets.length > 0 && (
                  <optgroup label="Custom presets">
                    {customPresets.map((p) => (
                      <option key={p.id} value={`${CUSTOM_PRESET_PREFIX}${p.id}`}>
                        {p.name}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            </div>

            <label className="space-y-1 text-[11px] text-slate-400">
              <span>Aspect Ratio</span>
              <select
                value={aspectRatio}
                disabled={isBusy}
                data-testid="script-aspect-select"
                onChange={(e) => setAspectRatio(e.target.value)}
                className={fieldClass}
              >
                {ASPECT_RATIO_OPTIONS.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <CubeLutSelector
            colorLut={colorLut}
            customLutUrl={customLutUrl}
            onColorLutChange={setColorLut}
            onCustomLutUrlChange={setCustomLutUrl}
            disabled={isBusy}
            testIdPrefix="script-"
          />

          {assetSelection.length > 0 && (
            <div className="px-3 py-2 rounded-lg bg-indigo-500/10 border border-indigo-500/25 text-[11px] text-indigo-300 flex items-center gap-2">
              <Layers className="w-3.5 h-3.5 shrink-0" />
              <span>
                {assetSelection.length} locked Asset Locker token{assetSelection.length === 1 ? "" : "s"} will be
                preserved across every generated scene grid.
              </span>
            </div>
          )}

          {error && (
            <div
              role="alert"
              data-testid="script-importer-error"
              className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/25 text-rose-300 text-xs flex items-start gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
              <span>{error}</span>
            </div>
          )}

          {previewIsStale && (
            <div
              data-testid="script-preview-stale"
              className="px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/25 text-[11px] text-amber-200 flex items-center gap-2"
            >
              <AlertCircle className="w-3.5 h-3.5 shrink-0 text-amber-400" />
              <span>
                The breakdown settings changed since the last preview. Preview again to pick scenes, or generate
                every scene with the current settings.
              </span>
            </div>
          )}

          {/* Breakdown Preview */}
          {preview && (
            <div
              data-testid="script-preview-results"
              className="rounded-xl border border-slate-800 bg-slate-950/70 p-4 space-y-4"
            >
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div>
                  <h3 className="text-xs font-semibold text-white flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                    <span>{preview.scriptTitle}</span>
                    <span className="px-2 py-0.5 rounded bg-slate-800 text-[10px] uppercase tracking-wider text-indigo-300">
                      {preview.detectedFormat}
                    </span>
                  </h3>
                  <p className="text-[11px] text-slate-400 mt-1">
                    Continuity Lock: {preview.globalContinuity.subject_dna} · {preview.globalContinuity.lighting_and_lut}
                  </p>
                </div>
                <span className="text-[11px] text-slate-400">
                  {selectedSceneIndexes.length} of {preview.scenes.length} scene
                  {preview.scenes.length === 1 ? "" : "s"} selected
                </span>
              </div>

              <div className="space-y-3">
                {preview.scenes.map((scene) => {
                  const checked = selectedSceneIndexes.includes(scene.scene_index);
                  return (
                    <div
                      key={scene.scene_index}
                      data-testid={`script-preview-scene-${scene.scene_index}`}
                      className={`rounded-lg border p-3 space-y-2 transition ${
                        checked
                          ? "border-indigo-500/40 bg-slate-900/80"
                          : "border-slate-800 bg-slate-950/50 opacity-60"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <label className="flex items-start gap-2.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={isBusy}
                            data-testid={`script-scene-checkbox-${scene.scene_index}`}
                            onChange={() => toggleScene(scene.scene_index)}
                            className="mt-0.5 rounded border-slate-700 bg-slate-900 text-indigo-500 focus:ring-indigo-500"
                          />
                          <div>
                            <div className="text-xs font-semibold text-slate-100">
                              Scene {scene.scene_index}: {scene.scene_title}
                            </div>
                            <div className="text-[11px] text-slate-400">{scene.location_and_time}</div>
                            <div className="text-[11px] text-slate-300 mt-0.5">{scene.scene_summary}</div>
                          </div>
                        </label>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5 pt-1">
                        {scene.beats.map((beat) => (
                          <div
                            key={beat.beat_index}
                            className="rounded bg-slate-950/80 border border-slate-800/80 px-2 py-1.5 text-[10px]"
                          >
                            <div className="font-semibold text-indigo-300 truncate">
                              {beat.beat_index}. {beat.beat_title}
                            </div>
                            <div className="text-slate-400 line-clamp-2">{beat.visual_action}</div>
                            {beat.dialogue_cue && (
                              <div className="text-amber-300/90 italic truncate mt-0.5">
                                “{beat.dialogue_cue}”
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="px-6 py-4 border-t border-slate-800 bg-slate-900/95 flex items-center justify-between flex-wrap gap-3">
          <button
            type="button"
            onClick={onClose}
            disabled={busyMode !== null}
            className="px-4 py-2 rounded-lg border border-slate-700 bg-slate-800 text-xs text-slate-300 hover:bg-slate-700 disabled:opacity-40 cursor-pointer"
          >
            Cancel
          </button>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => void handlePreview()}
              disabled={isBusy || trimmedLength < 20}
              data-testid="script-preview-btn"
              className="px-4 py-2 rounded-lg border border-indigo-500/40 bg-indigo-500/10 hover:bg-indigo-500/20 text-xs font-medium text-indigo-300 flex items-center gap-2 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
            >
              {busyMode === "preview" ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Analyzing Script...</span>
                </>
              ) : (
                <>
                  <Eye className="w-3.5 h-3.5" />
                  <span>Preview 9-Beat Breakdown</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => void handleGenerate()}
              disabled={isBusy || trimmedLength < 20 || (preview !== null && selectedSceneIndexes.length === 0)}
              data-testid="script-generate-btn"
              className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-medium text-white flex items-center gap-2 shadow-lg shadow-indigo-600/25 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
            >
              {busyMode === "generate" ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Planning Sequential Grids...</span>
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5 fill-white" />
                  <span>
                    Generate Sequential Grids
                    {preview ? ` (${selectedSceneIndexes.length})` : ""}
                  </span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
