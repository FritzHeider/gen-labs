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

export async function reorderGridFrames(
  gridId: string,
  newOrder: Array<{ frameId: string; newFrameIndex: number; newCoordinate: string }>
) {
  return prisma.$transaction(async (tx) => {
    // Step 1: temporarily shift frameIndex to negative values to avoid unique constraint collisions
    for (let i = 0; i < newOrder.length; i++) {
      const item = newOrder[i];
      await tx.gridFrame.update({
        where: { id: item.frameId },
        data: {
          frameIndex: -(i + 100),
        },
      });
    }

    // Step 2: assign target frameIndex and coordinate
    const updated = [];
    for (const item of newOrder) {
      const frame = await tx.gridFrame.update({
        where: { id: item.frameId },
        data: {
          frameIndex: item.newFrameIndex,
          gridCoordinate: item.newCoordinate,
        },
      });
      updated.push(frame);
    }

    return updated.sort((a, b) => a.frameIndex - b.frameIndex);
  });
}

export async function deleteFrame(id: string) {
  return prisma.gridFrame.delete({
    where: { id },
  });
}
