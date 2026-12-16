/**
 * Pure, browser- and Node-safe helpers for the Multi-Platform Safe-Zone,
 * Draggable Typography & Colorblind Contrast Simulator (Task 9.5).
 * Zero DOM or Node imports so both client components and Vitest unit tests can import directly.
 */

export type PlatformPresetId =
  | "youtube_desktop"
  | "youtube_mobile"
  | "shorts_tiktok"
  | "instagram_reels";

export type VisionFilterId =
  | "normal"
  | "deuteranopia"
  | "protanopia"
  | "grayscale"
  | "low_contrast_mobile";

export type HeadlineBackdropMode = "none" | "pill" | "outline";
export type HeadlineAlign = "left" | "center" | "right";
export type WcagGrade = "AAA" | "AA" | "AA Large" | "Fail";

export interface NormalizedBox {
  /** Left edge in [0, 1] */
  x: number;
  /** Top edge in [0, 1] */
  y: number;
  /** Normalized width in [0, 1] */
  width: number;
  /** Normalized height in [0, 1] */
  height: number;
}

export interface SafeZoneBox extends NormalizedBox {
  id: string;
  label: string;
  severity: "blocked" | "caution";
}

export interface PlatformPresetSpec {
  id: PlatformPresetId;
  label: string;
  shortLabel: string;
  aspectRatioCss: string;
  isVertical: boolean;
  exactCardPx?: { width: number; height: number };
  description: string;
  safeZones: readonly SafeZoneBox[];
}

export interface VisionFilterSpec {
  id: VisionFilterId;
  label: string;
  shortLabel: string;
  description: string;
  /** 4×5 sRGB feColorMatrix coefficients (row-major). */
  matrix: readonly number[];
}

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

export interface HeadlineSnapPreset {
  id: "left_third" | "top_center" | "center" | "upper_right" | "lower_left";
  label: string;
  x: number;
  y: number;
  align: HeadlineAlign;
}

export const HEADLINE_FONT_MIN_PX = 16;
export const HEADLINE_FONT_MAX_PX = 96;
export const HEADLINE_FONT_DEFAULT_PX = 44;
export const HEADLINE_MAX_CHARS = 80;
export const CROP_PAN_DEFAULT_PCT = 50;

