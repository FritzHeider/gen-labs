import type {
  DetectedScriptFormat,
  ScriptBreakdownOutput,
  ScriptGlobalContinuity,
  ScriptSceneBreakdown,
} from "@/lib/ai/prompts/script-breakdown";

/** The fields of a `planOnly` response of POST /api/scripts/parse-to-grids that describe the breakdown. */
export interface ScriptBreakdownPreview {
  scriptTitle: string;
  detectedFormat: DetectedScriptFormat;
  globalContinuity: ScriptGlobalContinuity;
  scenes: ScriptSceneBreakdown[];
}

/**
 * Turns a `planOnly` preview into the `previewedBreakdown` field of the generate request, so the
 * server plans grids from the scenes the user saw instead of running the breakdown LLM again.
 * All previewed scenes are sent; `selectedSceneIndexes` picks the ones to generate.
 */
export function toPreviewedBreakdown(preview: ScriptBreakdownPreview): ScriptBreakdownOutput {
  return {
    script_title: preview.scriptTitle,
    detected_format: preview.detectedFormat,
    global_continuity: { ...preview.globalContinuity },
    scenes: preview.scenes.map((scene) => ({
      ...scene,
      beats: scene.beats.map((beat) => ({ ...beat })),
    })),
  };
}
