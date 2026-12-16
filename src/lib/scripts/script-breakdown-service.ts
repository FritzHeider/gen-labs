import { z } from "zod";
import {
  AspectRatioEnum,
  AssetLockerToken,
  CustomPresetSlot,
  GridDirectorOutput,
  SCRIPT_BREAKDOWN_SYSTEM_PROMPT,
  ScriptBeat,
  ScriptBreakdownOutput,
  ScriptBreakdownOutputSchema,
  ScriptFormatEnum,
  ScriptGlobalContinuity,
  ScriptSceneBreakdown,
  WorkflowPresetEnum,
  buildScriptBreakdownPrompt,
} from "@/lib/ai/prompts";
import { assertLlmConfigured, generateStructuredCompletion, LlmProvider } from "@/lib/ai/llm-client";
import { assertImageProviderConfigured } from "@/lib/ai/providers/registry";
import { normalizeAssetPresence } from "@/lib/assets/presence";
import { getProjectById } from "@/lib/db/repositories/project-repository";
import { assignUsageLogsToGrid } from "@/lib/db/repositories/telemetry-repository";
import {
  createScriptBreakdownWithGrids,
  listScriptBreakdownsByProject,
} from "@/lib/db/repositories/script-repository";
import { aiRequestError } from "@/lib/grids/frame-regenerate";
import { gridStreamManager } from "@/lib/grids/grid-events";
import {
  TileGenerationOptions,
  generateStructuredGridPlan,
  markGridFailed,
  resolveAssetLockerTokens,
  startGridTileGeneration,
} from "@/lib/grids/grid-generator";
import { AssetLoadOptions } from "@/lib/grids/image-source";
import { GridRequestError, resolveCustomPresetSlots } from "@/lib/grids/presets";
import {
  AssetLockerSelectionFields,
  assetUrlField,
  getDimensionsForAspectRatio,
  validateAssetLockerSelection,
} from "@/lib/grids/types";

/** Largest serialized `previewedBreakdown` the API accepts (6 scenes of 9 beats fit many times over). */
export const MAX_PREVIEWED_BREAKDOWN_CHARS = 120_000;

export const ParseScriptToGridsRequestSchema = z
  .object({
    projectId: z.string().trim().min(1, "projectId is required"),
    scriptText: z
      .string()
      .trim()
      .min(20, "scriptText must be at least 20 characters")
      .max(30_000, "scriptText must be at most 30000 characters"),
    scriptFormat: ScriptFormatEnum.default("auto"),
    maxGrids: z
      .number()
      .int("maxGrids must be a whole number")
      .min(1, "maxGrids must be 1 to 6")
      .max(6, "maxGrids must be 1 to 6")
      .default(3),
    workflowPreset: WorkflowPresetEnum.default("narrative_storyboard"),
    customPresetId: z.string().trim().min(1).optional(),
    aspectRatio: AspectRatioEnum.default("16:9"),
    colorLut: z.string().trim().min(1).optional(),
    customLutUrl: assetUrlField("customLutUrl"),
    ...AssetLockerSelectionFields,
    planOnly: z.boolean().default(false),
    selectedSceneIndexes: z
      .array(z.number().int().min(1).max(6))
      .min(1, "selectedSceneIndexes must list at least one scene")
      .max(6, "selectedSceneIndexes can list at most 6 scenes")
      .optional(),
    /**
     * The breakdown a `planOnly` call returned, sent back so generation uses exactly the scenes
     * the user previewed. When present, Stage 1 (the breakdown LLM call) is not run again.
     */
    previewedBreakdown: ScriptBreakdownOutputSchema.optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    validateAssetLockerSelection(data, ctx);
    if (data.previewedBreakdown) {
      if (data.planOnly) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["previewedBreakdown"],
          message: "previewedBreakdown cannot be combined with planOnly: true",
        });
      }
      if (data.previewedBreakdown.scenes.length > data.maxGrids) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["previewedBreakdown", "scenes"],
          message: `previewedBreakdown has ${data.previewedBreakdown.scenes.length} scenes but maxGrids is ${data.maxGrids}`,
        });
      }
      if (JSON.stringify(data.previewedBreakdown).length > MAX_PREVIEWED_BREAKDOWN_CHARS) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["previewedBreakdown"],
          message: `previewedBreakdown must be at most ${MAX_PREVIEWED_BREAKDOWN_CHARS} characters when serialized`,
        });
      }
    }
    if (
      data.selectedSceneIndexes &&
      new Set(data.selectedSceneIndexes).size !== data.selectedSceneIndexes.length
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["selectedSceneIndexes"],
        message: "selectedSceneIndexes must not repeat a scene index",
      });
    }
  })
  .refine((data) => data.workflowPreset !== "custom" || Boolean(data.customPresetId), {
    message: 'workflowPreset "custom" requires customPresetId',
    path: ["customPresetId"],
  });