export const PLATFORM_PRESETS: Record<PlatformPresetId, PlatformPresetSpec> = {
  youtube_desktop: {
    id: "youtube_desktop",
    label: "YouTube Desktop (16:9)",
    shortLabel: "YT Desktop",
    aspectRatioCss: "16 / 9",
    isVertical: false,
    description: "16:9 browse & watch card with hover action pills and bottom-right timestamp.",
    safeZones: [
      {
        id: "yt_desktop_hover_pills",
        label: "Hover Actions (Watch Later / Queue)",
        x: 0.78,
        y: 0.04,
        width: 0.20,
        height: 0.16,
        severity: "caution",
      },
      {
        id: "yt_desktop_timestamp",
        label: "Duration Timestamp (12:34)",
        x: 0.82,
        y: 0.82,
        width: 0.16,
        height: 0.14,
        severity: "blocked",
      },
    ],
  },
  youtube_mobile: {
    id: "youtube_mobile",
    label: "YouTube Mobile (168×94px)",
    shortLabel: "YT Mobile 168×94",
    aspectRatioCss: "16 / 9",
    isVertical: false,
    exactCardPx: { width: 168, height: 94 },
    description: "Exact 168×94px mobile feed miniature card to verify small-screen legibility.",
    safeZones: [
      {
        id: "yt_mobile_timestamp",
        label: "Mobile Timestamp Pill (12:34)",
        x: 0.72,
        y: 0.76,
        width: 0.25,
        height: 0.20,
        severity: "blocked",
      },
    ],
  },
  shorts_tiktok: {
    id: "shorts_tiktok",
    label: "YouTube Shorts / TikTok (9:16)",
    shortLabel: "Shorts / TikTok",
    aspectRatioCss: "9 / 16",
    isVertical: true,
    description: "9:16 vertical feed with top nav bar, right engagement rail, and bottom caption stack.",
    safeZones: [
      {
        id: "shorts_top_nav",
        label: "Top Status & Nav Bar",
        x: 0.0,
        y: 0.0,
        width: 1.0,
        height: 0.13,
        severity: "blocked",
      },
      {
        id: "shorts_right_rail",
        label: "Right Engagement Rail (Like / Comment / Share)",
        x: 0.78,
        y: 0.36,
        width: 0.22,
        height: 0.44,
        severity: "blocked",
      },
      {
        id: "shorts_bottom_captions",
        label: "Bottom Caption, Title & Audio Bar",
        x: 0.0,
        y: 0.76,
        width: 1.0,
        height: 0.24,
        severity: "blocked",
      },
    ],
  },
  instagram_reels: {
    id: "instagram_reels",
    label: "Instagram Reels (9:16)",
    shortLabel: "IG Reels",
    aspectRatioCss: "9 / 16",
    isVertical: true,
    description: "9:16 Reels frame with top camera/header bar, right action stack, and bottom handle/audio.",
    safeZones: [
      {
        id: "reels_top_header",
        label: "Reels Top Header & Camera",
        x: 0.0,
        y: 0.0,
        width: 1.0,
        height: 0.12,
        severity: "blocked",
      },
      {
        id: "reels_right_rail",
        label: "Reels Action Rail",
        x: 0.80,
        y: 0.42,
        width: 0.20,
        height: 0.38,
        severity: "blocked",
      },
      {
        id: "reels_bottom_meta",
        label: "Creator Handle, Caption & Audio",
        x: 0.0,
        y: 0.78,
        width: 1.0,
        height: 0.22,
        severity: "blocked",
      },
    ],
  },
};

export const PLATFORM_PRESET_ORDER: readonly PlatformPresetId[] = [
  "youtube_desktop",
  "youtube_mobile",
  "shorts_tiktok",
  "instagram_reels",
];

/**
 * 4×5 sRGB color transformation matrices shared identically between SVG `<feColorMatrix>`
 * and pure-TypeScript WCAG contrast simulation.
 */
export const VISION_FILTERS: Record<VisionFilterId, VisionFilterSpec> = {
  normal: {
    id: "normal",
    label: "Normal Vision",
    shortLabel: "Normal",
    description: "Unfiltered full-spectrum sRGB display.",
    matrix: [
      1, 0, 0, 0, 0,
      0, 1, 0, 0, 0,
      0, 0, 1, 0, 0,
      0, 0, 0, 1, 0,
    ],
  },
  deuteranopia: {
    id: "deuteranopia",
    label: "Deuteranopia (Green-Blind)",
    shortLabel: "Deuteranopia",
    description: "Machado 2009 M-cone deficiency simulation (~6% of male viewers); red vs. green hues collapse.",
    matrix: [
      0.367322, 0.860646, -0.227968, 0, 0,
      0.280085, 0.672501, 0.047413, 0, 0,
      -0.01182, 0.04294, 0.968881, 0, 0,
      0, 0, 0, 1, 0,
    ],
  },
  protanopia: {
    id: "protanopia",
    label: "Protanopia (Red-Blind)",
    shortLabel: "Protanopia",
    description: "Machado 2009 L-cone deficiency simulation; darkens deep reds and collapses red-green contrast.",
    matrix: [
      0.152286, 1.052583, -0.204868, 0, 0,
      0.114503, 0.786281, 0.099216, 0, 0,
      -0.003882, -0.048116, 1.051998, 0, 0,
      0, 0, 0, 1, 0,
    ],
  },
  grayscale: {
    id: "grayscale",
    label: "Grayscale Value Check",
    shortLabel: "Grayscale",
    description: "BT.709 luminance isolation to verify silhouette and typography value separation.",
    matrix: [
      0.2126, 0.7152, 0.0722, 0, 0,
      0.2126, 0.7152, 0.0722, 0, 0,
      0.2126, 0.7152, 0.0722, 0, 0,
      0, 0, 0, 1, 0,
    ],
  },
  low_contrast_mobile: {
    id: "low_contrast_mobile",
    label: "Low-Contrast Mobile Screen",
    shortLabel: "Mobile Glare",
    description: "Simulates dimmed brightness + outdoor glare compressing shadow/highlight contrast.",
    matrix: [
      0.55, 0, 0, 0, 0.28,
      0, 0.55, 0, 0, 0.28,
      0, 0, 0.55, 0, 0.28,
      0, 0, 0, 1, 0,
    ],
  },
};

