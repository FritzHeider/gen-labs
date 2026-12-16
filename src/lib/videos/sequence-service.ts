import { z } from "zod";
import { AIProviderEndpointError, AIProviderNotConfiguredError } from "@/lib/ai/errors";
import { assertLlmConfigured } from "@/lib/ai/llm-client";
import { aiRegistry, assertImageProviderConfigured } from "@/lib/ai/providers/registry";
import { getProviderTimeoutMs } from "@/lib/ai/providers/request-timeout";
import { AIProviderFailoverError } from "@/lib/ai/providers/types";
import { prisma } from "@/lib/db/prisma";
import * as frameRepository from "@/lib/db/repositories/frame-repository";
import { getProjectById } from "@/lib/db/repositories/project-repository";
import * as videoRepository from "@/lib/db/repositories/video-repository";
import { aiRequestError } from "@/lib/grids/frame-regenerate";
import { gridStreamManager } from "@/lib/grids/grid-events";
import { withGridLock } from "@/lib/grids/grid-lock";
import { AssetLoadOptions, UnsafeAssetUrlError, loadAssetBytes } from "@/lib/grids/image-source";
import { GridRequestError } from "@/lib/grids/presets";
import { VideoClipError, extractFrame, stitchSequenceClips } from "@/lib/media/video-clip";
import { getMediaStore, MediaStore } from "@/lib/storage/media-store";
import {
  DEFAULT_MOTION_PRESET,
  DEFAULT_TRANSITION_DURATION,
  MAX_FOLEY_PROMPT_CHARS,
  MAX_SEQUENCE_FRAMES,
  MAX_TRANSITION_NOTES_CHARS,
  MIN_SEQUENCE_FRAMES,
  MOTION_CURVES,
  MOTION_PRESET_KEYS,
  MotionCurve,
  MotionPresetKey,
  isMotionPresetKey,
  isSequenceStale,
  sequenceRequestKey,
} from "./motion-plan";
import {
  TransitionDto,
  createTransition,
  getTransition,
  videoKey,
  waitForTransitionJob,
} from "./transition-service";

const MAX_PROVIDER_AUDIO_BYTES = 64 * 1024 * 1024;
const MAX_REFERENCE_VIDEO_INLINE_BYTES = 12 * 1024 * 1024;
const MAX_ERROR_CHARS = 300;
const MAX_SYNTHESIZED_FOLEY_CHARS = 1500;

/** Request body of `POST /api/videos/sequence`. */
export const SequenceRequestSchema = z
  .object({
    projectId: z.string({ required_error: "projectId is required" }).trim().min(1, "projectId is required"),
    frameIds: z
      .array(z.string().min(1, "Each frameId must be a non-empty string"), {
        required_error: "frameIds is required",
      })
      .min(MIN_SEQUENCE_FRAMES, `frameIds must contain at least ${MIN_SEQUENCE_FRAMES} frames`)
      .max(MAX_SEQUENCE_FRAMES, `frameIds may contain at most ${MAX_SEQUENCE_FRAMES} frames`),
    durationPerClip: z
      .union([z.literal(3), z.literal(5)], {
        errorMap: () => ({ message: "durationPerClip must be 3 or 5" }),
      })
      .default(DEFAULT_TRANSITION_DURATION),
    pacingStyle: z
      .enum(MOTION_PRESET_KEYS, {
        errorMap: () => ({ message: `pacingStyle must be one of: ${MOTION_PRESET_KEYS.join(", ")}` }),
      })
      .default(DEFAULT_MOTION_PRESET),
    motionCurve: z
      .enum(MOTION_CURVES, {
        errorMap: () => ({ message: `motionCurve must be one of: ${MOTION_CURVES.join(", ")}` }),
      })
      .optional(),
    notes: z
      .string()
      .trim()
      .max(MAX_TRANSITION_NOTES_CHARS, `notes must be at most ${MAX_TRANSITION_NOTES_CHARS} characters`)
      .optional(),
    generateFoleyAudio: z.boolean().default(false),
    foleyPrompt: z
      .string()
      .trim()
      .max(MAX_FOLEY_PROMPT_CHARS, `foleyPrompt must be at most ${MAX_FOLEY_PROMPT_CHARS} characters`)
      .optional(),
    force: z.boolean().optional(),
  })
  .strict();

