import sharp from "sharp";
import { z } from "zod";
import { AIProviderEndpointError, AIProviderNotConfiguredError } from "@/lib/ai/errors";
import { assertLlmConfigured, generateStructuredCompletion } from "@/lib/ai/llm-client";
import {
  VIDEO_DIRECTOR_SYSTEM_PROMPT,
  VideoDirectorOutput,
  VideoDirectorOutputSchema,
  buildVideoDirectorPrompt,
} from "@/lib/ai/prompts/video-director";
import { aiRegistry, assertImageProviderConfigured } from "@/lib/ai/providers/registry";
import { getProviderTimeoutMs } from "@/lib/ai/providers/request-timeout";
import { AIProviderFailoverError } from "@/lib/ai/providers/types";
import * as frameRepository from "@/lib/db/repositories/frame-repository";
import { getProjectById } from "@/lib/db/repositories/project-repository";
import * as videoRepository from "@/lib/db/repositories/video-repository";
import { aiRequestError } from "@/lib/grids/frame-regenerate";
import { gridStreamManager } from "@/lib/grids/grid-events";
import { withGridLock } from "@/lib/grids/grid-lock";
import { AssetLoadOptions, loadAssetBytes } from "@/lib/grids/image-source";
import { GridRequestError } from "@/lib/grids/presets";
import { extractFrame, normaliseClip } from "@/lib/media/video-clip";
import { getMediaStore, MediaStore } from "@/lib/storage/media-store";
import {
  CameraOverride,
  CameraTrajectoryPlan,
  DEFAULT_MOTION_PRESET,
  DEFAULT_TRANSITION_DURATION,
  MAX_TRANSITION_NOTES_CHARS,
  MOTION_CURVES,
  MOTION_PRESETS,
  MOTION_PRESET_KEYS,
  MotionCurve,
  MotionPresetKey,
  composeProviderPrompt,
  describeCameraTrajectory,
  isMotionPresetKey,
  isTransitionStale,
  providerDurationFor,
  resolveMotion,
  transitionRequestKey,
} from "./motion-plan";

/** Largest clip pulled from a provider into the server process. */
const MAX_PROVIDER_CLIP_BYTES = 64 * 1024 * 1024;
const MAX_ERROR_CHARS = 300;

const CameraOverrideSchema = z
  .object({
    pan: z.enum(["none", "left", "right"]).optional(),
    tilt: z.enum(["none", "up", "down"]).optional(),
    zoom: z.enum(["none", "in", "out"]).optional(),
    truck: z.enum(["none", "left", "right"]).optional(),
    pedestal: z.enum(["none", "up", "down"]).optional(),
    roll_deg: z.number().min(-45, "camera.roll_deg must be -45 to 45").max(45, "camera.roll_deg must be -45 to 45").optional(),
  })
  .strict();

/** Request body of `POST /api/videos/transition`. */
export const TransitionRequestSchema = z
  .object({
    startFrameId: z.string({ required_error: "startFrameId is required" }).min(1, "startFrameId is required"),
    endFrameId: z.string({ required_error: "endFrameId is required" }).min(1, "endFrameId is required"),
    durationSeconds: z
      .union([z.literal(3), z.literal(5)], { errorMap: () => ({ message: "durationSeconds must be 3 or 5" }) })
      .default(DEFAULT_TRANSITION_DURATION),
    pacingStyle: z
      .enum(MOTION_PRESET_KEYS, {
        errorMap: () => ({ message: `pacingStyle must be one of: ${MOTION_PRESET_KEYS.join(", ")}` }),
      })
      .default(DEFAULT_MOTION_PRESET),
    motionCurve: z
      .enum(MOTION_CURVES, { errorMap: () => ({ message: `motionCurve must be one of: ${MOTION_CURVES.join(", ")}` }) })
      .optional(),
    camera: CameraOverrideSchema.optional(),
    notes: z
      .string()
      .trim()
      .max(MAX_TRANSITION_NOTES_CHARS, `notes must be at most ${MAX_TRANSITION_NOTES_CHARS} characters`)
      .optional(),
    force: z.boolean().optional(),
  })
  .strict();
export type TransitionRequest = z.input<typeof TransitionRequestSchema>;

