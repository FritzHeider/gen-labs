import { UpscaleRowLike, UpscaleTier, exportFileName, isUpscaleTier } from "./upscale-plan";

/** Frame rate of every Ken Burns animatic and NLE timeline export. */
export const ANIMATIC_FPS = 24;
/** Default duration per frame in seconds (60 frames = 00:00:02:12 at 24fps). */
export const DEFAULT_ANIMATIC_FRAME_SECONDS = 2.5;
export const MIN_FRAME_SECONDS = 0.5;
export const MAX_FRAME_SECONDS = 15;

export const KEN_BURNS_MOTIONS = [
  "auto",
  "push_in",
  "pull_back",
  "pan_left",
  "pan_right",
  "tilt_up",
  "tilt_down",
  "static",
] as const;

export type KenBurnsMotion = (typeof KEN_BURNS_MOTIONS)[number];
export type ResolvedKenBurnsMotion = Exclude<KenBurnsMotion, "auto">;

export const ANIMATIC_RESOLUTIONS = ["720p", "1080p"] as const;
export type AnimaticResolution = (typeof ANIMATIC_RESOLUTIONS)[number];

export const NLE_FORMATS = ["edl", "fcpxml"] as const;
export type NleFormat = (typeof NLE_FORMATS)[number];

export const NLE_MEDIA_SOURCES = ["tiles", "best"] as const;
export type NleMediaSource = (typeof NLE_MEDIA_SOURCES)[number];

export const KEN_BURNS_MOTION_LABELS: Record<KenBurnsMotion, string> = {
  auto: "Auto (from Motion Cue)",
  push_in: "Push In (Zoom In)",
  pull_back: "Pull Back (Zoom Out)",
  pan_left: "Pan Left",
  pan_right: "Pan Right",
  tilt_up: "Tilt Up",
  tilt_down: "Tilt Down",
  static: "Static Hold",
};

/**
 * Quantizes a duration in seconds to an exact integer frame count at 24fps (minimum 12 frames = 0.5s)
 * so MP4 frame counts, CMX 3600 EDL timecodes, and FCPXML 100/2400s ticks match frame-for-frame.
 */
export function quantizeDurationToFrames(seconds: number): number {
  if (!Number.isFinite(seconds)) {
    return Math.round(DEFAULT_ANIMATIC_FRAME_SECONDS * ANIMATIC_FPS);
  }
  const clamped = Math.min(MAX_FRAME_SECONDS, Math.max(MIN_FRAME_SECONDS, seconds));
  return Math.max(12, Math.round(clamped * ANIMATIC_FPS));
}

/**
 * Maps a requested Ken Burns preset (or `"auto"`) + optional `animaticMotionCue` string
 * to a concrete motion preset.
 */
export function resolveKenBurnsMotion(
  requested: KenBurnsMotion,
  cue?: string | null
): ResolvedKenBurnsMotion {
  if (requested !== "auto") {
    return requested;
  }
  const text = (cue ?? "").trim();
  if (!text) return "push_in";

  if (/pull[\s_-]*back|zoom[\s_-]*out|recede/i.test(text)) return "pull_back";
  if (/pan[\s_-]*left|track[\s_-]*left|dolly[\s_-]*left/i.test(text)) return "pan_left";
  if (/pan[\s_-]*right|track[\s_-]*right|dolly[\s_-]*right|whip/i.test(text)) return "pan_right";
  if (/tilt[\s_-]*up|pedestal[\s_-]*up|boom[\s_-]*up|crane[\s_-]*up|rise/i.test(text)) return "tilt_up";
  if (/tilt[\s_-]*down|pedestal[\s_-]*down|crane[\s_-]*descent|descend|drop/i.test(text)) return "tilt_down";
  if (/static|hold|freeze|lock/i.test(text)) return "static";
  return "push_in";
}

/** Formats a non-negative 24fps frame count as CMX 3600 non-drop-frame timecode (`HH:MM:SS:FF`). */
export function formatTimecode24(totalFrames: number): string {
  const safe = Number.isFinite(totalFrames) ? Math.max(0, Math.floor(totalFrames)) : 0;
  const ff = safe % ANIMATIC_FPS;
  const totalSeconds = Math.floor(safe / ANIMATIC_FPS);
  const ss = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const mm = totalMinutes % 60;
  const hh = Math.floor(totalMinutes / 60);
  return [hh, mm, ss, ff].map((part) => String(part).padStart(2, "0")).join(":");
}