export type ParseScriptToGridsRequest = z.input<typeof ParseScriptToGridsRequestSchema>;
export type ParseScriptToGridsInput = z.output<typeof ParseScriptToGridsRequestSchema>;

export interface ScriptBreakdownMeta {
  provider: LlmProvider;
  model: string;
  latencyMs: number;
  estimatedUsd: number;
}

export interface ScriptBreakdownPlanOnlyResult {
  planOnly: true;
  scriptTitle: string;
  detectedFormat: "screenplay" | "youtube" | "commercial";
  globalContinuity: ScriptGlobalContinuity;
  scenes: ScriptSceneBreakdown[];
  meta: ScriptBreakdownMeta;
}

export interface ScriptGeneratedGridDto {
  gridId: string;
  sceneIndex: number;
  sceneTitle: string;
  sceneSummary: string;
  dialogueOrVo: string;
  locationAndTime: string;
  streamUrl: string;
  status: "generating";
  workflowPreset: string;
  aspectRatio: string;
  beats: ScriptBeat[];
  plan: GridDirectorOutput;
}

export interface ScriptBreakdownGeneratedResult {
  planOnly: false;
  breakdownId: string;
  scriptTitle: string;
  detectedFormat: "screenplay" | "youtube" | "commercial";
  globalContinuity: ScriptGlobalContinuity;
  totalGrids: number;
  grids: ScriptGeneratedGridDto[];
  meta: ScriptBreakdownMeta;
}

export type ParseScriptToGridsResult =
  | ScriptBreakdownPlanOnlyResult
  | ScriptBreakdownGeneratedResult;

export interface ParseScriptOptions {
  preferredProvider?: "openai" | "anthropic";
  fetchFn?: typeof fetch;
  model?: string;
  loadOptions?: AssetLoadOptions;
  tileOptions?: TileGenerationOptions;
}

function enrichDirectorNoteWithBeat(directorNote: string, beat: ScriptBeat | undefined): string {
  if (!beat) return directorNote;
  const parts: string[] = [];
  if (!directorNote.includes(beat.beat_title)) {
    parts.push(`Beat ${beat.beat_index}: ${beat.beat_title}`);
  }
  const cue = beat.dialogue_cue.trim();
  if (cue.length > 0 && !directorNote.includes(cue)) {
    parts.push(`Cue: "${cue}"`);
  }
  if (parts.length === 0) return directorNote;
  return directorNote.trim().length > 0
    ? `${directorNote.trim()} | ${parts.join(" — ")}`
    : parts.join(" — ");
}

async function runSequentialScriptGrids(
  gridIds: string[],
  tileOptions?: TileGenerationOptions
): Promise<void> {
  for (let i = 0; i < gridIds.length; i++) {
    try {
      await startGridTileGeneration(gridIds[i], tileOptions);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`Sequential script grid generation crashed on grid ${gridIds[i]}:`, error);
      for (let j = i; j < gridIds.length; j++) {
        await markGridFailed(gridIds[j], `Script grid generation failed: ${message}`);
      }
      return;
    }
  }
}