/** What `VideoTransition.renderJson` holds; fields are filled as they become known. */
export interface TransitionRender {
  requestKey?: string;
  sourceStartImageUrl?: string;
  sourceEndImageUrl?: string;
  preset?: string;
  motionCurve?: MotionCurve;
  motionIntensity?: number;
  cameraTrajectory?: CameraTrajectoryPlan;
  cameraSentence?: string;
  providerPrompt?: string;
  negativePrompt?: string;
  cfgScale?: number;
  provider?: string;
  model?: string;
  providerDurationSeconds?: number;
  width?: number;
  height?: number;
  fps?: number;
  durationSeconds?: number;
  posterUrl?: string;
  bytes?: number;
  estimatedUsd?: number;
  latencyMs?: number;
  error?: string;
}

export interface TransitionDto {
  id: string;
  status: "generating" | "completed" | "failed";
  projectId: string;
  startFrameId: string;
  endFrameId: string | null;
  startFrameIndex: number | null;
  endFrameIndex: number | null;
  durationSeconds: number;
  pacingStyle: string;
  motionCurve: MotionCurve | null;
  motionIntensity: number | null;
  cameraTrajectory: CameraTrajectoryPlan | null;
  cameraSentence: string | null;
  transitionNarrative: string | null;
  videoPrompt: string | null;
  foleyPrompt: string | null;
  videoUrl: string | null;
  posterUrl: string | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  /** True when one of the two tiles no longer shows the picture the clip was rendered from. */
  stale: boolean;
  error: string | null;
  meta: { provider: string; model: string; latencyMs: number; estimatedUsd: number } | null;
  createdAt: string;
}

export interface TransitionServiceOptions extends AssetLoadOptions {
  mediaStore?: MediaStore;
}

type TransitionRow = NonNullable<Awaited<ReturnType<typeof videoRepository.getVideoTransitionById>>>;
type TransitionRowLike = Pick<
  TransitionRow,
  | "id"
  | "projectId"
  | "startFrameId"
  | "endFrameId"
  | "durationSeconds"
  | "pacingStyle"
  | "foleyPrompt"
  | "directorJson"
  | "renderJson"
  | "videoUrl"
  | "status"
  | "createdAt"
> & {
  startFrame?: { imageUrl: string; frameIndex: number } | null;
  endFrame?: { imageUrl: string; frameIndex: number } | null;
};
type FrameRecord = NonNullable<Awaited<ReturnType<typeof frameRepository.getFrameById>>>;

// Render jobs of this process, by transition id. Pinned on globalThis like the grid locks: Next.js
// compiles each route into its own bundle, and the POST and GET routes must see the same jobs.
const globalForJobs = globalThis as unknown as { videoTransitionJobs: Map<string, Promise<void>> | undefined };
const jobs: Map<string, Promise<void>> = globalForJobs.videoTransitionJobs ?? new Map();
globalForJobs.videoTransitionJobs = jobs;

export function videoKey(transitionId: string): string {
  return `videos/${transitionId}/transition.mp4`;
}

export function posterKey(transitionId: string): string {
  return `videos/${transitionId}/poster.jpg`;
}

/** A render failure whose text may be shown to the user (it names no server internals). */
class TransitionRenderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TransitionRenderError";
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
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function parseTransitionRender(renderJson: string): TransitionRender {
  return parseObject(renderJson) as TransitionRender;
}

/**
 * How long a `generating` row may be without a job in this process before it counts as lost: both
 * providers may be tried one after the other, each up to the video deadline, plus a minute for the
 * download and the re-encode.
 */
function interruptedAfterMs(): number {
  return 2 * getProviderTimeoutMs("video_gen") + 60_000;
}

/**
 * A row that says `generating` although no job of this process renders it and its time is up was
 * lost (a restart): it is marked failed, as an interrupted grid is.
 */
async function settleInterrupted<T extends TransitionRowLike>(row: T): Promise<T> {
  if (row.status !== "generating" || jobs.has(row.id)) return row;
  if (Date.now() - row.createdAt.getTime() <= interruptedAfterMs()) return row;
  const render: TransitionRender = {
    ...parseTransitionRender(row.renderJson),
    error: "The render was interrupted (the server restarted while it was running); generate it again",
  };
  const renderJson = JSON.stringify(render);
  await videoRepository.updateVideoTransition(row.id, { status: "failed", renderJson });
  return { ...row, status: "failed", renderJson };
}

