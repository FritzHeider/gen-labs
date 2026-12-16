import { randomBytes, randomInt } from "node:crypto";
import sharp from "sharp";
import { z } from "zod";
import {
  AssetLockerToken,
  CameraAdjustment,
  CameraAdjustmentEnum,
  GRID_DIRECTOR_SYSTEM_PROMPT,
  GridDirectorOutput,
  GridDirectorOutputSchema,
  GridFrameOutput,
  LockedStyleAnchor,
  LockedStyleAnchorSchema,
  WorkflowPresetEnum,
  AspectRatioEnum,
  buildGridDirectorPrompt,
} from "@/lib/ai/prompts";
import { assertLlmConfigured, generateStructuredCompletion, LlmProvider } from "@/lib/ai/llm-client";
import { AIProviderNotConfiguredError, LlmProvidersFailedError } from "@/lib/ai/errors";
import { assertImageProviderConfigured, executeImageGeneration } from "@/lib/ai/providers/registry";
import { AIProviderFailoverError, AIProviderName } from "@/lib/ai/providers/types";
import { ASSET_PRESENCE_MARKER, buildAssetPresenceClause } from "@/lib/assets/presence";
import { AssetPresenceRule } from "@/lib/assets/types";
import { applyLutToImage, CubeLut } from "@/lib/media/cube-lut";
import { getMediaStore } from "@/lib/storage/media-store";
import { loadTileSource, resolveAssetLockerTokens, resolveGridLut } from "./grid-generator";
import {
  GridFrameSnapshot,
  GridHistoryOptions,
  GridLayoutFrameDto,
  GridLayoutResult,
  GridRecord,
  applyLayout,
  loadEditableGrid,
  parsePresenceRules,
  toFrameSnapshot,
} from "./grid-history";
import { withGridLock } from "./grid-lock";
import { AssetLoadOptions } from "./image-source";
import { GridRequestError } from "./presets";
import { getDimensionsForAspectRatio } from "./types";

export const RIG_FOCAL_MIN_MM = 14;
export const RIG_FOCAL_MAX_MM = 135;
export const RIG_APERTURE_MIN = 1.2;
export const RIG_APERTURE_MAX = 16;
export const RIG_AZIMUTH_MIN_DEG = -180;
export const RIG_AZIMUTH_MAX_DEG = 180;
export const RIG_ELEVATION_MIN_DEG = -45;
export const RIG_ELEVATION_MAX_DEG = 85;
export const MAX_SEED = 2_147_483_647;

/** Marks the start of the camera rig clause inside a regenerated frame's generation prompt. */
export const CAMERA_RIG_MARKER = " [Camera Rig]";

/** The f-number of an aperture written as `f/N` (e.g. `f/2.8` → 2.8); null for any other text. */
export function parseAperture(value: string): number | null {
  const match = value.trim().match(/^f\/(\d{1,2}(?:\.\d{1,2})?)$/);
  if (!match) return null;
  const fNumber = Number(match[1]);
  return Number.isFinite(fNumber) ? fNumber : null;
}

function isRigAperture(value: string): boolean {
  const fNumber = parseAperture(value);
  return fNumber !== null && fNumber >= RIG_APERTURE_MIN && fNumber <= RIG_APERTURE_MAX;
}

/** Path parameter of the regenerate route: a whole slot number 1 to 9. */
export function parseFrameIndexParam(raw: string): number | null {
  return /^[1-9]$/.test(raw) ? Number(raw) : null;
}

