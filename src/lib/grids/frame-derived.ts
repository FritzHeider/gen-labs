import sharp from "sharp";
import { z } from "zod";
import {
  assertImageProviderConfigured,
  executeBackgroundRemoval,
  executeDepthEstimation,
} from "@/lib/ai/providers/registry";
import { AIProviderEndpointError } from "@/lib/ai/errors";
import { AIProviderName } from "@/lib/ai/providers/types";
import * as frameRepository from "@/lib/db/repositories/frame-repository";
import { convertDepthMapTo16BitPng, normalizeCutoutPng } from "@/lib/media/derived-images";
import { getMediaStore, MediaStore } from "@/lib/storage/media-store";
import {
  DERIVED_OUTPUTS,
  DerivedOutput,
  derivedFileKey,
  derivedFileName,
  derivedInfoKey,
  isCurrentDerivedUrl,
} from "./derived-plan";
import { aiRequestError } from "./frame-regenerate";
import { gridStreamManager } from "./grid-events";
import { withFrameExportLock, withGridLock } from "./grid-lock";
import { AssetLoadOptions, loadAssetBytes } from "./image-source";
import { GridRequestError } from "./presets";
import { slugifyShotType } from "./upscale-plan";

/** Request body of the depth-and-cutout route. An empty body asks for both outputs. */
export const DepthAndCutoutRequestSchema = z
  .object({
    outputs: z
      .array(
        z.enum(DERIVED_OUTPUTS, { errorMap: () => ({ message: 'outputs may hold "depth" and "cutout" only' }) }),
        { invalid_type_error: "outputs must be a list" }
      )
      .min(1, "outputs must name at least one of \"depth\" and \"cutout\"")
      .max(2, "outputs must name at most two values")
      .refine((outputs) => new Set(outputs).size === outputs.length, {
        message: "outputs must not name a value twice",
      })
      .default([...DERIVED_OUTPUTS]),
  })
  .strict();
export type DepthAndCutoutRequest = z.input<typeof DepthAndCutoutRequestSchema>;

export interface DepthMapDto {
  url: string;
  width: number;
  height: number;
  /** Bits per sample of the stored file: always 16. */
  bitDepth: 16;
  /**
   * Bits per sample of the picture the provider returned, i.e. the real precision of the map
   * (8 means 256 levels inside a 16-bit file). Null when it was not recorded.
   */
  sourceBitDepth: number | null;
  /** Suggested download name. */
  fileName: string;
}

export interface CutoutDto {
  url: string;
  width: number;
  height: number;
  fileName: string;
}

export interface DerivedCallMeta {
  provider: AIProviderName;
  model: string;
  latencyMs: number;
  estimatedUsd: number;
}

export interface FrameDerivedState {
  frameId: string;
  /** The tile picture the outputs below belong to. */
  sourceImageUrl: string;
  depth: DepthMapDto | null;
  cutout: CutoutDto | null;
}

export interface DepthAndCutoutResult extends FrameDerivedState {
  /** True when stored files answered the whole request and no provider was called. */
  reused: boolean;
  /** Present for each output this request had a provider make. */
  meta?: Partial<Record<DerivedOutput, DerivedCallMeta>>;
  /**
   * Set when one requested output failed while the other is stored: the route answers with this
   * status and text, plus the fields above. A retry only makes the missing output.
   */
  failure?: { output: DerivedOutput; status: number; message: string };
}

export interface FrameDerivedOptions extends AssetLoadOptions {
  preferredImageProvider?: AIProviderName;
  /** Test hook: runs after the providers answered and before the frame row is written. */
  beforeColumnWrite?: () => Promise<void>;
}

type FrameRecord = NonNullable<Awaited<ReturnType<typeof frameRepository.getFrameById>>>;

