import sharp from "sharp";
import { z } from "zod";
import {
  AspectRatioEnum,
  AssetLockerToken,
  CustomPresetSlot,
  GridDirectorOutput,
  GridFrameOutput,
  LockedStyleAnchor,
  WorkflowPresetEnum,
  getGridCoordinate,
} from "@/lib/ai/prompts";
import { assertLlmConfigured, LlmProvider } from "@/lib/ai/llm-client";
import { assertImageProviderConfigured } from "@/lib/ai/providers/registry";
import { AIProviderName } from "@/lib/ai/providers/types";
import { AssetPresenceRule } from "@/lib/assets/types";
import {
  CreateFrameData,
  branchGrid,
  createGrid,
  deleteGrid,
  getFramesWithGridByIds,
  listGridsByProject,
  updateGridReferenceImage,
} from "@/lib/db/repositories/grid-repository";
import { updateFrameByGridAndIndex } from "@/lib/db/repositories/frame-repository";
import { getProjectById } from "@/lib/db/repositories/project-repository";
import { assignUsageLogsToGrid } from "@/lib/db/repositories/telemetry-repository";
import { getMediaStore, MediaStore } from "@/lib/storage/media-store";
import { aiRequestError, parseLockedStyleAnchor, splitPromptClauses } from "./frame-regenerate";
import { gridStreamManager } from "./grid-events";
import {
  GridPlanResult,
  TileGenerationOptions,
  generateStructuredGridPlan,
  resolveAssetLockerTokens,
  startGridTileGeneration,
} from "./grid-generator";
import { GridRecord, loadEditableGrid, parsePresenceRules } from "./grid-history";
import { AssetLoadOptions, loadAssetBytes } from "./image-source";
import { GridRequestError, resolveCustomPresetSlots } from "./presets";
import { getDimensionsForAspectRatio } from "./types";

const BuiltInWorkflowPresetEnum = WorkflowPresetEnum.exclude(["custom"]);
const ALL_SLOTS = [1, 2, 3, 4, 5, 6, 7, 8, 9];

/** Request body of the branch route. An empty body or `{}` branches with the parent's settings. */
export const BranchFrameRequestSchema = z
  .object({
    /** What the new grid should explore. Default: the parent grid's prompt. */
    userPrompt: z
      .string()
      .trim()
      .min(1, "userPrompt must not be empty")
      .max(2000, "userPrompt must be at most 2000 characters")
      .optional(),
    /** Slot of the new grid that shows the source picture. */
    anchorSlot: z.number().int().min(1, "anchorSlot must be 1 to 9").max(9, "anchorSlot must be 1 to 9").default(5),
    /** A built-in preset for the new grid instead of the parent's. */
    workflowPreset: BuiltInWorkflowPresetEnum.optional(),
    /** The frame the client believes sits in the slot; the request is refused if another one does. */
    expectedFrameId: z.string().min(1).optional(),
  })
  .strict();
export type BranchFrameRequest = z.infer<typeof BranchFrameRequestSchema>;

/** Request body of the pinboard route. */
export const PinboardGridRequestSchema = z
  .object({
    /** Frames to pin, in slot order: the first id becomes slot 1. */
    sourceFrameIds: z
      .array(z.string().min(1, "a frame id must not be empty").max(64, "a frame id is at most 64 characters"))
      .min(1, "sourceFrameIds must list at least one frame")
      .max(9, "sourceFrameIds must list at most 9 frames")
      .refine((ids) => new Set(ids).size === ids.length, {
        message: "sourceFrameIds must not contain the same frame twice",
      }),
    title: z
      .string()
      .trim()
      .min(1, "title must not be empty")
      .max(120, "title must be at most 120 characters")
      .optional(),
    aspectRatio: AspectRatioEnum.optional(),
  })
  .strict();
export type PinboardGridRequest = z.infer<typeof PinboardGridRequestSchema>;