function toDto(row: TransitionRowLike): TransitionDto {
  const render = parseTransitionRender(row.renderJson);
  const director = parseObject(row.directorJson);
  const text = (value: unknown): string | null => (typeof value === "string" && value.length > 0 ? value : null);
  const completed = row.status === "completed";
  return {
    id: row.id,
    status: row.status === "completed" || row.status === "failed" ? row.status : "generating",
    projectId: row.projectId,
    startFrameId: row.startFrameId,
    endFrameId: row.endFrameId,
    startFrameIndex: row.startFrame?.frameIndex ?? null,
    endFrameIndex: row.endFrame?.frameIndex ?? null,
    durationSeconds: row.durationSeconds,
    pacingStyle: row.pacingStyle,
    motionCurve: render.motionCurve ?? null,
    motionIntensity: render.motionIntensity ?? null,
    cameraTrajectory: render.cameraTrajectory ?? null,
    cameraSentence: render.cameraSentence ?? null,
    transitionNarrative: text(director.transition_narrative),
    videoPrompt: text(director.video_prompt),
    foleyPrompt: row.foleyPrompt,
    videoUrl: completed && row.videoUrl ? row.videoUrl : null,
    posterUrl: completed ? (render.posterUrl ?? null) : null,
    width: render.width ?? null,
    height: render.height ?? null,
    fps: render.fps ?? null,
    stale: isTransitionStale(render, row.startFrame?.imageUrl, row.endFrame?.imageUrl),
    error: row.status === "failed" ? (render.error ?? "The render failed") : null,
    meta:
      render.provider && render.model
        ? {
            provider: render.provider,
            model: render.model,
            latencyMs: render.latencyMs ?? 0,
            estimatedUsd: render.estimatedUsd ?? 0,
          }
        : null,
    createdAt: row.createdAt.toISOString(),
  };
}

async function loadFrame(frameId: string, role: "Start" | "End"): Promise<FrameRecord> {
  const frame = await frameRepository.getFrameById(frameId);
  if (!frame) {
    throw new GridRequestError(404, `${role} frame with ID "${frameId}" not found`);
  }
  return frame;
}

function assertUsable(frame: FrameRecord, role: "Start" | "End"): void {
  if (frame.grid.status === "generating" || gridStreamManager.isActive(frame.gridId)) {
    throw new GridRequestError(
      409,
      `Grid "${frame.gridId}" of the ${role.toLowerCase()} frame is generating; a transition can be made once it is done`
    );
  }
  if (!frame.imageUrl) {
    throw new GridRequestError(409, `${role} frame "${frame.id}" (slot ${frame.frameIndex}) has no picture yet`);
  }
}

function describeOverride(camera: CameraOverride | undefined, curve: MotionCurve | undefined): string[] {
  const parts: string[] = [];
  if (camera) {
    const axes: string[] = [];
    for (const axis of ["pan", "tilt", "zoom", "truck", "pedestal"] as const) {
      if (camera[axis] !== undefined) axes.push(`${axis} ${camera[axis]}`);
    }
    if (camera.roll_deg !== undefined) axes.push(`roll ${camera.roll_deg} degrees`);
    if (axes.length > 0) parts.push(`Camera override (use exactly these values): ${axes.join(", ")}.`);
  }
  if (curve) parts.push(`Motion smoothness override: ${curve}.`);
  return parts;
}

async function removeQuietly(mediaStore: MediaStore, keys: string[]): Promise<void> {
  for (const key of keys) {
    try {
      await mediaStore.delete(key);
    } catch (cleanupError: unknown) {
      console.error(`Could not remove video file ${key}:`, cleanupError);
    }
  }
}

async function tileAsJpegDataUrl(imageUrl: string, options: TransitionServiceOptions | undefined): Promise<string> {
  const bytes = await loadAssetBytes(imageUrl, options);
  const jpeg = await sharp(bytes).flatten({ background: "#000000" }).jpeg({ quality: 92 }).toBuffer();
  return `data:image/jpeg;base64,${jpeg.toString("base64")}`;
}

