import sharp from "sharp";
import {
  GRID_DIRECTOR_SYSTEM_PROMPT,
  GridDirectorOutput,
  GridDirectorOutputSchema,
  GridDirectorRawInput,
  buildGridDirectorPrompt,
  CustomPresetSlot,
  AssetLockerToken,
  BranchSource,
  PinboardContext,
  ScriptSceneContext,
} from "@/lib/ai/prompts";
import { generateStructuredCompletion, LlmProvider } from "@/lib/ai/llm-client";
import { getAssetLockerItemById } from "@/lib/db/repositories/asset-locker-repository";
import { getGridById, updateGridStatus } from "@/lib/db/repositories/grid-repository";
import { updateFrameByGridAndIndex } from "@/lib/db/repositories/frame-repository";
import { getProjectById } from "@/lib/db/repositories/project-repository";
import { executeImageGeneration } from "@/lib/ai/providers/registry";
import { AIProviderName } from "@/lib/ai/providers/types";
import { getMediaStore, MediaStore } from "@/lib/storage/media-store";
import { getLutPreset, LUT_PRESET_NAMES, LutPresetName } from "@/lib/media/lut-presets";
import { applyLutToImage, parseCubeLut, CubeLut } from "@/lib/media/cube-lut";
import {
  ALL_FRAME_INDEXES,
  applyAssetPresenceToFrames,
  normalizeAssetPresence,
} from "@/lib/assets/presence";
import { AssetPresenceRule, MAX_ASSET_TOKENS_PER_GRID, isAssetCategory } from "@/lib/assets/types";
import { stitchGridContactSheet } from "./contact-sheet";
import { gridStreamManager } from "./grid-events";
import { AssetLoadOptions, HostResolver, loadAssetBytes } from "./image-source";
import { GridRequestError, resolveCustomPresetSlots } from "./presets";
import {
  GenerateGridRequest,
  getDimensionsForAspectRatio,
} from "./types";

export interface GridPlanResult {
  plan: GridDirectorOutput;
  provider: LlmProvider;
  model: string;
  latencyMs: number;
  estimatedUsd: number;
  usageLogIds?: string[];
}

/**
 * Resolves up to 3 persistent Asset Locker items into director tokens, each carrying the frames
 * it appears in. Plain IDs mean "all 9 frames".
 * Throws GridRequestError: 400 for too many or repeated assets, 404 for an unknown ID,
 * 422 when a stored item has a category the director does not know.
 */
export async function resolveAssetLockerTokens(
  tokenRefs: Array<string | AssetPresenceRule>
): Promise<AssetLockerToken[]> {
  const rules: AssetPresenceRule[] = tokenRefs.map((ref) =>
    typeof ref === "string" ? { assetId: ref, frames: [...ALL_FRAME_INDEXES] } : ref
  );
  if (rules.length > MAX_ASSET_TOKENS_PER_GRID) {
    throw new GridRequestError(
      400,
      `At most ${MAX_ASSET_TOKENS_PER_GRID} asset locker tokens can be used per grid`
    );
  }
  if (new Set(rules.map((rule) => rule.assetId)).size !== rules.length) {
    throw new GridRequestError(400, "The same asset locker item cannot be used twice in one grid");
  }

  const tokens: AssetLockerToken[] = [];
  for (const rule of rules) {
    const item = await getAssetLockerItemById(rule.assetId);
    if (!item) {
      throw new GridRequestError(404, `Asset locker item "${rule.assetId}" not found`);
    }
    if (!isAssetCategory(item.category)) {
      throw new GridRequestError(
        422,
        `Asset locker item "${rule.assetId}" has unsupported category "${item.category}"`
      );
    }

    let visualDnaStr = item.lockedVisualDna;
    try {
      const parsed: unknown = JSON.parse(item.lockedVisualDna);
      if (typeof parsed === "object" && parsed !== null) {
        visualDnaStr = JSON.stringify(parsed);
      }
    } catch {
      // lockedVisualDna is free text rather than JSON: pass it to the director verbatim
    }

    tokens.push({
      name: item.name,
      type: item.category,
      visual_dna: visualDnaStr,
      trigger_token: item.name.toLowerCase().replace(/\s+/g, "_"),
      present_in_frames: [...rule.frames],
    });
  }
  return tokens;
}