export type SequenceRequest = z.input<typeof SequenceRequestSchema>;

export type SequenceStage =
  | "queued"
  | "rendering_clips"
  | "stitching"
  | "generating_foley"
  | "muxing_audio"
  | "completed";

export interface SequenceProgress {
  totalClips: number;
  completedClips: number;
  stage: SequenceStage;
}

export interface SequenceFoleyMeta {
  provider: string;
  model: string;
  latencyMs: number;
  estimatedUsd: number;
}

export interface SequenceRender {
  requestKey?: string;
  sourceFrameImageUrls?: string[];
  motionCurve?: MotionCurve;
  notes?: string;
  posterUrl?: string;
  width?: number;
  height?: number;
  fps?: number;
  durationSeconds?: number;
  hasAudio?: boolean;
  bytes?: number;
  foleyMeta?: SequenceFoleyMeta;
  /**
   * The Foley prompt the caller asked for, or null when the cues are synthesized from the clips.
   * The row's `foleyPrompt` column holds the prompt that was actually sent to the audio model, so
   * it cannot tell the two apart. Missing on sequences rendered before this field was recorded.
   */
  foleyPromptOverride?: string | null;
  progress?: SequenceProgress;
  error?: string;
}

export interface SequenceDto {
  id: string;
  status: "generating" | "completed" | "failed";
  projectId: string;
  frameIds: string[];
  transitionIds: string[];
  durationPerClip: number;
  totalDuration: number;
  pacingStyle: string;
  motionCurve: MotionCurve | null;
  notes: string | null;
  generateFoleyAudio: boolean;
  /** The prompt sent to the audio model: the caller's override, or the cues synthesized from the clips. */
  foleyPrompt: string | null;
  /** The caller's own Foley prompt, or null when `foleyPrompt` was synthesized. Only this may be sent back as `foleyPrompt`. */
  foleyPromptOverride: string | null;
  videoUrl: string | null;
  posterUrl: string | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  hasAudio: boolean;
  bytes: number | null;
  stale: boolean;
  progress: SequenceProgress | null;
  error: string | null;
  foleyMeta: SequenceFoleyMeta | null;
  createdAt: string;
  updatedAt: string;
}

export interface SequenceServiceOptions extends AssetLoadOptions {
  mediaStore?: MediaStore;
}

type SequenceRow = NonNullable<Awaited<ReturnType<typeof videoRepository.getVideoSequenceById>>>;
type SequenceRowLike = Pick<
  SequenceRow,
  | "id"
  | "projectId"
  | "frameIdsJson"
  | "transitionIdsJson"
  | "durationPerClip"
  | "totalDuration"
  | "pacingStyle"
  | "generateFoleyAudio"
  | "foleyPrompt"
  | "videoUrl"
  | "status"
  | "renderJson"
  | "createdAt"
  | "updatedAt"
>;
type FrameRecord = NonNullable<Awaited<ReturnType<typeof frameRepository.getFrameById>>>;

// Render jobs of this process, by sequence id. Pinned on globalThis so POST and GET route
// bundles share the same map, matching transition-service.ts.
const globalForSequenceJobs = globalThis as unknown as {
  videoSequenceJobs: Map<string, Promise<void>> | undefined;
};
const jobs: Map<string, Promise<void>> = globalForSequenceJobs.videoSequenceJobs ?? new Map();
globalForSequenceJobs.videoSequenceJobs = jobs;

export function sequenceVideoKey(sequenceId: string): string {
  return `sequences/${sequenceId}/sequence.mp4`;
}

export function sequencePosterKey(sequenceId: string): string {
  return `sequences/${sequenceId}/poster.jpg`;
}

class SequenceRenderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SequenceRenderError";
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function shortError(error: unknown): string {
  const text = errorMessage(error).replace(/\s+/g, " ").trim();
  return text.length > MAX_ERROR_CHARS ? `${text.slice(0, MAX_ERROR_CHARS)}…` : text;
}

