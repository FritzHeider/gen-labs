import { randomBytes } from "node:crypto";
import { z } from "zod";
import { getGridById } from "@/lib/db/repositories/grid-repository";
import * as historyRepository from "@/lib/db/repositories/history-repository";
import { getMediaStore, MediaStore } from "@/lib/storage/media-store";
import { AssetPresenceRule } from "@/lib/assets/types";
import { stitchGridContactSheet } from "./contact-sheet";
import { DEFAULT_GRID_COORDINATES } from "./coordinates";
import { resolveDerivedColumns } from "./derived-plan";
import { gridStreamManager } from "./grid-events";
import { withGridLock } from "./grid-lock";
import { AssetLoadOptions, HostResolver, loadAssetBytes } from "./image-source";
import { GridRequestError } from "./presets";

const SLOT_COUNT = 9;

const SlotSchema = z.number().int().min(1).max(SLOT_COUNT);

/** Every GridFrame column a snapshot keeps (all scalar columns except gridId and updatedAt). */
export const GridFrameSnapshotSchema = z.object({
  id: z.string().min(1),
  frameIndex: SlotSchema,
  gridCoordinate: z.string(),
  isAnchorReference: z.boolean(),
  approvalStatus: z.string(),
  shotType: z.string(),
  lensAndCamera: z.string(),
  focalLengthMm: z.number().int(),
  aperture: z.string(),
  cameraAzimuthDeg: z.number(),
  cameraElevationDeg: z.number(),
  seed: z.number().int().nullable(),
  safeZoneNotes: z.string(),
  animaticMotionCue: z.string(),
  videoHandoffTags: z.string(),
  directorNote: z.string(),
  generationPrompt: z.string(),
  imageUrl: z.string().min(1),
  previousImageUrl: z.string().nullable(),
  depthMapUrl: z.string().nullable(),
  cutoutImageUrl: z.string().nullable(),
  width: z.number().int(),
  height: z.number().int(),
  version: z.number().int(),
});
export type GridFrameSnapshot = z.infer<typeof GridFrameSnapshotSchema>;

const SnapshotFramesSchema = z
  .array(GridFrameSnapshotSchema)
  .length(SLOT_COUNT, "A snapshot must hold exactly 9 frames")
  .superRefine((frames, ctx) => {
    if (new Set(frames.map((frame) => frame.frameIndex)).size !== frames.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Snapshot frames must cover slots 1..9 once each" });
    }
    if (new Set(frames.map((frame) => frame.id)).size !== frames.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Snapshot frame ids must be distinct" });
    }
  });

/** The state of a grid before an action: what `GridActionHistory.snapshotJson` holds. */
export const GridSnapshotSchema = z.object({
  version: z.literal(1),
  grid: z.object({
    anchorSlot: SlotSchema,
    assetPresenceJson: z.string(),
  }),
  frames: SnapshotFramesSchema,
});
export type GridSnapshot = z.infer<typeof GridSnapshotSchema>;

const PresenceRulesSchema = z.array(
  z.object({ assetId: z.string(), frames: z.array(z.number().int()) })
);

export type GridRecord = NonNullable<Awaited<ReturnType<typeof getGridById>>>;
type FrameRecord = Omit<GridRecord["frames"][number], "upscales" | "comments">;

export interface GridHistoryOptions {
  mediaStore?: MediaStore;
  fetchFn?: typeof fetch;
  resolveHost?: HostResolver;
}

export interface GridLayoutFrameDto extends GridFrameSnapshot {
  gridId: string;
}