interface RenderJobInput {
  id: string;
  projectId: string;
  gridId: string;
  durationSeconds: number;
  render: TransitionRender;
}

/** Renders one transition and records the outcome in its row. Never rejects. */
async function runRenderJob(input: RenderJobInput, options: TransitionServiceOptions | undefined): Promise<void> {
  const mediaStore = options?.mediaStore ?? getMediaStore();
  const written: string[] = [];
  let render = input.render;
  try {
    let startImage: string;
    let endImage: string;
    try {
      [startImage, endImage] = await Promise.all([
        tileAsJpegDataUrl(render.sourceStartImageUrl ?? "", options),
        tileAsJpegDataUrl(render.sourceEndImageUrl ?? "", options),
      ]);
    } catch (error: unknown) {
      throw new TransitionRenderError(`A keyframe picture could not be read: ${errorMessage(error)}`);
    }

    const result = await aiRegistry.generateVideo({
      startImageUrl: startImage,
      endImageUrl: endImage,
      prompt: render.providerPrompt,
      negativePrompt: render.negativePrompt || undefined,
      durationSeconds: providerDurationFor(input.durationSeconds),
      cfgScale: render.cfgScale,
      projectId: input.projectId,
      gridId: input.gridId,
      fetchFn: options?.fetchFn,
    });
    render = {
      ...render,
      provider: result.provider,
      model: result.model,
      providerDurationSeconds: result.durationSeconds,
      estimatedUsd: result.estimatedUsd,
      latencyMs: result.latencyMs,
    };

    let clip: Awaited<ReturnType<typeof normaliseClip>>;
    let poster: Buffer;
    try {
      const providerBytes = await loadAssetBytes(result.videoUrl, { ...options, maxBytes: MAX_PROVIDER_CLIP_BYTES });
      clip = await normaliseClip(providerBytes, { durationSeconds: input.durationSeconds });
      poster = await extractFrame(clip.bytes, "first");
    } catch (error: unknown) {
      throw new TransitionRenderError(
        `The clip returned by ${result.provider} (${result.model}) could not be used: ${errorMessage(error)}`
      );
    }

    const video = await mediaStore.save(videoKey(input.id), clip.bytes, "video/mp4");
    written.push(videoKey(input.id));
    const posterFile = await mediaStore.save(posterKey(input.id), poster, "image/jpeg");
    written.push(posterKey(input.id));

    render = {
      ...render,
      width: clip.width,
      height: clip.height,
      fps: clip.fps,
      durationSeconds: clip.durationSeconds,
      posterUrl: posterFile.url,
      bytes: clip.bytes.byteLength,
    };
    await videoRepository.updateVideoTransition(input.id, {
      status: "completed",
      videoUrl: video.url,
      renderJson: JSON.stringify(render),
    });
  } catch (error: unknown) {
    const showable =
      error instanceof TransitionRenderError ||
      error instanceof AIProviderFailoverError ||
      error instanceof AIProviderNotConfiguredError ||
      error instanceof AIProviderEndpointError;
    if (!showable) {
      console.error(`Video transition ${input.id} failed:`, error);
    }
    await removeQuietly(mediaStore, written);
    const message = showable ? shortError(error) : "The render failed because of a server error";
    try {
      await videoRepository.updateVideoTransition(input.id, {
        status: "failed",
        videoUrl: "",
        renderJson: JSON.stringify({ ...render, posterUrl: undefined, error: message }),
      });
    } catch (updateError: unknown) {
      // The row may have been removed with its project while the job ran
      console.error(`Could not record the failure of video transition ${input.id}:`, updateError);
    }
  }
}

export interface CreateTransitionResult {
  /** True when an existing transition answered the request and nothing new was started. */
  reused: boolean;
  transition: TransitionDto;
}

/**
 * Starts the Image-to-Video transition from Start Frame [A] to End Frame [B] (task 6.1).
 *
 * The Video Director (Engine 3) plans the camera trajectory, pacing and prompts; the request's
 * motion preset bounds the intensity and sets the curve; the clip is rendered by the video provider
 * in a background job of this process. The call returns as soon as the row exists (`generating`);
 * `getTransition` shows the outcome. The stored clip is MP4 H.264 at 24 fps, exactly
 * `durationSeconds` long, starting on picture A and ending on picture B.
 *
 * The same request (same two pictures, duration, preset, overrides and notes) made again returns
 * the transition that is generating or completed (`reused`), unless `force` is set.
 *
 * Throws GridRequestError: 400 same frame twice; 404 unknown frame; 409 a frame has no picture,
 * its grid is generating, or the frames differ in project or aspect ratio; 502 the director failed
 * on every LLM provider (no row is written); 503 no LLM or no image provider configured.
 */