export interface GridPlanMeta {
  provider: LlmProvider;
  model: string;
  latencyMs: number;
  estimatedUsd: number;
}

export interface BranchGridResult {
  gridId: string;
  streamUrl: string;
  status: "generating";
  parentGridId: string;
  /** Slot of the parent grid the source frame sat in when the branch was made. */
  branchedFromSlot: number;
  sourceFrameId: string;
  anchorSlot: number;
  workflowPreset: string;
  aspectRatio: string;
  plan: GridDirectorOutput;
  meta: GridPlanMeta;
}

export interface PinnedFrameResult {
  slot: number;
  sourceFrameId: string;
  sourceGridId: string;
  /** True when the picture had another size and was cover-fitted to the new grid's tile size. */
  resized: boolean;
}

export interface PinboardGridResult {
  gridId: string;
  streamUrl: string;
  status: "generating";
  title: string;
  aspectRatio: string;
  pinned: PinnedFrameResult[];
  /** Slots the Grid Director planned and the image provider renders (empty for 9 picked frames). */
  filledSlots: number[];
  /** Present when the Grid Director ran (fewer than 9 picked frames). */
  meta?: GridPlanMeta;
}

export interface ProjectGridSummary {
  id: string;
  userPrompt: string;
  status: string;
  aspectRatio: string;
  parentGridId: string | null;
  branchedFromSlot: number | null;
  compositeGridUrl: string | null;
  createdAt: string;
  childCount: number;
  frames: Array<{ id: string; frameIndex: number; imageUrl: string; shotType: string }>;
}

