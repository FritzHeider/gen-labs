import { randomUUID } from "node:crypto";
import sharp from "sharp";
import {
  createAssetLockerItem,
  deleteAssetLockerItem,
  getAssetLockerItemById,
  listAssetLockerItems,
  updateAssetLockerItem,
} from "@/lib/db/repositories/asset-locker-repository";
import { AIProviderEndpointError, AIProviderNotConfiguredError } from "@/lib/ai/errors";
import { assertImageProviderConfigured, executeBackgroundRemoval } from "@/lib/ai/providers/registry";
import { AIProviderName } from "@/lib/ai/providers/types";
import { getMediaStore, MediaStore } from "@/lib/storage/media-store";
import {
  AssetLoadOptions,
  HostResolver,
  UnsafeAssetUrlError,
  loadAssetBytes,
} from "@/lib/grids/image-source";
import {
  AssetCategory,
  AssetDto,
  CreateAssetInput,
  CutoutOutcome,
  UpdateAssetInput,
  defaultsToAutoCutout,
  toAssetDto,
} from "./types";

/** A failure of an asset locker operation that maps directly onto an HTTP status code. */
export class AssetRequestError extends Error {
  public readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "AssetRequestError";
    this.status = status;
  }
}

export interface AssetServiceOptions {
  mediaStore?: MediaStore;
  fetchFn?: typeof fetch;
  /** Hostname resolver used for the public-host check on remote image URLs. */
  resolveHost?: HostResolver;
  preferredProvider?: AIProviderName;
}

const MAX_REFERENCE_EDGE_PX = 2048;
/** Raster formats accepted as an asset reference. SVG is excluded: it is a document, not pixels. */
const ACCEPTED_REFERENCE_FORMATS = new Set(["jpeg", "png", "webp", "gif", "avif", "tiff", "heif"]);

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function referenceKey(assetId: string): string {
  return `assets/${assetId}/reference.webp`;
}

function cutoutKey(assetId: string): string {
  return `assets/${assetId}/cutout.png`;
}

/** Stored files keep one key per asset, so the URL carries a version to defeat stale caches. */
function versioned(url: string): string {
  return `${url}?v=${Date.now().toString(36)}`;
}

function loadOptions(options?: AssetServiceOptions): AssetLoadOptions {
  return {
    fetchFn: options?.fetchFn,
    mediaStore: options?.mediaStore,
    resolveHost: options?.resolveHost,
  };
}

function notFound(assetId: string): AssetRequestError {
  return new AssetRequestError(404, `Asset locker item "${assetId}" not found`);
}

/** Prisma reports "the record to update or delete does not exist" with this code. */
function isRecordGone(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "P2025";
}

/**
 * Writes to an asset row that a concurrent DELETE may have removed since it was read. When the row
 * is gone, the media files this operation wrote for it are removed again (nothing else would ever
 * clean them up) and the caller gets the same 404 as for an asset that never existed.
 */
async function writeRowOrDiscard<T>(
  assetId: string,
  write: () => Promise<T>,
  mediaStore: MediaStore,
  writtenKeys: string[]
): Promise<T> {
  try {
    return await write();
  } catch (error: unknown) {
    if (!isRecordGone(error)) throw error;
    for (const key of writtenKeys) {
      await mediaStore.delete(key);
    }
    throw notFound(assetId);
  }
}

/**
 * Loads a caller-supplied reference image, checks that it really is a raster image, and returns it
 * normalised: EXIF rotation applied, at most 2048px on the long edge, alpha kept, WebP encoded.
 */