export interface GridLayoutResult {
  /** The history entry written by this call; restoring it undoes the call. */
  actionId: string;
  grid: {
    id: string;
    compositeGridUrl: string;
    anchorSlot: number;
    assetPresence: AssetPresenceRule[];
  };
  /** The 9 frames in slot order. */
  frames: GridLayoutFrameDto[];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function toFrameSnapshot(frame: FrameRecord): GridFrameSnapshot {
  return {
    id: frame.id,
    frameIndex: frame.frameIndex,
    gridCoordinate: frame.gridCoordinate,
    isAnchorReference: frame.isAnchorReference,
    approvalStatus: frame.approvalStatus,
    shotType: frame.shotType,
    lensAndCamera: frame.lensAndCamera,
    focalLengthMm: frame.focalLengthMm,
    aperture: frame.aperture,
    cameraAzimuthDeg: frame.cameraAzimuthDeg,
    cameraElevationDeg: frame.cameraElevationDeg,
    seed: frame.seed,
    safeZoneNotes: frame.safeZoneNotes,
    animaticMotionCue: frame.animaticMotionCue,
    videoHandoffTags: frame.videoHandoffTags,
    directorNote: frame.directorNote,
    generationPrompt: frame.generationPrompt,
    imageUrl: frame.imageUrl,
    previousImageUrl: frame.previousImageUrl,
    depthMapUrl: frame.depthMapUrl,
    cutoutImageUrl: frame.cutoutImageUrl,
    width: frame.width,
    height: frame.height,
    version: frame.version,
  };
}

/** Builds the snapshot of a grid's current state (written to history before an action changes it). */
export function buildGridSnapshot(grid: GridRecord): GridSnapshot {
  return {
    version: 1,
    grid: { anchorSlot: grid.anchorSlot, assetPresenceJson: grid.assetPresenceJson },
    frames: [...grid.frames].sort((a, b) => a.frameIndex - b.frameIndex).map(toFrameSnapshot),
  };
}

/**
 * Reads a stored snapshot. Accepts the current `{ version: 1, grid, frames }` shape and the bare
 * array of 9 frames named in the schema comment (which carries no grid fields).
 */
export function parseGridSnapshot(
  snapshotJson: string
): { frames: GridFrameSnapshot[]; grid: GridSnapshot["grid"] | null } | null {
  let raw: unknown;
  try {
    raw = JSON.parse(snapshotJson);
  } catch {
    return null;
  }
  if (Array.isArray(raw)) {
    const frames = SnapshotFramesSchema.safeParse(raw);
    return frames.success ? { frames: frames.data, grid: null } : null;
  }
  const snapshot = GridSnapshotSchema.safeParse(raw);
  return snapshot.success ? { frames: snapshot.data.frames, grid: snapshot.data.grid } : null;
}

export function parsePresenceRules(assetPresenceJson: string): AssetPresenceRule[] {
  try {
    const parsed = PresenceRulesSchema.safeParse(JSON.parse(assetPresenceJson));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

/** Rewrites the frame numbers of presence rules so each rule keeps pointing at the same pictures. */
export function remapAssetPresence(
  rules: AssetPresenceRule[],
  newSlotByOldSlot: Map<number, number>
): AssetPresenceRule[] {
  return rules.map((rule) => ({
    assetId: rule.assetId,
    frames: [...new Set(rule.frames.map((slot) => newSlotByOldSlot.get(slot) ?? slot))].sort((a, b) => a - b),
  }));
}

/** Storage key of a grid's contact sheet, taken from its URL; null when the URL is not one of ours. */
function compositeKeyFromUrl(gridId: string, compositeGridUrl: string | null): string | null {
  if (!compositeGridUrl) return null;
  const name = compositeGridUrl.split(/[?#]/)[0].split("/").pop() ?? "";
  return /^composite(_[0-9a-f]+)?\.webp$/.test(name) ? `grids/${gridId}/${name}` : null;
}

/** Loads a grid and checks it is in a state where its layout may change. */
export async function loadEditableGrid(gridId: string): Promise<GridRecord> {
  const grid = await getGridById(gridId);
  if (!grid) {
    throw new GridRequestError(404, `Grid with ID "${gridId}" not found`);
  }
  if (grid.status !== "completed" || gridStreamManager.isActive(gridId)) {
    throw new GridRequestError(
      409,
      `Grid "${gridId}" is ${gridStreamManager.isActive(gridId) ? "generating" : grid.status}; only a completed grid can be changed`
    );
  }
  const slots = grid.frames.map((frame) => frame.frameIndex).sort((a, b) => a - b);
  if (slots.length !== SLOT_COUNT || slots.some((slot, idx) => slot !== idx + 1)) {
    throw new GridRequestError(409, `Grid "${gridId}" does not have exactly 9 frames in slots 1 to 9`);
  }
  const missing = grid.frames.filter((frame) => !frame.imageUrl).map((frame) => frame.frameIndex);
  if (missing.length > 0) {
    throw new GridRequestError(409, `Grid "${gridId}" has no image in slot ${missing.join(", ")}`);
  }
  return grid;
}

export interface LayoutPlan {
  actionType: "reorder_tiles" | "restore_history" | "regenerate_tile" | "inpaint_tile";
  /** Target state of every frame, in slot order. */
  targetFrames: GridFrameSnapshot[];
  anchorSlot: number;
  assetPresenceJson: string;
}

/**
 * Stitches the contact sheet for the target layout, stores it under a new key and commits the
 * layout with its history entry in one transaction. The previous sheet is removed only after the
 * commit, and the new one is removed if the commit fails, so the stored URL always has a file.
 * The caller must hold the grid's lock and pass the grid as `loadEditableGrid` returned it.
 *
 * `depthMapUrl` / `cutoutImageUrl` of the target frames are not taken from the plan: they belong to
 * a frame's picture (see `derived-plan.ts`). A frame that keeps its picture keeps the stored
 * values; a frame whose picture changes gets the files stored for the new picture, or null.
 */
export async function applyLayout(
  grid: GridRecord,
  plan: LayoutPlan,
  options: GridHistoryOptions | undefined
): Promise<GridLayoutResult> {
  const gridId = grid.id;
  const mediaStore = options?.mediaStore ?? getMediaStore();
  const loadOptions: AssetLoadOptions = {
    fetchFn: options?.fetchFn,
    mediaStore,
    resolveHost: options?.resolveHost,
  };

  const currentById = new Map(grid.frames.map((frame) => [frame.id, frame]));
  const targetFrames = await Promise.all(
    plan.targetFrames.map(async (frame) => {
      const current = currentById.get(frame.id);
      if (current && current.imageUrl === frame.imageUrl) {
        return { ...frame, depthMapUrl: current.depthMapUrl, cutoutImageUrl: current.cutoutImageUrl };
      }
      return { ...frame, ...(await resolveDerivedColumns(frame.id, frame.imageUrl, mediaStore)) };
    })
  );

  let tileBuffers: Buffer[];
  try {
    tileBuffers = await Promise.all(
      targetFrames.map((frame) => loadAssetBytes(frame.imageUrl, loadOptions))
    );
  } catch (error: unknown) {
    throw new GridRequestError(
      409,
      `A tile image of grid "${gridId}" could not be loaded, so the contact sheet cannot be rebuilt (${errorMessage(error)})`
    );
  }

  let sheet: Awaited<ReturnType<typeof stitchGridContactSheet>>;
  try {
    sheet = await stitchGridContactSheet({
      grid,
      project: grid.project,
      framesInSlotOrder: targetFrames,
      tileBuffers,
    });
  } catch (error: unknown) {
    throw new GridRequestError(
      409,
      `The contact sheet of grid "${gridId}" could not be rebuilt from its tiles (${errorMessage(error)})`
    );
  }

  const newKey = `grids/${gridId}/composite_${randomBytes(6).toString("hex")}.webp`;
  const upload = await mediaStore.save(newKey, sheet.buffer, "image/webp");

  let committed: Awaited<ReturnType<typeof historyRepository.commitGridLayoutChange>>;
  try {
    committed = await historyRepository.commitGridLayoutChange({
      gridId,
      expected: grid.frames.map((frame) => ({
        id: frame.id,
        frameIndex: frame.frameIndex,
        imageUrl: frame.imageUrl,
      })),
      history: {
        actionType: plan.actionType,
        snapshotJson: JSON.stringify(buildGridSnapshot(grid)),
      },
      frames: targetFrames,
      grid: {
        compositeGridUrl: upload.url,
        anchorSlot: plan.anchorSlot,
        assetPresenceJson: plan.assetPresenceJson,
      },
    });
  } catch (error: unknown) {
    try {
      await mediaStore.delete(newKey);
    } catch (cleanupError: unknown) {
      console.error(`Could not remove unused contact sheet ${newKey}:`, cleanupError);
    }
    if (error instanceof historyRepository.GridLayoutConflictError) {
      throw new GridRequestError(409, `Grid "${gridId}" was changed by another request; reload and try again`);
    }
    throw error;
  }

  const previousKey = compositeKeyFromUrl(gridId, grid.compositeGridUrl);
  if (previousKey && previousKey !== newKey) {
    try {
      await mediaStore.delete(previousKey);
    } catch (error: unknown) {
      console.error(`Could not remove replaced contact sheet ${previousKey}:`, error);
    }
  }

  // A finished grid keeps its SSE event history for a while; it now shows the old positions.
  // Dropping it makes the stream route rebuild the events from the database.
  gridStreamManager.clear(gridId);

  return {
    actionId: committed.historyEntry.id,
    grid: {
      id: gridId,
      compositeGridUrl: upload.url,
      anchorSlot: committed.grid.anchorSlot,
      assetPresence: parsePresenceRules(committed.grid.assetPresenceJson),
    },
    frames: committed.frames.map((frame) => ({ ...toFrameSnapshot(frame), gridId: frame.gridId })),
  };
}

/** Checks that `permutation` holds each of 1..9 exactly once. */
export function isSlotPermutation(permutation: number[]): boolean {
  return (
    permutation.length === SLOT_COUNT &&
    permutation.every((slot) => Number.isInteger(slot) && slot >= 1 && slot <= SLOT_COUNT) &&
    new Set(permutation).size === SLOT_COUNT
  );
}

/**
 * Moves the tiles of a completed grid. `permutation[i]` is the current slot of the frame that goes
 * to slot `i + 1`. The frame rows move (ids, images, prompts and everything attached stay with the
 * picture), the contact sheet is re-stitched, and the state before the move is recorded in history.
 * Throws GridRequestError: 400 bad permutation, 404 unknown grid, 409 grid not editable.
 */
export async function reorderGridTiles(
  gridId: string,
  permutation: number[],
  options?: GridHistoryOptions
): Promise<GridLayoutResult> {
  if (!isSlotPermutation(permutation)) {
    throw new GridRequestError(400, "order must hold each slot number 1 to 9 exactly once");
  }
  if (permutation.every((slot, idx) => slot === idx + 1)) {
    throw new GridRequestError(400, "The requested order is the current order; nothing to move");
  }

  return withGridLock(gridId, async () => {
    const grid = await loadEditableGrid(gridId);
    const frameBySlot = new Map(grid.frames.map((frame) => [frame.frameIndex, frame]));
    const newSlotByOldSlot = new Map(permutation.map((oldSlot, idx) => [oldSlot, idx + 1]));

    const targetFrames = permutation.map((oldSlot, idx) => {
      const frame = frameBySlot.get(oldSlot);
      if (!frame) {
        throw new GridRequestError(409, `Grid "${gridId}" has no frame in slot ${oldSlot}`);
      }
      return {
        ...toFrameSnapshot(frame),
        frameIndex: idx + 1,
        // The coordinate names the slot, not the picture: keep the label the slot already has
        gridCoordinate: frameBySlot.get(idx + 1)?.gridCoordinate ?? DEFAULT_GRID_COORDINATES[idx],
      };
    });

    const anchorFrame = targetFrames.find((frame) => frame.isAnchorReference);
    return applyLayout(
      grid,
      {
        actionType: "reorder_tiles",
        targetFrames,
        anchorSlot: anchorFrame ? anchorFrame.frameIndex : newSlotByOldSlot.get(grid.anchorSlot) ?? grid.anchorSlot,
        assetPresenceJson: JSON.stringify(
          remapAssetPresence(parsePresenceRules(grid.assetPresenceJson), newSlotByOldSlot)
        ),
      },
      options
    );
  });
}

/**
 * Returns a grid to the state stored in one of its history entries (the state before that action).
 * Nothing is deleted: the state being left is recorded as a new `restore_history` entry, so
 * restoring the returned `actionId` brings it back.
 * Throws GridRequestError: 404 unknown grid or entry (also an entry of another grid), 422 unreadable
 * snapshot, 409 grid not editable or the snapshot's frames/images no longer exist.
 */
export async function restoreGridHistory(
  gridId: string,
  actionId: string,
  options?: GridHistoryOptions
): Promise<GridLayoutResult> {
  return withGridLock(gridId, async () => {
    const grid = await loadEditableGrid(gridId);

    const entry = await historyRepository.getHistoryEntryById(actionId);
    if (!entry || entry.gridId !== gridId) {
      throw new GridRequestError(404, `History entry "${actionId}" not found for grid "${gridId}"`);
    }
    const snapshot = parseGridSnapshot(entry.snapshotJson);
    if (!snapshot) {
      throw new GridRequestError(422, `History entry "${actionId}" does not hold a restorable snapshot`);
    }

    const currentIds = new Set(grid.frames.map((frame) => frame.id));
    const lost = snapshot.frames.filter((frame) => !currentIds.has(frame.id));
    if (lost.length > 0) {
      throw new GridRequestError(
        409,
        `History entry "${actionId}" refers to ${lost.length} frame(s) that no longer exist in this grid`
      );
    }

    const targetFrames = [...snapshot.frames].sort((a, b) => a.frameIndex - b.frameIndex);
    const anchorFrame = targetFrames.find((frame) => frame.isAnchorReference);
    return applyLayout(
      grid,
      {
        actionType: "restore_history",
        targetFrames,
        anchorSlot: snapshot.grid?.anchorSlot ?? anchorFrame?.frameIndex ?? grid.anchorSlot,
        assetPresenceJson: snapshot.grid?.assetPresenceJson ?? grid.assetPresenceJson,
      },
      options
    );
  });
}

export interface GridHistorySummary {
  id: string;
  actionType: string;
  createdAt: string;
}

/** Lists a grid's history entries, newest first. Throws GridRequestError 404 for an unknown grid. */
export async function listGridHistory(gridId: string): Promise<GridHistorySummary[]> {
  const grid = await getGridById(gridId);
  if (!grid) {
    throw new GridRequestError(404, `Grid with ID "${gridId}" not found`);
  }
  const entries = await historyRepository.listGridHistorySummaries(gridId);
  return entries.map((entry) => ({
    id: entry.id,
    actionType: entry.actionType,
    createdAt: entry.createdAt.toISOString(),
  }));
}

/** Request body of the reorder route: a swap of two slots, or a full new order. */
export const ReorderRequestSchema = z.union([
  z
    .object({ fromIndex: SlotSchema, toIndex: SlotSchema })
    .strict()
    .refine((body) => body.fromIndex !== body.toIndex, {
      message: "fromIndex and toIndex must be different slots",
    }),
  z
    .object({
      order: z
        .array(SlotSchema)
        .length(SLOT_COUNT, "order must list exactly 9 slots")
        .refine((order) => new Set(order).size === order.length, {
          message: "order must hold each slot number 1 to 9 exactly once",
        })
        .refine((order) => order.some((slot, idx) => slot !== idx + 1), {
          message: "order is the current order; nothing to move",
        }),
    })
    .strict(),
]);
export type ReorderRequest = z.infer<typeof ReorderRequestSchema>;

/** Turns a reorder request into the permutation `reorderGridTiles` takes. */
export function permutationFromRequest(body: ReorderRequest): number[] {
  if ("order" in body) return [...body.order];
  const permutation = Array.from({ length: SLOT_COUNT }, (_, idx) => idx + 1);
  permutation[body.fromIndex - 1] = body.toIndex;
  permutation[body.toIndex - 1] = body.fromIndex;
  return permutation;
}
