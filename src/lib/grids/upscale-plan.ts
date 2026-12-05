/**
 * Rules of the upscale exports (task 5.1) that the server and the canvas share: tiers, target sizes,
 * the scale factor asked of the provider, which stored export belongs to which picture, and file
 * names. Nothing in this file touches the database, the storage or an image library, so the client
 * bundle can import it.
 */

export const UPSCALE_TIERS = ["1K", "2K", "4K"] as const;
export type UpscaleTier = (typeof UPSCALE_TIERS)[number];

export const UPSCALE_FORMATS = ["png", "jpg", "webp"] as const;
export type UpscaleFormat = (typeof UPSCALE_FORMATS)[number];

/** Long edge of each tier in pixels (spec 02, Engine 2: 1920×1080, 2560×1440, 3840×2160 at 16:9). */
export const UPSCALE_LONG_EDGE_PX: Record<UpscaleTier, number> = { "1K": 1920, "2K": 2560, "4K": 3840 };

/** Largest factor the upscale models are asked for in one call. */
export const UPSCALE_MAX_FACTOR = 4;

/** Engine 2 ranges (spec 02): values outside them are pulled to the nearest bound. */
export const UPSCALE_DENOISE_RANGE = { min: 0.2, max: 0.45 } as const;
export const UPSCALE_CONTROLNET_RANGE = { min: 0.8, max: 1 } as const;

export function isUpscaleTier(value: unknown): value is UpscaleTier {
  return typeof value === "string" && (UPSCALE_TIERS as readonly string[]).includes(value);
}

export function isUpscaleFormat(value: unknown): value is UpscaleFormat {
  return typeof value === "string" && (UPSCALE_FORMATS as readonly string[]).includes(value);
}

export function clampToRange(value: number, range: { min: number; max: number }): number {
  if (!Number.isFinite(value)) return range.min;
  return Math.min(range.max, Math.max(range.min, value));
}

function roundToEven(value: number): number {
  return Math.max(2, Math.round(value / 2) * 2);
}

/**
 * Pixel size of an export: the long edge is the tier's, the short edge follows the tile's own
 * aspect ratio and is rounded to an even number (video encoders need even sides).
 */
export function computeUpscaleTargetSize(
  tier: UpscaleTier,
  tileWidth: number,
  tileHeight: number
): { width: number; height: number } {
  if (!(tileWidth > 0) || !(tileHeight > 0)) {
    throw new Error(`Cannot size an upscale of a ${tileWidth}×${tileHeight} tile`);
  }
  const longEdge = UPSCALE_LONG_EDGE_PX[tier];
  if (tileWidth >= tileHeight) {
    return { width: longEdge, height: roundToEven((longEdge * tileHeight) / tileWidth) };
  }
  return { width: roundToEven((longEdge * tileWidth) / tileHeight), height: longEdge };
}

/** The whole-number factor the provider is asked for: enough to reach the target, at most 4, at least 1. */
export function computeUpscaleFactor(targetLongEdge: number, tileLongEdge: number): number {
  if (!(tileLongEdge > 0)) return UPSCALE_MAX_FACTOR;
  return Math.min(UPSCALE_MAX_FACTOR, Math.max(1, Math.ceil(targetLongEdge / tileLongEdge)));
}

/** What `UpscaledAsset.upscaleConfigJson` holds for an export written by the upscale service. */
export interface UpscaleConfig {
  /** Names the provider render the file was encoded from; exports of one render share a master. */
  renderId: string;
  /** Storage key of the render's lossless master. */
  masterKey: string;
  /** Storage key of this export's own file. */
  fileKey: string;
  /** The tile picture the render was made from. */
  sourceImageUrl: string;
  sourceVersion: number;
  scaleFactor: number;
  provider: string;
  model: string;
  creativity: number;
  resemblance: number;
  enhancedPrompt: string;
  negativePrompt: string;
  texturePreservationNotes: string;
}