const DIRECTOR_IMAGE_MAX_SIDE = 1024;

/**
 * The picture as the LLM providers can read it. A stored `/media/...` picture is a relative URL no
 * provider can fetch, so it is loaded, scaled to fit 1024 px and sent inline as a JPEG `data:` URL.
 * `data:` and `https:` references are passed on unchanged.
 * Throws GridRequestError 422 when the stored picture cannot be read or decoded.
 */
export async function prepareDirectorImage(
  imageUrl: string | undefined,
  loadOptions?: AssetLoadOptions
): Promise<string | undefined> {
  const url = imageUrl?.trim();
  if (!url) return undefined;
  if (!url.startsWith("/media/")) return url;
  try {
    const bytes = await loadAssetBytes(url, loadOptions);
    const jpeg = await sharp(bytes)
      .rotate()
      .resize(DIRECTOR_IMAGE_MAX_SIDE, DIRECTOR_IMAGE_MAX_SIDE, { fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#000000" })
      .jpeg({ quality: 85 })
      .toBuffer();
    return `data:image/jpeg;base64,${jpeg.toString("base64")}`;
  } catch (error: unknown) {
    throw new GridRequestError(
      422,
      `Reference image "${url.slice(0, 200)}" could not be read (${error instanceof Error ? error.message : String(error)})`
    );
  }
}

export async function generateStructuredGridPlan(
  options: GenerateGridRequest,
  extra?: {
    preferredProvider?: "openai" | "anthropic";
    fetchFn?: typeof fetch;
    model?: string;
    /** Slots already resolved by the caller (skips the preset lookup). */
    customSlots?: CustomPresetSlot[];
    /** Tokens already resolved by the caller (skips the asset locker lookup). */
    assetTokens?: AssetLockerToken[];
    /** Branched ideation: the parent frame this grid expands (adds the branch block to the prompt). */
    branchSource?: BranchSource;
    /** Pinboard grid: the fixed frames the director plans around (adds the pinboard block). */
    pinboardContext?: PinboardContext;
    /** Script-to-Grid scene breakdown: 9 sequential beats mapped to frames 1..9. */
    scriptSceneContext?: ScriptSceneContext;
    /** Picture shown to the director when the grid itself has no reference image (pinboard). */
    directorImageUrl?: string;
    /** How stored pictures are loaded for the director (media store, fetch, host resolver). */
    loadOptions?: AssetLoadOptions;
    /** Grid ID for telemetry attribution when known before planning. */
    gridId?: string | null;
    /** Name of the operation in the usage log. Default `grid_director_plan`. */
    operation?: string;
  }
): Promise<GridPlanResult> {
  // 1. Resolve custom preset slots: a custom preset always drives the "custom" workflow
  if (options.workflowPreset === "custom" && !options.customPresetId) {
    throw new GridRequestError(400, 'workflowPreset "custom" requires customPresetId');
  }
  let customSlots: CustomPresetSlot[] | undefined = extra?.customSlots;
  if (!customSlots && options.customPresetId) {
    customSlots = await resolveCustomPresetSlots(options.customPresetId);
  }
  const usesCustomPreset = Boolean(customSlots);

  // 2. Resolve persistent asset locker tokens if IDs provided (up to 3)
  let assetTokens: AssetLockerToken[] | undefined = extra?.assetTokens;
  if (!assetTokens) {
    const presenceRules = normalizeAssetPresence(options);
    if (presenceRules.length > 0) {
      assetTokens = await resolveAssetLockerTokens(presenceRules);
    }
  }
  if (assetTokens && assetTokens.length === 0) {
    assetTokens = undefined;
  }

  // 3. Assemble director prompt input
  const directorRawInput: GridDirectorRawInput = {
    user_prompt: options.userPrompt,
    reference_image: options.referenceImageUrl,
    anchor_slot: options.anchorSlot ?? 5,
    workflow_preset: usesCustomPreset ? "custom" : options.workflowPreset ?? "cinematic_default",
    custom_preset_slots: customSlots,
    asset_locker_tokens: assetTokens,
    color_lut: options.colorLut ?? "Natural",
    aspect_ratio: options.aspectRatio ?? "16:9",
    branch_source: extra?.branchSource,
    pinboard_context: extra?.pinboardContext,
    script_scene_context: extra?.scriptSceneContext,
  };

  const userPrompt = buildGridDirectorPrompt(directorRawInput);
  const directorImage = await prepareDirectorImage(
    options.referenceImageUrl || extra?.directorImageUrl,
    extra?.loadOptions
  );

  const completion = await generateStructuredCompletion<GridDirectorOutput>({
    systemPrompt: GRID_DIRECTOR_SYSTEM_PROMPT,
    userPrompt,
    imageUrl: directorImage,
    schema: GridDirectorOutputSchema,
    schemaName: "GridDirectorOutput",
    preferredProvider: extra?.preferredProvider,
    projectId: options.projectId,
    gridId: extra?.gridId,
    operation: extra?.operation ?? "grid_director_plan",
    fetchFn: extra?.fetchFn,
    model: extra?.model,
  });

  // 4. Enforce per-frame asset presence in the prompts themselves, whatever the director wrote
  const plan = completion.data;
  if (assetTokens) {
    plan.frames = applyAssetPresenceToFrames(plan.frames, assetTokens);
  }

  // 5. Preserve anchor reference slot if reference image was provided
  if (options.referenceImageUrl) {
    const anchorSlot = options.anchorSlot ?? 5;
    plan.frames = plan.frames.map((frame) => ({
      ...frame,
      is_anchor_reference: frame.frame_index === anchorSlot,
    }));
  }

  return {
    plan,
    provider: completion.provider,
    model: completion.model,
    latencyMs: completion.latencyMs,
    estimatedUsd: completion.estimatedUsd,
    usageLogIds: completion.usageLogIds,
  };
}

export interface TileGenerationOptions {
  preferredProvider?: AIProviderName;
  fetchFn?: typeof fetch;
  mediaStore?: MediaStore;
  /** Hostname resolver used for the public-host check on remote image URLs. */
  resolveHost?: HostResolver;
}

export interface GridGenerationOutcome {
  gridId: string;
  status: "completed" | "failed";
  failedFrameIndexes: number[];
  compositeGridUrl?: string;
  message?: string;
}

const MAX_LUT_BYTES = 5 * 1024 * 1024;
const INT32_MAX = 2_147_483_647;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Loads an image (data URL, /media path or public https URL), verifies it decodes, and returns it
 * cover-fitted to the exact tile dimensions as PNG (lossless working format for LUT grading).
 */
export async function loadTileSource(
  imageUrl: string,
  dimensions: { width: number; height: number },
  loadOptions: AssetLoadOptions,
  what: string
): Promise<Buffer> {
  const bytes = await loadAssetBytes(imageUrl, loadOptions);
  try {
    return await sharp(bytes)
      .rotate()
      .resize(dimensions.width, dimensions.height, { fit: "cover", position: "centre" })
      .png()
      .toBuffer();
  } catch (error: unknown) {
    throw new Error(`${what} is not a decodable image (${errorMessage(error)})`);
  }
}

/**
 * Resolves the pixel LUT for a grid: an uploaded `.cube` file (customLutUrl) wins, otherwise a
 * built-in preset matching colorLut. Other colorLut values (free-form film stocks such as
 * "Kodak Portra 400") are handled by the director prompt only and return null here.
 */
export async function resolveGridLut(
  grid: { colorLut: string | null; customLutUrl: string | null },
  loadOptions: AssetLoadOptions
): Promise<CubeLut | null> {
  if (grid.customLutUrl) {
    const bytes = await loadAssetBytes(grid.customLutUrl, { ...loadOptions, maxBytes: MAX_LUT_BYTES });
    try {
      return parseCubeLut(bytes.toString("utf8"));
    } catch (error: unknown) {
      throw new Error(`Custom LUT "${grid.customLutUrl}" is not a valid .cube file (${errorMessage(error)})`);
    }
  }

  const lutName = grid.colorLut?.trim().toLowerCase().replace(/[\s&-]+/g, "_");
  if (lutName && lutName !== "natural" && (LUT_PRESET_NAMES as readonly string[]).includes(lutName)) {
    return getLutPreset(lutName as LutPresetName, 17);
  }
  return null;
}

async function failGrid(
  gridId: string,
  message: string,
  failedFrameIndexes: number[]
): Promise<GridGenerationOutcome> {
  try {
    await updateGridStatus(gridId, "failed");
  } catch (error: unknown) {
    console.error(`Could not mark grid ${gridId} as failed:`, error);
  }
  gridStreamManager.publish(gridId, {
    type: "grid_failed",
    gridId,
    status: "failed",
    message,
    failedFrameIndexes,
    failedAt: new Date().toISOString(),
  });
  return { gridId, status: "failed", failedFrameIndexes, message };
}

/**
 * Marks a grid as failed and publishes the terminal `grid_failed` event. Used when generation
 * cannot start at all (for example the Grid Director call failed).
 */
export async function markGridFailed(gridId: string, message: string): Promise<GridGenerationOutcome> {
  return failGrid(gridId, message, []);
}

/**
 * Background worker for one grid: generates all 9 tiles concurrently (the anchor slot reuses the
 * reference image), applies LUT grading, stores each tile as WebP at the grid's tile dimensions and
 * stitches the 3×3 master contact sheet, publishing progressive SSE events along the way.
 *
 * A frame that already has a picture (the anchor of a branched grid, the picked frames of a pinboard
 * grid) is kept exactly as stored: no provider call, no LUT grading, no re-encode, no row update. It
 * still reports `tile_started` and `tile_completed`, so every stream carries 9 of each.
 *
 * Every tile reports its own outcome (`tile_completed` or `tile_failed`); the grid ends with exactly
 * one terminal event: `grid_completed` (9/9 tiles and a stitched composite) or `grid_failed`.
 * Generation failures are reported through events, the DB status and the returned outcome; the
 * promise only rejects when the grid does not exist.
 */
export async function startGridTileGeneration(
  gridId: string,
  options?: TileGenerationOptions
): Promise<GridGenerationOutcome> {
  const grid = await getGridById(gridId);
  if (!grid) {
    throw new Error(`Grid not found: ${gridId}`);
  }

  gridStreamManager.markActive(gridId);

  try {
    if (grid.frames.length !== 9) {
      return await failGrid(
        gridId,
        `Grid has ${grid.frames.length} planned frames; exactly 9 are required to generate`,
        []
      );
    }

    const mediaStore = options?.mediaStore ?? getMediaStore();
    const fetchFn = options?.fetchFn ?? fetch;
    const loadOptions: AssetLoadOptions = { fetchFn, mediaStore, resolveHost: options?.resolveHost };
    const dimensions = getDimensionsForAspectRatio(grid.aspectRatio);

    let lut: CubeLut | null;
    try {
      lut = await resolveGridLut(grid, loadOptions);
    } catch (error: unknown) {
      return await failGrid(gridId, errorMessage(error), []);
    }

    const tileBuffersByIndex = new Map<number, Buffer>();

    const settled = await Promise.allSettled(
      grid.frames.map(async (frame) => {
        const frameIndex = frame.frameIndex;
        try {
          gridStreamManager.publish(gridId, {
            type: "tile_started",
            gridId,
            frameIndex,
            gridCoordinate: frame.gridCoordinate,
            timestamp: Date.now(),
          });

          if (frame.imageUrl) {
            let storedTile: Buffer;
            try {
              storedTile = await loadAssetBytes(frame.imageUrl, loadOptions);
              await sharp(storedTile).metadata();
            } catch (error: unknown) {
              throw new Error(`Stored picture of slot ${frameIndex} could not be read (${errorMessage(error)})`);
            }
            tileBuffersByIndex.set(frameIndex, storedTile);
            gridStreamManager.publish(gridId, {
              type: "tile_completed",
              gridId,
              frameIndex,
              gridCoordinate: frame.gridCoordinate,
              imageUrl: frame.imageUrl,
              width: frame.width,
              height: frame.height,
              latencyMs: 0,
              estimatedUsd: 0,
            });
            return;
          }

          let workingTile: Buffer;
          let latencyMs = 0;
          let estimatedUsd = 0;
          let assignedSeed: number | undefined = frame.seed ?? undefined;

          if (frame.isAnchorReference && grid.referenceImageUrl) {
            // The anchor slot shows the user's reference image itself
            workingTile = await loadTileSource(
              grid.referenceImageUrl,
              dimensions,
              loadOptions,
              "Reference image"
            );
          } else {
            const genResult = await executeImageGeneration({
              prompt: frame.generationPrompt,
              negativePrompt: undefined,
              width: dimensions.width,
              height: dimensions.height,
              seed: frame.seed ?? undefined,
              aspectRatio: grid.aspectRatio,
              projectId: grid.projectId,
              gridId: grid.id,
              preferredProvider: options?.preferredProvider,
              fetchFn: options?.fetchFn,
            });

            workingTile = await loadTileSource(
              genResult.imageUrl,
              dimensions,
              loadOptions,
              `Generated image for slot ${frameIndex}`
            );
            latencyMs = genResult.latencyMs;
            estimatedUsd = genResult.estimatedUsd;
            if (
              typeof genResult.seed === "number" &&
              Number.isInteger(genResult.seed) &&
              Math.abs(genResult.seed) <= INT32_MAX
            ) {
              assignedSeed = genResult.seed;
            }
          }

          if (lut) {
            try {
              workingTile = await applyLutToImage(workingTile, lut);
            } catch (error: unknown) {
              throw new Error(`Color LUT grading failed for slot ${frameIndex}: ${errorMessage(error)}`);
            }
          }

          const tileBuffer = await sharp(workingTile).webp({ quality: 92 }).toBuffer();

          const tileKey = `grids/${gridId}/frame_${frameIndex}.webp`;
          const upload = await mediaStore.save(tileKey, tileBuffer, "image/webp");

          await updateFrameByGridAndIndex(gridId, frameIndex, {
            imageUrl: upload.url,
            width: dimensions.width,
            height: dimensions.height,
            seed: assignedSeed,
          });
          tileBuffersByIndex.set(frameIndex, tileBuffer);

          gridStreamManager.publish(gridId, {
            type: "tile_completed",
            gridId,
            frameIndex,
            gridCoordinate: frame.gridCoordinate,
            imageUrl: upload.url,
            width: dimensions.width,
            height: dimensions.height,
            latencyMs,
            estimatedUsd,
          });
        } catch (error: unknown) {
          const message = errorMessage(error);
          gridStreamManager.publish(gridId, {
            type: "tile_failed",
            gridId,
            frameIndex,
            gridCoordinate: frame.gridCoordinate,
            message,
          });
          throw error;
        }
      })
    );

    const failedFrameIndexes = grid.frames
      .filter((_, idx) => settled[idx].status === "rejected")
      .map((frame) => frame.frameIndex)
      .sort((a, b) => a - b);

    if (failedFrameIndexes.length > 0) {
      const firstFailure = settled.find(
        (result): result is PromiseRejectedResult => result.status === "rejected"
      );
      return await failGrid(
        gridId,
        `${failedFrameIndexes.length} of 9 tiles failed (slots ${failedFrameIndexes.join(", ")}): ${errorMessage(
          firstFailure?.reason
        )}`,
        failedFrameIndexes
      );
    }

    // All 9 tiles exist: assemble the 3×3 master contact sheet in slot order
    const sortedFrames = [...grid.frames].sort((a, b) => a.frameIndex - b.frameIndex);
    const sortedTileBuffers = sortedFrames.map((frame) => {
      const buffer = tileBuffersByIndex.get(frame.frameIndex);
      if (!buffer) {
        throw new Error(`Tile buffer for slot ${frame.frameIndex} is missing after generation`);
      }
      return buffer;
    });

    const project = await getProjectById(grid.projectId);
    const composite = await stitchGridContactSheet({
      grid,
      project,
      framesInSlotOrder: sortedFrames,
      tileBuffers: sortedTileBuffers,
    });
    const compositeKey = `grids/${gridId}/composite.webp`;
    const compositeUpload = await mediaStore.save(compositeKey, composite.buffer, "image/webp");

    await updateGridStatus(gridId, "completed", compositeUpload.url);

    gridStreamManager.publish(gridId, {
      type: "composite_ready",
      gridId,
      compositeGridUrl: compositeUpload.url,
      width: composite.width,
      height: composite.height,
    });

    gridStreamManager.publish(gridId, {
      type: "grid_completed",
      gridId,
      status: "completed",
      compositeGridUrl: compositeUpload.url,
      completedAt: new Date().toISOString(),
    });

    return {
      gridId,
      status: "completed",
      failedFrameIndexes: [],
      compositeGridUrl: compositeUpload.url,
    };
  } catch (error: unknown) {
    return await failGrid(gridId, `Grid generation failed: ${errorMessage(error)}`, []);
  }
}