export async function createTransition(
  rawBody: TransitionRequest,
  options?: TransitionServiceOptions
): Promise<CreateTransitionResult> {
  const body = TransitionRequestSchema.parse(rawBody);
  if (body.startFrameId === body.endFrameId) {
    throw new GridRequestError(400, "startFrameId and endFrameId must name two different frames");
  }
  if (!isMotionPresetKey(body.pacingStyle)) {
    throw new GridRequestError(400, "pacingStyle is not a known motion preset");
  }
  const presetKey: MotionPresetKey = body.pacingStyle;

  const startFrame = await loadFrame(body.startFrameId, "Start");
  const endFrame = await loadFrame(body.endFrameId, "End");
  if (startFrame.grid.projectId !== endFrame.grid.projectId) {
    throw new GridRequestError(409, "The start and end frames belong to different projects");
  }
  assertUsable(startFrame, "Start");
  assertUsable(endFrame, "End");
  if (startFrame.grid.aspectRatio !== endFrame.grid.aspectRatio) {
    throw new GridRequestError(
      409,
      `The start frame is ${startFrame.grid.aspectRatio} and the end frame is ${endFrame.grid.aspectRatio}; a transition needs two frames of the same aspect ratio`
    );
  }
  const projectId = startFrame.grid.projectId;
  const mediaStore = options?.mediaStore ?? getMediaStore();

  const requestKey = transitionRequestKey({
    startImageUrl: startFrame.imageUrl,
    endImageUrl: endFrame.imageUrl,
    durationSeconds: body.durationSeconds,
    preset: presetKey,
    motionCurve: body.motionCurve,
    camera: body.camera,
    notes: body.notes,
  });

  return withGridLock(`video-transition:${requestKey}`, async () => {
    const earlier = await videoRepository.findVideoTransitionsByStartFrame(startFrame.id);
    for (const candidate of earlier) {
      if (candidate.endFrameId !== endFrame.id) continue;
      if (parseTransitionRender(candidate.renderJson).requestKey !== requestKey) continue;
      const row = await settleInterrupted(candidate);
      if (row.status === "generating") {
        return { reused: true, transition: toDto(row) };
      }
      if (row.status === "completed" && !body.force && row.videoUrl && (await mediaStore.exists(videoKey(row.id)))) {
        return { reused: true, transition: toDto(row) };
      }
    }

    try {
      assertLlmConfigured();
      assertImageProviderConfigured();
    } catch (error: unknown) {
      throw aiRequestError(error, "Video transition");
    }

    const preset = MOTION_PRESETS[presetKey];
    const notes = [body.notes ?? "", ...describeOverride(body.camera, body.motionCurve)].filter(Boolean).join(" ");
    let director: VideoDirectorOutput;
    let directorJson: string;
    try {
      const completion = await generateStructuredCompletion({
        systemPrompt: VIDEO_DIRECTOR_SYSTEM_PROMPT,
        userPrompt: buildVideoDirectorPrompt({
          start_frame: {
            frame_index: startFrame.frameIndex,
            shot_type: startFrame.shotType,
            prompt: startFrame.generationPrompt,
            lens_and_camera: startFrame.lensAndCamera || undefined,
          },
          end_frame: {
            frame_index: endFrame.frameIndex,
            shot_type: endFrame.shotType,
            prompt: endFrame.generationPrompt,
            lens_and_camera: endFrame.lensAndCamera || undefined,
          },
          duration_seconds: body.durationSeconds,
          pacing_style: `${presetKey} — ${preset.pacing}`,
          generate_foley: true,
          additional_notes: notes || undefined,
        }),
        schema: VideoDirectorOutputSchema,
        schemaName: "video_director_output",
        operation: "video_llm",
        projectId,
        gridId: startFrame.gridId,
        fetchFn: options?.fetchFn,
      });
      director = completion.data;
      directorJson = JSON.stringify(completion.data);
    } catch (error: unknown) {
      const mapped = aiRequestError(error, "Video Director");
      if (mapped instanceof GridRequestError) throw mapped;
      if (error instanceof AIProviderEndpointError) throw new GridRequestError(500, error.message);
      throw mapped;
    }

    const motion = resolveMotion(director, presetKey, { motionCurve: body.motionCurve, camera: body.camera });
    const cameraSentence = describeCameraTrajectory(motion.cameraTrajectory, motion.motionCurve, motion.motionIntensity);
    const render: TransitionRender = {
      requestKey,
      sourceStartImageUrl: startFrame.imageUrl,
      sourceEndImageUrl: endFrame.imageUrl,
      preset: presetKey,
      motionCurve: motion.motionCurve,
      motionIntensity: motion.motionIntensity,
      cameraTrajectory: motion.cameraTrajectory,
      cameraSentence,
      providerPrompt: composeProviderPrompt(director.video_prompt, cameraSentence),
      negativePrompt: director.negative_prompt,
      cfgScale: motion.cfgScale,
    };

    const row = await videoRepository.createVideoTransition({
      projectId,
      startFrameId: startFrame.id,
      endFrameId: endFrame.id,
      durationSeconds: body.durationSeconds,
      pacingStyle: presetKey,
      includeFoley: false,
      foleyPrompt: director.foley_audio_prompt,
      directorJson,
      renderJson: JSON.stringify(render),
      videoUrl: "",
      status: "generating",
    });

    const job = runRenderJob(
      { id: row.id, projectId, gridId: startFrame.gridId, durationSeconds: body.durationSeconds, render },
      options
    ).finally(
      () => {
        jobs.delete(row.id);
      }
    );
    jobs.set(row.id, job);

    return { reused: false, transition: toDto(row) };
  });
}