export const VISION_FILTER_ORDER: readonly VisionFilterId[] = [
  "normal",
  "deuteranopia",
  "protanopia",
  "grayscale",
  "low_contrast_mobile",
];

export const HEADLINE_SNAP_PRESETS: readonly HeadlineSnapPreset[] = [
  { id: "left_third", label: "Left Third", x: 0.28, y: 0.36, align: "left" },
  { id: "top_center", label: "Top Safe", x: 0.5, y: 0.22, align: "center" },
  { id: "center", label: "Center", x: 0.5, y: 0.5, align: "center" },
  { id: "upper_right", label: "Upper Right", x: 0.66, y: 0.28, align: "right" },
  { id: "lower_left", label: "Lower Left", x: 0.3, y: 0.66, align: "left" },
];

export const HEADLINE_COLOR_SWATCHES: readonly { hex: string; label: string }[] = [
  { hex: "#FFFFFF", label: "White" },
  { hex: "#FACC15", label: "Yellow" },
  { hex: "#22D3EE", label: "Cyan" },
  { hex: "#EF4444", label: "Red" },
  { hex: "#22C55E", label: "Green" },
  { hex: "#09090B", label: "Black" },
];

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function clampByte(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(Math.min(255, Math.max(0, value)));
}

export function clampHeadlineFontSize(value: number): number {
  if (!Number.isFinite(value)) return HEADLINE_FONT_DEFAULT_PX;
  return Math.round(Math.min(HEADLINE_FONT_MAX_PX, Math.max(HEADLINE_FONT_MIN_PX, value)));
}

export function clampCropPan(value: number): number {
  if (!Number.isFinite(value)) return CROP_PAN_DEFAULT_PCT;
  return Math.round(Math.min(100, Math.max(0, value)));
}

export function clampHeadlinePosition(x: number, y: number): { x: number; y: number } {
  const safeX = Number.isFinite(x) ? Math.min(0.94, Math.max(0.06, x)) : 0.5;
  const safeY = Number.isFinite(y) ? Math.min(0.92, Math.max(0.08, y)) : 0.36;
  return {
    x: Number(safeX.toFixed(4)),
    y: Number(safeY.toFixed(4)),
  };
}

export function parseHexRgb(hex: string): RgbColor | null {
  const cleaned = hex.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    return {
      r: parseInt(cleaned[0] + cleaned[0], 16),
      g: parseInt(cleaned[1] + cleaned[1], 16),
      b: parseInt(cleaned[2] + cleaned[2], 16),
    };
  }
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return {
      r: parseInt(cleaned.slice(0, 2), 16),
      g: parseInt(cleaned.slice(2, 4), 16),
      b: parseInt(cleaned.slice(4, 6), 16),
    };
  }
  return null;
}

export function rgbToHex(rgb: RgbColor): string {
  const toHex = (n: number) => clampByte(n).toString(16).padStart(2, "0").toUpperCase();
  return `#${toHex(rgb.r)}${toHex(rgb.g)}${toHex(rgb.b)}`;
}