/** Formats a 24fps frame count in FCPXML rational seconds aligned to `frameDuration="100/2400s"`. */
export function formatFcpxmlTime(totalFrames: number): string {
  const safe = Number.isFinite(totalFrames) ? Math.max(0, Math.floor(totalFrames)) : 0;
  return safe === 0 ? "0s" : `${safe * 100}/2400s`;
}

/** Escapes XML special characters and removes invalid XML 1.0 control bytes. */
export function escapeXml(value: string): string {
  return value
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Strips newlines and control characters for single-line CMX 3600 EDL headers and comments. */
export function sanitizeEdlText(value: string): string {
  return value
    .replace(/[\r\n\t\x00-\x1F\x7F]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function shotSlugUnderscore(shotType: string | null | undefined): string {
  const cleaned = (shotType ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48)
    .replace(/_+$/g, "");
  return cleaned || "Shot";
}

function extensionFromUrl(url: string): string {
  const pathPart = url.split(/[?#]/)[0] ?? "";
  const match = pathPart.match(/\.([a-z0-9]{2,5})$/i);
  if (!match) return "webp";
  const ext = match[1].toLowerCase();
  return ext === "jpeg" ? "jpg" : ext;
}

/**
 * Generates an NLE-friendly clip filename for a storyboard frame.
 * When `bestUpscale` is provided (from `mediaSource="best"`), uses the upscale export naming convention;
 * otherwise builds `Frame_01_<Shot_Slug>.<ext>`.
 */
export function nleFrameClipName(
  frame: { frameIndex: number; shotType: string; imageUrl: string },
  bestUpscale?: UpscaleRowLike | null
): string {
  if (bestUpscale && isUpscaleTier(bestUpscale.resolutionTier)) {
    return exportFileName({
      slot: frame.frameIndex,
      shotType: frame.shotType,
      tier: bestUpscale.resolutionTier as UpscaleTier,
      faceEnhance: bestUpscale.faceEnhance,
      ext: bestUpscale.format === "jpeg" ? "jpg" : bestUpscale.format,
    });
  }
  const slot2 = String(Math.max(1, Math.trunc(frame.frameIndex))).padStart(2, "0");
  const slug = shotSlugUnderscore(frame.shotType);
  const ext = extensionFromUrl(frame.imageUrl);
  return `Frame_${slot2}_${slug}.${ext}`;
}

function roundEvenAtLeast(value: number, minEven = 64): number {
  return Math.max(minEven, Math.round(value / 2) * 2);
}

/**
 * Computes standard even H.264/NLE dimensions from a grid aspect ratio (`"16:9"`, `"9:16"`, `"1:1"`,
 * `"4:3"`, or arbitrary `"W:H"`) at `"720p"` or `"1080p"`.
 */
export function computeAnimaticSize(
  aspectRatio: string,
  resolution: AnimaticResolution
): { width: number; height: number } {
  const shortEdge = resolution === "1080p" ? 1080 : 720;
  const longCap = resolution === "1080p" ? 1920 : 1280;

  switch (aspectRatio.trim()) {
    case "16:9":
      return resolution === "1080p" ? { width: 1920, height: 1080 } : { width: 1280, height: 720 };
    case "9:16":
      return resolution === "1080p" ? { width: 1080, height: 1920 } : { width: 720, height: 1280 };
    case "1:1":
      return resolution === "1080p" ? { width: 1080, height: 1080 } : { width: 720, height: 720 };
    case "4:3":
      return resolution === "1080p" ? { width: 1440, height: 1080 } : { width: 960, height: 720 };
    default: {
      const parts = aspectRatio.split(/[:/]/).map((p) => Number(p.trim()));
      const w = parts[0];
      const h = parts[1];
      if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
        return { width: longCap, height: shortEdge };
      }
      if (w >= h) {
        const scaledWidth = roundEvenAtLeast((shortEdge * w) / h);
        if (scaledWidth <= longCap) {
          return { width: scaledWidth, height: shortEdge };
        }
        return { width: longCap, height: roundEvenAtLeast((longCap * h) / w) };
      }
      const scaledHeight = roundEvenAtLeast((shortEdge * h) / w);
      if (scaledHeight <= longCap) {
        return { width: shortEdge, height: scaledHeight };
      }
      return { width: roundEvenAtLeast((longCap * w) / h), height: longCap };
    }
  }
}
