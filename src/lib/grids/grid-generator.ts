import sharp from "sharp";
import {
  GRID_DIRECTOR_SYSTEM_PROMPT,
  GridDirectorOutput,
  GridDirectorOutputSchema,
  GridDirectorRawInput,
  buildGridDirectorPrompt,
  CustomPresetSlot,
  AssetLockerToken,
} from "@/lib/ai/prompts";
import { generateStructuredCompletion, LlmProvider } from "@/lib/ai/llm-client";
import { getCustomPresetById } from "@/lib/db/repositories/preset-repository";
import { getAssetLockerItemById } from "@/lib/db/repositories/asset-locker-repository";
import { getGridById, updateGridStatus } from "@/lib/db/repositories/grid-repository";
import { updateFrameByGridAndIndex } from "@/lib/db/repositories/frame-repository";
import { getProjectById } from "@/lib/db/repositories/project-repository";
import { executeImageGeneration } from "@/lib/ai/providers/registry";
import { AIProviderName } from "@/lib/ai/providers/types";
import { getMediaStore, MediaStore } from "@/lib/storage/media-store";
import { getLutPreset, LUT_PRESET_NAMES, LutPresetName } from "@/lib/media/lut-presets";
import { applyLutToImage } from "@/lib/media/cube-lut";
import { generateContactSheet } from "@/lib/media/image-processor";
import { gridStreamManager } from "./grid-events";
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
}

export async function generateStructuredGridPlan(
  options: GenerateGridRequest,
  extra?: {
    preferredProvider?: "openai" | "anthropic";
    fetchFn?: typeof fetch;
    model?: string;
  }
): Promise<GridPlanResult> {
  // 1. Resolve custom preset slots if customPresetId provided
  let customSlots: CustomPresetSlot[] | undefined;
  if (options.customPresetId) {
    const preset = await getCustomPresetById(options.customPresetId);
    if (preset && preset.slotsJson) {
      try {
        const parsed = JSON.parse(preset.slotsJson);
        if (Array.isArray(parsed)) {
          customSlots = parsed.map((item, idx) => ({
            frame_index: item.frame_index ?? item.slot ?? idx + 1,
            shot_type: item.shot_type ?? item.role ?? item.label ?? `Custom Shot ${idx + 1}`,
            lens_and_camera: item.lens_and_camera ?? item.lens ?? "50mm prime, f/2.8",
            focal_length_mm: item.focal_length_mm ?? (item.lens ? parseInt(item.lens, 10) || 50 : 50),
            aperture: item.aperture ?? "f/2.8",
            notes: item.notes ?? item.motion_cue ?? item.lighting ?? undefined,
          }));
        }
      } catch {
        // Non-fatal if invalid JSON stored
      }
    }
  }

  // 2. Resolve persistent asset locker tokens if IDs provided (up to 3)
  let assetTokens: AssetLockerToken[] | undefined;
  if (options.assetLockerTokenIds && options.assetLockerTokenIds.length > 0) {
    assetTokens = [];
    for (const id of options.assetLockerTokenIds.slice(0, 3)) {
      const item = await getAssetLockerItemById(id);
      if (item) {
        let visualDnaStr = item.lockedVisualDna;
        try {
          const parsed = JSON.parse(item.lockedVisualDna);
          if (typeof parsed === "object" && parsed !== null) {
            visualDnaStr = JSON.stringify(parsed);
          }
        } catch {
          // Keep raw string
        }

        const validCategory =
          item.category === "character" ||
          item.category === "mascot" ||
          item.category === "product" ||
          item.category === "style_dna"
            ? item.category
            : "character";

        assetTokens.push({
          name: item.name,
          type: validCategory,
          visual_dna: visualDnaStr,
          trigger_token: item.name.toLowerCase().replace(/\s+/g, "_"),
        });
      }
    }
  }

  // 3. Assemble director prompt input
  const directorRawInput: GridDirectorRawInput = {
    user_prompt: options.userPrompt,
    reference_image: options.referenceImageUrl,
    anchor_slot: options.anchorSlot ?? 5,
    workflow_preset: options.workflowPreset ?? "cinematic_default",
    custom_preset_slots: customSlots,
    asset_locker_tokens: assetTokens,
    color_lut: options.colorLut ?? "Natural",
    aspect_ratio: options.aspectRatio ?? "16:9",
  };

  const userPrompt = buildGridDirectorPrompt(directorRawInput);

  const completion = await generateStructuredCompletion<GridDirectorOutput>({
    systemPrompt: GRID_DIRECTOR_SYSTEM_PROMPT,
    userPrompt,
    imageUrl: options.referenceImageUrl,
    schema: GridDirectorOutputSchema,
    schemaName: "GridDirectorOutput",
    preferredProvider: extra?.preferredProvider,
    projectId: options.projectId,
    operation: "grid_director_plan",
    fetchFn: extra?.fetchFn,
    model: extra?.model,
  });

  // 4. Preserve anchor reference slot if reference image was provided
  const plan = completion.data;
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
  };
}