export async function parseScriptToGrids(
  rawInput: ParseScriptToGridsInput,
  options?: ParseScriptOptions
): Promise<ParseScriptToGridsResult> {
  const data = ParseScriptToGridsRequestSchema.parse(rawInput);

  // 1. Refuse unconfigured AI providers before any DB write or LLM call
  try {
    assertLlmConfigured();
    if (!data.planOnly) {
      assertImageProviderConfigured();
    }
  } catch (error: unknown) {
    throw aiRequestError(error, "Script breakdown");
  }

  // 2. Verify referenced project, custom preset, and Asset Locker items up-front
  const project = await getProjectById(data.projectId);
  if (!project) {
    throw new GridRequestError(404, `Project with ID "${data.projectId}" not found`);
  }

  let customSlots: CustomPresetSlot[] | undefined;
  if (data.customPresetId) {
    customSlots = await resolveCustomPresetSlots(data.customPresetId);
  }
  const workflowPreset = customSlots ? "custom" : data.workflowPreset;
  const colorLut = data.colorLut ?? "Natural";

  const assetPresence = normalizeAssetPresence(data);
  let assetTokens: AssetLockerToken[] = [];
  if (assetPresence.length > 0) {
    assetTokens = await resolveAssetLockerTokens(assetPresence);
  }

  // 3. Stage 1: Run Script Breakdown LLM, unless the caller sends back the breakdown it previewed.
  // A second LLM call would return an independent breakdown, so the scenes the user ticked in the
  // preview would be matched by index against scenes they never saw.
  let breakdown: ScriptBreakdownOutput;
  let stage1: ScriptBreakdownMeta | null = null;
  if (data.previewedBreakdown) {
    breakdown = data.previewedBreakdown;
  } else {
    const breakdownPrompt = buildScriptBreakdownPrompt({
      scriptText: data.scriptText,
      scriptFormat: data.scriptFormat,
      maxGrids: data.maxGrids,
      workflowPreset,
      aspectRatio: data.aspectRatio,
      colorLut,
      assetLockerTokens: assetTokens.length > 0 ? assetTokens : undefined,
    });

    try {
      const completion = await generateStructuredCompletion<ScriptBreakdownOutput>({
        systemPrompt: SCRIPT_BREAKDOWN_SYSTEM_PROMPT,
        userPrompt: breakdownPrompt,
        schema: ScriptBreakdownOutputSchema,
        schemaName: "ScriptBreakdownOutput",
        preferredProvider: options?.preferredProvider,
        projectId: data.projectId,
        operation: "script_breakdown",
        fetchFn: options?.fetchFn,
        model: options?.model,
      });
      breakdown = completion.data;
      stage1 = {
        provider: completion.provider,
        model: completion.model,
        latencyMs: completion.latencyMs,
        estimatedUsd: completion.estimatedUsd,
      };
    } catch (error: unknown) {
      throw aiRequestError(error, "Script breakdown");
    }
  }
  const cappedScenes = [...breakdown.scenes]
    .sort((a, b) => a.scene_index - b.scene_index)
    .slice(0, data.maxGrids);

  let selectedScenes: ScriptSceneBreakdown[] = cappedScenes;
  if (data.selectedSceneIndexes && data.selectedSceneIndexes.length > 0) {
    const byIndex = new Map(cappedScenes.map((scene) => [scene.scene_index, scene]));
    const missing = data.selectedSceneIndexes.filter((idx) => !byIndex.has(idx));
    if (missing.length > 0) {
      throw new GridRequestError(
        400,
        `selectedSceneIndexes references scene(s) not present in breakdown: ${missing.join(", ")}`
      );
    }
    const wanted = new Set(data.selectedSceneIndexes);
    selectedScenes = cappedScenes.filter((scene) => wanted.has(scene.scene_index));
  }

  if (data.planOnly) {
    if (!stage1) {
      throw new GridRequestError(400, "previewedBreakdown cannot be combined with planOnly: true");
    }
    return {
      planOnly: true,
      scriptTitle: breakdown.script_title,
      detectedFormat: breakdown.detected_format,
      globalContinuity: breakdown.global_continuity,
      scenes: selectedScenes,
      meta: stage1,
    };
  }

  // 4. Stage 2: Run Engine 1 (Grid Director) for every selected scene BEFORE persisting DB rows
  // so any LLM failure leaves zero orphan records in the database.
  const dimensions = getDimensionsForAspectRatio(data.aspectRatio);
  const totalScenes = selectedScenes.length;
  const plannedScenes: Array<{
    scene: ScriptSceneBreakdown;
    plan: GridDirectorOutput;
    userPrompt: string;
    usageLogIds?: string[];
  }> = [];

  let totalLatencyMs = stage1?.latencyMs ?? 0;
  let totalEstimatedUsd = stage1?.estimatedUsd ?? 0;
  // With a previewed breakdown there is no Stage 1 call: report the provider that planned the grids.
  let metaProvider: Pick<ScriptBreakdownMeta, "provider" | "model"> | null = stage1;

  for (const scene of selectedScenes) {
    const scenePrompt = `[${breakdown.script_title} — Scene ${scene.scene_index}: ${scene.scene_title}] ${scene.scene_summary}`;
    let planResult;
    try {
      planResult = await generateStructuredGridPlan(
        {
          projectId: data.projectId,
          userPrompt: scenePrompt,
          anchorSlot: 5,
          workflowPreset,
          customPresetId: data.customPresetId,
          aspectRatio: data.aspectRatio,
          colorLut,
          customLutUrl: data.customLutUrl,
          ...(data.assetLockerTokens ? { assetLockerTokens: data.assetLockerTokens } : {}),
          ...(data.assetLockerTokenIds ? { assetLockerTokenIds: data.assetLockerTokenIds } : {}),
        },
        {
          preferredProvider: options?.preferredProvider,
          fetchFn: options?.fetchFn,
          model: options?.model,
          customSlots,
          assetTokens,
          loadOptions: options?.loadOptions,
          operation: "script_scene_plan",
          scriptSceneContext: {
            script_title: breakdown.script_title,
            detected_format: breakdown.detected_format,
            scene_index: scene.scene_index,
            total_scenes: totalScenes,
            scene_title: scene.scene_title,
            scene_summary: scene.scene_summary,
            location_and_time: scene.location_and_time,
            dialogue_or_vo: scene.dialogue_or_vo,
            global_continuity: breakdown.global_continuity,
            beats: scene.beats,
          },
        }
      );
    } catch (error: unknown) {
      throw aiRequestError(error, `Scene ${scene.scene_index} grid planning`);
    }

    metaProvider ??= { provider: planResult.provider, model: planResult.model };
    totalLatencyMs += planResult.latencyMs;
    totalEstimatedUsd += planResult.estimatedUsd;

    const beatByIndex = new Map(scene.beats.map((beat) => [beat.beat_index, beat]));
    const enrichedPlan: GridDirectorOutput = {
      ...planResult.plan,
      frames: planResult.plan.frames.map((frame) => ({
        ...frame,
        is_anchor_reference: false,
        director_note: enrichDirectorNoteWithBeat(
          frame.director_note,
          beatByIndex.get(frame.frame_index)
        ),
      })),
    };

    plannedScenes.push({
      scene,
      plan: enrichedPlan,
      userPrompt: scenePrompt,
      usageLogIds: planResult.usageLogIds,
    });
  }

  if (!metaProvider) {
    throw new GridRequestError(400, "Script breakdown produced no scenes to generate");
  }

  // 5. Persist ScriptBreakdown + all N GridGeneration + 9N GridFrame rows atomically
  const persisted = await createScriptBreakdownWithGrids({
    projectId: data.projectId,
    title: breakdown.script_title,
    scriptFormat: breakdown.detected_format,
    scriptText: data.scriptText,
    workflowPreset,
    aspectRatio: data.aspectRatio,
    colorLut,
    buildBreakdownJson: (gridIdBySceneIndex) =>
      JSON.stringify({
        script_title: breakdown.script_title,
        detected_format: breakdown.detected_format,
        global_continuity: breakdown.global_continuity,
        scenes: plannedScenes.map(({ scene }) => ({
          ...scene,
          gridId: gridIdBySceneIndex.get(scene.scene_index) ?? null,
        })),
      }),
    grids: plannedScenes.map(({ scene, plan, userPrompt }) => ({
      sceneIndex: scene.scene_index,
      userPrompt,
      anchorSlot: 5,
      workflowPreset,
      customPresetId: data.customPresetId ?? null,
      colorLut,
      customLutUrl: data.customLutUrl || null,
      aspectRatio: data.aspectRatio,
      assetTokenIds: assetPresence.map((rule) => rule.assetId),
      assetPresence,
      globalStyleJson: JSON.stringify(plan.global_style_anchor),
      status: "generating",
      frames: plan.frames.map((frame) => ({
        frameIndex: frame.frame_index,
        gridCoordinate: frame.grid_coordinate,
        isAnchorReference: false,
        shotType: frame.shot_type,
        lensAndCamera: frame.lens_and_camera,
        focalLengthMm: frame.focal_length_mm,
        aperture: frame.aperture,
        cameraAzimuthDeg: frame.camera_azimuth_deg,
        cameraElevationDeg: frame.camera_elevation_deg,
        safeZoneNotes: frame.safe_zone_notes,
        animaticMotionCue: frame.animatic_motion_cue,
        videoHandoffTags: frame.video_handoff_tags,
        directorNote: frame.director_note,
        generationPrompt: frame.generation_prompt,
        imageUrl: "",
        width: dimensions.width,
        height: dimensions.height,
      })),
    })),
  });

  // 6. Mark all created grids active on gridStreamManager and emit plan_ready BEFORE returning 201
  const createdGridIds: string[] = [];
  const gridsResponse: ScriptGeneratedGridDto[] = [];

  for (let i = 0; i < persisted.grids.length; i++) {
    const createdGrid = persisted.grids[i];
    const { scene, plan, usageLogIds } = plannedScenes[i];

    if (usageLogIds?.length) {
      await assignUsageLogsToGrid(usageLogIds, createdGrid.id);
    }

    gridStreamManager.markActive(createdGrid.id);
    gridStreamManager.publish(createdGrid.id, {
      type: "plan_ready",
      gridId: createdGrid.id,
      workflowPreset,
      totalFrames: plan.frames.length,
    });

    createdGridIds.push(createdGrid.id);
    gridsResponse.push({
      gridId: createdGrid.id,
      sceneIndex: scene.scene_index,
      sceneTitle: scene.scene_title,
      sceneSummary: scene.scene_summary,
      dialogueOrVo: scene.dialogue_or_vo,
      locationAndTime: scene.location_and_time,
      streamUrl: `/api/grids/${createdGrid.id}/stream`,
      status: "generating",
      workflowPreset,
      aspectRatio: data.aspectRatio,
      beats: scene.beats,
      plan,
    });
  }

  // 7. Run tile generation sequentially across scenes to avoid SQLite lock contention & rate bursts
  void runSequentialScriptGrids(createdGridIds, options?.tileOptions);

  return {
    planOnly: false,
    breakdownId: persisted.breakdown.id,
    scriptTitle: breakdown.script_title,
    detectedFormat: breakdown.detected_format,
    globalContinuity: breakdown.global_continuity,
    totalGrids: gridsResponse.length,
    grids: gridsResponse,
    meta: {
      provider: metaProvider.provider,
      model: metaProvider.model,
      latencyMs: totalLatencyMs,
      estimatedUsd: Number(totalEstimatedUsd.toFixed(6)),
    },
  };
}

