import { randomBytes, randomInt } from "node:crypto";
import sharp from "sharp";
import { z } from "zod";
import { AIProviderNotConfiguredError } from "@/lib/ai/errors";
import { assertImageProviderConfigured, executeTileInpaint } from "@/lib/ai/providers/registry";
import { AIProviderName } from "@/lib/ai/providers/types";
import { getMediaStore } from "@/lib/storage/media-store";
import { MAX_SEED, aiRequestError, parseLockedStyleAnchor } from "./frame-regenerate";
import {
  GridHistoryOptions,
  GridLayoutFrameDto,
  GridLayoutResult,
  applyLayout,
  loadEditableGrid,
  toFrameSnapshot,
} from "./grid-history";
import { withGridLock } from "./grid-lock";
import { AssetLoadOptions, loadAssetBytes } from "./image-source";
import { GridRequestError } from "./presets";

export const INPAINT_PROMPT_MAX_CHARS = 1000;
export const INPAINT_MASK_BLUR_MAX_PX = 64;
export const INPAINT_MASK_BLUR_DEFAULT_PX = 4;
/** Largest mask file accepted, after base64 decoding. */
export const INPAINT_MASK_MAX_BYTES = 8 * 1024 * 1024;
export const INPAINT_MASK_MIN_SIDE_PX = 8;
export const INPAINT_MASK_MAX_SIDE_PX = 4096;
/** A mask pixel at or above this weight (alpha or luminance, after scaling to the tile) is edited. */
export const INPAINT_MASK_THRESHOLD = 128;

const MASK_DATA_URL_PREFIX = "data:image/png;base64,";
const MASK_DATA_URL_MAX_CHARS = MASK_DATA_URL_PREFIX.length + Math.ceil(INPAINT_MASK_MAX_BYTES / 3) * 4;

/** Request body of the brush-masked inpaint route. */
export const InpaintFrameRequestSchema = z
  .object({
    /** The brush mask as a PNG data URL: painted pixels are opaque (or white when the PNG has no transparency). */
    maskDataUrl: z
      .string()
      .max(MASK_DATA_URL_MAX_CHARS, "maskDataUrl is too large (the mask PNG can be at most 8 MB)")
      .refine((value) => value.startsWith(MASK_DATA_URL_PREFIX), {
        message: "maskDataUrl must be a PNG data URL (data:image/png;base64,...)",
      })
      .refine(
        (value) => {
          const payload = value.slice(MASK_DATA_URL_PREFIX.length);
          return payload.length > 0 && payload.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(payload);
        },
        { message: "maskDataUrl must carry a complete base64 payload" }
      ),
    editPrompt: z
      .string()
      .trim()
      .min(1, "editPrompt must not be empty")
      .max(INPAINT_PROMPT_MAX_CHARS, `editPrompt must be at most ${INPAINT_PROMPT_MAX_CHARS} characters`),
    /** Softens the edge of the mask the image provider sees. The area that may change is not widened. */
    maskBlurPx: z
      .number()
      .int("maskBlurPx must be a whole number of pixels")
      .min(0, `maskBlurPx must be between 0 and ${INPAINT_MASK_BLUR_MAX_PX}`)
      .max(INPAINT_MASK_BLUR_MAX_PX, `maskBlurPx must be between 0 and ${INPAINT_MASK_BLUR_MAX_PX}`)
      .optional(),
    seed: z
      .number()
      .int("seed must be a whole number")
      .min(0, `seed must be between 0 and ${MAX_SEED}`)
      .max(MAX_SEED, `seed must be between 0 and ${MAX_SEED}`)
      .optional(),
    /** The frame the client believes sits in the slot; the request is refused if another one does. */
    expectedFrameId: z.string().min(1).optional(),
  })
  .strict();
export type InpaintFrameRequest = z.infer<typeof InpaintFrameRequestSchema>;

export interface InpaintFrameResult extends GridLayoutResult {
  /** The edited frame as it is stored now. */
  frame: GridLayoutFrameDto;
  mask: {
    /** Size the mask was applied at: the stored tile's pixel size. */
    width: number;
    height: number;
    /** How many tile pixels the mask allowed to change. */
    editedPixels: number;
    /** `editedPixels` as a share of the tile, 0 to 1. */
    coverage: number;
  };
  meta: {
    image: { provider: AIProviderName; model: string; latencyMs: number; estimatedUsd: number; seed: number };
  };
}

