import { getProjectTelemetrySnapshot } from "@/lib/db/repositories/telemetry-repository";
import { GridRequestError } from "@/lib/grids/presets";
import {
  CREDITS_PER_USD,
  GridTelemetryDto,
  LatencyStats,
  OperationTelemetryDto,
  ProjectResolutionBreakdownDto,
  ProjectTelemetryDto,
  ProviderTelemetryDto,
  RecentTelemetryLogDto,
  TelemetryQuerySchema,
} from "./types";

const OPERATION_LABELS: Record<string, string> = {
  grid_director_plan: "Grid Director Plan",
  grid_director_regenerate: "Grid Director Regenerate",
  grid_director_branch: "Grid Director Branch",
  grid_director_pinboard: "Grid Director Pinboard",
  grid_llm: "Grid LLM",
  structured_llm: "Structured LLM",
  style_dna: "Style DNA Extraction",
  script_breakdown: "Script Breakdown",
  script_scene_plan: "Script Scene Plan",
  upscale_llm: "Upscale Director",
  video_llm: "Video Director",
  tile_image: "Tile Image Generation",
  tile_inpaint: "Tile Inpainting",
  upscale_4k: "Tile Upscale (1K/2K/4K)",
  depth_map: "Depth Map Extraction",
  remove_bg: "Background Removal",
  video_gen: "Video Transition Generation",
  foley_audio: "AI Ambient Foley Audio",
};

interface UsageLogLike {
  id: string;
  gridId: string | null;
  operation: string;
  provider: string;
  latencyMs: number;
  estimatedUsd: number;
  success: boolean;
  createdAt: Date;
}

interface SnapshotFrame {
  id: string;
  frameIndex: number;
  imageUrl: string;
  width: number;
  height: number;
  depthMapUrl: string | null;
  cutoutImageUrl: string | null;
  upscales: Array<{
    id: string;
    resolutionTier: string;
    format: string;
    faceEnhance: boolean;
    width: number;
    height: number;
  }>;
}

interface SnapshotGrid {
  id: string;
  userPrompt: string;
  workflowPreset: string;
  aspectRatio: string;
  status: string;
  createdAt: Date;
  frames: SnapshotFrame[];
}

/** Converts an estimated USD spend into deterministic compute credits (1 USD = 100 credits). */
export function usdToCredits(usd: number): number {
  if (!Number.isFinite(usd) || usd <= 0) return 0;
  return Number((usd * CREDITS_PER_USD).toFixed(2));
}

export function roundUsd(usd: number): number {
  if (!Number.isFinite(usd) || usd <= 0) return 0;
  return Number(usd.toFixed(6));
}

export function getOperationLabel(operation: string): string {
  if (OPERATION_LABELS[operation]) return OPERATION_LABELS[operation];
  return operation
    .split("_")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

/** Computes avg, min, max, and nearest-rank p95 latency in milliseconds. */
export function computeLatencyStats(latencies: number[]): LatencyStats {
  const valid = latencies.filter((value) => Number.isFinite(value) && value >= 0);
  if (valid.length === 0) {
    return {
      avgLatencyMs: 0,
      minLatencyMs: 0,
      maxLatencyMs: 0,
      p95LatencyMs: 0,
    };
  }

  const sorted = [...valid].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, value) => acc + value, 0);
  const rank = Math.ceil(0.95 * sorted.length);
  const p95Index = Math.min(sorted.length - 1, Math.max(0, rank - 1));

  return {
    avgLatencyMs: Math.round(sum / sorted.length),
    minLatencyMs: Math.round(sorted[0]),
    maxLatencyMs: Math.round(sorted[sorted.length - 1]),
    p95LatencyMs: Math.round(sorted[p95Index]),
  };
}

function computeSuccessRate(successfulCalls: number, totalCalls: number): number {
  if (totalCalls <= 0) return 0;
  return Number(((successfulCalls / totalCalls) * 100).toFixed(1));
}

