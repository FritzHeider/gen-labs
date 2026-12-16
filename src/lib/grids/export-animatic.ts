import sharp from "sharp";
import { z } from "zod";
import { aiRegistry, assertImageProviderConfigured } from "@/lib/ai/providers/registry";
import { getGridById } from "@/lib/db/repositories/grid-repository";
import { VideoClipError, probeAudio, renderKenBurnsAnimatic } from "@/lib/media/video-clip";
import { MediaStore, getMediaStore } from "@/lib/storage/media-store";
import {
  ANIMATIC_FPS,
  ANIMATIC_RESOLUTIONS,
  DEFAULT_ANIMATIC_FRAME_SECONDS,
  KEN_BURNS_MOTIONS,
  KenBurnsMotion,
  MAX_FRAME_SECONDS,
  MIN_FRAME_SECONDS,
  NLE_FORMATS,
  NLE_MEDIA_SOURCES,
  NleFormat,
  ResolvedKenBurnsMotion,
  computeAnimaticSize,
  escapeXml,
  fcpxmlRelativeMediaSrc,
  formatFcpxmlTime,
  formatTimecode24,
  nleFrameClipName,
  quantizeDurationToFrames,
  resolveKenBurnsMotion,
  sanitizeEdlText,
} from "./animatic-plan";
import { gridStreamManager } from "./grid-events";
import { HostResolver, UnsafeAssetUrlError, loadAssetBytes } from "./image-source";
import { GridRequestError } from "./presets";
import { assetUrlField } from "./types";
import { pickBestUpscale } from "./upscale-plan";

const MAX_ANIMATIC_AUDIO_BYTES = 64 * 1024 * 1024;
const MAX_SYNTHESIZED_FOLEY_CHARS = 500;

const FrameOverrideSchema = z
  .object({
    frameIndex: z.number().int().min(1).max(9),
    durationSeconds: z.number().finite().min(MIN_FRAME_SECONDS).max(MAX_FRAME_SECONDS).optional(),
    motion: z.enum(KEN_BURNS_MOTIONS).optional(),
  })
  .strict();

export const AnimaticExportRequestSchema = z
  .object({
    frameIndexes: z.array(z.number().int().min(1).max(9)).min(1).max(9).optional(),
    durationPerFrame: z
      .number()
      .finite()
      .min(MIN_FRAME_SECONDS)
      .max(MAX_FRAME_SECONDS)
      .default(DEFAULT_ANIMATIC_FRAME_SECONDS),
    defaultMotion: z.enum(KEN_BURNS_MOTIONS).default("auto"),
    frameOverrides: z.array(FrameOverrideSchema).max(9).optional(),
    resolution: z.enum(ANIMATIC_RESOLUTIONS).default("720p"),
    generateFoleyAudio: z.boolean().default(false),
    foleyPrompt: z.string().trim().max(500, "foleyPrompt must be at most 500 characters").optional(),
    audioUrl: assetUrlField("audioUrl"),
  })
  .strict()
  .superRefine((data, ctx) => {
    const hasAudioUrl = Boolean(data.audioUrl && data.audioUrl.trim().length > 0);
    if (data.generateFoleyAudio && hasAudioUrl) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["audioUrl"],
        message: "Send either generateFoleyAudio or audioUrl, not both",
      });
    }
    if (data.frameIndexes && new Set(data.frameIndexes).size !== data.frameIndexes.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["frameIndexes"],
        message: "frameIndexes must not contain duplicate slots",
      });
    }
    if (data.frameOverrides) {
      const seen = new Set<number>();
      for (const override of data.frameOverrides) {
        if (seen.has(override.frameIndex)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["frameOverrides"],
            message: `frameOverrides contains duplicate slot ${override.frameIndex}`,
          });
          break;
        }
        seen.add(override.frameIndex);
      }
    }
  });

export type AnimaticExportInput = z.input<typeof AnimaticExportRequestSchema>;
export type AnimaticExportRequest = z.output<typeof AnimaticExportRequestSchema>;