export interface GridBranchingOptions extends TileGenerationOptions {
  preferredLlmProvider?: LlmProvider;
  preferredImageProvider?: AIProviderName;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function loadOptionsOf(options: GridBranchingOptions | undefined, mediaStore: MediaStore): AssetLoadOptions {
  return { fetchFn: options?.fetchFn, mediaStore, resolveHost: options?.resolveHost };
}

function planMeta(plan: GridPlanResult): GridPlanMeta {
  return {
    provider: plan.provider,
    model: plan.model,
    latencyMs: plan.latencyMs,
    estimatedUsd: plan.estimatedUsd,
  };
}

/** The plan's frame for each wanted slot; a GridRequestError 502 when the director left one out. */
function planFramesBySlot(plan: GridDirectorOutput, slots: number[]): Map<number, GridFrameOutput> {
  const bySlot = new Map<number, GridFrameOutput>();
  for (const frame of plan.frames) {
    if (!bySlot.has(frame.frame_index)) bySlot.set(frame.frame_index, frame);
  }
  const missing = slots.filter((slot) => !bySlot.has(slot));
  if (missing.length > 0) {
    throw new GridRequestError(
      502,
      `The Grid Director returned ${plan.frames.length} frames and none for slot ${missing.join(", ")}`
    );
  }
  return bySlot;
}

function plannedFrameData(
  frame: GridFrameOutput,
  slot: number,
  dimensions: { width: number; height: number }
): CreateFrameData {
  return {
    frameIndex: slot,
    gridCoordinate: getGridCoordinate(slot),
    isAnchorReference: false,
    shotType: frame.shot_type,
    lensAndCamera: frame.lens_and_camera,
    focalLengthMm: Math.round(frame.focal_length_mm),
    aperture: frame.aperture,
    cameraAzimuthDeg: frame.camera_azimuth_deg,
    cameraElevationDeg: frame.camera_elevation_deg,
    safeZoneNotes: frame.safe_zone_notes,
    animaticMotionCue: frame.animatic_motion_cue,
    videoHandoffTags: frame.video_handoff_tags,
    directorNote: frame.director_note,
    generationPrompt: frame.generation_prompt,
    imageUrl: "",
    width: dimensions.width,
    height: dimensions.height,
  };
}

type StoredFrame = GridRecord["frames"][number];

/** A stored frame's shot definition as the data of a new frame in `slot` (no picture yet). */
function copiedFrameData(
  source: Pick<
    StoredFrame,
    | "shotType"
    | "lensAndCamera"
    | "focalLengthMm"
    | "aperture"
    | "cameraAzimuthDeg"
    | "cameraElevationDeg"
    | "seed"
    | "safeZoneNotes"
    | "animaticMotionCue"
    | "videoHandoffTags"
    | "directorNote"
    | "generationPrompt"
  >,
  slot: number,
  dimensions: { width: number; height: number }
): CreateFrameData {
  return {
    frameIndex: slot,
    gridCoordinate: getGridCoordinate(slot),
    isAnchorReference: false,
    approvalStatus: "pending",
    shotType: source.shotType,
    lensAndCamera: source.lensAndCamera,
    focalLengthMm: source.focalLengthMm,
    aperture: source.aperture,
    cameraAzimuthDeg: source.cameraAzimuthDeg,
    cameraElevationDeg: source.cameraElevationDeg,
    seed: source.seed,
    safeZoneNotes: source.safeZoneNotes,
    animaticMotionCue: source.animaticMotionCue,
    videoHandoffTags: source.videoHandoffTags,
    directorNote: source.directorNote,
    generationPrompt: source.generationPrompt,
    imageUrl: "",
    width: dimensions.width,
    height: dimensions.height,
    version: 1,
  };
}

/** Removes a grid that could not be set up completely, with the files written for it. */
async function discardGrid(gridId: string, savedKeys: string[], mediaStore: MediaStore): Promise<void> {
  gridStreamManager.clear(gridId);
  for (const key of savedKeys) {
    try {
      await mediaStore.delete(key);
    } catch (error: unknown) {
      console.error(`Could not remove ${key} of discarded grid ${gridId}:`, error);
    }
  }
  try {
    await deleteGrid(gridId);
  } catch (error: unknown) {
    console.error(`Could not remove discarded grid ${gridId}:`, error);
  }
}

function startWorker(gridId: string, options: GridBranchingOptions | undefined): void {
  startGridTileGeneration(gridId, {
    preferredProvider: options?.preferredImageProvider ?? options?.preferredProvider,
    fetchFn: options?.fetchFn,
    mediaStore: options?.mediaStore,
    resolveHost: options?.resolveHost,
  }).catch((error: unknown) => {
    console.error(`Background tile generation crashed for grid ${gridId}:`, error);
  });
}

/**
 * The parent's asset tokens that still exist, with their presence rules. An asset deleted since the
 * parent was made is left out of the new grid instead of failing the branch.
 */
async function resolveInheritedAssets(
  rules: AssetPresenceRule[]
): Promise<{ rules: AssetPresenceRule[]; tokens: AssetLockerToken[] }> {
  const kept: AssetPresenceRule[] = [];
  const tokens: AssetLockerToken[] = [];
  for (const rule of rules) {
    try {
      tokens.push(...(await resolveAssetLockerTokens([rule])));
      kept.push(rule);
    } catch (error: unknown) {
      if (error instanceof GridRequestError && (error.status === 404 || error.status === 422)) continue;
      throw error;
    }
  }
  return { rules: kept, tokens };
}

/**
 * "Expand from This Frame" (task 4.3): starts a new grid whose anchor slot shows one tile of a
 * completed grid and whose other 8 frames are new angles of that moment.
 *
 * The child inherits the parent's aspect ratio, LUT, preset and asset tokens. The source tile is
 * copied byte for byte under the child's own key (the child never depends on the parent's files) and
 * is not graded again; it is also the picture the Grid Director sees, together with the source
 * frame's definition and the parent's style anchor. The 8 new tiles are rendered from the director's
 * prompts by the ordinary grid worker, with progress on the child's SSE stream.
 *
 * The director runs before any record is written, so a failed plan leaves nothing behind. The parent
 * grid is only read.
 *
 * Throws GridRequestError: 404 unknown grid, 409 parent not completed / slot holds another frame /
 * source tile unreadable / the parent's custom preset is gone, 502 Grid Director failed, 503 no LLM
 * or image provider configured.
 */
export async function branchGridFromFrame(
  parentGridId: string,
  frameIndex: number,
  body: BranchFrameRequest,
  options?: GridBranchingOptions
): Promise<BranchGridResult> {
  const parent = await loadEditableGrid(parentGridId);
  const source = parent.frames.find((frame) => frame.frameIndex === frameIndex);
  if (!source) {
    throw new GridRequestError(409, `Grid "${parentGridId}" has no frame in slot ${frameIndex}`);
  }
  if (body.expectedFrameId && body.expectedFrameId !== source.id) {
    throw new GridRequestError(
      409,
      `Slot ${frameIndex} of grid "${parentGridId}" now holds another frame; reload and try again`
    );
  }

  try {
    assertLlmConfigured();
    assertImageProviderConfigured();
  } catch (error: unknown) {
    throw aiRequestError(error, "Frame branching");
  }

  const mediaStore = options?.mediaStore ?? getMediaStore();
  const loadOptions = loadOptionsOf(options, mediaStore);
  const aspectRatio = AspectRatioEnum.safeParse(parent.aspectRatio);
  const dimensions = getDimensionsForAspectRatio(parent.aspectRatio);

  let sourceBytes: Buffer;
  try {
    sourceBytes = await loadAssetBytes(source.imageUrl, loadOptions);
    await sharp(sourceBytes).metadata();
  } catch (error: unknown) {
    throw new GridRequestError(
      409,
      `The picture in slot ${frameIndex} of grid "${parentGridId}" could not be read (${errorMessage(error)})`
    );
  }

  // Preset: the body's built-in preset, else the parent's (with its custom preset when it has one)
  const parentPreset = WorkflowPresetEnum.safeParse(parent.workflowPreset);
  let workflowPreset = body.workflowPreset ?? (parentPreset.success ? parentPreset.data : "cinematic_default");
  let customPresetId: string | undefined;
  let customSlots: CustomPresetSlot[] | undefined;
  if (!body.workflowPreset && parent.customPresetId) {
    try {
      customSlots = await resolveCustomPresetSlots(parent.customPresetId);
    } catch (error: unknown) {
      if (error instanceof GridRequestError) {
        throw new GridRequestError(
          409,
          `The custom preset of grid "${parentGridId}" can no longer be used (${error.message}); send workflowPreset to branch with a built-in preset`
        );
      }
      throw error;
    }
    customPresetId = parent.customPresetId;
    workflowPreset = "custom";
  } else if (workflowPreset === "custom") {
    // A grid stored as "custom" without a preset id has no slots to inherit
    workflowPreset = "cinematic_default";
  }

  const assets = await resolveInheritedAssets(parsePresenceRules(parent.assetPresenceJson));
  const userPrompt = body.userPrompt ?? parent.userPrompt;
  const anchorSlot = body.anchorSlot;

  let planResult: GridPlanResult;
  try {
    planResult = await generateStructuredGridPlan(
      {
        projectId: parent.projectId,
        userPrompt,
        referenceImageUrl: source.imageUrl,
        anchorSlot,
        workflowPreset,
        customPresetId,
        colorLut: parent.colorLut,
        aspectRatio: aspectRatio.success ? aspectRatio.data : "16:9",
      },
      {
        customSlots,
        assetTokens: assets.tokens,
        preferredProvider: options?.preferredLlmProvider,
        fetchFn: options?.fetchFn,
        loadOptions,
        operation: "grid_director_branch",
        branchSource: {
          parent_frame_index: frameIndex,
          parent_user_prompt: parent.userPrompt,
          shot_type: source.shotType,
          lens_and_camera: source.lensAndCamera,
          generation_prompt: splitPromptClauses(source.generationPrompt).base,
          parent_style_anchor: parseLockedStyleAnchor(parent.globalStyleJson),
        },
      }
    );
  } catch (error: unknown) {
    throw aiRequestError(error, "Grid Director branch planning");
  }
  const plan = planResult.plan;
  const planned = planFramesBySlot(plan, ALL_SLOTS);

  // The anchor frame is the source picture, so it keeps the source frame's shot definition
  const frames: CreateFrameData[] = ALL_SLOTS.map((slot) =>
    slot === anchorSlot
      ? { ...copiedFrameData(source, slot, dimensions), isAnchorReference: true }
      : plannedFrameData(planned.get(slot)!, slot, dimensions)
  );

  const child = await branchGrid(parent.id, frameIndex, {
    projectId: parent.projectId,
    userPrompt,
    anchorSlot,
    workflowPreset,
    customPresetId: customPresetId ?? null,
    colorLut: parent.colorLut,
    customLutUrl: parent.customLutUrl,
    aspectRatio: parent.aspectRatio,
    assetTokenIds: assets.rules.map((rule) => rule.assetId),
    assetPresence: assets.rules,
    globalStyleJson: JSON.stringify(plan.global_style_anchor),
    status: "generating",
    frames,
  });
  if (planResult.usageLogIds?.length) {
    await assignUsageLogsToGrid(planResult.usageLogIds, child.id);
  }
  gridStreamManager.markActive(child.id);

  const savedKeys: string[] = [];
  try {
    const anchorKey = `grids/${child.id}/frame_${anchorSlot}.webp`;
    const upload = await mediaStore.save(anchorKey, sourceBytes, "image/webp");
    savedKeys.push(anchorKey);
    await updateFrameByGridAndIndex(child.id, anchorSlot, {
      imageUrl: upload.url,
      width: source.width,
      height: source.height,
    });
    await updateGridReferenceImage(child.id, upload.url);
  } catch (error: unknown) {
    await discardGrid(child.id, savedKeys, mediaStore);
    throw error;
  }

  gridStreamManager.publish(child.id, {
    type: "plan_ready",
    gridId: child.id,
    workflowPreset,
    totalFrames: 9,
  });
  startWorker(child.id, options);

  return {
    gridId: child.id,
    streamUrl: `/api/grids/${child.id}/stream`,
    status: "generating",
    parentGridId: parent.id,
    branchedFromSlot: frameIndex,
    sourceFrameId: source.id,
    anchorSlot,
    workflowPreset,
    aspectRatio: parent.aspectRatio,
    plan: {
      ...plan,
      frames: plan.frames.map((frame) => ({ ...frame, is_anchor_reference: frame.frame_index === anchorSlot })),
    },
    meta: planMeta(planResult),
  };
}

function uniqueInOrder<T>(values: T[]): T[] {
  return [...new Set(values)];
}

/**
 * Multi-grid pinboard (task 4.3): builds a "Best-Of" grid from 1 to 9 frames picked from completed
 * grids of one project (parents and branch children alike).
 *
 * The picked frames fill slots 1..N in the order given. Each picture is copied under the new grid's
 * own key: byte for byte when it already has the target tile size, cover-fitted otherwise. With 9
 * picks no AI provider is called. With fewer, one Grid Director call plans the open slots around
 * the pinned frames and the ordinary grid worker renders them; the worker keeps the pinned tiles as
 * they are and stitches the contact sheet. The source grids are only read.
 *
 * Throws GridRequestError: 404 unknown project, or a frame id that is unknown or belongs to another
 * project (same answer for both); 409 a source grid is not completed or a picked picture cannot be
 * read; 502 Grid Director failed; 503 providers not configured (fewer than 9 picks only).
 */
export async function createPinboardGrid(
  projectId: string,
  body: PinboardGridRequest,
  options?: GridBranchingOptions
): Promise<PinboardGridResult> {
  const project = await getProjectById(projectId);
  if (!project) {
    throw new GridRequestError(404, `Project with ID "${projectId}" not found`);
  }

  const found = await getFramesWithGridByIds(body.sourceFrameIds);
  const picks = body.sourceFrameIds.map((frameId) => {
    const frame = found.find((candidate) => candidate.id === frameId);
    if (!frame || frame.grid.projectId !== projectId) {
      throw new GridRequestError(404, `Frame "${frameId}" not found in project "${projectId}"`);
    }
    return frame;
  });

  for (const frame of picks) {
    const grid = frame.grid;
    if (grid.status !== "completed" || gridStreamManager.isActive(grid.id)) {
      throw new GridRequestError(
        409,
        `Frame "${frame.id}" belongs to grid "${grid.id}", which is ${
          gridStreamManager.isActive(grid.id) ? "generating" : grid.status
        }; only frames of completed grids can be pinned`
      );
    }
    if (!frame.imageUrl) {
      throw new GridRequestError(409, `Frame "${frame.id}" has no picture`);
    }
  }

  const sourceGrids = uniqueInOrder(picks.map((frame) => frame.grid.id)).map(
    (gridId) => picks.find((frame) => frame.grid.id === gridId)!.grid
  );
  const firstGrid = sourceGrids[0];
  const aspectRatio = body.aspectRatio ?? firstGrid.aspectRatio;
  const directorAspect = AspectRatioEnum.safeParse(aspectRatio);
  const dimensions = getDimensionsForAspectRatio(aspectRatio);
  const sharedLut = sourceGrids.every(
    (grid) => grid.colorLut === firstGrid.colorLut && grid.customLutUrl === firstGrid.customLutUrl
  );
  const colorLut = sharedLut ? firstGrid.colorLut : "Natural";
  const customLutUrl = sharedLut ? firstGrid.customLutUrl : null;
  const firstPreset = BuiltInWorkflowPresetEnum.safeParse(firstGrid.workflowPreset);
  const workflowPreset = firstPreset.success ? firstPreset.data : "cinematic_default";
  const count = picks.length;
  const title = body.title ?? `Best-Of Pinboard (${count} frame${count === 1 ? "" : "s"})`;

  const mediaStore = options?.mediaStore ?? getMediaStore();
  const loadOptions = loadOptionsOf(options, mediaStore);

  // Every picked picture at the new grid's tile size
  const tiles: Array<{ bytes: Buffer; resized: boolean }> = [];
  for (const frame of picks) {
    try {
      const bytes = await loadAssetBytes(frame.imageUrl, loadOptions);
      const meta = await sharp(bytes).metadata();
      if (meta.format === "webp" && meta.width === dimensions.width && meta.height === dimensions.height) {
        tiles.push({ bytes, resized: false });
      } else {
        const fitted = await sharp(bytes)
          .rotate()
          .resize(dimensions.width, dimensions.height, { fit: "cover", position: "centre" })
          .webp({ quality: 92 })
          .toBuffer();
        tiles.push({ bytes: fitted, resized: true });
      }
    } catch (error: unknown) {
      throw new GridRequestError(409, `The picture of frame "${frame.id}" could not be read (${errorMessage(error)})`);
    }
  }

  const openSlots = ALL_SLOTS.filter((slot) => slot > count);
  let planResult: GridPlanResult | undefined;
  let planned = new Map<number, GridFrameOutput>();
  let globalStyleJson = firstGrid.globalStyleJson;

  if (openSlots.length > 0) {
    try {
      assertLlmConfigured();
      assertImageProviderConfigured();
    } catch (error: unknown) {
      throw aiRequestError(error, "Pinboard grid");
    }
    const sourcePrompts = uniqueInOrder(sourceGrids.map((grid) => grid.userPrompt));
    try {
      planResult = await generateStructuredGridPlan(
        {
          projectId,
          userPrompt: body.title ?? sourcePrompts.join(" | "),
          workflowPreset,
          colorLut,
          aspectRatio: directorAspect.success ? directorAspect.data : "16:9",
        },
        {
          preferredProvider: options?.preferredLlmProvider,
          fetchFn: options?.fetchFn,
          loadOptions,
          operation: "grid_director_pinboard",
          directorImageUrl: picks[0].imageUrl,
          pinboardContext: {
            pinned_frames: picks.map((frame, idx) => ({
              frame_index: idx + 1,
              shot_type: frame.shotType,
              lens_and_camera: frame.lensAndCamera,
              generation_prompt: splitPromptClauses(frame.generationPrompt).base,
            })),
            source_style_anchors: sourceGrids
              .map((grid) => parseLockedStyleAnchor(grid.globalStyleJson))
              .filter((anchor): anchor is LockedStyleAnchor => anchor !== undefined),
            source_prompts: sourcePrompts,
          },
        }
      );
    } catch (error: unknown) {
      throw aiRequestError(error, "Grid Director pinboard planning");
    }
    planned = planFramesBySlot(planResult.plan, openSlots);
    globalStyleJson = JSON.stringify(planResult.plan.global_style_anchor);
  }

  const frames: CreateFrameData[] = ALL_SLOTS.map((slot) =>
    slot <= count
      ? copiedFrameData(picks[slot - 1], slot, dimensions)
      : plannedFrameData(planned.get(slot)!, slot, dimensions)
  );

  const grid = await createGrid({
    projectId,
    userPrompt: title,
    anchorSlot: 5,
    workflowPreset,
    colorLut,
    customLutUrl,
    aspectRatio,
    globalStyleJson,
    status: "generating",
    frames,
  });
  if (planResult?.usageLogIds?.length) {
    await assignUsageLogsToGrid(planResult.usageLogIds, grid.id);
  }
  gridStreamManager.markActive(grid.id);

  const savedKeys: string[] = [];
  try {
    for (const [idx, tile] of tiles.entries()) {
      const slot = idx + 1;
      const key = `grids/${grid.id}/frame_${slot}.webp`;
      const upload = await mediaStore.save(key, tile.bytes, "image/webp");
      savedKeys.push(key);
      await updateFrameByGridAndIndex(grid.id, slot, { imageUrl: upload.url });
    }
  } catch (error: unknown) {
    await discardGrid(grid.id, savedKeys, mediaStore);
    throw error;
  }

  gridStreamManager.publish(grid.id, {
    type: "plan_ready",
    gridId: grid.id,
    workflowPreset,
    totalFrames: 9,
  });
  startWorker(grid.id, options);

  return {
    gridId: grid.id,
    streamUrl: `/api/grids/${grid.id}/stream`,
    status: "generating",
    title,
    aspectRatio,
    pinned: picks.map((frame, idx) => ({
      slot: idx + 1,
      sourceFrameId: frame.id,
      sourceGridId: frame.grid.id,
      resized: tiles[idx].resized,
    })),
    filledSlots: openSlots,
    ...(planResult ? { meta: planMeta(planResult) } : {}),
  };
}

/** The grids of a project, newest first, with what the pinboard and the lineage view show. */
export async function listProjectGrids(projectId: string): Promise<ProjectGridSummary[]> {
  const project = await getProjectById(projectId);
  if (!project) {
    throw new GridRequestError(404, `Project with ID "${projectId}" not found`);
  }
  const grids = await listGridsByProject(projectId);
  return grids.map((grid) => ({
    id: grid.id,
    userPrompt: grid.userPrompt,
    status: grid.status,
    aspectRatio: grid.aspectRatio,
    parentGridId: grid.parentGridId,
    branchedFromSlot: grid.branchedFromSlot,
    compositeGridUrl: grid.compositeGridUrl,
    createdAt: grid.createdAt.toISOString(),
    childCount: grid.childGrids.length,
    frames: grid.frames.map((frame) => ({
      id: frame.id,
      frameIndex: frame.frameIndex,
      imageUrl: frame.imageUrl,
      shotType: frame.shotType,
    })),
  }));
}
