import { prisma } from "../prisma";

export interface LogProviderUsageInput {
  projectId?: string | null;
  gridId?: string | null;
  operation: "grid_llm" | "tile_image" | "tile_inpaint" | "upscale_4k" | "video_gen" | "foley_audio" | string;
  provider: "gemini" | "openai" | "anthropic" | "fal" | "replicate" | string;
  latencyMs: number;
  estimatedUsd: number;
  success?: boolean;
}

export async function logProviderUsage(data: LogProviderUsageInput) {
  return prisma.providerUsageLog.create({
    data: {
      projectId: data.projectId ?? null,
      gridId: data.gridId ?? null,
      operation: data.operation,
      provider: data.provider,
      latencyMs: data.latencyMs,
      estimatedUsd: data.estimatedUsd,
      success: data.success ?? true,
    },
  });
}

export async function assignUsageLogsToGrid(logIds: string[], gridId: string): Promise<number> {
  if (logIds.length === 0) return 0;
  const result = await prisma.providerUsageLog.updateMany({
    where: { id: { in: logIds } },
    data: { gridId },
  });
  return result.count;
}

export async function getProjectUsageLogs(projectId: string, limit = 100) {
  return prisma.providerUsageLog.findMany({
    where: { projectId },
    orderBy: { createdAt: "desc" },
    take: limit,
  });
}

export async function getProjectUsageSummary(projectId: string) {
  const logs = await prisma.providerUsageLog.findMany({
    where: { projectId },
  });

  const totalCost = logs.reduce((sum, log) => sum + log.estimatedUsd, 0);
  const totalLatency = logs.reduce((sum, log) => sum + log.latencyMs, 0);
  const avgLatency = logs.length > 0 ? Math.round(totalLatency / logs.length) : 0;

  const byProvider: Record<string, { calls: number; cost: number; latencyMs: number }> = {};
  const byOperation: Record<string, { calls: number; cost: number }> = {};

  for (const log of logs) {
    if (!byProvider[log.provider]) {
      byProvider[log.provider] = { calls: 0, cost: 0, latencyMs: 0 };
    }
    byProvider[log.provider].calls += 1;
    byProvider[log.provider].cost += log.estimatedUsd;
    byProvider[log.provider].latencyMs += log.latencyMs;

    if (!byOperation[log.operation]) {
      byOperation[log.operation] = { calls: 0, cost: 0 };
    }
    byOperation[log.operation].calls += 1;
    byOperation[log.operation].cost += log.estimatedUsd;
  }

  return {
    projectId,
    totalCalls: logs.length,
    totalEstimatedUsd: Number(totalCost.toFixed(4)),
    avgLatencyMs: avgLatency,
    byProvider,
    byOperation,
  };
}

export async function getGlobalUsageSummary() {
  const logs = await prisma.providerUsageLog.findMany();

  const totalCost = logs.reduce((sum, log) => sum + log.estimatedUsd, 0);
  const totalLatency = logs.reduce((sum, log) => sum + log.latencyMs, 0);
  const avgLatency = logs.length > 0 ? Math.round(totalLatency / logs.length) : 0;

  return {
    totalCalls: logs.length,
    totalEstimatedUsd: Number(totalCost.toFixed(4)),
    avgLatencyMs: avgLatency,
  };
}

export interface ProjectTelemetrySnapshotOptions {
  gridId?: string | null;
}

export async function getProjectTelemetrySnapshot(
  projectId: string,
  options?: ProjectTelemetrySnapshotOptions
) {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: {
      id: true,
      title: true,
      studioBrand: true,
      createdAt: true,
    },
  });

  if (!project) {
    return null;
  }

  const gridId = options?.gridId ?? null;

  const [grids, usageLogs, videoTransitionsCount, completedSequences] = await Promise.all([
    prisma.gridGeneration.findMany({
      where: {
        projectId,
        ...(gridId ? { id: gridId } : {}),
      },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        userPrompt: true,
        workflowPreset: true,
        aspectRatio: true,
        status: true,
        createdAt: true,
        frames: {
          orderBy: { frameIndex: "asc" },
          select: {
            id: true,
            frameIndex: true,
            imageUrl: true,
            width: true,
            height: true,
            depthMapUrl: true,
            cutoutImageUrl: true,
            upscales: {
              select: {
                id: true,
                resolutionTier: true,
                format: true,
                faceEnhance: true,
                width: true,
                height: true,
              },
            },
          },
        },
      },
    }),
    prisma.providerUsageLog.findMany({
      where: {
        projectId,
        ...(gridId ? { gridId } : {}),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    }),
    prisma.videoTransition.count({
      where: {
        projectId,
        status: "completed",
        ...(gridId
          ? {
              OR: [{ startFrame: { gridId } }, { endFrame: { gridId } }],
            }
          : {}),
      },
    }),
    prisma.videoSequence.findMany({
      where: {
        projectId,
        status: "completed",
      },
      select: {
        id: true,
        frameIdsJson: true,
      },
    }),
  ]);

  let videoSequencesCount = completedSequences.length;
  if (gridId) {
    const gridFrameIds = new Set(grids.flatMap((grid) => grid.frames.map((frame) => frame.id)));
    videoSequencesCount = completedSequences.filter((seq) => {
      try {
        const parsed = JSON.parse(seq.frameIdsJson);
        return Array.isArray(parsed) && parsed.some((id) => typeof id === "string" && gridFrameIds.has(id));
      } catch {
        return false;
      }
    }).length;
  }

  return {
    project,
    grids,
    usageLogs,
    videoTransitionsCount,
    videoSequencesCount,
  };
}