/** Reads a stored config; null when the row was not written by the upscale service. */
export function parseUpscaleConfig(json: string | null | undefined): UpscaleConfig | null {
  if (!json) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const text = (key: string) => (typeof value[key] === "string" ? (value[key] as string) : "");
  const number = (key: string, fallback: number) =>
    typeof value[key] === "number" && Number.isFinite(value[key]) ? (value[key] as number) : fallback;
  if (!text("renderId") || !text("masterKey") || !text("sourceImageUrl")) return null;
  return {
    renderId: text("renderId"),
    masterKey: text("masterKey"),
    fileKey: text("fileKey"),
    sourceImageUrl: text("sourceImageUrl"),
    sourceVersion: number("sourceVersion", 1),
    scaleFactor: number("scaleFactor", 1),
    provider: text("provider"),
    model: text("model"),
    creativity: number("creativity", UPSCALE_DENOISE_RANGE.min),
    resemblance: number("resemblance", UPSCALE_CONTROLNET_RANGE.max),
    enhancedPrompt: text("enhancedPrompt"),
    negativePrompt: text("negativePrompt"),
    texturePreservationNotes: text("texturePreservationNotes"),
  };
}

/**
 * An export is stale when the tile no longer shows the picture it was made from (the tile was
 * regenerated or inpainted since). Restoring the old picture from history makes it current again.
 */
export function isUpscaleStale(upscaleConfigJson: string | null | undefined, frameImageUrl: string): boolean {
  const config = parseUpscaleConfig(upscaleConfigJson);
  return !config || config.sourceImageUrl !== frameImageUrl;
}

/** The fields of an `UpscaledAsset` row the rules below read. */
export interface UpscaleRowLike {
  resolutionTier: string;
  format: string;
  faceEnhance: boolean;
  upscaleConfigJson: string;
  createdAt: Date | string;
}

/** True when the row is an export of the render "this picture, this tier, this face setting". */
export function isSameRender(
  row: UpscaleRowLike,
  render: { sourceImageUrl: string; tier: UpscaleTier; faceEnhance: boolean }
): boolean {
  return (
    row.resolutionTier === render.tier &&
    row.faceEnhance === render.faceEnhance &&
    !isUpscaleStale(row.upscaleConfigJson, render.sourceImageUrl)
  );
}

const FORMAT_PREFERENCE: Record<string, number> = { png: 0, webp: 1, jpg: 2 };

function timeOf(value: Date | string): number {
  const time = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(time) ? time : 0;
}

/**
 * The export that stands for a tile in a "best" download and on the tile's badge: among the
 * current (not stale) ones the highest tier, then PNG before WebP before JPEG, then the newest.
 */
export function pickBestUpscale<T extends UpscaleRowLike>(rows: readonly T[], frameImageUrl: string): T | null {
  const current = rows.filter(
    (row) => isUpscaleTier(row.resolutionTier) && !isUpscaleStale(row.upscaleConfigJson, frameImageUrl)
  );
  if (current.length === 0) return null;
  return [...current].sort((a, b) => {
    const tier =
      UPSCALE_LONG_EDGE_PX[b.resolutionTier as UpscaleTier] - UPSCALE_LONG_EDGE_PX[a.resolutionTier as UpscaleTier];
    if (tier !== 0) return tier;
    const format = (FORMAT_PREFERENCE[a.format] ?? 9) - (FORMAT_PREFERENCE[b.format] ?? 9);
    if (format !== 0) return format;
    return timeOf(b.createdAt) - timeOf(a.createdAt);
  })[0];
}

/** Lower-case ASCII words joined by "-", at most 40 characters; "frame" when nothing usable is left. */
export function slugifyShotType(shotType: string | null | undefined): string {
  const slug = (shotType ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return slug || "frame";
}

/**
 * Download name of one picture: `{slot, 2 digits}_{shot type}_{tier or "tile"}[_face].{ext}`,
 * e.g. `05_signature-hero-close-up_4K_face.png`.
 */
export function exportFileName(entry: {
  slot: number;
  shotType: string | null | undefined;
  tier: UpscaleTier | "tile";
  faceEnhance?: boolean;
  ext: string;
}): string {
  const slot = String(Math.max(0, Math.trunc(entry.slot))).padStart(2, "0");
  const ext = entry.ext.replace(/^\./, "").toLowerCase();
  return `${slot}_${slugifyShotType(entry.shotType)}_${entry.tier}${entry.faceEnhance ? "_face" : ""}.${ext}`;
}