/** What the `{output}.json` file next to a derived picture records. */
interface DerivedInfo {
  width: number;
  height: number;
  sourceBitDepth?: number;
  provider?: string;
  model?: string;
  sourceImageUrl?: string;
  createdAt?: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const OUTPUT_LABEL: Record<DerivedOutput, string> = { depth: "Depth estimation", cutout: "Background removal" };
const COLUMN: Record<DerivedOutput, "depthMapUrl" | "cutoutImageUrl"> = {
  depth: "depthMapUrl",
  cutout: "cutoutImageUrl",
};

async function loadFrame(frameId: string): Promise<FrameRecord> {
  const frame = await frameRepository.getFrameById(frameId);
  if (!frame) {
    throw new GridRequestError(404, `Frame with ID "${frameId}" not found`);
  }
  return frame;
}

async function removeQuietly(mediaStore: MediaStore, keys: string[]): Promise<void> {
  for (const key of keys) {
    try {
      await mediaStore.delete(key);
    } catch (cleanupError: unknown) {
      console.error(`Could not remove unused derived file ${key}:`, cleanupError);
    }
  }
}

/** Size (and, for depth, source precision) of a stored derived file: from its info file, else from the picture. */
async function readInfo(
  mediaStore: MediaStore,
  frameId: string,
  imageUrl: string,
  output: DerivedOutput
): Promise<DerivedInfo | null> {
  try {
    const raw: unknown = JSON.parse((await mediaStore.get(derivedInfoKey(frameId, imageUrl, output))).toString("utf8"));
    if (raw && typeof raw === "object") {
      const info = raw as Record<string, unknown>;
      if (typeof info.width === "number" && typeof info.height === "number") {
        return {
          width: info.width,
          height: info.height,
          sourceBitDepth: typeof info.sourceBitDepth === "number" ? info.sourceBitDepth : undefined,
        };
      }
    }
  } catch {
    // No readable info file: measure the picture itself below
  }
  try {
    const meta = await sharp(await mediaStore.get(derivedFileKey(frameId, imageUrl, output))).metadata();
    if (meta.width && meta.height) return { width: meta.width, height: meta.height };
  } catch {
    // The picture is gone or unreadable
  }
  return null;
}

function toDepthDto(frame: FrameRecord, url: string, info: DerivedInfo): DepthMapDto {
  return {
    url,
    width: info.width,
    height: info.height,
    bitDepth: 16,
    sourceBitDepth: info.sourceBitDepth ?? null,
    fileName: derivedFileName(frame.frameIndex, slugifyShotType(frame.shotType), "depth"),
  };
}

function toCutoutDto(frame: FrameRecord, url: string, info: DerivedInfo): CutoutDto {
  return {
    url,
    width: info.width,
    height: info.height,
    fileName: derivedFileName(frame.frameIndex, slugifyShotType(frame.shotType), "cutout"),
  };
}

/** The depth map and cutout the frame's columns name for the picture it shows now. */
async function currentState(frame: FrameRecord, mediaStore: MediaStore): Promise<FrameDerivedState> {
  const state: FrameDerivedState = { frameId: frame.id, sourceImageUrl: frame.imageUrl, depth: null, cutout: null };
  if (isCurrentDerivedUrl(frame.depthMapUrl, frame.id, frame.imageUrl, "depth")) {
    const info = await readInfo(mediaStore, frame.id, frame.imageUrl, "depth");
    if (info) state.depth = toDepthDto(frame, frame.depthMapUrl, info);
  }
  if (isCurrentDerivedUrl(frame.cutoutImageUrl, frame.id, frame.imageUrl, "cutout")) {
    const info = await readInfo(mediaStore, frame.id, frame.imageUrl, "cutout");
    if (info) state.cutout = toCutoutDto(frame, frame.cutoutImageUrl, info);
  }
  return state;
}

/**
 * The depth map and cutout of the picture a frame shows now (null for one that was not made).
 * Throws GridRequestError 404 for an unknown frame.
 */
export async function getFrameDerived(frameId: string, options?: FrameDerivedOptions): Promise<FrameDerivedState> {
  const frame = await loadFrame(frameId);
  return currentState(frame, options?.mediaStore ?? getMediaStore());
}

function providerError(error: unknown, output: DerivedOutput): GridRequestError {
  const mapped = aiRequestError(error, OUTPUT_LABEL[output]);
  if (mapped instanceof GridRequestError) return mapped;
  if (error instanceof AIProviderEndpointError) return new GridRequestError(500, error.message);
  return new GridRequestError(502, `${OUTPUT_LABEL[output]} failed: ${errorMessage(error)}`);
}

interface MadeOutput {
  output: DerivedOutput;
  url: string;
  info: DerivedInfo;
  meta: DerivedCallMeta;
  /** Keys written for this output by this request. */
  keys: string[];
}

/** Calls the provider for one output, converts its answer and stores the file with its info file. */
async function makeOutput(
  output: DerivedOutput,
  frame: FrameRecord,
  tile: { dataUrl: string; width: number; height: number },
  mediaStore: MediaStore,
  options: FrameDerivedOptions | undefined
): Promise<MadeOutput> {
  const call = {
    imageUrl: tile.dataUrl,
    outputFormat: "png" as const,
    projectId: frame.grid.projectId,
    gridId: frame.gridId,
    fetchFn: options?.fetchFn,
    preferredProvider: options?.preferredImageProvider,
  };
  const size = { width: tile.width, height: tile.height };

  let resultUrl: string;
  let meta: DerivedCallMeta;
  try {
    if (output === "depth") {
      const result = await executeDepthEstimation(call);
      resultUrl = result.depthMapUrl;
      meta = { provider: result.provider, model: result.model, latencyMs: result.latencyMs, estimatedUsd: result.estimatedUsd };
    } else {
      const result = await executeBackgroundRemoval(call);
      resultUrl = result.cutoutImageUrl;
      meta = { provider: result.provider, model: result.model, latencyMs: result.latencyMs, estimatedUsd: result.estimatedUsd };
    }
  } catch (error: unknown) {
    throw providerError(error, output);
  }

  let png: Buffer;
  let info: DerivedInfo;
  try {
    const resultBytes = await loadAssetBytes(resultUrl, options);
    if (output === "depth") {
      const depth = await convertDepthMapTo16BitPng(resultBytes, size);
      png = depth.png;
      info = { width: depth.width, height: depth.height, sourceBitDepth: depth.sourceBitDepth };
    } else {
      const cutout = await normalizeCutoutPng(resultBytes, size);
      png = cutout.png;
      info = { width: cutout.width, height: cutout.height };
    }
  } catch (error: unknown) {
    throw new GridRequestError(
      502,
      `${OUTPUT_LABEL[output]} failed: the picture returned by ${meta.provider} (${meta.model}) could not be used (${errorMessage(error)})`
    );
  }

  const fileKey = derivedFileKey(frame.id, frame.imageUrl, output);
  const infoKey = derivedInfoKey(frame.id, frame.imageUrl, output);
  const keys: string[] = [];
  try {
    const upload = await mediaStore.save(fileKey, png, "image/png");
    keys.push(fileKey);
    const record: DerivedInfo = {
      ...info,
      provider: meta.provider,
      model: meta.model,
      sourceImageUrl: frame.imageUrl,
      createdAt: new Date().toISOString(),
    };
    await mediaStore.save(infoKey, Buffer.from(JSON.stringify(record), "utf8"), "application/json");
    keys.push(infoKey);
    return { output, url: upload.url, info, meta, keys };
  } catch (error: unknown) {
    await removeQuietly(mediaStore, keys);
    throw error;
  }
}

/**
 * Makes the depth map and / or the transparent cutout of one tile (task 5.2) and records them in
 * the frame's `depthMapUrl` / `cutoutImageUrl`. The tile, its grid's layout, the history and the
 * contact sheet are not changed.
 *
 * Each output belongs to the picture the tile shows (see `derived-plan.ts`). An output already
 * stored for that picture is returned without a provider call. The depth map is stored as a
 * single-channel 16-bit PNG, the cutout as an RGBA PNG, both at the tile's size.
 *
 * Requests for the same frame run one after the other. The providers are called without holding
 * the grid's lock; the frame row is then written in a short step under that lock, which checks the
 * tile still shows the picture the files were made from.
 *
 * When one output fails and the other is stored, the result carries `failure` (the route answers
 * with its status). Throws GridRequestError: 404 unknown frame; 409 the frame has no picture, its
 * grid is generating, or the tile's picture changed while the providers worked; 422 the tile
 * picture cannot be read; 502 the providers failed or returned an unusable picture and nothing is
 * stored for this request; 503 no provider configured.
 */
export async function extractDepthAndCutout(
  frameId: string,
  rawBody: DepthAndCutoutRequest = {},
  options?: FrameDerivedOptions
): Promise<DepthAndCutoutResult> {
  const { outputs } = DepthAndCutoutRequestSchema.parse(rawBody);

  // Fail fast on an unknown frame, before queueing behind another request for it
  await loadFrame(frameId);

  return withFrameExportLock(frameId, async () => {
    const frame = await loadFrame(frameId);
    if (frame.grid.status === "generating" || gridStreamManager.isActive(frame.gridId)) {
      throw new GridRequestError(
        409,
        `Grid "${frame.gridId}" is generating; depth and cutout can be made once it is done`
      );
    }
    if (!frame.imageUrl) {
      throw new GridRequestError(409, `Frame "${frameId}" (slot ${frame.frameIndex}) has no picture yet`);
    }

    const mediaStore = options?.mediaStore ?? getMediaStore();
    const sourceImageUrl = frame.imageUrl;

    // Outputs already stored for this picture are reused; a column that lost its URL is repaired
    const stored: Partial<Record<DerivedOutput, { url: string; info: DerivedInfo }>> = {};
    const toMake: DerivedOutput[] = [];
    for (const output of outputs) {
      const key = derivedFileKey(frame.id, sourceImageUrl, output);
      const info = (await mediaStore.exists(key)) ? await readInfo(mediaStore, frame.id, sourceImageUrl, output) : null;
      if (info) stored[output] = { url: mediaStore.getUrl(key), info };
      else toMake.push(output);
    }

    const made: MadeOutput[] = [];
    const failures: Array<{ output: DerivedOutput; error: unknown }> = [];
    if (toMake.length > 0) {
      try {
        assertImageProviderConfigured();
      } catch (error: unknown) {
        throw aiRequestError(error, "Depth and cutout extraction");
      }

      let tile: { dataUrl: string; width: number; height: number };
      try {
        const tileBytes = await loadAssetBytes(sourceImageUrl, options);
        const meta = await sharp(tileBytes).metadata();
        if (!meta.width || !meta.height) throw new Error("the picture has no size");
        const tilePng = await sharp(tileBytes).png().toBuffer();
        tile = {
          dataUrl: `data:image/png;base64,${tilePng.toString("base64")}`,
          width: meta.width,
          height: meta.height,
        };
      } catch (error: unknown) {
        throw new GridRequestError(
          422,
          `The picture of frame "${frameId}" could not be read (${errorMessage(error)})`
        );
      }

      const settled = await Promise.allSettled(
        toMake.map((output) => makeOutput(output, frame, tile, mediaStore, options))
      );
      settled.forEach((outcome, idx) => {
        if (outcome.status === "fulfilled") made.push(outcome.value);
        else failures.push({ output: toMake[idx], error: outcome.reason });
      });
    }
    const writtenKeys = made.flatMap((item) => item.keys);

    const columns: { depthMapUrl?: string; cutoutImageUrl?: string } = {};
    for (const output of outputs) {
      const url = made.find((item) => item.output === output)?.url ?? stored[output]?.url;
      if (url && frame[COLUMN[output]] !== url) columns[COLUMN[output]] = url;
    }

    await options?.beforeColumnWrite?.();

    let after: FrameRecord;
    try {
      after = await withGridLock(frame.gridId, async () => {
        const latest = await loadFrame(frameId);
        if (latest.imageUrl !== sourceImageUrl) {
          // The files stay: they belong to the earlier picture and are found again if it is restored
          throw new GridRequestError(
            409,
            `The picture of frame "${frameId}" changed while its depth map and cutout were being made; run the request again for the new picture`
          );
        }
        if (Object.keys(columns).length === 0) return latest;
        await frameRepository.updateFrame(frameId, columns);
        return { ...latest, ...columns };
      });
    } catch (error: unknown) {
      if (!(error instanceof GridRequestError && error.status === 409)) {
        await removeQuietly(mediaStore, writtenKeys);
      }
      throw error;
    }

    if (failures.length > 0 && made.length === 0 && Object.keys(stored).length === 0) {
      const first = failures[0].error;
      throw first instanceof GridRequestError ? first : new GridRequestError(502, errorMessage(first));
    }

    const result: DepthAndCutoutResult = {
      reused: made.length === 0 && failures.length === 0,
      ...(await currentState(after, mediaStore)),
    };
    if (made.length > 0) {
      result.meta = Object.fromEntries(made.map((item) => [item.output, item.meta]));
    }
    if (failures.length > 0) {
      const { output, error } = failures[0];
      if (!(error instanceof GridRequestError)) {
        console.error(`${OUTPUT_LABEL[output]} of frame ${frameId} failed:`, error);
      }
      result.failure = {
        output,
        status: error instanceof GridRequestError ? error.status : 500,
        message:
          error instanceof GridRequestError
            ? error.message
            : `${OUTPUT_LABEL[output]} failed because of a server error`,
      };
    }
    return result;
  });
}