function aggregateByOperation(logs: UsageLogLike[]): OperationTelemetryDto[] {
  const groups = new Map<string, UsageLogLike[]>();
  for (const log of logs) {
    const existing = groups.get(log.operation);
    if (existing) {
      existing.push(log);
    } else {
      groups.set(log.operation, [log]);
    }
  }

  const rows: OperationTelemetryDto[] = [];
  for (const [operation, items] of groups.entries()) {
    const successfulCalls = items.filter((item) => item.success).length;
    const failedCalls = items.length - successfulCalls;
    const estimatedUsd = roundUsd(items.reduce((sum, item) => sum + item.estimatedUsd, 0));
    const latency = computeLatencyStats(items.map((item) => item.latencyMs));

    rows.push({
      operation,
      label: getOperationLabel(operation),
      calls: items.length,
      successfulCalls,
      failedCalls,
      successRate: computeSuccessRate(successfulCalls, items.length),
      estimatedUsd,
      credits: usdToCredits(estimatedUsd),
      avgLatencyMs: latency.avgLatencyMs,
      p95LatencyMs: latency.p95LatencyMs,
    });
  }

  rows.sort((a, b) => {
    if (b.credits !== a.credits) return b.credits - a.credits;
    if (b.calls !== a.calls) return b.calls - a.calls;
    return a.operation.localeCompare(b.operation);
  });
  return rows;
}

function aggregateByProvider(logs: UsageLogLike[]): ProviderTelemetryDto[] {
  const groups = new Map<string, UsageLogLike[]>();
  for (const log of logs) {
    const existing = groups.get(log.provider);
    if (existing) {
      existing.push(log);
    } else {
      groups.set(log.provider, [log]);
    }
  }

  const rows: ProviderTelemetryDto[] = [];
  for (const [provider, items] of groups.entries()) {
    const successfulCalls = items.filter((item) => item.success).length;
    const failedCalls = items.length - successfulCalls;
    const estimatedUsd = roundUsd(items.reduce((sum, item) => sum + item.estimatedUsd, 0));
    const latency = computeLatencyStats(items.map((item) => item.latencyMs));

    rows.push({
      provider,
      calls: items.length,
      successfulCalls,
      failedCalls,
      successRate: computeSuccessRate(successfulCalls, items.length),
      estimatedUsd,
      credits: usdToCredits(estimatedUsd),
      ...latency,
    });
  }

  rows.sort((a, b) => {
    if (b.credits !== a.credits) return b.credits - a.credits;
    if (b.calls !== a.calls) return b.calls - a.calls;
    return a.provider.localeCompare(b.provider);
  });
  return rows;
}

function buildGridTelemetry(grid: SnapshotGrid, logs: UsageLogLike[]): GridTelemetryDto {
  const successfulCalls = logs.filter((log) => log.success).length;
  const failedCalls = logs.length - successfulCalls;
  const estimatedUsd = roundUsd(logs.reduce((sum, log) => sum + log.estimatedUsd, 0));
  const latency = computeLatencyStats(logs.map((log) => log.latencyMs));

  const baseDimensionsMap = new Map<string, { dimensions: string; width: number; height: number; count: number }>();
  const upscalesByTier = { "1K": 0, "2K": 0, "4K": 0 };

  let renderedTiles = 0;
  let upscaledCount = 0;
  let derivedAssetsCount = 0;

  for (const frame of grid.frames) {
    const isRendered = frame.imageUrl.trim().length > 0;
    if (isRendered) {
      renderedTiles += 1;
      const dimsKey = `${frame.width}x${frame.height}`;
      const existing = baseDimensionsMap.get(dimsKey);
      if (existing) {
        existing.count += 1;
      } else {
        baseDimensionsMap.set(dimsKey, {
          dimensions: dimsKey,
          width: frame.width,
          height: frame.height,
          count: 1,
        });
      }
    }

    if (frame.depthMapUrl) derivedAssetsCount += 1;
    if (frame.cutoutImageUrl) derivedAssetsCount += 1;

    for (const upscale of frame.upscales) {
      upscaledCount += 1;
      if (upscale.resolutionTier === "1K" || upscale.resolutionTier === "2K" || upscale.resolutionTier === "4K") {
        upscalesByTier[upscale.resolutionTier] += 1;
      }
    }
  }

  return {
    gridId: grid.id,
    userPrompt: grid.userPrompt,
    workflowPreset: grid.workflowPreset,
    aspectRatio: grid.aspectRatio,
    status: grid.status,
    createdAt: grid.createdAt.toISOString(),
    totalCalls: logs.length,
    successfulCalls,
    failedCalls,
    estimatedUsd,
    credits: usdToCredits(estimatedUsd),
    avgLatencyMs: latency.avgLatencyMs,
    p95LatencyMs: latency.p95LatencyMs,
    renderedTiles,
    totalFrames: grid.frames.length,
    upscaledCount,
    derivedAssetsCount,
    resolutionBreakdown: {
      baseDimensions: Array.from(baseDimensionsMap.values()).sort((a, b) => b.count - a.count),
      upscalesByTier,
    },
    byOperation: aggregateByOperation(logs),
  };
}