/** Request body of the single-tile regenerate route. `{}` re-rolls the tile with a new seed. */
export const RegenerateFrameRequestSchema = z
  .object({
    cameraAdjustment: CameraAdjustmentEnum.optional(),
    cameraAzimuthDeg: z
      .number()
      .min(RIG_AZIMUTH_MIN_DEG, "cameraAzimuthDeg must be between -180 and 180")
      .max(RIG_AZIMUTH_MAX_DEG, "cameraAzimuthDeg must be between -180 and 180")
      .optional(),
    cameraElevationDeg: z
      .number()
      .min(RIG_ELEVATION_MIN_DEG, "cameraElevationDeg must be between -45 and 85")
      .max(RIG_ELEVATION_MAX_DEG, "cameraElevationDeg must be between -45 and 85")
      .optional(),
    focalLengthMm: z
      .number()
      .int("focalLengthMm must be a whole number of millimetres")
      .min(RIG_FOCAL_MIN_MM, "focalLengthMm must be between 14 and 135")
      .max(RIG_FOCAL_MAX_MM, "focalLengthMm must be between 14 and 135")
      .optional(),
    aperture: z
      .string()
      .trim()
      .refine(isRigAperture, { message: 'aperture must be written as "f/N" with N between 1.2 and 16' })
      .optional(),
    seed: z
      .number()
      .int("seed must be a whole number")
      .min(0, "seed must be between 0 and 2147483647")
      .max(MAX_SEED, "seed must be between 0 and 2147483647")
      .optional(),
    lockSeed: z.boolean().optional(),
    customPromptOverride: z
      .string()
      .trim()
      .min(1, "customPromptOverride must not be empty")
      .max(2000, "customPromptOverride must be at most 2000 characters")
      .optional(),
    /** The frame the client believes sits in the slot; the request is refused if another one does. */
    expectedFrameId: z.string().min(1).optional(),
  })
  .strict();
export type RegenerateFrameRequest = z.infer<typeof RegenerateFrameRequestSchema>;

export interface RegenerateFrameResult extends GridLayoutResult {
  /** The regenerated frame as it is stored now. */
  frame: GridLayoutFrameDto;
  /** The seed that was sent to the image provider and stored on the frame. */
  seed: number;
  meta: {
    /** Present when the Grid Director rewrote the frame (a camera or prompt change was requested). */
    llm?: { provider: LlmProvider; model: string; latencyMs: number; estimatedUsd: number };
    image: { provider: AIProviderName; model: string; latencyMs: number; estimatedUsd: number };
  };
}

