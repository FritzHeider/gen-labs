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
    orderBy: { createdAt: "desc" },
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

export async function deleteVideoTransition(id: string) {
  return prisma.videoTransition.delete({
    where: { id },
  });
}