function buildProjectResolutionBreakdown(
  grids: SnapshotGrid[],
  videoTransitionsCount: number,
  videoSequencesCount: number
): ProjectResolutionBreakdownDto {
  const tileDimsMap = new Map<
    string,
    { dimensions: string; width: number; height: number; aspectRatio: string; count: number }
  >();
  const aspectRatioMap = new Map<string, number>();

  const byTier = {
    "1K": { count: 0, faceEnhancedCount: 0 },
    "2K": { count: 0, faceEnhancedCount: 0 },
    "4K": { count: 0, faceEnhancedCount: 0 },
  };
  const byFormat = { png: 0, jpg: 0, webp: 0 };
  const upscaleDimsMap = new Map<
    string,
    { dimensions: string; width: number; height: number; tier: string; count: number }
  >();

  let totalRenderedTiles = 0;
  let totalPlannedTiles = 0;
  let totalUpscaledAssets = 0;
  let depthMapsCount = 0;
  let cutoutsCount = 0;

  for (const grid of grids) {
    for (const frame of grid.frames) {
      totalPlannedTiles += 1;
      if (frame.imageUrl.trim().length > 0) {
        totalRenderedTiles += 1;
        const dimensions = `${frame.width}x${frame.height}`;
        const key = `${dimensions}|${grid.aspectRatio}`;
        const existing = tileDimsMap.get(key);
        if (existing) {
          existing.count += 1;
        } else {
          tileDimsMap.set(key, {
            dimensions,
            width: frame.width,
            height: frame.height,
            aspectRatio: grid.aspectRatio,
            count: 1,
          });
        }
        aspectRatioMap.set(grid.aspectRatio, (aspectRatioMap.get(grid.aspectRatio) ?? 0) + 1);
      }

      if (frame.depthMapUrl) depthMapsCount += 1;
      if (frame.cutoutImageUrl) cutoutsCount += 1;

      for (const upscale of frame.upscales) {
        totalUpscaledAssets += 1;
        if (upscale.resolutionTier === "1K" || upscale.resolutionTier === "2K" || upscale.resolutionTier === "4K") {
          byTier[upscale.resolutionTier].count += 1;
          if (upscale.faceEnhance) {
            byTier[upscale.resolutionTier].faceEnhancedCount += 1;
          }
        }
        if (upscale.format === "png" || upscale.format === "jpg" || upscale.format === "webp") {
          byFormat[upscale.format] += 1;
        }
        const dimensions = `${upscale.width}x${upscale.height}`;
        const key = `${dimensions}|${upscale.resolutionTier}`;
        const existing = upscaleDimsMap.get(key);
        if (existing) {
          existing.count += 1;
        } else {
          upscaleDimsMap.set(key, {
            dimensions,
            width: upscale.width,
            height: upscale.height,
            tier: upscale.resolutionTier,
            count: 1,
          });
        }
      }
    }
  }

  return {
    tiles: {
      totalRenderedTiles,
      totalPlannedTiles,
      byDimensions: Array.from(tileDimsMap.values()).sort((a, b) => b.count - a.count),
      byAspectRatio: Array.from(aspectRatioMap.entries())
        .map(([aspectRatio, count]) => ({ aspectRatio, count }))
        .sort((a, b) => b.count - a.count),
    },
    upscales: {
      totalUpscaledAssets,
      byTier,
      byFormat,
      byDimensions: Array.from(upscaleDimsMap.values()).sort((a, b) => b.count - a.count),
    },
    derived: {
      depthMapsCount,
      cutoutsCount,
      videoTransitionsCount,
      videoSequencesCount,
    },
  };
}