function parseObject(json: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(json);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function parseStringArray(json: string): string[] {
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

export function parseSequenceRender(renderJson: string): SequenceRender {
  return parseObject(renderJson) as SequenceRender;
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function interruptedAfterMs(pairCount: number, generateFoleyAudio: boolean): number {
  const perClipMs = 2 * getProviderTimeoutMs("video_gen") + 60_000;
  const foleyMs = generateFoleyAudio ? 2 * getProviderTimeoutMs("foley_audio") + 60_000 : 0;
  return Math.max(1, pairCount) * perClipMs + foleyMs;
}

async function settleInterrupted<T extends SequenceRowLike>(row: T): Promise<T> {
  if (row.status !== "generating" || jobs.has(row.id)) return row;
  const frameIds = parseStringArray(row.frameIdsJson);
  const pairCount = Math.max(1, frameIds.length - 1);
  if (Date.now() - row.createdAt.getTime() <= interruptedAfterMs(pairCount, row.generateFoleyAudio)) {
    return row;
  }
  const render: SequenceRender = {
    ...parseSequenceRender(row.renderJson),
    error: "The sequence render was interrupted (the server restarted while it was running); generate it again",
  };
  const renderJson = JSON.stringify(render);
  await videoRepository.updateVideoSequence(row.id, { status: "failed", renderJson });
  return { ...row, status: "failed", renderJson };
}

async function loadFrameImageMap(rows: readonly SequenceRowLike[]): Promise<Map<string, string>> {
  const uniqueIds = new Set<string>();
  for (const row of rows) {
    for (const id of parseStringArray(row.frameIdsJson)) {
      uniqueIds.add(id);
    }
  }
  if (uniqueIds.size === 0) return new Map();
  const frames = await prisma.gridFrame.findMany({
    where: { id: { in: [...uniqueIds] } },
    select: { id: true, imageUrl: true },
  });
  return new Map(frames.map((frame) => [frame.id, frame.imageUrl]));
}

/**
 * The Foley prompt the caller supplied for this sequence, or null when the stored prompt was
 * synthesized from the clips. Sequences rendered before the override was recorded are resolved
 * from their request key, which was computed from the caller's prompt and nothing else.
 */
function callerFoleyPrompt(row: SequenceRowLike, render: SequenceRender): string | null {
  if (!row.generateFoleyAudio) return null;
  if (render.foleyPromptOverride !== undefined) {
    return typeof render.foleyPromptOverride === "string" && render.foleyPromptOverride.trim()
      ? render.foleyPromptOverride.trim()
      : null;
  }
  const stored = row.foleyPrompt?.trim();
  if (!stored || !render.requestKey || !Array.isArray(render.sourceFrameImageUrls)) return null;
  const keyWithStoredPrompt = sequenceRequestKey({
    frameImageUrls: render.sourceFrameImageUrls,
    durationPerClip: row.durationPerClip,
    preset: row.pacingStyle as MotionPresetKey,
    motionCurve: render.motionCurve,
    notes: render.notes,
    generateFoleyAudio: true,
    foleyPrompt: stored,
  });
  return keyWithStoredPrompt === render.requestKey ? stored : null;
}

function toDto(row: SequenceRowLike, frameImageMap: Map<string, string>): SequenceDto {
  const frameIds = parseStringArray(row.frameIdsJson);
  const transitionIds = parseStringArray(row.transitionIdsJson);
  const render = parseSequenceRender(row.renderJson);
  const completed = row.status === "completed";
  const currentUrls = frameIds.map((id) => frameImageMap.get(id) ?? null);
  return {
    id: row.id,
    status: row.status === "completed" || row.status === "failed" ? row.status : "generating",
    projectId: row.projectId,
    frameIds,
    transitionIds,
    durationPerClip: row.durationPerClip,
    totalDuration: row.totalDuration,
    pacingStyle: row.pacingStyle,
    motionCurve: render.motionCurve ?? null,
    notes: render.notes ?? null,
    generateFoleyAudio: row.generateFoleyAudio,
    foleyPrompt: row.foleyPrompt ?? null,
    foleyPromptOverride: callerFoleyPrompt(row, render),
    videoUrl: completed && row.videoUrl ? row.videoUrl : null,
    posterUrl: completed ? (render.posterUrl ?? null) : null,
    width: render.width ?? null,
    height: render.height ?? null,
    fps: render.fps ?? null,
    hasAudio: Boolean(render.hasAudio),
    bytes: render.bytes ?? null,
    stale: isSequenceStale(render, currentUrls),
    progress: render.progress ?? null,
    error: row.status === "failed" ? (render.error ?? "The sequence render failed") : null,
    foleyMeta: render.foleyMeta ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function removeQuietly(mediaStore: MediaStore, keys: string[]): Promise<void> {
  for (const key of keys) {
    try {
      await mediaStore.delete(key);
    } catch (cleanupError: unknown) {
      console.error(`Could not remove sequence file ${key}:`, cleanupError);
    }
  }
}

function synthesizeFoleyPrompt(
  transitions: readonly TransitionDto[],
  durationPerClip: number,
  overridePrompt?: string
): string {
  const trimmed = overridePrompt?.trim();
  if (trimmed) return trimmed;

  const segments = transitions.map((transition, index) => {
    const startS = index * durationPerClip;
    const endS = (index + 1) * durationPerClip;
    const cue = transition.foleyPrompt?.trim() || "subtle cinematic ambient atmosphere and camera movement";
    return `[${startS}s-${endS}s] ${cue}`;
  });
  const combined = segments.join("; ");
  return combined.length > MAX_SYNTHESIZED_FOLEY_CHARS
    ? `${combined.slice(0, MAX_SYNTHESIZED_FOLEY_CHARS - 1)}…`
    : combined;
}

interface SequenceJobInput {
  id: string;
  projectId: string;
  frameIds: string[];
  durationPerClip: 3 | 5;
  totalDuration: number;
  presetKey: MotionPresetKey;
  motionCurve?: MotionCurve;
  notes?: string;
  generateFoleyAudio: boolean;
  foleyPrompt?: string;
  force?: boolean;
  render: SequenceRender;
}

/** Runs the sequential transition generation, ffmpeg stitching, and optional Foley audio muxing. Never rejects. */
async function runSequenceJob(input: SequenceJobInput, options: SequenceServiceOptions | undefined): Promise<void> {
  const mediaStore = options?.mediaStore ?? getMediaStore();
  const written: string[] = [];
  let render: SequenceRender = input.render;

  const pairs = Array.from({ length: input.frameIds.length - 1 }, (_, i) => ({
    startFrameId: input.frameIds[i],
    endFrameId: input.frameIds[i + 1],
  }));

  const saveProgress = async (
    transitionIds: string[],
    completedClips: number,
    stage: SequenceStage,
    foleyPrompt?: string
  ) => {
    render = {
      ...render,
      progress: {
        totalClips: pairs.length,
        completedClips,
        stage,
      },
    };
    await videoRepository.updateVideoSequence(input.id, {
      transitionIds,
      ...(foleyPrompt !== undefined ? { foleyPrompt } : {}),
      renderJson: JSON.stringify(render),
    });
  };

  try {
    const seenPairs = new Map<string, TransitionDto>();
    const transitionIds: string[] = [];
    const orderedTransitions: TransitionDto[] = [];

    await saveProgress(transitionIds, 0, "rendering_clips");

    for (let i = 0; i < pairs.length; i++) {
      const pair = pairs[i];
      const pairKey = `${pair.startFrameId}->${pair.endFrameId}`;
      const existing = seenPairs.get(pairKey);

      if (existing) {
        transitionIds.push(existing.id);
        orderedTransitions.push(existing);
        await saveProgress(transitionIds, i + 1, "rendering_clips");
        continue;
      }

      const created = await createTransition(
        {
          startFrameId: pair.startFrameId,
          endFrameId: pair.endFrameId,
          durationSeconds: input.durationPerClip,
          pacingStyle: input.presetKey,
          motionCurve: input.motionCurve,
          notes: input.notes,
          // Pass force only on the first occurrence of this pair inside the sequence
          ...(input.force ? { force: true } : {}),
        },
        options
      );

      transitionIds.push(created.transition.id);
      await saveProgress(transitionIds, i, "rendering_clips");

      if (created.transition.status === "generating") {
        await waitForTransitionJob(created.transition.id);
      }

      const done = await getTransition(created.transition.id);
      if (done.status !== "completed" || !done.videoUrl) {
        throw new SequenceRenderError(
          done.error
            ? `Clip ${i + 1} (${pair.startFrameId} → ${pair.endFrameId}) failed: ${done.error}`
            : `Clip ${i + 1} (${pair.startFrameId} → ${pair.endFrameId}) did not complete`
        );
      }

      seenPairs.set(pairKey, done);
      orderedTransitions.push(done);
      await saveProgress(transitionIds, i + 1, "rendering_clips");
    }

    await saveProgress(transitionIds, pairs.length, "stitching");

    const clipBuffers: Buffer[] = [];
    for (const transition of orderedTransitions) {
      try {
        clipBuffers.push(await mediaStore.get(videoKey(transition.id)));
      } catch (err: unknown) {
        throw new SequenceRenderError(
          `Clip ${transition.id} video file could not be read: ${errorMessage(err)}`
        );
      }
    }

    let finalClip = await stitchSequenceClips(clipBuffers);
    const resolvedFoleyPrompt: string | null = input.generateFoleyAudio
      ? synthesizeFoleyPrompt(orderedTransitions, input.durationPerClip, input.foleyPrompt)
      : null;
    let foleyMeta: SequenceFoleyMeta | undefined;

    if (input.generateFoleyAudio && resolvedFoleyPrompt) {
      await saveProgress(transitionIds, pairs.length, "generating_foley", resolvedFoleyPrompt);

      const referenceVideoUrl =
        finalClip.bytes.byteLength <= MAX_REFERENCE_VIDEO_INLINE_BYTES
          ? `data:video/mp4;base64,${finalClip.bytes.toString("base64")}`
          : undefined;

      const foleyResult = await aiRegistry.generateFoley({
        prompt: resolvedFoleyPrompt,
        durationSeconds: input.totalDuration,
        referenceVideoUrl,
        projectId: input.projectId,
        fetchFn: options?.fetchFn,
      });

      let foleyAudioBytes: Buffer;
      try {
        foleyAudioBytes = await loadAssetBytes(foleyResult.audioUrl, {
          ...options,
          maxBytes: MAX_PROVIDER_AUDIO_BYTES,
        });
      } catch (err: unknown) {
        throw new SequenceRenderError(
          `The Foley audio returned by ${foleyResult.provider} (${foleyResult.model}) could not be loaded: ${errorMessage(err)}`
        );
      }

      await saveProgress(transitionIds, pairs.length, "muxing_audio", resolvedFoleyPrompt);

      try {
        finalClip = await stitchSequenceClips(clipBuffers, { foleyAudioBytes });
      } catch (err: unknown) {
        throw new SequenceRenderError(
          `The Foley audio could not be muxed into the sequence: ${errorMessage(err)}`
        );
      }

      foleyMeta = {
        provider: foleyResult.provider,
        model: foleyResult.model,
        latencyMs: foleyResult.latencyMs,
        estimatedUsd: foleyResult.estimatedUsd,
      };
    }

    const posterBytes = await extractFrame(finalClip.bytes, "first");
    const videoFile = await mediaStore.save(sequenceVideoKey(input.id), finalClip.bytes, "video/mp4");
    written.push(sequenceVideoKey(input.id));
    const posterFile = await mediaStore.save(sequencePosterKey(input.id), posterBytes, "image/jpeg");
    written.push(sequencePosterKey(input.id));

    render = {
      ...render,
      posterUrl: posterFile.url,
      width: finalClip.width,
      height: finalClip.height,
      fps: finalClip.fps,
      durationSeconds: finalClip.durationSeconds,
      hasAudio: finalClip.hasAudio,
      bytes: finalClip.bytes.byteLength,
      ...(foleyMeta ? { foleyMeta } : {}),
      progress: {
        totalClips: pairs.length,
        completedClips: pairs.length,
        stage: "completed",
      },
    };

    await videoRepository.updateVideoSequence(input.id, {
      transitionIds,
      foleyPrompt: resolvedFoleyPrompt,
      status: "completed",
      videoUrl: videoFile.url,
      renderJson: JSON.stringify(render),
    });
  } catch (error: unknown) {
    const showable =
      error instanceof SequenceRenderError ||
      error instanceof GridRequestError ||
      error instanceof VideoClipError ||
      error instanceof UnsafeAssetUrlError ||
      error instanceof AIProviderFailoverError ||
      error instanceof AIProviderNotConfiguredError ||
      error instanceof AIProviderEndpointError;

    if (!showable) {
      console.error(`Video sequence ${input.id} failed:`, error);
    }
    await removeQuietly(mediaStore, written);
    const message = showable ? shortError(error) : "The sequence render failed because of a server error";
    try {
      await videoRepository.updateVideoSequence(input.id, {
        status: "failed",
        videoUrl: "",
        renderJson: JSON.stringify({ ...render, posterUrl: undefined, error: message }),
      });
    } catch (updateError: unknown) {
      console.error(`Could not record the failure of video sequence ${input.id}:`, updateError);
    }
  }
}

export interface CreateSequenceResult {
  reused: boolean;
  sequence: SequenceDto;
}

/**
 * Starts a multi-clip video sequence stitch (`POST /api/videos/sequence`, task 6.2).
 * Generates/reuses sequential Start→End transitions for every consecutive pair in `frameIds`,
 * concatenates them via `fluent-ffmpeg`, and optionally layers AI-generated ambient Foley audio.
 */
export async function createSequence(
  rawBody: SequenceRequest,
  options?: SequenceServiceOptions
): Promise<CreateSequenceResult> {
  const body = SequenceRequestSchema.parse(rawBody);
  for (let i = 0; i < body.frameIds.length - 1; i++) {
    if (body.frameIds[i] === body.frameIds[i + 1]) {
      throw new GridRequestError(400, "Consecutive frames in frameIds must be different");
    }
  }
  if (!isMotionPresetKey(body.pacingStyle)) {
    throw new GridRequestError(400, "pacingStyle is not a known motion preset");
  }
  const presetKey: MotionPresetKey = body.pacingStyle;

  const project = await getProjectById(body.projectId);
  if (!project) {
    throw new GridRequestError(404, `Project with ID "${body.projectId}" not found`);
  }

  const uniqueFrameIds = [...new Set(body.frameIds)];
  const frameMap = new Map<string, FrameRecord>();
  for (const frameId of uniqueFrameIds) {
    const frame = await frameRepository.getFrameById(frameId);
    if (!frame) {
      throw new GridRequestError(404, `Frame with ID "${frameId}" not found`);
    }
    frameMap.set(frameId, frame);
  }

  const orderedFrames = body.frameIds.map((id) => frameMap.get(id)!);
  const expectedAspectRatio = orderedFrames[0].grid.aspectRatio;
  for (const frame of orderedFrames) {
    if (frame.grid.projectId !== body.projectId) {
      throw new GridRequestError(409, `Frame "${frame.id}" belongs to a different project`);
    }
    if (frame.grid.status === "generating" || gridStreamManager.isActive(frame.gridId)) {
      throw new GridRequestError(
        409,
        `Grid "${frame.gridId}" of frame "${frame.id}" is generating; a sequence can be made once it is done`
      );
    }
    if (!frame.imageUrl) {
      throw new GridRequestError(409, `Frame "${frame.id}" (slot ${frame.frameIndex}) has no picture yet`);
    }
    if (frame.grid.aspectRatio !== expectedAspectRatio) {
      throw new GridRequestError(
        409,
        `Frame "${frame.id}" is ${frame.grid.aspectRatio} and frame "${orderedFrames[0].id}" is ${expectedAspectRatio}; all frames in a sequence must share the same aspect ratio`
      );
    }
  }

  const frameImageMap = new Map(orderedFrames.map((frame) => [frame.id, frame.imageUrl]));
  const sourceFrameImageUrls = orderedFrames.map((frame) => frame.imageUrl);
  const mediaStore = options?.mediaStore ?? getMediaStore();

  const requestKey = sequenceRequestKey({
    frameImageUrls: sourceFrameImageUrls,
    durationPerClip: body.durationPerClip,
    preset: presetKey,
    motionCurve: body.motionCurve,
    notes: body.notes,
    generateFoleyAudio: body.generateFoleyAudio,
    foleyPrompt: body.foleyPrompt,
  });

  return withGridLock(`video-sequence:${requestKey}`, async () => {
    const earlier = await videoRepository.getVideoSequencesByProject(body.projectId);
    for (const candidate of earlier) {
      if (!sameStringArray(parseStringArray(candidate.frameIdsJson), body.frameIds)) continue;
      if (parseSequenceRender(candidate.renderJson).requestKey !== requestKey) continue;
      const row = await settleInterrupted(candidate);
      if (row.status === "generating") {
        return { reused: true, sequence: toDto(row, frameImageMap) };
      }
      if (row.status === "completed" && !body.force && row.videoUrl && (await mediaStore.exists(sequenceVideoKey(row.id)))) {
        return { reused: true, sequence: toDto(row, frameImageMap) };
      }
    }

    try {
      assertLlmConfigured();
      assertImageProviderConfigured();
    } catch (error: unknown) {
      throw aiRequestError(error, "Video sequence");
    }

    const totalDuration = (body.frameIds.length - 1) * body.durationPerClip;
    const render: SequenceRender = {
      requestKey,
      sourceFrameImageUrls,
      ...(body.motionCurve ? { motionCurve: body.motionCurve } : {}),
      ...(body.notes ? { notes: body.notes } : {}),
      foleyPromptOverride: body.generateFoleyAudio ? (body.foleyPrompt?.trim() || null) : null,
      progress: {
        totalClips: body.frameIds.length - 1,
        completedClips: 0,
        stage: "queued",
      },
    };

    const row = await videoRepository.createVideoSequence({
      projectId: body.projectId,
      frameIds: body.frameIds,
      transitionIds: [],
      durationPerClip: body.durationPerClip,
      totalDuration,
      pacingStyle: presetKey,
      generateFoleyAudio: body.generateFoleyAudio,
      foleyPrompt: body.generateFoleyAudio ? (body.foleyPrompt ?? null) : null,
      videoUrl: "",
      status: "generating",
      renderJson: JSON.stringify(render),
    });

    const job = runSequenceJob(
      {
        id: row.id,
        projectId: body.projectId,
        frameIds: body.frameIds,
        durationPerClip: body.durationPerClip,
        totalDuration,
        presetKey,
        motionCurve: body.motionCurve,
        notes: body.notes,
        generateFoleyAudio: body.generateFoleyAudio,
        foleyPrompt: body.foleyPrompt,
        force: body.force,
        render,
      },
      options
    ).finally(() => {
      jobs.delete(row.id);
    });
    jobs.set(row.id, job);

    return { reused: false, sequence: toDto(row, frameImageMap) };
  });
}

/** One sequence with its render state. Throws GridRequestError 404 for an unknown id. */
export async function getSequence(sequenceId: string): Promise<SequenceDto> {
  const row = await videoRepository.getVideoSequenceById(sequenceId);
  if (!row) {
    throw new GridRequestError(404, `Video sequence with ID "${sequenceId}" not found`);
  }
  const settled = await settleInterrupted(row);
  const frameImageMap = await loadFrameImageMap([settled]);
  return toDto(settled, frameImageMap);
}

/** Lists all sequences for a project, newest first. Throws GridRequestError 404 for an unknown project. */
export async function listSequences(projectId: string): Promise<SequenceDto[]> {
  if (!(await getProjectById(projectId))) {
    throw new GridRequestError(404, `Project with ID "${projectId}" not found`);
  }
  const rows = await videoRepository.getVideoSequencesByProject(projectId);
  const settled: SequenceRowLike[] = [];
  for (const row of rows) {
    settled.push(await settleInterrupted(row));
  }
  const frameImageMap = await loadFrameImageMap(settled);
  return settled.map((row) => toDto(row, frameImageMap));
}

/**
 * Removes a sequence and its files (`sequence.mp4`, `poster.jpg`). Throws 404 for an unknown id
 * and 409 while it is generating.
 */
export async function deleteSequence(sequenceId: string, options?: SequenceServiceOptions): Promise<void> {
  const found = await videoRepository.getVideoSequenceById(sequenceId);
  if (!found) {
    throw new GridRequestError(404, `Video sequence with ID "${sequenceId}" not found`);
  }
  const row = await settleInterrupted(found);
  if (row.status === "generating") {
    throw new GridRequestError(409, `Video sequence "${sequenceId}" is generating; delete it once it is done`);
  }
  await videoRepository.deleteVideoSequence(sequenceId);
  await removeQuietly(options?.mediaStore ?? getMediaStore(), [
    sequenceVideoKey(sequenceId),
    sequencePosterKey(sequenceId),
  ]);
}

/** Resolves when the render job of a sequence (if one runs in this process) has ended. */
export function waitForSequenceJob(sequenceId: string): Promise<void> {
  return jobs.get(sequenceId) ?? Promise.resolve();
}