/** Applies the active 4×5 sRGB color matrix identically to SVG `<feColorMatrix>`. */
export function applyColorMatrixRgb(rgb: RgbColor, filterId: VisionFilterId): RgbColor {
  const m = VISION_FILTERS[filterId].matrix;
  const r = clamp01(rgb.r / 255);
  const g = clamp01(rgb.g / 255);
  const b = clamp01(rgb.b / 255);
  const a = 1;

  const outR = clamp01(m[0] * r + m[1] * g + m[2] * b + m[3] * a + m[4]);
  const outG = clamp01(m[5] * r + m[6] * g + m[7] * b + m[8] * a + m[9]);
  const outB = clamp01(m[10] * r + m[11] * g + m[12] * b + m[13] * a + m[14]);

  return {
    r: clampByte(outR * 255),
    g: clampByte(outG * 255),
    b: clampByte(outB * 255),
  };
}

/** Alpha-blends a foreground RGBA color over an opaque RGB backdrop. */
export function compositeRgbaOverRgb(fg: RgbColor, alpha: number, bg: RgbColor): RgbColor {
  const a = clamp01(alpha);
  return {
    r: clampByte(fg.r * a + bg.r * (1 - a)),
    g: clampByte(fg.g * a + bg.g * (1 - a)),
    b: clampByte(fg.b * a + bg.b * (1 - a)),
  };
}

