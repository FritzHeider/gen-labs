import {
  DEFAULT_ANIMATIC_FRAME_SECONDS,
  KEN_BURNS_MOTION_LABELS,
  KenBurnsMotion,
  NleFormat,
  NleMediaSource,
  ResolvedKenBurnsMotion,
  formatTimecode24,
  nleFrameClipName,
  quantizeDurationToFrames,
  resolveKenBurnsMotion,
} from "./animatic-plan";
import type { UpscaleRowLike } from "./upscale-plan";

export interface NlePreviewSlotInput {
  frameIndex: number;
  shotType?: string;
  imageUrl?: string;
  animaticMotionCue?: string;
  bestUpscale?: UpscaleRowLike | null;
}

export interface NlePreviewEntry {
  eventNumber: string;
  slot: number;
  clipName: string;
  shotType: string;
  tcIn: string;
  tcOut: string;
  frameCount: number;
  motionLabel: string;
  resolvedMotion: ResolvedKenBurnsMotion;
}

export interface NleExportUrlOptions {
  format: NleFormat;
  durationPerFrame?: number;
  mediaSource?: NleMediaSource;
  title?: string;
  frameIndexes?: number[];
}

export interface StudioExportResult {
  fileName: string;
  blob: Blob;
  contentType: string;
}

/** Triggers an immediate browser file download from an in-memory Blob. */
export function triggerBlobDownload(blob: Blob, fileName: string): void {
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

/** Extracts a quoted or unquoted `filename=` from a `Content-Disposition` response header. */
export function fileNameFromDisposition(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const quotedMatch = header.match(/filename="([^"]+)"/i);
  if (quotedMatch?.[1]) return quotedMatch[1];
  const unquotedMatch = header.match(/filename=([^;\s]+)/i);
  return unquotedMatch?.[1] || fallback;
}

/** Reads an API JSON error message or falls back to the HTTP status text. */
export async function readExportError(res: Response, fallback: string): Promise<string> {
  try {
    const body: unknown = await res.json();
    if (body && typeof body === "object" && "error" in body && typeof body.error === "string") {
      return body.error;
    }
  } catch {
    // Non-JSON response; fall back to HTTP status
  }
  return `${fallback} (HTTP ${res.status})`;
}

/**
 * Builds the 24fps NLE clip & timecode preview table matching `exportGridNle`
 * (`quantizeDurationToFrames`, `formatTimecode24`, `nleFrameClipName`, `resolveKenBurnsMotion`).
 */
export function buildNlePreviewEntries(
  slots: readonly NlePreviewSlotInput[],
  selectedFrameIndexes: readonly number[],
  durationPerFrame: number,
  mediaSource: NleMediaSource,
  defaultMotion: KenBurnsMotion,
  frameMotions: Readonly<Record<number, KenBurnsMotion>> = {}
): NlePreviewEntry[] {
  const frameCount = quantizeDurationToFrames(durationPerFrame);
  const bySlot = new Map(slots.map((slot) => [slot.frameIndex, slot]));
  const orderedSlots =
    selectedFrameIndexes.length > 0
      ? selectedFrameIndexes
          .map((idx) => bySlot.get(idx))
          .filter((slot): slot is NlePreviewSlotInput => Boolean(slot))
      : [...slots].sort((a, b) => a.frameIndex - b.frameIndex);

  let cursorFrames = 0;
  return orderedSlots.map((slot, index) => {
    const tcIn = formatTimecode24(cursorFrames);
    const tcOut = formatTimecode24(cursorFrames + frameCount);
    cursorFrames += frameCount;

    const requestedMotion = frameMotions[slot.frameIndex] ?? "auto";
    const effectiveRequested = requestedMotion === "auto" ? defaultMotion : requestedMotion;
    const resolvedMotion = resolveKenBurnsMotion(effectiveRequested, slot.animaticMotionCue);

    const shotType = slot.shotType?.trim() || `Frame ${slot.frameIndex}`;
    const clipName = nleFrameClipName(
      {
        frameIndex: slot.frameIndex,
        shotType,
        imageUrl: slot.imageUrl ?? "",
      },
      mediaSource === "best" ? (slot.bestUpscale ?? null) : null
    );

    return {
      eventNumber: String(index + 1).padStart(3, "0"),
      slot: slot.frameIndex,
      clipName,
      shotType,
      tcIn,
      tcOut,
      frameCount,
      motionLabel: KEN_BURNS_MOTION_LABELS[resolvedMotion],
      resolvedMotion,
    };
  });
}

/**
 * Per-frame motion overrides to send with `POST /api/grids/[gridId]/export/animatic` so the MP4
 * renders the moves `buildNlePreviewEntries` shows. A frame left on (or set back to)
 * "Use Default / Auto" follows the default move, so it is never sent: the server reads an
 * explicit `"auto"` override as "pick from this frame's motion cue", which would bypass a
 * non-auto default. A frame whose move equals the default needs no override either.
 */
