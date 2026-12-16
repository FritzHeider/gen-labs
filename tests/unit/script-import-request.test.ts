import { describe, expect, it } from "vitest";
import { ScriptBreakdownOutputSchema } from "@/lib/ai/prompts";
import { ParseScriptToGridsRequestSchema } from "@/lib/scripts";
import type { ScriptBreakdownPreview } from "@/lib/scripts/previewed-breakdown";
import {
  ScriptImportPreviewState,
  ScriptImportSettings,
  breakdownSettingsKey,
  buildScriptImportRequestBody,
  isPreviewCurrent,
} from "@/lib/scripts/script-import-request";

function makeScene(sceneIndex: number) {
  return {
    scene_index: sceneIndex,
    scene_title: `Scene ${sceneIndex} Title`,
    scene_summary: `Summary for scene ${sceneIndex}.`,
    location_and_time: `INT. LAB ${sceneIndex} - NIGHT`,
    dialogue_or_vo: "We move at dusk.",
    beats: [1, 2, 3, 4, 5, 6, 7, 8, 9].map((index) => ({
      beat_index: index,
      beat_title: `Beat ${index} Title`,
      visual_action: `Character performs action ${index} across the corridor.`,
      dialogue_cue: index === 1 ? "We move at dusk." : "",
      camera_suggestion: "35mm medium tracking shot",
      mood: "tense",
    })),
  };
}

const BREAKDOWN: ScriptBreakdownPreview = {
  scriptTitle: "Signal at Obsidian Ridge",
  detectedFormat: "screenplay",
  globalContinuity: {
    subject_dna: "Elena in matte navy hazard parka",
    environment_dna: "Rain-slicked basalt research station",
    lighting_and_lut: "Natural daylight balance with soft tungsten practicals",
    visual_style: "Anamorphic 35mm filmic pre-production",
  },
  scenes: [makeScene(1), makeScene(2), makeScene(3)],
};

const SETTINGS: ScriptImportSettings = {
  scriptText: "INT. OBSERVATORY LAB - NIGHT\nElena studies a pulsing holographic star map.",
  scriptFormat: "auto",
  maxGrids: 3,
  workflowPreset: "narrative_storyboard",
  aspectRatio: "16:9",
  colorLut: "Natural",
  customLutUrl: "",
  assetSelection: [],
};

function previewFor(settings: ScriptImportSettings, selectedSceneIndexes: number[]): ScriptImportPreviewState {
  return { breakdown: BREAKDOWN, settingsKey: breakdownSettingsKey(settings), selectedSceneIndexes };
}

