import { prisma } from "../prisma";
import { DEFAULT_GRID_COORDINATES } from "../../grids/coordinates";

export interface CreateFrameData {
  frameIndex: number;
  gridCoordinate: string;
  isAnchorReference?: boolean;
  approvalStatus?: string;
  shotType: string;
  lensAndCamera: string;
  focalLengthMm?: number;
  aperture?: string;
  cameraAzimuthDeg?: number;
  cameraElevationDeg?: number;
  seed?: number | null;
  safeZoneNotes: string;
  animaticMotionCue: string;
  videoHandoffTags?: string | string[];
  directorNote: string;
  generationPrompt: string;
  imageUrl: string;
  previousImageUrl?: string | null;
  depthMapUrl?: string | null;
  cutoutImageUrl?: string | null;
  width: number;
  height: number;
  version?: number;
}

export interface CreateGridInput {
  projectId: string;
  userPrompt: string;
  parentGridId?: string | null;
  branchedFromSlot?: number | null;
  referenceImageUrl?: string | null;
  anchorSlot?: number;
  workflowPreset?: string;
  customPresetId?: string | null;
  colorLut?: string;
  customLutUrl?: string | null;
  aspectRatio?: string;
  assetTokenIds?: string[] | string;
  /** Per-frame presence rules for the asset tokens: which frames each asset appears in. */
  assetPresence?: Array<{ assetId: string; frames: number[] }>;
  globalStyleJson: string;
  compositeGridUrl?: string | null;
  status?: string;
  scriptBreakdownId?: string | null;
  scriptSceneIndex?: number | null;
  frames?: CreateFrameData[];
}

export const gridWithRelationsInclude = {
  frames: {
    orderBy: { frameIndex: "asc" as const },
    include: {
      upscales: true,
      comments: {
        orderBy: { createdAt: "asc" as const },
      },
    },
  },
  parentGrid: true,
  childGrids: {
    orderBy: { createdAt: "asc" as const },
  },
  history: {
    orderBy: { createdAt: "desc" as const },
    take: 20,
  },
  project: true,
};

export function buildFrameCreateData(frames: CreateFrameData[], anchorSlot: number) {
  return frames.map((frame, idx) => ({
    frameIndex: frame.frameIndex ?? idx + 1,
    gridCoordinate: frame.gridCoordinate ?? DEFAULT_GRID_COORDINATES[idx] ?? `(${Math.floor(idx / 3)},${idx % 3})`,
    isAnchorReference: frame.isAnchorReference ?? (frame.frameIndex === anchorSlot),
    approvalStatus: frame.approvalStatus ?? "pending",
    shotType: frame.shotType,
    lensAndCamera: frame.lensAndCamera,
    focalLengthMm: frame.focalLengthMm ?? 50,
    aperture: frame.aperture ?? "f/2.8",
    cameraAzimuthDeg: frame.cameraAzimuthDeg ?? 0,
    cameraElevationDeg: frame.cameraElevationDeg ?? 0,
    seed: frame.seed ?? null,
    safeZoneNotes: frame.safeZoneNotes,
    animaticMotionCue: frame.animaticMotionCue,
    videoHandoffTags: Array.isArray(frame.videoHandoffTags)
      ? JSON.stringify(frame.videoHandoffTags)
      : frame.videoHandoffTags ?? "[]",
    directorNote: frame.directorNote,
    generationPrompt: frame.generationPrompt,
    imageUrl: frame.imageUrl,
    previousImageUrl: frame.previousImageUrl ?? null,
    depthMapUrl: frame.depthMapUrl ?? null,
    cutoutImageUrl: frame.cutoutImageUrl ?? null,
    width: frame.width,
    height: frame.height,
    version: frame.version ?? 1,
  }));
}