function parseFrameIndexesQuery(
  raw: string | number[] | undefined,
  ctx: z.RefinementCtx
): number[] | undefined {
  if (raw === undefined) return undefined;

  let slots: number[];
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "frameIndexes must list at least one slot (1-9)",
      });
      return z.NEVER;
    }
    const tokens = trimmed.split(",");
    slots = [];
    for (const token of tokens) {
      const clean = token.trim();
      if (!/^\d+$/.test(clean)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Invalid slot "${token}" in frameIndexes`,
        });
        return z.NEVER;
      }
      const n = Number(clean);
      if (n < 1 || n > 9) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Slot ${n} in frameIndexes must be between 1 and 9`,
        });
        return z.NEVER;
      }
      slots.push(n);
    }
  } else {
    slots = raw;
  }

  if (slots.length === 0 || slots.length > 9) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "frameIndexes must contain 1 to 9 slots",
    });
    return z.NEVER;
  }
  if (new Set(slots).size !== slots.length) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "frameIndexes must not contain duplicate slots",
    });
    return z.NEVER;
  }
  return slots;
}

export const NleExportQuerySchema = z
  .object({
    format: z.enum(NLE_FORMATS).default("edl"),
    durationPerFrame: z.coerce
      .number()
      .finite()
      .min(MIN_FRAME_SECONDS)
      .max(MAX_FRAME_SECONDS)
      .default(DEFAULT_ANIMATIC_FRAME_SECONDS),
    mediaSource: z.enum(NLE_MEDIA_SOURCES).default("tiles"),
    title: z.string().trim().min(1, "title must not be empty").max(120).optional(),
    frameIndexes: z
      .union([z.string(), z.array(z.number().int().min(1).max(9))])
      .optional()
      .transform((val, ctx) => parseFrameIndexesQuery(val, ctx)),
  })
  .strict();

export type NleExportQueryInput = z.input<typeof NleExportQuerySchema>;
export type NleExportQuery = z.output<typeof NleExportQuerySchema>;

export interface AnimaticExportDependencies {
  mediaStore?: MediaStore;
  fetchFn?: typeof fetch;
  resolveHost?: HostResolver;
}

export interface GridAnimaticResult {
  bytes: Buffer;
  fileName: string;
  width: number;
  height: number;
  fps: number;
  durationSeconds: number;
  frames: number;
  hasAudio: boolean;
}

export interface GridNleResult {
  format: NleFormat;
  content: string;
  contentType: string;
  fileName: string;
  frameCount: number;
  totalTimelineFrames: number;
}

export interface NleTimelineEntry {
  slot: number;
  clipName: string;
  frameCount: number;
  shotType: string;
  focalLengthMm: number;
  aperture: string;
  animaticMotionCue: string;
}

export interface EdlDocumentInput {
  title: string;
  entries: readonly NleTimelineEntry[];
}

export interface FcpxmlDocumentInput {
  eventName: string;
  projectTitle: string;
  gridId: string;
  width: number;
  height: number;
  entries: readonly NleTimelineEntry[];
}

type GridRecord = NonNullable<Awaited<ReturnType<typeof getGridById>>>;
type GridFrameRecord = GridRecord["frames"][number];

async function loadReadyGridFrames(
  gridId: string,
  requestedSlots?: number[]
): Promise<{ grid: GridRecord; selectedFrames: GridFrameRecord[] }> {
  const grid = await getGridById(gridId);
  if (!grid) {
    throw new GridRequestError(404, `Grid with ID "${gridId}" not found`);
  }
  if (grid.status !== "completed" || gridStreamManager.isActive(gridId)) {
    throw new GridRequestError(
      409,
      `Grid "${gridId}" is ${grid.status}; export is only available once the grid is completed`
    );
  }

  const orderedFrames = [...grid.frames].sort((a, b) => a.frameIndex - b.frameIndex);
  if (
    orderedFrames.length === 0 ||
    orderedFrames.some((frame) => !frame.imageUrl || frame.imageUrl.trim().length === 0)
  ) {
    throw new GridRequestError(409, `Grid "${gridId}" is missing rendered tile images for export`);
  }

  if (!requestedSlots) {
    return { grid, selectedFrames: orderedFrames };
  }

  const bySlot = new Map(orderedFrames.map((frame) => [frame.frameIndex, frame]));
  const selectedFrames: GridFrameRecord[] = [];
  for (const slot of requestedSlots) {
    const found = bySlot.get(slot);
    if (!found) {
      throw new GridRequestError(400, `Frame slot ${slot} is not present in grid "${gridId}"`);
    }
    selectedFrames.push(found);
  }
  return { grid, selectedFrames };
}