async function ingestReferenceImage(
  referenceImageUrl: string,
  options?: AssetServiceOptions
): Promise<{ bytes: Buffer; width: number; height: number }> {
  let raw: Buffer;
  try {
    raw = await loadAssetBytes(referenceImageUrl, loadOptions(options));
  } catch (error: unknown) {
    throw new AssetRequestError(error instanceof UnsafeAssetUrlError ? 400 : 422, errorMessage(error));
  }

  try {
    const metadata = await sharp(raw).metadata();
    if (!metadata.format || !ACCEPTED_REFERENCE_FORMATS.has(metadata.format)) {
      throw new Error(`unsupported image format "${metadata.format ?? "unknown"}"`);
    }
    const { data, info } = await sharp(raw)
      .rotate()
      .resize(MAX_REFERENCE_EDGE_PX, MAX_REFERENCE_EDGE_PX, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 92, alphaQuality: 100 })
      .toBuffer({ resolveWithObject: true });
    return { bytes: data, width: info.width, height: info.height };
  } catch (error: unknown) {
    throw new AssetRequestError(
      422,
      `referenceImageUrl is not a usable image (${errorMessage(error)}); supply a JPEG, PNG, WebP, GIF, AVIF or TIFF`
    );
  }
}

export async function listAssets(category?: AssetCategory): Promise<AssetDto[]> {
  const records = await listAssetLockerItems(category);
  return records.map(toAssetDto);
}

export async function getAsset(assetId: string): Promise<AssetDto> {
  const record = await getAssetLockerItemById(assetId);
  if (!record) throw notFound(assetId);
  return toAssetDto(record);
}

/**
 * Sends the asset's reference image to the background-removal provider, verifies the result is an
 * image with real transparency, stores it as `assets/{id}/cutout.png` and records its URL.
 * On any failure nothing is stored and the asset's existing cutout is left as it was.
 */
export async function removeAssetBackground(
  assetId: string,
  options?: AssetServiceOptions
): Promise<{ asset: AssetDto; cutout: Extract<CutoutOutcome, { status: "completed" }> }> {
  const record = await getAssetLockerItemById(assetId);
  if (!record) throw notFound(assetId);
  try {
    assertImageProviderConfigured();
  } catch (error: unknown) {
    throw new AssetRequestError(503, `Background removal is unavailable: ${errorMessage(error)}`);
  }
  const mediaStore = options?.mediaStore ?? getMediaStore();

  // Providers cannot reach files in our own media store, so those travel inline as a data: URI.
  let providerImageUrl = record.referenceImageUrl;
  if (!/^https:\/\//i.test(record.referenceImageUrl)) {
    let referenceBytes: Buffer;
    try {
      referenceBytes = await loadAssetBytes(record.referenceImageUrl, loadOptions({ ...options, mediaStore }));
    } catch (error: unknown) {
      throw new AssetRequestError(
        422,
        `The reference image of asset "${assetId}" cannot be read (${errorMessage(error)})`
      );
    }
    const format = (await sharp(referenceBytes).metadata()).format ?? "webp";
    providerImageUrl = `data:image/${format};base64,${referenceBytes.toString("base64")}`;
  }

  let result;
  try {
    result = await executeBackgroundRemoval({
      imageUrl: providerImageUrl,
      outputFormat: "png",
      fetchFn: options?.fetchFn,
      preferredProvider: options?.preferredProvider,
    });
  } catch (error: unknown) {
    if (error instanceof AIProviderNotConfiguredError) {
      throw new AssetRequestError(503, `Background removal is unavailable: ${error.message}`);
    }
    if (error instanceof AIProviderEndpointError) {
      throw new AssetRequestError(500, error.message);
    }
    throw new AssetRequestError(502, `Background removal failed: ${errorMessage(error)}`);
  }

  let cutoutPng: Buffer;
  try {
    const resultBytes = await loadAssetBytes(result.cutoutImageUrl, loadOptions({ ...options, mediaStore }));
    const metadata = await sharp(resultBytes).metadata();
    if (!metadata.width || !metadata.height) {
      throw new Error("the result has no pixel dimensions");
    }
    if (!metadata.hasAlpha) {
      throw new Error("the result has no alpha channel");
    }
    const stats = await sharp(resultBytes).stats();
    const alpha = stats.channels[stats.channels.length - 1];
    if (alpha.min >= 255) {
      throw new Error("the result has no transparent pixels");
    }
    cutoutPng = await sharp(resultBytes).png().toBuffer();
  } catch (error: unknown) {
    throw new AssetRequestError(
      502,
      `Background removal provider "${result.provider}" returned an unusable cutout: ${errorMessage(error)}`
    );
  }

  const saved = await mediaStore.save(cutoutKey(assetId), cutoutPng, "image/png");
  const updated = await writeRowOrDiscard(
    assetId,
    () => updateAssetLockerItem(assetId, { cutoutImageUrl: versioned(saved.url) }),
    mediaStore,
    [cutoutKey(assetId)]
  );
  return {
    asset: toAssetDto(updated),
    cutout: { status: "completed", provider: result.provider, model: result.model },
  };
}