export interface RegenerateFrameOptions extends GridHistoryOptions {
  preferredImageProvider?: AIProviderName;
  preferredLlmProvider?: LlmProvider;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Splits a stored generation prompt into the director's text and the asset presence clause that
 * ends it. A camera rig clause from an earlier regeneration is dropped.
 */
export function splitPromptClauses(prompt: string): { base: string; assetClause: string } {
  const assetAt = prompt.indexOf(ASSET_PRESENCE_MARKER);
  const assetClause = assetAt >= 0 ? prompt.slice(assetAt) : "";
  const head = assetAt >= 0 ? prompt.slice(0, assetAt) : prompt;
  const rigAt = head.indexOf(CAMERA_RIG_MARKER);
  return { base: (rigAt >= 0 ? head.slice(0, rigAt) : head).trimEnd(), assetClause };
}

export interface CameraRigValues {
  focalLengthMm: number;
  aperture: string;
  cameraAzimuthDeg: number;
  cameraElevationDeg: number;
  cameraAdjustment?: CameraAdjustment;
}

/** The clause that states the stored camera values in the image prompt, whatever the director wrote. */
export function buildCameraRigClause(rig: CameraRigValues): string {
  const adjustment = rig.cameraAdjustment ? `, ${rig.cameraAdjustment.replace(/_/g, " ")}` : "";
  return `${CAMERA_RIG_MARKER} ${rig.focalLengthMm}mm, ${rig.aperture}, azimuth ${rig.cameraAzimuthDeg}°, elevation ${rig.cameraElevationDeg}°${adjustment}`;
}

/** Director text + camera rig clause + asset presence clause, with exactly one of each clause. */
export function composeRegeneratedPrompt(directorPrompt: string, rig: CameraRigValues, assetClause: string): string {
  return `${splitPromptClauses(directorPrompt).base}${buildCameraRigClause(rig)}${assetClause}`;
}

/** True when the request asks for a camera or prompt change (and so needs the Grid Director). */
export function isRigChange(body: RegenerateFrameRequest): boolean {
  return (
    body.cameraAdjustment !== undefined ||
    body.cameraAzimuthDeg !== undefined ||
    body.cameraElevationDeg !== undefined ||
    body.focalLengthMm !== undefined ||
    body.aperture !== undefined ||
    body.customPromptOverride !== undefined
  );
}

export function parseLockedStyleAnchor(globalStyleJson: string): LockedStyleAnchor | undefined {
  try {
    const parsed = LockedStyleAnchorSchema.safeParse(JSON.parse(globalStyleJson));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Resolves the grid's asset tokens that still exist. `complete` is false when an asset of the grid
 * was deleted (or can no longer be used) since the grid was made.
 */
async function resolveExistingAssetTokens(
  rules: AssetPresenceRule[]
): Promise<{ tokens: AssetLockerToken[]; complete: boolean }> {
  const tokens: AssetLockerToken[] = [];
  let complete = true;
  for (const rule of rules) {
    try {
      tokens.push(...(await resolveAssetLockerTokens([rule])));
    } catch (error: unknown) {
      if (error instanceof GridRequestError && (error.status === 404 || error.status === 422)) {
        complete = false;
        continue;
      }
      throw error;
    }
  }
  return { tokens, complete };
}

/** Maps a failure of the AI layer onto a request error: 503 not configured, 502 providers failed. */
export function aiRequestError(error: unknown, what: string): unknown {
  if (error instanceof GridRequestError) return error;
  if (error instanceof AIProviderNotConfiguredError) return new GridRequestError(503, error.message);
  if (error instanceof LlmProvidersFailedError || error instanceof AIProviderFailoverError) {
    return new GridRequestError(502, `${what} failed: ${error.message}`);
  }
  return error;
}

interface DirectedFrame {
  frame: GridFrameOutput;
  llm: NonNullable<RegenerateFrameResult["meta"]["llm"]>;
}

/** Asks the Grid Director (Engine 1, single-tile regeneration mode) for the frame's new definition. */
async function directRegeneratedFrame(
  grid: GridRecord,
  target: GridFrameSnapshot,
  body: RegenerateFrameRequest,
  assetTokens: AssetLockerToken[],
  options: RegenerateFrameOptions | undefined
): Promise<DirectedFrame> {
  const workflowPreset = WorkflowPresetEnum.safeParse(grid.workflowPreset);
  const aspectRatio = AspectRatioEnum.safeParse(grid.aspectRatio);
  const userPrompt = buildGridDirectorPrompt({
    user_prompt: grid.userPrompt,
    anchor_slot: grid.anchorSlot,
    workflow_preset: workflowPreset.success ? workflowPreset.data : "cinematic_default",
    asset_locker_tokens: assetTokens.length > 0 ? assetTokens : undefined,
    color_lut: grid.colorLut ?? "Natural",
    aspect_ratio: aspectRatio.success ? aspectRatio.data : "16:9",
    regeneration_target: {
      frame_index: target.frameIndex,
      camera_adjustment: body.cameraAdjustment,
      camera_azimuth_deg: body.cameraAzimuthDeg,
      camera_elevation_deg: body.cameraElevationDeg,
      focal_length_mm: body.focalLengthMm,
      aperture: body.aperture,
    },
    locked_global_style_anchor: parseLockedStyleAnchor(grid.globalStyleJson),
    current_frame: {
      shot_type: target.shotType,
      lens_and_camera: target.lensAndCamera,
      focal_length_mm: target.focalLengthMm,
      aperture: target.aperture,
      camera_azimuth_deg: target.cameraAzimuthDeg,
      camera_elevation_deg: target.cameraElevationDeg,
      generation_prompt: splitPromptClauses(target.generationPrompt).base,
    },
    custom_prompt_override: body.customPromptOverride,
  });

  const completion = await generateStructuredCompletion<GridDirectorOutput>({
    systemPrompt: GRID_DIRECTOR_SYSTEM_PROMPT,
    userPrompt,
    schema: GridDirectorOutputSchema,
    schemaName: "GridDirectorOutput",
    preferredProvider: options?.preferredLlmProvider,
    projectId: grid.projectId,
    gridId: grid.id,
    operation: "grid_director_regenerate",
    fetchFn: options?.fetchFn,
  });

  const frames = completion.data.frames;
  const frame =
    frames.find((candidate) => candidate.frame_index === target.frameIndex) ??
    (frames.length === 1 ? frames[0] : undefined);
  if (!frame) {
    throw new GridRequestError(
      502,
      `The Grid Director returned ${frames.length} frames and none of them is frame ${target.frameIndex}`
    );
  }
  return {
    frame,
    llm: {
      provider: completion.provider,
      model: completion.model,
      latencyMs: completion.latencyMs,
      estimatedUsd: completion.estimatedUsd,
    },
  };
}

/**
 * Regenerates one tile of a completed grid (task 4.1): optionally re-directs the frame with a camera
 * adjustment, exact focal length / aperture / azimuth / elevation or a user instruction, renders it
 * with a seed the server chooses and stores, saves the picture under a new key and commits it through
 * the layout history (`regenerate_tile` entry, re-stitched contact sheet). The other 8 frames are not
 * touched; the replaced picture stays on disk and is reachable through `previousImageUrl` and history.
 *
 * The whole run holds the grid's lock, so two regenerations of the same tile run one after the other.
 * Any failure before the commit leaves the grid, its frames, history and contact sheet as they were.
 *
 * Throws GridRequestError: 400 nothing to change, 404 unknown grid, 409 grid not editable / anchor
 * reference slot / slot holds another frame, 502 Grid Director or image providers failed, 503 no
 * provider configured.
 */
export async function regenerateGridFrame(
  gridId: string,
  frameIndex: number,
  body: RegenerateFrameRequest,
  options?: RegenerateFrameOptions
): Promise<RegenerateFrameResult> {
  const rigChange = isRigChange(body);
  try {
    assertImageProviderConfigured();
    if (rigChange) assertLlmConfigured();
  } catch (error: unknown) {
    throw aiRequestError(error, "Tile regeneration");
  }

  return withGridLock(gridId, async () => {
    const grid = await loadEditableGrid(gridId);
    const record = grid.frames.find((frame) => frame.frameIndex === frameIndex);
    if (!record) {
      throw new GridRequestError(409, `Grid "${gridId}" has no frame in slot ${frameIndex}`);
    }
    if (body.expectedFrameId && body.expectedFrameId !== record.id) {
      throw new GridRequestError(
        409,
        `Slot ${frameIndex} of grid "${gridId}" now holds another frame; reload and try again`
      );
    }
    if (record.isAnchorReference && grid.referenceImageUrl) {
      throw new GridRequestError(
        409,
        `Slot ${frameIndex} shows the grid's reference image and cannot be regenerated`
      );
    }
    const target = toFrameSnapshot(record);

    const seed =
      body.seed ?? (body.lockSeed && target.seed !== null && target.seed >= 0 ? target.seed : randomInt(0, MAX_SEED + 1));
    if (!rigChange && seed === target.seed) {
      throw new GridRequestError(
        400,
        `Slot ${frameIndex} was already rendered with seed ${seed} and no camera change was requested; nothing to change`
      );
    }

    // 1. The frame's new definition: from the Grid Director when the camera or prompt changes
    let next: GridFrameSnapshot = { ...target };
    let negativePrompt: string | undefined;
    let llmMeta: RegenerateFrameResult["meta"]["llm"];
    if (rigChange) {
      const rules = parsePresenceRules(grid.assetPresenceJson);
      const assets = await resolveExistingAssetTokens(rules);

      let directed: DirectedFrame;
      try {
        directed = await directRegeneratedFrame(grid, target, body, assets.tokens, options);
      } catch (error: unknown) {
        throw aiRequestError(error, "Grid Director regeneration");
      }
      llmMeta = directed.llm;
      const frame = directed.frame;

      const directedAperture = parseAperture(frame.aperture);
      const rig: CameraRigValues = {
        focalLengthMm:
          body.focalLengthMm ?? clamp(Math.round(frame.focal_length_mm), RIG_FOCAL_MIN_MM, RIG_FOCAL_MAX_MM),
        aperture:
          body.aperture ??
          (directedAperture === null
            ? target.aperture
            : isRigAperture(frame.aperture)
              ? frame.aperture.trim()
              : `f/${clamp(directedAperture, RIG_APERTURE_MIN, RIG_APERTURE_MAX)}`),
        cameraAzimuthDeg:
          body.cameraAzimuthDeg ?? clamp(frame.camera_azimuth_deg, RIG_AZIMUTH_MIN_DEG, RIG_AZIMUTH_MAX_DEG),
        cameraElevationDeg:
          body.cameraElevationDeg ??
          clamp(frame.camera_elevation_deg, RIG_ELEVATION_MIN_DEG, RIG_ELEVATION_MAX_DEG),
        cameraAdjustment: body.cameraAdjustment,
      };

      // Presence rules are rebuilt from the assets; if one was deleted since, the clause the frame
      // already carries is kept word for word instead of failing the regeneration.
      const assetClause =
        rules.length > 0 && assets.complete
          ? buildAssetPresenceClause(frameIndex, assets.tokens)
          : splitPromptClauses(target.generationPrompt).assetClause;

      negativePrompt = frame.negative_prompt.trim() || undefined;
      next = {
        ...target,
        shotType: frame.shot_type,
        lensAndCamera: frame.lens_and_camera,
        focalLengthMm: rig.focalLengthMm,
        aperture: rig.aperture,
        cameraAzimuthDeg: rig.cameraAzimuthDeg,
        cameraElevationDeg: rig.cameraElevationDeg,
        safeZoneNotes: frame.safe_zone_notes,
        animaticMotionCue: frame.animatic_motion_cue,
        videoHandoffTags: JSON.stringify(frame.video_handoff_tags),
        directorNote: frame.director_note,
        generationPrompt: composeRegeneratedPrompt(frame.generation_prompt, rig, assetClause),
      };
    }

    // 2. Render the tile and give it the same post-processing as grid generation
    const mediaStore = options?.mediaStore ?? getMediaStore();
    const loadOptions: AssetLoadOptions = {
      fetchFn: options?.fetchFn,
      mediaStore,
      resolveHost: options?.resolveHost,
    };
    const dimensions = getDimensionsForAspectRatio(grid.aspectRatio);

    let lut: CubeLut | null;
    try {
      lut = await resolveGridLut(grid, loadOptions);
    } catch (error: unknown) {
      throw new GridRequestError(409, `The colour LUT of grid "${gridId}" could not be loaded (${errorMessage(error)})`);
    }

    let generated: Awaited<ReturnType<typeof executeImageGeneration>>;
    try {
      generated = await executeImageGeneration({
        prompt: next.generationPrompt,
        negativePrompt,
        width: dimensions.width,
        height: dimensions.height,
        seed,
        aspectRatio: grid.aspectRatio,
        projectId: grid.projectId,
        gridId: grid.id,
        preferredProvider: options?.preferredImageProvider,
        fetchFn: options?.fetchFn,
      });
    } catch (error: unknown) {
      throw aiRequestError(error, "Tile image generation");
    }

    let tileBuffer: Buffer;
    try {
      let workingTile = await loadTileSource(
        generated.imageUrl,
        dimensions,
        loadOptions,
        `Generated image for slot ${frameIndex}`
      );
      if (lut) {
        workingTile = await applyLutToImage(workingTile, lut);
      }
      tileBuffer = await sharp(workingTile).webp({ quality: 92 }).toBuffer();
    } catch (error: unknown) {
      throw new GridRequestError(
        502,
        `The image provider's picture for slot ${frameIndex} could not be used (${errorMessage(error)})`
      );
    }

    // 3. New key: tile files are never overwritten, history snapshots point at the old one
    const tileKey = `grids/${gridId}/frame_${target.id}_${randomBytes(6).toString("hex")}.webp`;
    const upload = await mediaStore.save(tileKey, tileBuffer, "image/webp");

    next = {
      ...next,
      imageUrl: upload.url,
      previousImageUrl: target.imageUrl,
      version: target.version + 1,
      seed,
      width: dimensions.width,
      height: dimensions.height,
    };

    let layout: GridLayoutResult;
    try {
      layout = await applyLayout(
        grid,
        {
          actionType: "regenerate_tile",
          targetFrames: [...grid.frames]
            .sort((a, b) => a.frameIndex - b.frameIndex)
            .map((frame) => (frame.id === target.id ? next : toFrameSnapshot(frame))),
          anchorSlot: grid.anchorSlot,
          assetPresenceJson: grid.assetPresenceJson,
        },
        options
      );
    } catch (error: unknown) {
      try {
        await mediaStore.delete(tileKey);
      } catch (cleanupError: unknown) {
        console.error(`Could not remove unused tile ${tileKey}:`, cleanupError);
      }
      throw error;
    }

    const frame = layout.frames.find((candidate) => candidate.id === target.id);
    if (!frame) {
      throw new Error(`Regenerated frame "${target.id}" is missing from the committed layout`);
    }
    return {
      ...layout,
      frame,
      seed,
      meta: {
        llm: llmMeta,
        image: {
          provider: generated.provider,
          model: generated.model,
          latencyMs: generated.latencyMs,
          estimatedUsd: generated.estimatedUsd,
        },
      },
    };
  });
}