function synthesizeAnimaticFoleyPrompt(
  segments: ReadonlyArray<{
    startSeconds: number;
    endSeconds: number;
    animaticMotionCue: string;
    shotType: string;
  }>,
  overridePrompt?: string
): string {
  const trimmed = overridePrompt?.trim();
  if (trimmed) return trimmed;

  const lines = segments.map((seg) => {
    const start = seg.startSeconds.toFixed(1).replace(/\.0$/, "");
    const end = seg.endSeconds.toFixed(1).replace(/\.0$/, "");
    const cue =
      seg.animaticMotionCue.trim() || seg.shotType.trim() || "subtle cinematic ambient atmosphere";
    return `[${start}s-${end}s] ${cue}`;
  });
  const combined = lines.join("; ");
  return combined.length > MAX_SYNTHESIZED_FOLEY_CHARS
    ? `${combined.slice(0, MAX_SYNTHESIZED_FOLEY_CHARS - 1)}…`
    : combined;
}

/**
 * Renders a 24fps H.264 MP4 Ken Burns animatic for a completed grid, optionally muxing
 * AI-generated ambient Foley audio or a caller-provided voiceover/music audio track.
 */
export async function exportGridAnimatic(
  gridId: string,
  rawInput: unknown = {},
  deps: AnimaticExportDependencies = {}
): Promise<GridAnimaticResult> {
  const parsed = AnimaticExportRequestSchema.safeParse(rawInput ?? {});
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    throw new GridRequestError(400, firstIssue?.message || "Invalid animatic export request");
  }
  const input = parsed.data;

  const { grid, selectedFrames } = await loadReadyGridFrames(gridId, input.frameIndexes);

  const mediaStore = deps.mediaStore ?? getMediaStore();
  const tileBuffers: Buffer[] = [];
  for (const frame of selectedFrames) {
    let rawTile: Buffer;
    try {
      rawTile = await loadAssetBytes(frame.imageUrl, {
        mediaStore,
        fetchFn: deps.fetchFn,
        resolveHost: deps.resolveHost,
      });
    } catch (error: unknown) {
      if (error instanceof UnsafeAssetUrlError) {
        throw new GridRequestError(400, error.message);
      }
      const reason = error instanceof Error ? error.message : String(error);
      throw new GridRequestError(422, `Tile ${frame.frameIndex} could not be read: ${reason}`);
    }

    try {
      const meta = await sharp(rawTile).metadata();
      if (!meta.width || !meta.height) {
        throw new Error("missing image dimensions");
      }
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new GridRequestError(422, `Tile ${frame.frameIndex} is not a valid image: ${reason}`);
    }

    tileBuffers.push(rawTile);
  }

  // Fail fast with 503 if Foley audio is requested without any configured provider keys.
  if (input.generateFoleyAudio) {
    assertImageProviderConfigured();
  }

  const overrideMap = new Map(
    (input.frameOverrides ?? []).map((override) => [override.frameIndex, override])
  );

  let cursorSeconds = 0;
  const segments: Array<{
    imageBytes: Buffer;
    frameCount: number;
    motion: ResolvedKenBurnsMotion;
    startSeconds: number;
    endSeconds: number;
    animaticMotionCue: string;
    shotType: string;
  }> = [];

  for (let i = 0; i < selectedFrames.length; i++) {
    const frame = selectedFrames[i];
    const override = overrideMap.get(frame.frameIndex);
    const frameCount = quantizeDurationToFrames(override?.durationSeconds ?? input.durationPerFrame);
    const requestedMotion: KenBurnsMotion = override?.motion ?? input.defaultMotion;
    const motion = resolveKenBurnsMotion(requestedMotion, frame.animaticMotionCue);
    const segDuration = frameCount / 24;

    segments.push({
      imageBytes: tileBuffers[i],
      frameCount,
      motion,
      startSeconds: cursorSeconds,
      endSeconds: cursorSeconds + segDuration,
      animaticMotionCue: frame.animaticMotionCue,
      shotType: frame.shotType,
    });
    cursorSeconds += segDuration;
  }

  const totalFrames = segments.reduce((sum, seg) => sum + seg.frameCount, 0);
  const totalDurationSeconds = totalFrames / 24;

  let audioBytes: Buffer | undefined;
  const customAudioUrl = input.audioUrl?.trim() || undefined;

  if (input.generateFoleyAudio) {
    const foleyPrompt = synthesizeAnimaticFoleyPrompt(segments, input.foleyPrompt);
    const foleyResult = await aiRegistry.generateFoley({
      prompt: foleyPrompt,
      durationSeconds: totalDurationSeconds,
      projectId: grid.projectId,
      gridId: grid.id,
      fetchFn: deps.fetchFn,
    });

    try {
      audioBytes = await loadAssetBytes(foleyResult.audioUrl, {
        mediaStore,
        fetchFn: deps.fetchFn,
        resolveHost: deps.resolveHost,
        maxBytes: MAX_ANIMATIC_AUDIO_BYTES,
      });
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new GridRequestError(
        502,
        `Foley audio returned by ${foleyResult.provider} (${foleyResult.model}) could not be loaded: ${reason}`
      );
    }

    try {
      await probeAudio(audioBytes, "Foley audio");
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new GridRequestError(
        502,
        `Foley audio returned by ${foleyResult.provider} (${foleyResult.model}) is invalid: ${reason}`
      );
    }
  } else if (customAudioUrl) {
    try {
      audioBytes = await loadAssetBytes(customAudioUrl, {
        mediaStore,
        fetchFn: deps.fetchFn,
        resolveHost: deps.resolveHost,
        maxBytes: MAX_ANIMATIC_AUDIO_BYTES,
      });
    } catch (error: unknown) {
      if (error instanceof UnsafeAssetUrlError) {
        throw new GridRequestError(400, error.message);
      }
      const reason = error instanceof Error ? error.message : String(error);
      throw new GridRequestError(422, `Custom audio track could not be loaded: ${reason}`);
    }

    try {
      await probeAudio(audioBytes, "custom audio track");
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new GridRequestError(422, `Custom audio track is not valid audio: ${reason}`);
    }
  }

  const size = computeAnimaticSize(grid.aspectRatio, input.resolution);
  try {
    const rendered = await renderKenBurnsAnimatic(
      segments.map((seg) => ({
        imageBytes: seg.imageBytes,
        frameCount: seg.frameCount,
        motion: seg.motion,
      })),
      {
        width: size.width,
        height: size.height,
        audioBytes,
      }
    );

    return {
      bytes: rendered.bytes,
      fileName: `gridforge_${grid.id.slice(-8)}_animatic.mp4`,
      width: rendered.width,
      height: rendered.height,
      fps: rendered.fps,
      durationSeconds: rendered.durationSeconds,
      frames: rendered.frames,
      hasAudio: rendered.hasAudio,
    };
  } catch (error: unknown) {
    if (error instanceof VideoClipError) {
      throw new GridRequestError(500, `Animatic rendering failed: ${error.message}`);
    }
    throw error;
  }
}

