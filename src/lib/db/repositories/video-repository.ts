import { prisma } from "../prisma";

export interface CreateVideoTransitionInput {
  projectId: string;
  startFrameId: string;
  endFrameId?: string | null;
  durationSeconds?: number;
  pacingStyle?: string;
  includeFoley?: boolean;
  foleyPrompt?: string | null;
  directorJson?: string | Record<string, unknown>;
  renderJson?: string | Record<string, unknown>;
  videoUrl: string;
  status?: string;
}

export async function createVideoTransition(data: CreateVideoTransitionInput) {
  const dirJson =
    typeof data.directorJson === "string"
      ? data.directorJson
      : JSON.stringify(data.directorJson ?? {});

  return prisma.videoTransition.create({
    data: {
      projectId: data.projectId,
      startFrameId: data.startFrameId,
      endFrameId: data.endFrameId ?? null,
      durationSeconds: data.durationSeconds ?? 5,
      pacingStyle: data.pacingStyle ?? "smooth_cinematic",
      includeFoley: data.includeFoley ?? false,
      foleyPrompt: data.foleyPrompt ?? null,
      directorJson: dirJson,
      renderJson:
        typeof data.renderJson === "string" ? data.renderJson : JSON.stringify(data.renderJson ?? {}),
      videoUrl: data.videoUrl,
      status: data.status ?? "completed",
    },
    include: {
      startFrame: true,
      endFrame: true,
      project: true,
    },
  });
}

export async function getVideoTransitionsByProject(projectId: string) {
  return prisma.videoTransition.findMany({
    where: { projectId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    include: {
      startFrame: true,
      endFrame: true,
    },
  });
}

export async function getVideoTransitionById(id: string) {
  return prisma.videoTransition.findUnique({
    where: { id },
    include: {
      startFrame: true,
      endFrame: true,
      project: true,
    },
  });
}

export async function updateVideoStatus(
  id: string,
  status: string,
  videoUrl?: string
) {
  return prisma.videoTransition.update({
    where: { id },
    data: {
      status,
      ...(videoUrl ? { videoUrl } : {}),
    },
  });
}

export interface UpdateVideoTransitionInput {
  status?: string;
  videoUrl?: string;
  renderJson?: string | Record<string, unknown>;
}

/** Changes the fields given; unlike `updateVideoStatus` it can also set an empty `videoUrl`. */
export async function updateVideoTransition(id: string, data: UpdateVideoTransitionInput) {
  return prisma.videoTransition.update({
    where: { id },
    data: {
      ...(data.status !== undefined ? { status: data.status } : {}),
      ...(data.videoUrl !== undefined ? { videoUrl: data.videoUrl } : {}),
      ...(data.renderJson !== undefined
        ? { renderJson: typeof data.renderJson === "string" ? data.renderJson : JSON.stringify(data.renderJson) }
        : {}),
    },
  });
}

/** Transitions that start at the frame, newest first. */
export async function findVideoTransitionsByStartFrame(startFrameId: string) {
  return prisma.videoTransition.findMany({
    where: { startFrameId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    include: { startFrame: true, endFrame: true },
  });
}

export async function deleteVideoTransition(id: string) {
  return prisma.videoTransition.delete({
    where: { id },
  });
}

export interface CreateVideoSequenceInput {
  projectId: string;
  frameIds: string[];
  transitionIds?: string[];
  durationPerClip?: number;
  totalDuration: number;
  pacingStyle?: string;
  generateFoleyAudio?: boolean;
  foleyPrompt?: string | null;
  videoUrl?: string;
  status?: string;
  renderJson?: string | Record<string, unknown>;
}

export async function createVideoSequence(data: CreateVideoSequenceInput) {
  return prisma.videoSequence.create({
    data: {
      projectId: data.projectId,
      frameIdsJson: JSON.stringify(data.frameIds),
      transitionIdsJson: JSON.stringify(data.transitionIds ?? []),
      durationPerClip: data.durationPerClip ?? 5,
      totalDuration: data.totalDuration,
      pacingStyle: data.pacingStyle ?? "smooth_cinematic",
      generateFoleyAudio: data.generateFoleyAudio ?? false,
      foleyPrompt: data.foleyPrompt ?? null,
      videoUrl: data.videoUrl ?? "",
      status: data.status ?? "generating",
      renderJson:
        typeof data.renderJson === "string" ? data.renderJson : JSON.stringify(data.renderJson ?? {}),
    },
    include: {
      project: true,
    },
  });
}

export async function getVideoSequenceById(id: string) {
  return prisma.videoSequence.findUnique({
    where: { id },
    include: {
      project: true,
    },
  });
}

export async function getVideoSequencesByProject(projectId: string) {
  return prisma.videoSequence.findMany({
    where: { projectId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
}

export interface UpdateVideoSequenceInput {
  transitionIds?: string[] | string;
  foleyPrompt?: string | null;
  videoUrl?: string;
  status?: string;
  renderJson?: string | Record<string, unknown>;
}

export async function updateVideoSequence(id: string, data: UpdateVideoSequenceInput) {
  return prisma.videoSequence.update({
    where: { id },
    data: {
      ...(data.transitionIds !== undefined
        ? {
            transitionIdsJson: Array.isArray(data.transitionIds)
              ? JSON.stringify(data.transitionIds)
              : data.transitionIds,
          }
        : {}),
      ...(data.foleyPrompt !== undefined ? { foleyPrompt: data.foleyPrompt } : {}),
      ...(data.videoUrl !== undefined ? { videoUrl: data.videoUrl } : {}),
      ...(data.status !== undefined ? { status: data.status } : {}),
      ...(data.renderJson !== undefined
        ? {
            renderJson:
              typeof data.renderJson === "string" ? data.renderJson : JSON.stringify(data.renderJson),
          }
        : {}),
    },
  });
}

export async function deleteVideoSequence(id: string) {
  return prisma.videoSequence.delete({
    where: { id },
  });
}