export interface InpaintFrameOptions extends GridHistoryOptions {
  preferredImageProvider?: AIProviderName;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function pngDataUrl(bytes: Buffer): string {
  return `${MASK_DATA_URL_PREFIX}${bytes.toString("base64")}`;
}

/** One weight per mask pixel at the mask's own size, 0 (keep) to 255 (edit). */
export interface MaskWeights {
  data: Buffer;
  width: number;
  height: number;
  /** Which channel of the PNG the weights were read from. */
  source: "alpha" | "luminance";
}

/**
 * Reads the edit weights of a mask PNG. A PNG with real transparency (at least one pixel that is
 * not fully opaque) is read by its alpha channel, as a brush canvas exports it; a fully opaque PNG
 * is read by its luminance (white = edit). Throws a 400 for anything that is not a usable PNG.
 */
export async function readMaskWeights(pngBytes: Buffer): Promise<MaskWeights> {
  if (pngBytes.byteLength === 0 || pngBytes.byteLength > INPAINT_MASK_MAX_BYTES) {
    throw new GridRequestError(400, "The mask must be a PNG of at most 8 MB");
  }
  let rgba: { data: Buffer; info: sharp.OutputInfo };
  try {
    const metadata = await sharp(pngBytes).metadata();
    if (metadata.format !== "png") {
      throw new GridRequestError(400, `The mask must be a PNG image, not ${metadata.format ?? "an unknown format"}`);
    }
    const width = metadata.width ?? 0;
    const height = metadata.height ?? 0;
    if (
      width < INPAINT_MASK_MIN_SIDE_PX ||
      height < INPAINT_MASK_MIN_SIDE_PX ||
      width > INPAINT_MASK_MAX_SIDE_PX ||
      height > INPAINT_MASK_MAX_SIDE_PX
    ) {
      throw new GridRequestError(
        400,
        `The mask is ${width}×${height} px; each side must be between ${INPAINT_MASK_MIN_SIDE_PX} and ${INPAINT_MASK_MAX_SIDE_PX} px`
      );
    }
    rgba = await sharp(pngBytes).toColourspace("srgb").ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  } catch (error: unknown) {
    if (error instanceof GridRequestError) throw error;
    throw new GridRequestError(400, `The mask could not be read as a PNG image (${errorMessage(error)})`);
  }

  const { data, info } = rgba;
  if (info.channels !== 4 || data.length !== info.width * info.height * 4) {
    throw new GridRequestError(400, "The mask could not be read as a PNG image (unexpected pixel layout)");
  }
  const pixels = info.width * info.height;
  let transparent = false;
  for (let i = 0; i < pixels; i++) {
    if (data[i * 4 + 3] < 255) {
      transparent = true;
      break;
    }
  }
  const weights = Buffer.alloc(pixels);
  for (let i = 0; i < pixels; i++) {
    const at = i * 4;
    weights[i] = transparent
      ? data[at + 3]
      : Math.round(0.2126 * data[at] + 0.7152 * data[at + 1] + 0.0722 * data[at + 2]);
  }
  return { data: weights, width: info.width, height: info.height, source: transparent ? "alpha" : "luminance" };
}

export interface BinaryMask {
  /** One byte per tile pixel: 255 where the tile may change, 0 where it must not. */
  data: Buffer;
  width: number;
  height: number;
  selected: number;
  source: MaskWeights["source"];
}

/**
 * The hard mask of an edit at tile size: the PNG's weights, stretched to the tile when the sizes
 * differ, then cut at the threshold. Throws a 400 when the PNG is unusable; an empty selection is
 * returned as `selected: 0` for the caller to refuse.
 */
export async function buildBinaryMask(pngBytes: Buffer, width: number, height: number): Promise<BinaryMask> {
  return binariseMaskWeights(await readMaskWeights(pngBytes), width, height);
}

/** Stretches mask weights to the tile size (when they differ) and cuts them at the threshold. */
export async function binariseMaskWeights(weights: MaskWeights, width: number, height: number): Promise<BinaryMask> {
  let scaled = weights.data;
  if (weights.width !== width || weights.height !== height) {
    const resized = await sharp(weights.data, { raw: { width: weights.width, height: weights.height, channels: 1 } })
      .resize(width, height, { fit: "fill", kernel: "cubic" })
      .extractChannel(0)
      .raw()
      .toBuffer({ resolveWithObject: true });
    if (resized.info.channels !== 1 || resized.data.length !== width * height) {
      throw new Error(`Mask resize returned ${resized.info.channels} channels at ${resized.info.width}×${resized.info.height}`);
    }
    scaled = resized.data;
  }
  const data = Buffer.alloc(width * height);
  let selected = 0;
  for (let i = 0; i < data.length; i++) {
    if (scaled[i] >= INPAINT_MASK_THRESHOLD) {
      data[i] = 255;
      selected += 1;
    }
  }
  return { data, width, height, selected, source: weights.source };
}

/**
 * Takes each RGB pixel from `edited` where the mask is set and from `original` everywhere else.
 * All three buffers describe the same width × height; the result is a new buffer.
 */
export function compositeThroughMask(original: Buffer, edited: Buffer, mask: Buffer): Buffer {
  if (original.length !== mask.length * 3 || edited.length !== original.length) {
    throw new Error(
      `compositeThroughMask needs RGB buffers of mask size × 3 (original ${original.length}, edited ${edited.length}, mask ${mask.length})`
    );
  }
  const out = Buffer.from(original);
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] !== 0) {
      const at = i * 3;
      out[at] = edited[at];
      out[at + 1] = edited[at + 1];
      out[at + 2] = edited[at + 2];
    }
  }
  return out;
}