/** Formats a CMX 3600 non-drop-frame 24fps Edit Decision List (`.edl`). */
export function buildEdlDocument(input: EdlDocumentInput): string {
  const safeTitle = sanitizeEdlText(input.title) || "GRIDFORGE_TIMELINE";
  const lines: string[] = [`TITLE: ${safeTitle}`, "FCM: NON-DROP FRAME", ""];

  let recordCursor = 0;
  input.entries.forEach((entry, index) => {
    const eventNum = String(index + 1).padStart(3, "0");
    const srcIn = formatTimecode24(0);
    const srcOut = formatTimecode24(entry.frameCount);
    const recIn = formatTimecode24(recordCursor);
    const recOut = formatTimecode24(recordCursor + entry.frameCount);
    recordCursor += entry.frameCount;

    const clipName = sanitizeEdlText(entry.clipName) || `Frame_${String(entry.slot).padStart(2, "0")}.webp`;
    const comment = sanitizeEdlText(
      `Shot: ${entry.shotType} | Lens: ${entry.focalLengthMm}mm ${entry.aperture} | Cue: ${entry.animaticMotionCue}`
    );

    lines.push(`${eventNum}  AX       V     C        ${srcIn} ${srcOut} ${recIn} ${recOut}`);
    lines.push(`* FROM CLIP NAME: ${clipName}`);
    lines.push(`* COMMENT: ${comment}`);
    lines.push("");
  });

  return lines.join("\n");
}