/** One transition with its render state. Throws GridRequestError 404 for an unknown id. */
export async function getTransition(transitionId: string): Promise<TransitionDto> {
  const row = await videoRepository.getVideoTransitionById(transitionId);
  if (!row) {
    throw new GridRequestError(404, `Video transition with ID "${transitionId}" not found`);
  }
  return toDto(await settleInterrupted(row));
}

/** Transitions that start at a frame, or all of a project, newest first. 404 for an unknown frame or project. */
export async function listTransitions(filter: { frameId: string } | { projectId: string }): Promise<TransitionDto[]> {
  let rows: TransitionRowLike[];
  if ("frameId" in filter) {
    if (!(await frameRepository.getFrameById(filter.frameId))) {
      throw new GridRequestError(404, `Frame with ID "${filter.frameId}" not found`);
    }
    rows = await videoRepository.findVideoTransitionsByStartFrame(filter.frameId);
  } else {
    if (!(await getProjectById(filter.projectId))) {
      throw new GridRequestError(404, `Project with ID "${filter.projectId}" not found`);
    }
    rows = await videoRepository.getVideoTransitionsByProject(filter.projectId);
  }
  const settled: TransitionDto[] = [];
  for (const row of rows) {
    settled.push(toDto(await settleInterrupted(row)));
  }
  return settled;
}

/**
 * Removes a transition and its files. Throws GridRequestError 404 for an unknown id and 409 while
 * it is generating (the job would write its files back).
 */
export async function deleteTransition(transitionId: string, options?: TransitionServiceOptions): Promise<void> {
  const found = await videoRepository.getVideoTransitionById(transitionId);
  if (!found) {
    throw new GridRequestError(404, `Video transition with ID "${transitionId}" not found`);
  }
  const row = await settleInterrupted(found);
  if (row.status === "generating") {
    throw new GridRequestError(409, `Video transition "${transitionId}" is generating; delete it once it is done`);
  }
  await videoRepository.deleteVideoTransition(transitionId);
  await removeQuietly(options?.mediaStore ?? getMediaStore(), [videoKey(transitionId), posterKey(transitionId)]);
}

/** Resolves when the render job of a transition (if one runs in this process) has ended. */
export function waitForTransitionJob(transitionId: string): Promise<void> {
  return jobs.get(transitionId) ?? Promise.resolve();
}