export async function createGrid(data: CreateGridInput) {
  const assetTokens = Array.isArray(data.assetTokenIds)
    ? JSON.stringify(data.assetTokenIds)
    : data.assetTokenIds ?? "[]";

  const framesToCreate = data.frames && data.frames.length > 0
    ? buildFrameCreateData(data.frames, data.anchorSlot ?? 5)
    : undefined;

  return prisma.gridGeneration.create({
    data: {
      projectId: data.projectId,
      parentGridId: data.parentGridId ?? null,
      branchedFromSlot: data.branchedFromSlot ?? null,
      userPrompt: data.userPrompt,
      referenceImageUrl: data.referenceImageUrl ?? null,
      anchorSlot: data.anchorSlot ?? 5,
      workflowPreset: data.workflowPreset ?? "cinematic_default",
      customPresetId: data.customPresetId ?? null,
      colorLut: data.colorLut ?? "Natural",
      customLutUrl: data.customLutUrl ?? null,
      aspectRatio: data.aspectRatio ?? "16:9",
      assetTokenIds: assetTokens,
      assetPresenceJson: JSON.stringify(data.assetPresence ?? []),
      globalStyleJson: data.globalStyleJson,
      compositeGridUrl: data.compositeGridUrl ?? null,
      status: data.status ?? "completed",
      scriptBreakdownId: data.scriptBreakdownId ?? null,
      scriptSceneIndex: data.scriptSceneIndex ?? null,
      ...(framesToCreate
        ? {
            frames: {
              create: framesToCreate,
            },
          }
        : {}),
    },
    include: {
      frames: {
        orderBy: { frameIndex: "asc" },
      },
    },
  });
}

/**
 * Stores the Grid Director's plan on a grid that was created up-front without frames:
 * sets the global style anchor and creates its frame records in one write.
 */
export async function attachFramesToGrid(
  gridId: string,
  data: { globalStyleJson: string; anchorSlot?: number; frames: CreateFrameData[] }
) {
  return prisma.gridGeneration.update({
    where: { id: gridId },
    data: {
      globalStyleJson: data.globalStyleJson,
      frames: {
        create: buildFrameCreateData(data.frames, data.anchorSlot ?? 5),
      },
    },
    include: {
      frames: {
        orderBy: { frameIndex: "asc" },
      },
    },
  });
}

export async function getGridById(id: string) {
  return prisma.gridGeneration.findUnique({
    where: { id },
    include: gridWithRelationsInclude,
  });
}

export async function listGridsByProject(projectId: string) {
  return prisma.gridGeneration.findMany({
    where: { projectId },
    orderBy: { createdAt: "desc" },
    include: {
      frames: {
        orderBy: { frameIndex: "asc" },
      },
      childGrids: true,
      _count: {
        select: {
          frames: true,
          history: true,
        },
      },
    },
  });
}

export async function updateGridStatus(id: string, status: string, compositeGridUrl?: string) {
  return prisma.gridGeneration.update({
    where: { id },
    data: {
      status,
      ...(compositeGridUrl !== undefined ? { compositeGridUrl } : {}),
    },
  });
}

export async function updateGridCompositeUrl(id: string, compositeGridUrl: string) {
  return prisma.gridGeneration.update({
    where: { id },
    data: { compositeGridUrl },
  });
}

export async function branchGrid(
  parentGridId: string,
  branchedFromSlot: number,
  data: Omit<CreateGridInput, "parentGridId" | "branchedFromSlot">
) {
  return createGrid({
    ...data,
    parentGridId,
    branchedFromSlot,
  });
}

export async function updateGridReferenceImage(id: string, referenceImageUrl: string | null) {
  return prisma.gridGeneration.update({
    where: { id },
    data: { referenceImageUrl },
  });
}

/** Frames by id, each with the grid it belongs to. Unknown ids are simply absent from the result. */
export async function getFramesWithGridByIds(frameIds: string[]) {
  return prisma.gridFrame.findMany({
    where: { id: { in: frameIds } },
    include: { grid: true },
  });
}

export async function deleteGrid(id: string) {
  return prisma.gridGeneration.delete({
    where: { id },
  });
}
