/**
 * Pure, browser-safe helpers for the Tile Inspector and A/B Split-Screen Comparator (Task 9.2).
 * Zero Node imports so client components can import directly.
 */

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