export async function listScriptBreakdowns(projectId: string) {
  const project = await getProjectById(projectId);
  if (!project) {
    throw new GridRequestError(404, `Project with ID "${projectId}" not found`);
  }

  const rows = await listScriptBreakdownsByProject(projectId);
  return rows.map((row) => {
    let parsedBreakdown: unknown = null;
    try {
      parsedBreakdown = JSON.parse(row.breakdownJson);
    } catch {
      parsedBreakdown = null;
    }
    return {
      id: row.id,
      projectId: row.projectId,
      title: row.title,
      scriptFormat: row.scriptFormat,
      scriptText: row.scriptText,
      workflowPreset: row.workflowPreset,
      aspectRatio: row.aspectRatio,
      colorLut: row.colorLut,
      breakdown: parsedBreakdown,
      createdAt: row.createdAt.toISOString(),
      grids: row.grids.map((grid) => ({
        id: grid.id,
        scriptSceneIndex: grid.scriptSceneIndex,
        userPrompt: grid.userPrompt,
        status: grid.status,
        workflowPreset: grid.workflowPreset,
        aspectRatio: grid.aspectRatio,
        compositeGridUrl: grid.compositeGridUrl,
        streamUrl: `/api/grids/${grid.id}/stream`,
        frames: grid.frames,
      })),
    };
  });
}