export function buildProjectTelemetryDto(input: {
  project: { id: string; title: string; studioBrand: string | null; createdAt: Date };
  grids: SnapshotGrid[];
  usageLogs: UsageLogLike[];
  videoTransitionsCount: number;
  videoSequencesCount: number;
  gridId: string | null;
  limit: number;
}): ProjectTelemetryDto {
  const { project, grids, usageLogs, videoTransitionsCount, videoSequencesCount, gridId, limit } = input;

  const logsByGridId = new Map<string, UsageLogLike[]>();
  const projectLevelLogs: UsageLogLike[] = [];
  const knownGridIds = new Set(grids.map((grid) => grid.id));

  for (const log of usageLogs) {
    if (log.gridId && knownGridIds.has(log.gridId)) {
      const existing = logsByGridId.get(log.gridId);
      if (existing) {
        existing.push(log);
      } else {
        logsByGridId.set(log.gridId, [log]);
      }
    } else {
      projectLevelLogs.push(log);
    }
  }

  const gridDtos = grids.map((grid) => buildGridTelemetry(grid, logsByGridId.get(grid.id) ?? []));
  const projectLevelEstimatedUsd = roundUsd(
    projectLevelLogs.reduce((sum, log) => sum + log.estimatedUsd, 0)
  );
  const projectLevelCredits = usdToCredits(projectLevelEstimatedUsd);

  const totalSuccessfulCalls = usageLogs.filter((log) => log.success).length;
  const totalFailedCalls = usageLogs.length - totalSuccessfulCalls;
  const totalEstimatedUsd = roundUsd(usageLogs.reduce((sum, log) => sum + log.estimatedUsd, 0));
  const totalCredits = Number(
    (gridDtos.reduce((sum, g) => sum + g.credits, 0) + projectLevelCredits).toFixed(2)
  );
  const overallLatency = computeLatencyStats(usageLogs.map((log) => log.latencyMs));

  const recentLogs: RecentTelemetryLogDto[] = usageLogs.slice(0, limit).map((log) => ({
    id: log.id,
    gridId: log.gridId,
    operation: log.operation,
    operationLabel: getOperationLabel(log.operation),
    provider: log.provider,
    latencyMs: log.latencyMs,
    estimatedUsd: roundUsd(log.estimatedUsd),
    credits: usdToCredits(log.estimatedUsd),
    success: log.success,
    createdAt: log.createdAt.toISOString(),
  }));

  return {
    project: {
      id: project.id,
      title: project.title,
      studioBrand: project.studioBrand,
      createdAt: project.createdAt.toISOString(),
    },
    filters: {
      gridId,
      limit,
    },
    creditsRate: {
      creditsPerUsd: CREDITS_PER_USD,
      usdPerCredit: Number((1 / CREDITS_PER_USD).toFixed(4)),
    },
    summary: {
      totalCalls: usageLogs.length,
      successfulCalls: totalSuccessfulCalls,
      failedCalls: totalFailedCalls,
      successRate: computeSuccessRate(totalSuccessfulCalls, usageLogs.length),
      totalEstimatedUsd,
      totalCredits,
      ...overallLatency,
      projectLevelCalls: projectLevelLogs.length,
      projectLevelEstimatedUsd,
      projectLevelCredits,
    },
    byProvider: aggregateByProvider(usageLogs),
    byOperation: aggregateByOperation(usageLogs),
    grids: gridDtos,
    resolutionBreakdown: buildProjectResolutionBreakdown(
      grids,
      videoTransitionsCount,
      videoSequencesCount
    ),
    recentLogs,
  };
}

export async function getProjectTelemetry(
  projectId: string,
  rawQuery?: { gridId?: string; limit?: string | number }
): Promise<ProjectTelemetryDto> {
  const parsed = TelemetryQuerySchema.safeParse(rawQuery ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new GridRequestError(400, issue?.message || "Invalid telemetry query parameters");
  }

  const gridId = parsed.data.gridId ?? null;
  const limit = parsed.data.limit;

  const snapshot = await getProjectTelemetrySnapshot(projectId, { gridId });
  if (!snapshot) {
    throw new GridRequestError(404, `Project with ID "${projectId}" not found`);
  }

  if (gridId && snapshot.grids.length === 0) {
    throw new GridRequestError(404, `Grid with ID "${gridId}" not found in project "${projectId}"`);
  }

  return buildProjectTelemetryDto({
    ...snapshot,
    gridId,
    limit,
  });
}
