/**
 * Pure, browser-safe helpers for the Tile Inspector and A/B Split-Screen Comparator (Task 9.2).
 * Zero Node imports so client components can import directly.
 */

import { pickBestUpscale, type UpscaleRowLike } from "./upscale-plan";

export function parseVideoHandoffTags(raw: string | string[] | null | undefined): string[] {
  if (!raw) return [];

  let items: unknown[];
  if (Array.isArray(raw)) {
    items = raw;
  } else if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    let parsed: unknown = null;
    if (trimmed.startsWith("[")) {
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        parsed = null;
      }
    }
    if (Array.isArray(parsed)) {
      items = parsed;
    } else {
      items = trimmed.split(",");
    }
  } else {
    return [];
  }

  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of items) {
    if (typeof item !== "string") continue;
    const tag = item.trim();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    result.push(tag);
  }
  return result;
}

export function clampSplitPercent(value: number): number {
  if (!Number.isFinite(value)) return 50;
  return Math.min(100, Math.max(0, value));
}

export function computeSplitPercentFromPointer(
  clientX: number,
  rectLeft: number,
  rectWidth: number
): number {
  if (!Number.isFinite(clientX) || !Number.isFinite(rectLeft) || !Number.isFinite(rectWidth) || rectWidth <= 0) {
    return 50;
  }
  const rawPercent = ((clientX - rectLeft) / rectWidth) * 100;
  return Math.round(clampSplitPercent(rawPercent));
}

export function formatResolutionLabel(
  width?: number | null,
  height?: number | null
): string | null {
  if (
    typeof width !== "number" ||
    typeof height !== "number" ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return null;
  }
  return `${Math.round(width)} × ${Math.round(height)} px`;
}

function formatSignedAngle(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  const normalized = Object.is(rounded, -0) ? 0 : rounded;
  return normalized > 0 ? `+${normalized}` : `${normalized}`;
}

export function formatSphericalRig(
  azimuth?: number | null,
  elevation?: number | null
): string {
  const az = typeof azimuth === "number" && Number.isFinite(azimuth) ? azimuth : 0;
  const el = typeof elevation === "number" && Number.isFinite(elevation) ? elevation : 0;
  return `Az ${formatSignedAngle(az)}° • El ${formatSignedAngle(el)}°`;
}

/** Which two pictures an A/B wipe sets against each other. */
export type TileComparisonKind = "previous" | "upscale";

export interface TileComparison {
  kind: TileComparisonKind;
  /** Shown left of the wipe divider. */
  beforeUrl: string;
  /** Shown right of the wipe divider. */
  afterUrl: string;
  beforeLabel: string;
  afterLabel: string;
}

/** An `UpscaledAsset` row as the grid endpoint lists it; `imageUrl` is the stored export. */
export type UpscaleComparisonRow = UpscaleRowLike & { imageUrl?: unknown };

/** Tiers larger than a tile's own render; a 1K export can be the tile's size and shows no difference. */
const COMPARABLE_UPSCALE_TIERS: readonly string[] = ["2K", "4K"];

/**
 * The A/B wipes a tile offers: "previous" sets the render before the last regenerate / inpaint
 * against the current one, "upscale" sets the current render against its best 2K / 4K export.
 * An export of an older picture of the tile is stale and is never offered.
 */
export function planTileComparisons(
  tile: { imageUrl?: string | null; previousImageUrl?: string | null },
  upscales: readonly UpscaleComparisonRow[] = []
): TileComparison[] {
  const imageUrl = tile.imageUrl;
  if (!imageUrl) return [];

  const comparisons: TileComparison[] = [];
  if (tile.previousImageUrl) {
    comparisons.push({
      kind: "previous",
      beforeUrl: tile.previousImageUrl,
      afterUrl: imageUrl,
      beforeLabel: "Before",
      afterLabel: "After",
    });
  }

  const best = pickBestUpscale(
    upscales.filter(
      (row) =>
        COMPARABLE_UPSCALE_TIERS.includes(row.resolutionTier) &&
        typeof row.imageUrl === "string" &&
        row.imageUrl.length > 0
    ),
    imageUrl
  );
  if (best && typeof best.imageUrl === "string") {
    comparisons.push({
      kind: "upscale",
      beforeUrl: imageUrl,
      afterUrl: best.imageUrl,
      beforeLabel: "Original",
      afterLabel: best.resolutionTier,
    });
  }
  return comparisons;
}

/** The comparison of the wanted kind, or null when the tile does not (or no longer) offer it. */
export function findTileComparison(
  comparisons: readonly TileComparison[],
  kind: TileComparisonKind | null | undefined
): TileComparison | null {
  if (!kind) return null;
  return comparisons.find((comparison) => comparison.kind === kind) ?? null;
}

/**
 * What one press of a tile's single A/B button shows next: closed, then each wipe the tile offers
 * in order, then closed again. A kind the tile no longer offers counts as closed.
 */
export function nextTileComparisonKind(
  comparisons: readonly TileComparison[],
  current: TileComparisonKind | null | undefined
): TileComparisonKind | null {
  const at = current ? comparisons.findIndex((comparison) => comparison.kind === current) : -1;
  return comparisons[at + 1]?.kind ?? null;
}
