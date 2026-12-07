import { prisma } from "../prisma";

export interface RecordActionSnapshotInput {
  gridId: string;
  actionType: "regenerate_tile" | "inpaint_tile" | "reorder_tiles" | "update_notes" | string;
  snapshot: unknown;
}

export async function recordActionSnapshot(data: RecordActionSnapshotInput) {
  const snapshotJson =
    typeof data.snapshot === "string"
      ? data.snapshot
      : JSON.stringify(data.snapshot);

  return prisma.gridActionHistory.create({
    data: {
      gridId: data.gridId,
      actionType: data.actionType,
      snapshotJson,
    },
  });
}

export async function getGridHistory(gridId: string, limit = 50) {
  return prisma.gridActionHistory.findMany({
    where: { gridId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit,
  });
}

/** History of a grid, newest first, without the (large) snapshot bodies. */
export async function listGridHistorySummaries(gridId: string, limit = 50) {
  return prisma.gridActionHistory.findMany({
    where: { gridId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit,
    select: { id: true, actionType: true, createdAt: true },
  });
}

export async function getLatestSnapshot(gridId: string) {
  return prisma.gridActionHistory.findFirst({
    where: { gridId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
}

export async function getHistoryEntryById(id: string) {
  return prisma.gridActionHistory.findUnique({
    where: { id },
  });
}

export async function clearGridHistory(gridId: string) {
  return prisma.gridActionHistory.deleteMany({
    where: { gridId },
  });
}

/** Thrown by commitGridLayoutChange when the grid's frames are not in the state the caller read. */
export class GridLayoutConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GridLayoutConflictError";
  }
}

/** The frame columns a layout change may write. `frameIndex` and `gridCoordinate` are required. */
export interface GridLayoutFrameWrite {
  id: string;
  frameIndex: number;
  gridCoordinate: string;
  isAnchorReference?: boolean;
  approvalStatus?: string;
  shotType?: string;
  lensAndCamera?: string;
  focalLengthMm?: number;
  aperture?: string;
  cameraAzimuthDeg?: number;
  cameraElevationDeg?: number;
  seed?: number | null;
  safeZoneNotes?: string;
  animaticMotionCue?: string;
  videoHandoffTags?: string;
  directorNote?: string;
  generationPrompt?: string;
  imageUrl?: string;
  previousImageUrl?: string | null;
  depthMapUrl?: string | null;
  cutoutImageUrl?: string | null;
  width?: number;
  height?: number;
  version?: number;
}

export interface CommitGridLayoutChangeInput {
  gridId: string;
  /** The frames as the caller read them; the change is refused if they moved or changed image since. */
  expected: Array<{ id: string; frameIndex: number; imageUrl: string }>;
  /** History entry describing the state BEFORE this change. */
  history: { actionType: string; snapshotJson: string };
  /** New values of every frame of the grid. */
  frames: GridLayoutFrameWrite[];
  grid: { compositeGridUrl: string; anchorSlot: number; assetPresenceJson: string };
}

/**
 * Applies a reorder or a history restore in one transaction: checks the frames are still where the
 * caller saw them, records the history entry, rewrites the frames and updates the grid's composite
 * URL, anchor slot and presence rules. Either all of it is stored or none of it.
 */
export async function commitGridLayoutChange(input: CommitGridLayoutChangeInput) {
  const { gridId } = input;
  return prisma.$transaction(async (tx) => {
    const current = await tx.gridFrame.findMany({
      where: { gridId },
      select: { id: true, frameIndex: true, imageUrl: true },
    });
    const currentById = new Map(current.map((frame) => [frame.id, frame]));
    const unchanged =
      current.length === input.expected.length &&
      input.expected.every((frame) => {
        const now = currentById.get(frame.id);
        return now !== undefined && now.frameIndex === frame.frameIndex && now.imageUrl === frame.imageUrl;
      });
    if (!unchanged) {
      throw new GridLayoutConflictError(`Frames of grid "${gridId}" changed while the layout was being updated`);
    }

    const historyEntry = await tx.gridActionHistory.create({
      data: {
        gridId,
        actionType: input.history.actionType,
        snapshotJson: input.history.snapshotJson,
      },
    });

    // Park every frame on a negative index first so the (gridId, frameIndex) unique constraint
    // cannot collide while frames change places
    for (let i = 0; i < input.frames.length; i++) {
      const parked = await tx.gridFrame.updateMany({
        where: { id: input.frames[i].id, gridId },
        data: { frameIndex: -(i + 100) },
      });
      if (parked.count !== 1) {
        throw new GridLayoutConflictError(
          `Frame "${input.frames[i].id}" no longer belongs to grid "${gridId}"`
        );
      }
    }
    for (const frame of input.frames) {
      const { id, ...data } = frame;
      await tx.gridFrame.updateMany({ where: { id, gridId }, data });
    }

    const grid = await tx.gridGeneration.update({
      where: { id: gridId },
      data: input.grid,
    });
    const frames = await tx.gridFrame.findMany({
      where: { gridId },
      orderBy: { frameIndex: "asc" },
    });
    return { historyEntry, grid, frames };
  });
}