/** Decodes a picture to raw 8-bit sRGB, stretched to the given size when one is given. */
async function decodeRgb(
  bytes: Buffer,
  size?: { width: number; height: number }
): Promise<{ data: Buffer; width: number; height: number }> {
  let pipeline = sharp(bytes).rotate();
  if (size) {
    pipeline = pipeline.resize(size.width, size.height, { fit: "fill" });
  }
  const { data, info } = await pipeline
    .flatten({ background: "#000000" })
    .toColourspace("srgb")
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (info.channels !== 3 || data.length !== info.width * info.height * 3) {
    throw new Error(`decoded to ${info.channels} channels at ${info.width}×${info.height}, expected RGB`);
  }
  return { data, width: info.width, height: info.height };
}

/** The text the fill model gets: the user's edit, then the grid's locked style so the patch matches. */
export function buildInpaintPrompt(editPrompt: string, globalStyleJson: string): string {
  const anchor = parseLockedStyleAnchor(globalStyleJson);
  const style = [anchor?.subject_dna, anchor?.environment_dna, anchor?.lighting_and_lut]
    .map((part) => part?.trim())
    .filter((part): part is string => Boolean(part))
    .join(" ");
  const edit = editPrompt.trim();
  if (!style) return edit;
  return `${edit}${/[.!?]$/.test(edit) ? "" : "."} Match the surrounding image: ${style}`;
}

/**
 * Edits one region of one tile of a completed grid (task 4.2). The image provider repaints the tile
 * through the user's brush mask; the server then takes only the masked pixels from the provider's
 * picture and every other pixel from the stored tile, and stores the result as lossless WebP under a
 * new key. Pixels outside the mask therefore decode to exactly the values they had before, whatever
 * the provider returned. The change is committed through the layout history (`inpaint_tile` entry,
 * re-stitched contact sheet); the frame's prompt, seed and camera values are not changed.
 *
 * The run holds the grid's lock. Any failure before the commit leaves the grid, its frames, history,
 * contact sheet and files as they were.
 *
 * Throws GridRequestError: 400 unusable or empty mask, 404 unknown grid, 409 grid not editable /
 * slot holds another frame / stored tile unreadable, 502 image providers failed or returned an
 * unusable picture, 503 no provider configured.
 */