export function buildAnimaticFrameOverrides(
  selectedFrameIndexes: readonly number[],
  frameMotions: Readonly<Record<number, KenBurnsMotion>>,
  defaultMotion: KenBurnsMotion
): Array<{ frameIndex: number; motion: KenBurnsMotion }> {
  const overrides: Array<{ frameIndex: number; motion: KenBurnsMotion }> = [];
  for (const frameIndex of selectedFrameIndexes) {
    const motion = frameMotions[frameIndex];
    if (!motion || motion === "auto" || motion === defaultMotion) continue;
    overrides.push({ frameIndex, motion });
  }
  return overrides;
}

/** Builds the deterministic URL for `GET /api/grids/[gridId]/export/nle`. */
export function buildNleExportUrl(gridId: string, options: NleExportUrlOptions): string {
  const params = new URLSearchParams({
    format: options.format,
    durationPerFrame: String(options.durationPerFrame ?? DEFAULT_ANIMATIC_FRAME_SECONDS),
    mediaSource: options.mediaSource ?? "tiles",
  });
  const trimmedTitle = options.title?.trim();
  if (trimmedTitle) {
    params.set("title", trimmedTitle);
  }
  if (options.frameIndexes && options.frameIndexes.length > 0) {
    params.set("frameIndexes", options.frameIndexes.join(","));
  }
  return `/api/grids/${encodeURIComponent(gridId)}/export/nle?${params.toString()}`;
}

export type QuickExportKind = "pdf" | "contact-sheet" | "mp4" | "edl" | "fcpxml";

export interface GridExportRequestOptions {
  title?: string;
  studioBrand?: string;
  body?: Record<string, unknown>;
  durationPerFrame?: number;
  mediaSource?: NleMediaSource;
  frameIndexes?: number[];
  autoDownload?: boolean;
}

/**
 * Executes a 1-click or customized grid export request (`pdf`, `contact-sheet`, `mp4`, `edl`, `fcpxml`)
 * and triggers a browser download unless `autoDownload === false`.
 */
export async function requestGridExport(
  gridId: string,
  kind: QuickExportKind,
  options: GridExportRequestOptions = {}
): Promise<StudioExportResult> {
  const shortId = gridId.slice(-8);
  let url: string;
  let init: RequestInit;
  let fallbackName: string;
  let fallbackError: string;

  if (kind === "edl" || kind === "fcpxml") {
    url = buildNleExportUrl(gridId, {
      format: kind,
      durationPerFrame: options.durationPerFrame,
      mediaSource: options.mediaSource,
      title: options.title,
      frameIndexes: options.frameIndexes,
    });
    init = { method: "GET" };
    fallbackName = `gridforge_${shortId}_timeline.${kind}`;
    fallbackError = `Failed to export .${kind} timeline`;
  } else if (kind === "pdf") {
    url = `/api/grids/${encodeURIComponent(gridId)}/export/pdf`;
    const body = options.body ?? {
      ...(options.studioBrand?.trim() ? { studioBrand: options.studioBrand.trim() } : {}),
      ...(options.title?.trim() ? { projectTitle: options.title.trim() } : {}),
    };
    init = {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    };
    fallbackName = `gridforge_${shortId}_shotlist.pdf`;
    fallbackError = "Failed to generate PDF shot-list";
  } else if (kind === "contact-sheet") {
    url = `/api/grids/${encodeURIComponent(gridId)}/export/contact-sheet`;
    const body = options.body ?? {
      ...(options.studioBrand?.trim() ? { studioBrand: options.studioBrand.trim() } : {}),
      ...(options.title?.trim() ? { projectTitle: options.title.trim() } : {}),
      format: "png",
    };
    init = {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    };
    fallbackName = `gridforge_${shortId}_contact_sheet.png`;
    fallbackError = "Failed to render branded contact sheet";
  } else {
    url = `/api/grids/${encodeURIComponent(gridId)}/export/animatic`;
    const body = options.body ?? {
      resolution: "720p",
      durationPerFrame: options.durationPerFrame ?? DEFAULT_ANIMATIC_FRAME_SECONDS,
      defaultMotion: "auto",
      generateFoleyAudio: false,
    };
    init = {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    };
    fallbackName = `gridforge_${shortId}_animatic.mp4`;
    fallbackError = "Failed to render Ken Burns animatic";
  }

  const res = await fetch(url, init);
  if (!res.ok) {
    throw new Error(await readExportError(res, fallbackError));
  }
  const blob = await res.blob();
  const fileName = fileNameFromDisposition(res.headers.get("Content-Disposition"), fallbackName);
  if (options.autoDownload !== false) {
    triggerBlobDownload(blob, fileName);
  }
  return {
    fileName,
    blob,
    contentType: res.headers.get("Content-Type") || blob.type || "application/octet-stream",
  };
}
