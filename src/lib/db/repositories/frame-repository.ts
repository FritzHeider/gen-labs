import { prisma } from "../prisma";

export interface UpdateFrameInput {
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
  videoHandoffTags?: string | string[];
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

export async function getFrameById(id: string) {
  return prisma.gridFrame.findUnique({
    where: { id },
    include: {
      grid: true,
      upscales: {
        orderBy: { createdAt: "desc" },
      },
      comments: {
        orderBy: { createdAt: "asc" },
      },
      startForVideos: true,
      endForVideos: true,
    },
  });
}

export async function getFrameByGridAndIndex(gridId: string, frameIndex: number) {
  return prisma.gridFrame.findUnique({
    where: {
      gridId_frameIndex: {
        gridId,
        frameIndex,
      },
    },
    include: {
      upscales: true,
      comments: {
        orderBy: { createdAt: "asc" },
      },
    },
  });
}

export async function getFramesByGrid(gridId: string) {
  return prisma.gridFrame.findMany({
    where: { gridId },
    orderBy: { frameIndex: "asc" },
    include: {
      upscales: true,
      comments: {
        orderBy: { createdAt: "asc" },
      },
    },
  });
}

export async function updateFrame(id: string, data: UpdateFrameInput) {
  const updateData: Record<string, unknown> = { ...data };

  if (data.videoHandoffTags !== undefined) {
    updateData.videoHandoffTags = Array.isArray(data.videoHandoffTags)
      ? JSON.stringify(data.videoHandoffTags)
      : data.videoHandoffTags;
  }

  return prisma.gridFrame.update({
    where: { id },
    data: updateData,
    include: {
      upscales: true,
      comments: true,
    },
  });
}

export async function updateFrameByGridAndIndex(
  gridId: string,
  frameIndex: number,
  data: UpdateFrameInput
) {
  const updateData: Record<string, unknown> = { ...data };

  if (data.videoHandoffTags !== undefined) {
    updateData.videoHandoffTags = Array.isArray(data.videoHandoffTags)
      ? JSON.stringify(data.videoHandoffTags)
      : data.videoHandoffTags;
  }

  return prisma.gridFrame.update({
    where: {
      gridId_frameIndex: {
        gridId,
        frameIndex,
      },
    },
    data: updateData,
    include: {
      upscales: true,
      comments: true,
    },
  });
}

export async function updateFrameApproval(
  id: string,
  approvalStatus: "pending" | "approved" | "revision_needed"
) {
  return prisma.gridFrame.update({
    where: { id },
    data: { approvalStatus },
  });
}

/**
 * Moves frames of one grid to new slots in a single transaction. Every frame id must belong to
 * `gridId`; a frame of another grid (or an unknown id) aborts the whole move.
 */
export async function reorderGridFrames(
  gridId: string,
  newOrder: Array<{ frameId: string; newFrameIndex: number; newCoordinate: string }>
) {
  return prisma.$transaction(async (tx) => {
    // Step 1: park the moving frames on negative indexes so the (gridId, frameIndex) unique
    // constraint cannot collide while they change places
    for (let i = 0; i < newOrder.length; i++) {
      const parked = await tx.gridFrame.updateMany({
        where: { id: newOrder[i].frameId, gridId },
        data: { frameIndex: -(i + 100) },
      });
      if (parked.count !== 1) {
        throw new Error(`Frame "${newOrder[i].frameId}" does not belong to grid "${gridId}"`);
      }
    }

    // Step 2: assign target frameIndex and coordinate
    for (const item of newOrder) {
      await tx.gridFrame.updateMany({
        where: { id: item.frameId, gridId },
        data: { frameIndex: item.newFrameIndex, gridCoordinate: item.newCoordinate },
      });
    }

    return tx.gridFrame.findMany({
      where: { gridId, id: { in: newOrder.map((item) => item.frameId) } },
      orderBy: { frameIndex: "asc" },
    });
  });
}

export async function deleteFrame(id: string) {
  return prisma.gridFrame.delete({
    where: { id },
  });
}