describe("Task 9.1: script importer request body", () => {
  it("sends the previewed breakdown and the sorted selected scenes with a generate request", () => {
    const body = buildScriptImportRequestBody("project-1", SETTINGS, false, previewFor(SETTINGS, [3, 1]));

    expect(body).toMatchObject({
      projectId: "project-1",
      scriptText: SETTINGS.scriptText,
      scriptFormat: "auto",
      maxGrids: 3,
      workflowPreset: "narrative_storyboard",
      aspectRatio: "16:9",
      colorLut: "Natural",
      planOnly: false,
      selectedSceneIndexes: [1, 3],
    });
    expect(body.previewedBreakdown).toEqual({
      script_title: BREAKDOWN.scriptTitle,
      detected_format: BREAKDOWN.detectedFormat,
      global_continuity: BREAKDOWN.globalContinuity,
      scenes: BREAKDOWN.scenes,
    });
    expect(ScriptBreakdownOutputSchema.safeParse(body.previewedBreakdown).success).toBe(true);
    expect(ParseScriptToGridsRequestSchema.safeParse(body).success).toBe(true);
    expect(body).not.toHaveProperty("customPresetId");
    expect(body).not.toHaveProperty("customLutUrl");
    expect(body).not.toHaveProperty("assetLockerTokens");
  });

  it("never sends a breakdown with a preview request or when nothing was previewed or selected", () => {
    const planOnly = buildScriptImportRequestBody("project-1", SETTINGS, true, previewFor(SETTINGS, [1, 2]));
    expect(planOnly.planOnly).toBe(true);
    expect(planOnly).not.toHaveProperty("previewedBreakdown");
    expect(planOnly).not.toHaveProperty("selectedSceneIndexes");

    const noPreview = buildScriptImportRequestBody("project-1", SETTINGS, false, null);
    expect(noPreview).not.toHaveProperty("previewedBreakdown");
    expect(noPreview).not.toHaveProperty("selectedSceneIndexes");

    const noneSelected = buildScriptImportRequestBody("project-1", SETTINGS, false, previewFor(SETTINGS, []));
    expect(noneSelected).not.toHaveProperty("previewedBreakdown");
    expect(noneSelected).not.toHaveProperty("selectedSceneIndexes");
  });

  it.each<[string, Partial<ScriptImportSettings>]>([
    ["color LUT", { colorLut: "cinematic_teal_orange" }],
    ["workflow preset", { workflowPreset: "product_commercial" }],
    ["built-in to custom preset", { workflowPreset: "custom:preset-9" }],
    ["aspect ratio", { aspectRatio: "9:16" }],
    ["Asset Locker selection", { assetSelection: [{ assetId: "asset-1", frames: [1, 2, 3] }] }],
    ["script text", { scriptText: `${SETTINGS.scriptText}\nShe sprints toward the airlock.` }],
    ["script format", { scriptFormat: "commercial" }],
    ["max grids", { maxGrids: 4 }],
  ])("drops a preview built for another %s and sends the current settings alone", (_label, change) => {
    const preview = previewFor(SETTINGS, [1, 2]);
    const changed: ScriptImportSettings = { ...SETTINGS, ...change };

    expect(isPreviewCurrent(preview, SETTINGS)).toBe(true);
    expect(isPreviewCurrent(preview, changed)).toBe(false);

    const body = buildScriptImportRequestBody("project-1", changed, false, preview);
    expect(body).not.toHaveProperty("previewedBreakdown");
    expect(body).not.toHaveProperty("selectedSceneIndexes");
    expect(body.colorLut).toBe(changed.colorLut);
    expect(body.aspectRatio).toBe(changed.aspectRatio);
    expect(body.maxGrids).toBe(changed.maxGrids);

    // Restoring the previewed settings makes the preview usable again
    const restored = buildScriptImportRequestBody("project-1", { ...changed, ...SETTINGS }, false, preview);
    expect(restored.selectedSceneIndexes).toEqual([1, 2]);
    expect(restored).toHaveProperty("previewedBreakdown");
  });

  it("keeps the preview when only the custom .cube LUT changes, which the breakdown does not read", () => {
    const preview = previewFor(SETTINGS, [2]);
    const withCube: ScriptImportSettings = { ...SETTINGS, customLutUrl: "  https://cdn.example.com/grade.cube  " };

    expect(isPreviewCurrent(preview, withCube)).toBe(true);
    const body = buildScriptImportRequestBody("project-1", withCube, false, preview);
    expect(body.customLutUrl).toBe("https://cdn.example.com/grade.cube");
    expect(body.selectedSceneIndexes).toEqual([2]);
    expect(body).toHaveProperty("previewedBreakdown");
  });

  it("maps a custom preset to workflowPreset custom plus its id, and forwards Asset Locker tokens", () => {
    const settings: ScriptImportSettings = {
      ...SETTINGS,
      workflowPreset: "custom:preset-9",
      assetSelection: [{ assetId: "asset-1", frames: [1, 5] }],
    };
    const body = buildScriptImportRequestBody("project-1", settings, true, null);

    expect(body.workflowPreset).toBe("custom");
    expect(body.customPresetId).toBe("preset-9");
    expect(body.assetLockerTokens).toEqual([{ assetId: "asset-1", frames: [1, 5] }]);
    expect(isPreviewCurrent(null, settings)).toBe(false);
  });
});