export async function inpaintGridFrame(
  gridId: string,
  frameIndex: number,
  body: InpaintFrameRequest,
  options?: InpaintFrameOptions
): Promise<InpaintFrameResult> {
  try {
    assertImageProviderConfigured();
  } catch (error: unknown) {
    if (error instanceof AIProviderNotConfiguredError) throw new GridRequestError(503, error.message);
    throw error;
  }

  // The mask is checked before the lock is taken: a bad mask costs no lock and no provider call
  const maskBytes = Buffer.from(body.maskDataUrl.slice(MASK_DATA_URL_PREFIX.length), "base64");
  const maskWeights = await readMaskWeights(maskBytes);
  if (!maskWeights.data.some((weight) => weight >= INPAINT_MASK_THRESHOLD)) {
    throw new GridRequestError(
      400,
      maskWeights.source === "alpha"
        ? "The mask selects nothing: paint the region to edit (painted pixels must be opaque)"
        : "The mask selects nothing: paint the region to edit in white"
    );
  }
  const maskBlurPx = body.maskBlurPx ?? INPAINT_MASK_BLUR_DEFAULT_PX;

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
    const target = toFrameSnapshot(record);

    const mediaStore = options?.mediaStore ?? getMediaStore();
    const loadOptions: AssetLoadOptions = {
      fetchFn: options?.fetchFn,
      mediaStore,
      resolveHost: options?.resolveHost,
    };

    // 1. The stored tile, decoded: the file is the truth for the tile's size
    let original: Awaited<ReturnType<typeof decodeRgb>>;
    try {
      original = await decodeRgb(await loadAssetBytes(target.imageUrl, loadOptions));
    } catch (error: unknown) {
      throw new GridRequestError(
        409,
        `The stored picture of slot ${frameIndex} could not be read, so it cannot be edited (${errorMessage(error)})`
      );
    }
    const { width, height } = original;

    // 2. The hard mask at tile size: the only pixels that may change
    const mask = await binariseMaskWeights(maskWeights, width, height);
    if (mask.selected === 0) {
      throw new GridRequestError(400, "The mask selects nothing once it is scaled to the tile: paint a larger region");
    }

    // 3. Provider inputs at tile size. Only the provider's copy of the mask is softened.
    let providerMask = sharp(mask.data, { raw: { width, height, channels: 1 } });
    if (maskBlurPx > 0) {
      providerMask = providerMask.blur(Math.max(0.3, maskBlurPx / 2));
    }
    const [tilePng, maskPng] = await Promise.all([
      sharp(original.data, { raw: { width, height, channels: 3 } }).png().toBuffer(),
      providerMask.toColourspace("b-w").png().toBuffer(),
    ]);

    const seed = body.seed ?? randomInt(0, MAX_SEED + 1);
    let generated: Awaited<ReturnType<typeof executeTileInpaint>>;
    try {
      generated = await executeTileInpaint({
        imageUrl: pngDataUrl(tilePng),
        maskUrl: pngDataUrl(maskPng),
        prompt: buildInpaintPrompt(body.editPrompt, grid.globalStyleJson),
        seed,
        projectId: grid.projectId,
        gridId: grid.id,
        preferredProvider: options?.preferredImageProvider,
        fetchFn: options?.fetchFn,
      });
    } catch (error: unknown) {
      throw aiRequestError(error, "Tile inpainting");
    }

    // 4. Masked pixels from the provider, every other pixel from the stored tile, stored lossless
    let tileBuffer: Buffer;
    try {
      const edited = await decodeRgb(await loadAssetBytes(generated.imageUrl, loadOptions), { width, height });
      const merged = compositeThroughMask(original.data, edited.data, mask.data);
      tileBuffer = await sharp(merged, { raw: { width, height, channels: 3 } })
        .webp({ lossless: true })
        .toBuffer();
    } catch (error: unknown) {
      throw new GridRequestError(
        502,
        `The image provider's picture for slot ${frameIndex} could not be used (${errorMessage(error)})`
      );
    }

    // 5. New key: tile files are never overwritten, history snapshots point at the old one
    const tileKey = `grids/${gridId}/frame_${target.id}_${randomBytes(6).toString("hex")}.webp`;
    const upload = await mediaStore.save(tileKey, tileBuffer, "image/webp");

    const next = {
      ...target,
      imageUrl: upload.url,
      previousImageUrl: target.imageUrl,
      version: target.version + 1,
      width,
      height,
    };

    let layout: GridLayoutResult;
    try {
      layout = await applyLayout(
        grid,
        {
          actionType: "inpaint_tile",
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
      throw new Error(`Inpainted frame "${target.id}" is missing from the committed layout`);
    }
    return {
      ...layout,
      frame,
      mask: {
        width,
        height,
        editedPixels: mask.selected,
        coverage: mask.selected / (width * height),
      },
      meta: {
        image: {
          provider: generated.provider,
          model: generated.model,
          latencyMs: generated.latencyMs,
          estimatedUsd: generated.estimatedUsd,
          seed,
        },
      },
    };
  });
}