/**
 * Creates an asset locker item. The reference image is copied into our media store (the database
 * never holds a `data:` URL), and for subject categories the background is removed straight away.
 * A failed cutout does not undo the asset: it is reported in `cutout` and can be retried.
 */
export async function createAsset(
  input: CreateAssetInput,
  options?: AssetServiceOptions
): Promise<{ asset: AssetDto; cutout: CutoutOutcome }> {
  const mediaStore = options?.mediaStore ?? getMediaStore();
  const reference = await ingestReferenceImage(input.referenceImageUrl, { ...options, mediaStore });

  const assetId = `asset_${randomUUID().replace(/-/g, "")}`;
  const saved = await mediaStore.save(referenceKey(assetId), reference.bytes, "image/webp");

  let asset: AssetDto;
  try {
    const record = await createAssetLockerItem({
      id: assetId,
      name: input.name,
      category: input.category,
      referenceImageUrl: versioned(saved.url),
      lockedVisualDna: input.lockedVisualDna,
    });
    asset = toAssetDto(record);
  } catch (error: unknown) {
    await mediaStore.delete(referenceKey(assetId));
    throw error;
  }

  const wantsCutout = input.autoRemoveBackground ?? defaultsToAutoCutout(input.category);
  if (!wantsCutout) {
    return { asset, cutout: { status: "skipped" } };
  }

  try {
    const removal = await removeAssetBackground(assetId, { ...options, mediaStore });
    return removal;
  } catch (error: unknown) {
    return { asset, cutout: { status: "failed", message: errorMessage(error) } };
  }
}

/** Updates an asset. A new reference image replaces the stored one and invalidates the old cutout. */
export async function updateAsset(
  assetId: string,
  input: UpdateAssetInput,
  options?: AssetServiceOptions
): Promise<AssetDto> {
  const existing = await getAssetLockerItemById(assetId);
  if (!existing) throw notFound(assetId);
  const mediaStore = options?.mediaStore ?? getMediaStore();

  let referenceImageUrl: string | undefined;
  const writtenKeys: string[] = [];
  if (input.referenceImageUrl !== undefined) {
    const reference = await ingestReferenceImage(input.referenceImageUrl, { ...options, mediaStore });
    const saved = await mediaStore.save(referenceKey(assetId), reference.bytes, "image/webp");
    writtenKeys.push(referenceKey(assetId));
    referenceImageUrl = versioned(saved.url);
    await mediaStore.delete(cutoutKey(assetId));
  }

  const updated = await writeRowOrDiscard(
    assetId,
    () =>
      updateAssetLockerItem(assetId, {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.category !== undefined ? { category: input.category } : {}),
        ...(input.lockedVisualDna !== undefined ? { lockedVisualDna: input.lockedVisualDna } : {}),
        ...(referenceImageUrl !== undefined ? { referenceImageUrl, cutoutImageUrl: null } : {}),
      }),
    mediaStore,
    writtenKeys
  );
  return toAssetDto(updated);
}

/** Deletes an asset and its stored media. Grids that used it keep their recorded asset ids. */
export async function deleteAsset(assetId: string, options?: AssetServiceOptions): Promise<void> {
  const existing = await getAssetLockerItemById(assetId);
  if (!existing) throw notFound(assetId);
  const mediaStore = options?.mediaStore ?? getMediaStore();

  // Two DELETEs for the same asset can both pass the lookup above; the loser gets a 404.
  await writeRowOrDiscard(assetId, () => deleteAssetLockerItem(assetId), mediaStore, []);
  await mediaStore.delete(referenceKey(assetId));
  await mediaStore.delete(cutoutKey(assetId));
}
