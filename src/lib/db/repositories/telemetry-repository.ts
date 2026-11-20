import { prisma } from "../prisma";

export interface LogProviderUsageInput {
  projectId?: string | null;
  operation: "grid_llm" | "tile_image" | "tile_inpaint" | "upscale_4k" | "video_gen" | "foley_audio" | string;
  provider: "openai" | "anthropic" | "fal" | "replicate" | string;
  latencyMs: number;
  estimatedUsd: number;
  success?: boolean;
}

export async function logProviderUsage(data: LogProviderUsageInput) {
  return prisma.providerUsageLog.create({
    data: {
      projectId: data.projectId ?? null,
      operation: data.operation,
      provider: data.provider,
      latencyMs: data.latencyMs,
      estimatedUsd: data.estimatedUsd,
      success: data.success ?? true,
    },
  });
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