export interface TileGenerationOptions {
  preferredProvider?: AIProviderName;
  fetchFn?: typeof fetch;
  mediaStore?: MediaStore;
}

/**
 * Resolves an image payload (data URL, remote URL, local media path) into a Sharp-compatible Buffer.
 */
async function resolveImageBuffer(
  imageUrl: string,
  fetchFn: typeof fetch = fetch,
  mediaStore: MediaStore = getMediaStore()
): Promise<Buffer> {
  if (imageUrl.startsWith("data:")) {
    const commaIdx = imageUrl.indexOf(",");
    if (commaIdx !== -1) {
      const base64Str = imageUrl.slice(commaIdx + 1);
      const rawBuf = Buffer.from(base64Str, "base64");
      return sharp(rawBuf).png().toBuffer();
    }
  }

  if (imageUrl.startsWith("http://") || imageUrl.startsWith("https://")) {
    try {
      const resp = await fetchFn(imageUrl);
      if (resp.ok) {
        const arrayBuf = await resp.arrayBuffer();
        const rawBuf = Buffer.from(arrayBuf);
        return await sharp(rawBuf).png().toBuffer();
      }
    } catch {
      // Fall through to mock buffer if network fetch fails (e.g. offline tests)
    }

    const placeholderSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="100%" height="100%" fill="#1e293b"/><text x="50%" y="50%" fill="#38bdf8" font-size="32" text-anchor="middle">Reference Anchor Image</text></svg>`;
    return await sharp(Buffer.from(placeholderSvg)).png().toBuffer();
  }

  if (imageUrl.startsWith("/media/")) {
    const key = imageUrl.replace(/^\/media\//, "");
    try {
      const fileBuf = await mediaStore.get(key);
      return await sharp(fileBuf).png().toBuffer();
    } catch {
      // Fall through
    }
  }

  try {
    return await sharp(Buffer.from(imageUrl)).png().toBuffer();
  } catch {
    const placeholderSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="100%" height="100%" fill="#1e293b"/></svg>`;
    return await sharp(Buffer.from(placeholderSvg)).png().toBuffer();
  }
}

/**
 * Executes concurrent tile generation across all 9 grid slots, applies LUT grading if requested,
 * saves tiles and 3×3 master contact sheet to media storage, and emits progressive SSE events.
 */
