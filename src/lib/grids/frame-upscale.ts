import { randomBytes } from "node:crypto";
import sharp from "sharp";
import { z } from "zod";
import {
  UPSCALE_DIRECTOR_SYSTEM_PROMPT,
  UpscaleDirectorOutput,
  UpscaleDirectorOutputSchema,
  buildUpscaleDirectorPrompt,
} from "@/lib/ai/prompts/upscale-director";
import { assertLlmConfigured, generateStructuredCompletion, LlmProvider } from "@/lib/ai/llm-client";
import { assertImageProviderConfigured, executeTileUpscale } from "@/lib/ai/providers/registry";
import { AIProviderName } from "@/lib/ai/providers/types";
import { getFrameById } from "@/lib/db/repositories/frame-repository";
import { createUpscaledAsset, getUpscaledAssetsByFrame } from "@/lib/db/repositories/upscale-repository";
import { encodeExportImage, ImageMetadataPayload } from "@/lib/media/image-processor";
import { getContentType, getMediaStore, MediaStore } from "@/lib/storage/media-store";
import { aiRequestError } from "./frame-regenerate";
import { gridStreamManager } from "./grid-events";
import { prepareDirectorImage } from "./grid-generator";
import { withFrameExportLock } from "./grid-lock";
import { AssetLoadOptions, loadAssetBytes } from "./image-source";
import { GridRequestError } from "./presets";
import {
  UPSCALE_CONTROLNET_RANGE,
  UPSCALE_DENOISE_RANGE,
  UPSCALE_FORMATS,
  UPSCALE_LONG_EDGE_PX,
  UPSCALE_TIERS,
  UpscaleConfig,
  UpscaleFormat,
  UpscaleTier,
  clampToRange,
  computeUpscaleFactor,
  computeUpscaleTargetSize,
  exportFileName,
  isSameRender,
  isUpscaleStale,
  isUpscaleTier,
  parseUpscaleConfig,
} from "./upscale-plan";

/** Largest picture accepted back from an upscale model (a 4× PNG of a tile can pass the 25 MB default). */
export const UPSCALE_RESULT_MAX_BYTES = 128 * 1024 * 1024;

/** Request body of the upscale route. */
export const UpscaleFrameRequestSchema = z
  .object({
    resolutionTier: z.enum(UPSCALE_TIERS, {
      errorMap: () => ({ message: 'resolutionTier must be "1K", "2K" or "4K"' }),
    }),
    format: z
      .enum(UPSCALE_FORMATS, { errorMap: () => ({ message: 'format must be "png", "jpg" or "webp"' }) })
      .default("png"),
    faceEnhance: z.boolean({ invalid_type_error: "faceEnhance must be true or false" }).default(false),
  })
  .strict();
export type UpscaleFrameRequest = z.input<typeof UpscaleFrameRequestSchema>;

/** One stored export as the API returns it. */
export interface UpscaleDto {
  id: string;
  frameId: string;
  resolutionTier: string;
  format: string;
  faceEnhance: boolean;
  width: number;
  height: number;
  imageUrl: string;
  /** Suggested download name. */
  fileName: string;
  /** True when the tile no longer shows the picture this export was made from. */
  stale: boolean;
  createdAt: string;
}

export interface UpscaleFrameResult {
  /** True when a stored export answered the request and nothing was rendered or encoded. */
  reused: boolean;
  upscale: UpscaleDto;
  /** Present when this request called the providers. */
  meta?: {
    provider: AIProviderName;
    model: string;
    scaleFactor: number;
    latencyMs: number;
    estimatedUsd: number;
    llm: { provider: LlmProvider; model: string; latencyMs: number; estimatedUsd: number };
  };
}

export interface UpscaleFrameOptions extends AssetLoadOptions {
  preferredLlmProvider?: LlmProvider;
  preferredImageProvider?: AIProviderName;
}

