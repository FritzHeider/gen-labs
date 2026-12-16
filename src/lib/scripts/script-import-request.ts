import { CUSTOM_PRESET_PREFIX } from "@/lib/grids/preset-catalog";
import { ScriptBreakdownPreview, toPreviewedBreakdown } from "@/lib/scripts/previewed-breakdown";

/** The script importer form values that make up a POST /api/scripts/parse-to-grids request. */
export interface ScriptImportSettings {
  scriptText: string;
  scriptFormat: "auto" | "screenplay" | "youtube" | "commercial";
  maxGrids: number;
  /** A built-in preset id, or `custom:<id>` for a saved custom preset. */
  workflowPreset: string;
  aspectRatio: string;
  colorLut: string;
  customLutUrl: string;
  assetSelection: Array<{ assetId: string; frames: number[] }>;
}

/** A `planOnly` preview together with the settings it was built for and the scenes ticked in it. */
export interface ScriptImportPreviewState {
  breakdown: ScriptBreakdownPreview;
  /** `breakdownSettingsKey` of the settings the preview request was sent with. */
  settingsKey: string;
  selectedSceneIndexes: number[];
}

function requestPreset(workflowPreset: string): { workflowPreset: string; customPresetId?: string } {
  return workflowPreset.startsWith(CUSTOM_PRESET_PREFIX)
    ? { workflowPreset: "custom", customPresetId: workflowPreset.slice(CUSTOM_PRESET_PREFIX.length) }
    : { workflowPreset };
}

/**
 * Identifies the inputs the Stage 1 breakdown prompt is built from: script text and format, max
 * grids, workflow preset, aspect ratio, color LUT and Asset Locker tokens. A preview is only valid
 * for the settings it was requested with; its global continuity (lighting and LUT, subject DNA)
 * is anchored to them, so a preview with another key must not be sent back as `previewedBreakdown`.
 * The custom .cube LUT URL is not a Stage 1 input and is left out.
 */
export function breakdownSettingsKey(settings: ScriptImportSettings): string {
  return JSON.stringify([
    settings.scriptText,
    settings.scriptFormat,
    settings.maxGrids,
    requestPreset(settings.workflowPreset).workflowPreset,
    settings.aspectRatio,
    settings.colorLut,
    settings.assetSelection.map((asset) => [asset.assetId, asset.frames]),
  ]);
}

/** True when the preview was built for exactly these breakdown settings. */
export function isPreviewCurrent(
  preview: ScriptImportPreviewState | null,
  settings: ScriptImportSettings
): preview is ScriptImportPreviewState {
  return preview !== null && preview.settingsKey === breakdownSettingsKey(settings);
}

/**
 * Builds the body of POST /api/scripts/parse-to-grids. A generate request (`planOnly: false`)
 * sends the previewed breakdown back with the selected scene indexes, so the server generates
 * exactly the scenes shown instead of running a second, independent LLM breakdown. A preview made
 * for other breakdown settings is not sent; the server then runs a fresh breakdown for the current ones.
 */
export function buildScriptImportRequestBody(
  projectId: string,
  settings: ScriptImportSettings,
  planOnly: boolean,
  preview: ScriptImportPreviewState | null
): Record<string, unknown> {
  const trimmedCustomLutUrl = settings.customLutUrl.trim();
  const body: Record<string, unknown> = {
    projectId,
    scriptText: settings.scriptText,
    scriptFormat: settings.scriptFormat,
    maxGrids: settings.maxGrids,
    ...requestPreset(settings.workflowPreset),
    aspectRatio: settings.aspectRatio,
    colorLut: settings.colorLut,
    ...(trimmedCustomLutUrl ? { customLutUrl: trimmedCustomLutUrl } : {}),
    planOnly,
    ...(settings.assetSelection.length > 0 ? { assetLockerTokens: settings.assetSelection } : {}),
  };

  if (!planOnly && isPreviewCurrent(preview, settings) && preview.selectedSceneIndexes.length > 0) {
    body.selectedSceneIndexes = [...preview.selectedSceneIndexes].sort((a, b) => a - b);
    body.previewedBreakdown = toPreviewedBreakdown(preview.breakdown);
  }

  return body;
}