export async function startGridTileGeneration(
  gridId: string,
  options?: TileGenerationOptions
): Promise<void> {
  const grid = await getGridById(gridId);
  if (!grid) {
    throw new Error(`Grid not found: ${gridId}`);
  }

  const mediaStore = options?.mediaStore ?? getMediaStore();
  const fetchFn = options?.fetchFn ?? fetch;
  const dimensions = getDimensionsForAspectRatio(grid.aspectRatio);

  // Check if color LUT should be applied
  const lutName = grid.colorLut?.toLowerCase().replace(/\s+/g, "_") as LutPresetName | undefined;
  const shouldApplyLut =
    lutName &&
    lutName !== "natural" &&
    LUT_PRESET_NAMES.includes(lutName as (typeof LUT_PRESET_NAMES)[number]);
  const lutPreset = shouldApplyLut ? getLutPreset(lutName as LutPresetName, 17) : null;

  try {
    // Generate all 9 tiles concurrently
    const tileBuffersByIndex = new Map<number, Buffer>();

    await Promise.all(
      grid.frames.map(async (frame) => {
        const frameIndex = frame.frameIndex;

        // 1. Emit tile_started
        gridStreamManager.publish(gridId, {
          type: "tile_started",
          gridId,
          frameIndex,
          gridCoordinate: frame.gridCoordinate,
          timestamp: Date.now(),
        });

        let tileBuffer: Buffer;
        let latencyMs = 0;
        let estimatedUsd = 0;
        let assignedSeed: number | undefined = frame.seed ?? undefined;

        // 2. Check if this is the anchor reference slot and a reference image is present
        if (frame.isAnchorReference && grid.referenceImageUrl) {
          tileBuffer = await resolveImageBuffer(grid.referenceImageUrl, fetchFn, mediaStore);
        } else {
          // Generate new tile via AI Provider registry
          const genResult = await executeImageGeneration({
            prompt: frame.generationPrompt,
            negativePrompt: undefined,
            width: dimensions.width,
            height: dimensions.height,
            seed: frame.seed ?? undefined,
            aspectRatio: grid.aspectRatio,
            projectId: grid.projectId,
            preferredProvider: options?.preferredProvider,
            fetchFn,
          });

          tileBuffer = await resolveImageBuffer(genResult.imageUrl, fetchFn, mediaStore);
          latencyMs = genResult.latencyMs;
          estimatedUsd = genResult.estimatedUsd;
          assignedSeed = genResult.seed ?? assignedSeed;
        }

        // 3. Apply color LUT if specified
        if (lutPreset) {
          try {
            tileBuffer = await applyLutToImage(tileBuffer, lutPreset);
          } catch {
            // Keep original buffer if LUT application fails
          }
        }

        // 4. Save tile image into media storage
        const tileKey = `grids/${gridId}/frame_${frameIndex}.webp`;
        const upload = await mediaStore.save(tileKey, tileBuffer, "image/webp");
        tileBuffersByIndex.set(frameIndex, tileBuffer);

        // 5. Update GridFrame in DB
        await updateFrameByGridAndIndex(gridId, frameIndex, {
          imageUrl: upload.url,
          width: dimensions.width,
          height: dimensions.height,
          seed: assignedSeed,
        });

        // 6. Emit tile_completed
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
      })
    );

    // 7. Assemble 3×3 master contact sheet
    const sortedTileBuffers: Buffer[] = [];
    for (let i = 1; i <= 9; i++) {
      const buf = tileBuffersByIndex.get(i);
      if (buf) {
        sortedTileBuffers.push(buf);
      }
    }

    if (sortedTileBuffers.length === 9) {
      const project = await getProjectById(grid.projectId);
      const compositeBuffer = await generateContactSheet(sortedTileBuffers, {
        columns: 3,
        rows: 3,
        format: "webp",
        header: {
          studioBrand: project?.studioBrand || "GRIDFORGE STUDIO V2",
          projectTitle: project?.title || "Master Visual Grid",
          aspectRatio: grid.aspectRatio,
          gridId: grid.id,
        },
        tileAnnotations: grid.frames.map((f) => ({
          slot: f.frameIndex,
          label: `Slot ${f.frameIndex}`,
          shotType: f.shotType,
          focalLength: `${f.focalLengthMm}mm`,
          aperture: f.aperture,
          cameraAngle: `${f.cameraAzimuthDeg}° / ${f.cameraElevationDeg}°`,
        })),
      });

      const compositeKey = `grids/${gridId}/composite.webp`;
      const compositeUpload = await mediaStore.save(compositeKey, compositeBuffer, "image/webp");
      const meta = await sharp(compositeBuffer).metadata();

      await updateGridStatus(gridId, "completed", compositeUpload.url);

      gridStreamManager.publish(gridId, {
        type: "composite_ready",
        gridId,
        compositeGridUrl: compositeUpload.url,
        width: meta.width || dimensions.width * 3,
        height: meta.height || dimensions.height * 3,
      });

      gridStreamManager.publish(gridId, {
        type: "grid_completed",
        gridId,
        status: "completed",
        compositeGridUrl: compositeUpload.url,
        completedAt: new Date().toISOString(),
      });
    } else {
      await updateGridStatus(gridId, "completed");
      gridStreamManager.publish(gridId, {
        type: "grid_completed",
        gridId,
        status: "completed",
        compositeGridUrl: "",
        completedAt: new Date().toISOString(),
      });
    }
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    await updateGridStatus(gridId, "failed");
    gridStreamManager.publish(gridId, {
      type: "error",
      gridId,
      message,
    });
    throw error;
  }
}