/** WCAG 2.x relative luminance in [0, 1] from 8-bit sRGB channels. */
export function srgbRelativeLuminance(rgb: RgbColor): number {
  const linearize = (channel: number): number => {
    const s = clamp01(channel / 255);
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * linearize(rgb.r) + 0.7152 * linearize(rgb.g) + 0.0722 * linearize(rgb.b);
}

/** WCAG 2.x contrast ratio in [1, 21]. */
export function computeWcagContrastRatio(fg: RgbColor, bg: RgbColor): number {
  const l1 = srgbRelativeLuminance(fg);
  const l2 = srgbRelativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

export interface HeadlineWcagEvaluation {
  ratio: number;
  grade: WcagGrade;
  isLargeText: boolean;
  passesAa: boolean;
  passesAaLarge: boolean;
  simulatedTextRgb: RgbColor;
  simulatedBackgroundRgb: RgbColor;
  simulatedTextHex: string;
  simulatedBackgroundHex: string;
}

const DARK_PILL_BACKDROP: RgbColor = { r: 9, g: 9, b: 11 };
const DARK_OUTLINE_BACKDROP: RgbColor = { r: 12, g: 12, b: 16 };

/**
 * Evaluates headline legibility under the selected vision deficiency or low-contrast mobile filter.
 * Bold thumbnail display text >= 19px qualifies as WCAG Large Text (>= 3.0:1 AA Large).
 */
export function evaluateHeadlineWcag(input: {
  textColorHex: string;
  backdropMode: HeadlineBackdropMode;
  backgroundSampleRgb: RgbColor;
  filterId: VisionFilterId;
  fontSizePx: number;
}): HeadlineWcagEvaluation {
  const parsedFg = parseHexRgb(input.textColorHex) ?? { r: 255, g: 255, b: 255 };
  let effectiveBg = input.backgroundSampleRgb;
  if (input.backdropMode === "pill") {
    effectiveBg = compositeRgbaOverRgb(DARK_PILL_BACKDROP, 0.9, input.backgroundSampleRgb);
  } else if (input.backdropMode === "outline") {
    effectiveBg = compositeRgbaOverRgb(DARK_OUTLINE_BACKDROP, 0.68, input.backgroundSampleRgb);
  }

  const simulatedTextRgb = applyColorMatrixRgb(parsedFg, input.filterId);
  const simulatedBackgroundRgb = applyColorMatrixRgb(effectiveBg, input.filterId);
  const ratio = Number(computeWcagContrastRatio(simulatedTextRgb, simulatedBackgroundRgb).toFixed(2));
  const isLargeText = clampHeadlineFontSize(input.fontSizePx) >= 19;

  let grade: WcagGrade = "Fail";
  if (ratio >= 7) {
    grade = "AAA";
  } else if (ratio >= 4.5) {
    grade = "AA";
  } else if (isLargeText && ratio >= 3) {
    grade = "AA Large";
  }

  return {
    ratio,
    grade,
    isLargeText,
    passesAa: ratio >= 4.5,
    passesAaLarge: ratio >= 3,
    simulatedTextRgb,
    simulatedBackgroundRgb,
    simulatedTextHex: rgbToHex(simulatedTextRgb),
    simulatedBackgroundHex: rgbToHex(simulatedBackgroundRgb),
  };
}

/** Suggests the highest-contrast text color + dark pill backdrop for immediate WCAG compliance. */
export function suggestAccessibleTextStyle(
  backgroundSampleRgb: RgbColor,
  filterId: VisionFilterId
): { textColorHex: string; backdropMode: HeadlineBackdropMode } {
  const candidates = ["#FFFFFF", "#FACC15", "#09090B"];
  let bestHex = "#FFFFFF";
  let bestRatio = -1;
  for (const hex of candidates) {
    const evalResult = evaluateHeadlineWcag({
      textColorHex: hex,
      backdropMode: "pill",
      backgroundSampleRgb,
      filterId,
      fontSizePx: HEADLINE_FONT_DEFAULT_PX,
    });
    if (evalResult.ratio > bestRatio) {
      bestRatio = evalResult.ratio;
      bestHex = hex;
    }
  }
  return { textColorHex: bestHex, backdropMode: "pill" };
}

/**
 * Estimates the normalized [0, 1] bounding box of the draggable headline inside the preview stage
 * so safe-zone overlap warnings stay consistent across 16:9 and 9:16 stages.
 */
export function estimateHeadlineBoxNormalized(input: {
  text: string;
  x: number;
  y: number;
  fontSizePx: number;
  uppercase?: boolean;
  isVertical: boolean;
}): NormalizedBox {
  const trimmed = input.text.trim();
  if (!trimmed) {
    return { x: input.x, y: input.y, width: 0, height: 0 };
  }
  const refWidth = input.isVertical ? 360 : 640;
  const refHeight = input.isVertical ? 640 : 360;
  const fontPx = clampHeadlineFontSize(input.fontSizePx) * (input.isVertical ? 0.72 : 1);
  const charScale = input.uppercase ? 0.64 : 0.56;
  const lineLimit = input.isVertical ? 14 : 20;
  const lineCount = Math.max(1, Math.min(3, Math.ceil(trimmed.length / lineLimit)));
  const maxLineChars = Math.min(trimmed.length, lineLimit);

  const boxWidthPx = Math.min(refWidth * 0.86, maxLineChars * fontPx * charScale + 24);
  const boxHeightPx = Math.min(refHeight * 0.6, lineCount * fontPx * 1.18 + 14);

  const normWidth = clamp01(boxWidthPx / refWidth);
  const normHeight = clamp01(boxHeightPx / refHeight);

  // The headline is rendered centred on (x, y) inside an overflow-hidden stage, so any part
  // past an edge is clipped away. Clip all four edges; never shift the box back into the stage.
  const left = clamp01(input.x - normWidth / 2);
  const top = clamp01(input.y - normHeight / 2);
  const right = clamp01(input.x + normWidth / 2);
  const bottom = clamp01(input.y + normHeight / 2);

  return {
    x: left,
    y: top,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}

export function boxesOverlap(a: NormalizedBox, b: NormalizedBox): boolean {
  if (a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) return false;
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

/** Returns all platform UI safe-zone boxes overlapped by the headline bounding box. */
export function detectSafeZoneCollisions(
  headlineBox: NormalizedBox,
  presetId: PlatformPresetId
): SafeZoneBox[] {
  const preset = PLATFORM_PRESETS[presetId];
  return preset.safeZones.filter((zone) => boxesOverlap(headlineBox, zone));
}