type FrameRecord = NonNullable<Awaited<ReturnType<typeof getFrameById>>>;
type UpscaleRow = Awaited<ReturnType<typeof getUpscaledAssetsByFrame>>[number];

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toDto(row: UpscaleRow, frame: Pick<FrameRecord, "frameIndex" | "shotType" | "imageUrl">): UpscaleDto {
  return {
    id: row.id,
    frameId: row.frameId,
    resolutionTier: row.resolutionTier,
    format: row.format,
    faceEnhance: row.faceEnhance,
    width: row.width,
    height: row.height,
    imageUrl: row.imageUrl,
    fileName: exportFileName({
      slot: frame.frameIndex,
      shotType: frame.shotType,
      tier: isUpscaleTier(row.resolutionTier) ? row.resolutionTier : "tile",
      faceEnhance: row.faceEnhance,
      ext: row.format,
    }),
    stale: isUpscaleStale(row.upscaleConfigJson, frame.imageUrl),
    createdAt: row.createdAt.toISOString(),
  };
}

async function loadFrame(frameId: string): Promise<FrameRecord> {
  const frame = await getFrameById(frameId);
  if (!frame) {
    throw new GridRequestError(404, `Frame with ID "${frameId}" not found`);
  }
  return frame;
}

/** The frame's stored exports, newest first. Throws GridRequestError 404 for an unknown frame. */
export async function listFrameUpscales(frameId: string): Promise<UpscaleDto[]> {
  const frame = await loadFrame(frameId);
  const rows = await getUpscaledAssetsByFrame(frameId);
  return rows.map((row) => toDto(row, frame));
}

function metadataFor(
  frame: FrameRecord,
  tier: UpscaleTier,
  faceEnhance: boolean,
  render: Pick<UpscaleConfig, "provider" | "model">
): ImageMetadataPayload {
  return {
    prompt: frame.generationPrompt,
    shotType: frame.shotType,
    lens: frame.lensAndCamera,
    focalLength: frame.focalLengthMm,
    aperture: frame.aperture,
    cameraAzimuth: frame.cameraAzimuthDeg,
    cameraElevation: frame.cameraElevationDeg,
    seed: frame.seed ?? undefined,
    customTags: {
      resolutionTier: tier,
      faceEnhance: String(faceEnhance),
      upscaleProvider: render.provider,
      upscaleModel: render.model,
    },
  };
}

async function removeQuietly(mediaStore: MediaStore, keys: string[]): Promise<void> {
  for (const key of keys) {
    try {
      await mediaStore.delete(key);
    } catch (cleanupError: unknown) {
      console.error(`Could not remove unused upscale file ${key}:`, cleanupError);
    }
  }
}

/**
 * Encodes one delivery format from a render's master, stores the file and writes its row. When the
 * row cannot be written the file (and any key in `alsoRemoveOnFailure`) is removed again.
 */
async function storeExport(
  frame: FrameRecord,
  master: Buffer,
  size: { width: number; height: number },
  tier: UpscaleTier,
  format: UpscaleFormat,
  faceEnhance: boolean,
  config: Omit<UpscaleConfig, "fileKey">,
  mediaStore: MediaStore,
  alsoRemoveOnFailure: string[]
): Promise<UpscaleRow> {
  const fileKey = `upscales/${frame.id}/${config.renderId}/${tier}.${format}`;
  let saved = false;
  try {
    const bytes = await encodeExportImage(master, format, metadataFor(frame, tier, faceEnhance, config));
    const upload = await mediaStore.save(fileKey, bytes, getContentType(fileKey));
    saved = true;
    return await createUpscaledAsset({
      frameId: frame.id,
      resolutionTier: tier,
      format,
      faceEnhance,
      width: size.width,
      height: size.height,
      imageUrl: upload.url,
      upscaleConfigJson: { ...config, fileKey },
    });
  } catch (error: unknown) {
    await removeQuietly(mediaStore, [...(saved ? [fileKey] : []), ...alsoRemoveOnFailure]);
    throw error;
  }
}