/** Formats a Final Cut Pro / DaVinci Resolve FCPXML v1.10 timeline at 24fps (`100/2400s`). */
export function buildFcpxmlDocument(input: FcpxmlDocumentInput): string {
  const totalFrames = input.entries.reduce((sum, entry) => sum + entry.frameCount, 0);
  const safeEvent = escapeXml(input.eventName || "GridForge Studio V2");
  const safeProject = escapeXml(input.projectTitle || "Master Visual Grid");
  const formatName = `FFVideoFormat${input.height}p${ANIMATIC_FPS}`;

  const assetLines: string[] = [];
  const clipLines: string[] = [];

  let cursorFrames = 0;
  input.entries.forEach((entry, index) => {
    const assetId = `r${index + 2}`;
    const durationStr = formatFcpxmlTime(entry.frameCount);
    const offsetStr = formatFcpxmlTime(cursorFrames);
    cursorFrames += entry.frameCount;

    const safeClipName = escapeXml(entry.clipName);
    const uid = escapeXml(`gridforge-${input.gridId}-${entry.slot}-${index + 1}`);
    const src = escapeXml(fcpxmlRelativeMediaSrc(entry.clipName));
    const note = escapeXml(
      `Shot: ${entry.shotType} | Lens: ${entry.focalLengthMm}mm ${entry.aperture} | Cue: ${entry.animaticMotionCue}`
    );

    assetLines.push(
      `    <asset id="${assetId}" name="${safeClipName}" uid="${uid}" start="0s" duration="${durationStr}" hasVideo="1" format="r1">`,
      `      <media-rep kind="original-media" src="${src}"/>`,
      `    </asset>`
    );

    clipLines.push(
      `            <asset-clip ref="${assetId}" offset="${offsetStr}" name="${safeClipName}" duration="${durationStr}" start="0s">`,
      `              <note>${note}</note>`,
      `            </asset-clip>`
    );
  });

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<!DOCTYPE fcpxml>",
    '<fcpxml version="1.10">',
    "  <resources>",
    `    <format id="r1" name="${escapeXml(formatName)}" frameDuration="100/2400s" width="${input.width}" height="${input.height}" colorSpace="1-1-1 (Rec. 709)"/>`,
    ...assetLines,
    "  </resources>",
    "  <library>",
    `    <event name="${safeEvent}">`,
    `      <project name="${safeProject}">`,
    `        <sequence format="r1" duration="${formatFcpxmlTime(totalFrames)}" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k">`,
    "          <spine>",
    ...clipLines,
    "          </spine>",
    "        </sequence>",
    "      </project>",
    "    </event>",
    "  </library>",
    "</fcpxml>",
    "",
  ].join("\n");
}

/**
 * Generates an industry-standard 24fps NLE timeline file (`edl` or `fcpxml`) for a completed grid.
 */
export async function exportGridNle(
  gridId: string,
  rawQuery: unknown = {}
): Promise<GridNleResult> {
  const parsed = NleExportQuerySchema.safeParse(rawQuery ?? {});
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    throw new GridRequestError(400, firstIssue?.message || "Invalid NLE export query");
  }
  const input = parsed.data;

  const { grid, selectedFrames } = await loadReadyGridFrames(gridId, input.frameIndexes);
  const frameCountPerClip = quantizeDurationToFrames(input.durationPerFrame);
  const timelineTitle = input.title || grid.project?.title || `Grid_${grid.id.slice(-8)}`;
  const eventName = grid.project?.studioBrand || "GridForge Studio V2";

  const entries: NleTimelineEntry[] = selectedFrames.map((frame) => {
    const bestUpscale =
      input.mediaSource === "best" ? pickBestUpscale(frame.upscales, frame.imageUrl) : null;
    return {
      slot: frame.frameIndex,
      clipName: nleFrameClipName(frame, bestUpscale),
      frameCount: frameCountPerClip,
      shotType: frame.shotType,
      focalLengthMm: frame.focalLengthMm,
      aperture: frame.aperture,
      animaticMotionCue: frame.animaticMotionCue,
    };
  });

  const totalTimelineFrames = entries.reduce((sum, entry) => sum + entry.frameCount, 0);
  const suffix = grid.id.slice(-8);

  if (input.format === "fcpxml") {
    const size = computeAnimaticSize(grid.aspectRatio, "1080p");
    return {
      format: "fcpxml",
      content: buildFcpxmlDocument({
        eventName,
        projectTitle: timelineTitle,
        gridId: grid.id,
        width: size.width,
        height: size.height,
        entries,
      }),
      contentType: "application/xml; charset=utf-8",
      fileName: `gridforge_${suffix}_timeline.fcpxml`,
      frameCount: entries.length,
      totalTimelineFrames,
    };
  }

  return {
    format: "edl",
    content: buildEdlDocument({
      title: timelineTitle,
      entries,
    }),
    contentType: "text/plain; charset=utf-8",
    fileName: `gridforge_${suffix}_timeline.edl`,
    frameCount: entries.length,
    totalTimelineFrames,
  };
}