/** Asks the Upscale Director (Engine 2) how to render this tile at this tier. */
async function directUpscale(
  frame: FrameRecord,
  tier: UpscaleTier,
  faceEnhance: boolean,
  options: UpscaleFrameOptions | undefined
) {
  const directorImage = await prepareDirectorImage(frame.imageUrl, options);
  return generateStructuredCompletion<UpscaleDirectorOutput>({
    systemPrompt: UPSCALE_DIRECTOR_SYSTEM_PROMPT,
    userPrompt: buildUpscaleDirectorPrompt({
      base_prompt: frame.generationPrompt.trim() || frame.shotType || "Cinematic frame",
      shot_type: frame.shotType || undefined,
      lens_and_camera: frame.lensAndCamera || undefined,
      target_resolution: tier,
      face_enhance: faceEnhance,
    }),
    imageUrl: directorImage,
    schema: UpscaleDirectorOutputSchema,
    schemaName: "UpscaleDirectorOutput",
    preferredProvider: options?.preferredLlmProvider,
    projectId: frame.grid.projectId,
    gridId: frame.gridId,
    operation: "upscale_llm",
    fetchFn: options?.fetchFn,
  });
}

/**
 * Makes a 1K, 2K or 4K export of one tile (task 5.1) and stores it as an `UpscaledAsset` of the
 * frame. The tile itself, its grid, the history and the contact sheet are not changed.
 *
 * A render is "this tile picture, this tier, this face setting". The first request for a render
 * asks the Upscale Director (Engine 2) for prompts and strengths, sends the tile to the upscale
 * model, scales the answer to the exact target size and stores a lossless master. Each requested
 * format is encoded from that master with EXIF and XMP metadata. Asking again for a stored export
 * returns it (`reused`); asking for another format of a stored render encodes it from the master
 * without calling a provider.
 *
 * Requests for the same frame run one after the other; the grid's own lock is not held.
 *
 * Throws GridRequestError: 404 unknown frame, 409 the frame has no picture or its grid is
 * generating, 422 the tile picture cannot be read, 502 the director or the image providers failed
 * (nothing is stored), 503 no provider configured.
 */
export async function upscaleFrame(
  frameId: string,
  rawBody: UpscaleFrameRequest,
  options?: UpscaleFrameOptions
): Promise<UpscaleFrameResult> {
  const body = UpscaleFrameRequestSchema.parse(rawBody);
  const tier = body.resolutionTier;
  const { format, faceEnhance } = body;

  // Fail fast on an unknown frame, before queueing behind another export of it
  await loadFrame(frameId);

  return withFrameExportLock(frameId, async () => {
    const frame = await loadFrame(frameId);
    if (frame.grid.status === "generating" || gridStreamManager.isActive(frame.gridId)) {
      throw new GridRequestError(409, `Grid "${frame.gridId}" is generating; a tile can be upscaled once it is done`);
    }
    if (!frame.imageUrl) {
      throw new GridRequestError(409, `Frame "${frameId}" (slot ${frame.frameIndex}) has no picture to upscale`);
    }

    const mediaStore = options?.mediaStore ?? getMediaStore();
    const render = { sourceImageUrl: frame.imageUrl, tier, faceEnhance };
    const sameRender = (await getUpscaledAssetsByFrame(frameId)).filter((row) => isSameRender(row, render));

    const stored = sameRender.find((row) => row.format === format);
    if (stored) {
      return { reused: true, upscale: toDto(stored, frame) };
    }

    // Another format of a render that is already stored: encode it from the master
    for (const sibling of sameRender) {
      const config = parseUpscaleConfig(sibling.upscaleConfigJson);
      if (!config) continue;
      let master: Buffer;
      try {
        master = await mediaStore.get(config.masterKey);
      } catch (error: unknown) {
        console.error(`Upscale master ${config.masterKey} cannot be read, rendering again:`, error);
        continue;
      }
      const row = await storeExport(
        frame,
        master,
        { width: sibling.width, height: sibling.height },
        tier,
        format,
        faceEnhance,
        config,
        mediaStore,
        []
      );
      return { reused: false, upscale: toDto(row, frame) };
    }

    try {
      assertLlmConfigured();
      assertImageProviderConfigured();
    } catch (error: unknown) {
      throw aiRequestError(error, "Tile upscaling");
    }

    let tileBytes: Buffer;
    let tileWidth: number;
    let tileHeight: number;
    try {
      tileBytes = await loadAssetBytes(frame.imageUrl, options);
      const meta = await sharp(tileBytes).metadata();
      if (!meta.width || !meta.height) throw new Error("the picture has no size");
      tileWidth = meta.width;
      tileHeight = meta.height;
    } catch (error: unknown) {
      throw new GridRequestError(
        422,
        `The picture of frame "${frameId}" could not be read (${errorMessage(error)})`
      );
    }

    const target = computeUpscaleTargetSize(tier, tileWidth, tileHeight);
    const scaleFactor = computeUpscaleFactor(UPSCALE_LONG_EDGE_PX[tier], Math.max(tileWidth, tileHeight));

    let direction: Awaited<ReturnType<typeof directUpscale>>;
    try {
      direction = await directUpscale(frame, tier, faceEnhance, options);
    } catch (error: unknown) {
      throw aiRequestError(error, "Upscale Director");
    }
    const creativity = clampToRange(direction.data.denoise_strength, UPSCALE_DENOISE_RANGE);
    const resemblance = clampToRange(direction.data.controlnet_tile_weight, UPSCALE_CONTROLNET_RANGE);

    let upscaled: Awaited<ReturnType<typeof executeTileUpscale>>;
    try {
      const tilePng = await sharp(tileBytes).png().toBuffer();
      upscaled = await executeTileUpscale({
        imageUrl: `data:image/png;base64,${tilePng.toString("base64")}`,
        scaleFactor,
        resolutionTier: tier,
        faceEnhance,
        prompt: direction.data.enhanced_prompt,
        negativePrompt: direction.data.negative_prompt || undefined,
        creativity,
        resemblance,
        projectId: frame.grid.projectId,
        gridId: frame.gridId,
        fetchFn: options?.fetchFn,
        preferredProvider: options?.preferredImageProvider,
      });
    } catch (error: unknown) {
      throw aiRequestError(error, "Tile upscaling");
    }

    let master: Buffer;
    try {
      const resultBytes = await loadAssetBytes(upscaled.imageUrl, { ...options, maxBytes: UPSCALE_RESULT_MAX_BYTES });
      master = await sharp(resultBytes)
        .rotate()
        .removeAlpha()
        .resize(target.width, target.height, { fit: "fill", kernel: sharp.kernel.lanczos3 })
        .webp({ lossless: true, effort: 2 })
        .toBuffer();
    } catch (error: unknown) {
      throw new GridRequestError(
        502,
        `Tile upscaling failed: the picture returned by ${upscaled.provider} (${upscaled.model}) could not be used (${errorMessage(error)})`
      );
    }

    const renderId = randomBytes(6).toString("hex");
    const masterKey = `upscales/${frame.id}/${renderId}/master.webp`;
    await mediaStore.save(masterKey, master, "image/webp");

    const row = await storeExport(
      frame,
      master,
      target,
      tier,
      format,
      faceEnhance,
      {
        renderId,
        masterKey,
        sourceImageUrl: frame.imageUrl,
        sourceVersion: frame.version,
        scaleFactor,
        provider: upscaled.provider,
        model: upscaled.model,
        creativity,
        resemblance,
        enhancedPrompt: direction.data.enhanced_prompt,
        negativePrompt: direction.data.negative_prompt,
        texturePreservationNotes: direction.data.texture_preservation_notes,
      },
      mediaStore,
      [masterKey]
    );

    return {
      reused: false,
      upscale: toDto(row, frame),
      meta: {
        provider: upscaled.provider,
        model: upscaled.model,
        scaleFactor,
        latencyMs: upscaled.latencyMs,
        estimatedUsd: upscaled.estimatedUsd,
        llm: {
          provider: direction.provider,
          model: direction.model,
          latencyMs: direction.latencyMs,
          estimatedUsd: direction.estimatedUsd,
        },
      },
    };
  });
}
