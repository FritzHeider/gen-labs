import { z } from "zod";

export const CREDITS_PER_USD = 100;
export const DEFAULT_TELEMETRY_LOG_LIMIT = 25;
export const MAX_TELEMETRY_LOG_LIMIT = 100;

export const TelemetryQuerySchema = z
  .object({
    gridId: z
      .string()
      .trim()
      .min(1, "gridId must not be empty")
      .optional(),
    limit: z
      .preprocess(
        (val) => {
          if (val === undefined) return undefined;
          if (typeof val === "number") return val;
          if (typeof val === "string") {
            const trimmed = val.trim();
            if (!/^\d+$/.test(trimmed)) return Number.NaN;
            return Number(trimmed);
          }
          return Number.NaN;
        },
        z
          .number()
          .int("limit must be an integer")
          .min(1, "limit must be at least 1")
          .max(MAX_TELEMETRY_LOG_LIMIT, `limit must be at most ${MAX_TELEMETRY_LOG_LIMIT}`)
      )
      .optional()
      .default(DEFAULT_TELEMETRY_LOG_LIMIT),
  })
  .strict();

export type TelemetryQueryInput = z.infer<typeof TelemetryQuerySchema>;

export interface LatencyStats {
  avgLatencyMs: number;
  minLatencyMs: number;
  maxLatencyMs: number;
  p95LatencyMs: number;
}

export interface ProviderTelemetryDto extends LatencyStats {
  provider: string;
  calls: number;
  successfulCalls: number;
  failedCalls: number;
  successRate: number;
  estimatedUsd: number;
  credits: number;
}

export interface OperationTelemetryDto {
  operation: string;
  label: string;
  calls: number;
  successfulCalls: number;
  failedCalls: number;
  successRate: number;
  estimatedUsd: number;
  credits: number;
  avgLatencyMs: number;
  p95LatencyMs: number;
}

export interface GridResolutionBreakdownDto {
  baseDimensions: Array<{
    dimensions: string;
    width: number;
    height: number;
    count: number;
  }>;
  upscalesByTier: {
    "1K": number;
    "2K": number;
    "4K": number;
  };
}

export interface GridTelemetryDto {
  gridId: string;
  userPrompt: string;
  workflowPreset: string;
  aspectRatio: string;
  status: string;
  createdAt: string;
  totalCalls: number;
  successfulCalls: number;
  failedCalls: number;
  estimatedUsd: number;
  credits: number;
  avgLatencyMs: number;
  p95LatencyMs: number;
  renderedTiles: number;
  totalFrames: number;
  upscaledCount: number;
  derivedAssetsCount: number;
  resolutionBreakdown: GridResolutionBreakdownDto;
  byOperation: OperationTelemetryDto[];
}

export interface ProjectResolutionBreakdownDto {
  tiles: {
    totalRenderedTiles: number;
    totalPlannedTiles: number;
    byDimensions: Array<{
      dimensions: string;
      width: number;
      height: number;
      aspectRatio: string;
      count: number;
    }>;
    byAspectRatio: Array<{
      aspectRatio: string;
      count: number;
    }>;
  };
  upscales: {
    totalUpscaledAssets: number;
    byTier: {
      "1K": { count: number; faceEnhancedCount: number };
      "2K": { count: number; faceEnhancedCount: number };
      "4K": { count: number; faceEnhancedCount: number };
    };
    byFormat: {
      png: number;
      jpg: number;
      webp: number;
    };
    byDimensions: Array<{
      dimensions: string;
      width: number;
      height: number;
      tier: string;
      count: number;
    }>;
  };
  derived: {
    depthMapsCount: number;
    cutoutsCount: number;
    videoTransitionsCount: number;
    videoSequencesCount: number;
  };
}

export interface RecentTelemetryLogDto {
  id: string;
  gridId: string | null;
  operation: string;
  operationLabel: string;
  provider: string;
  latencyMs: number;
  estimatedUsd: number;
  credits: number;
  success: boolean;
  createdAt: string;
}

export interface ProjectTelemetryDto {
  project: {
    id: string;
    title: string;
    studioBrand: string | null;
    createdAt: string;
  };
  filters: {
    gridId: string | null;
    limit: number;
  };
  creditsRate: {
    creditsPerUsd: number;
    usdPerCredit: number;
  };
  summary: {
    totalCalls: number;
    successfulCalls: number;
    failedCalls: number;
    successRate: number;
    totalEstimatedUsd: number;
    totalCredits: number;
    avgLatencyMs: number;
    minLatencyMs: number;
    maxLatencyMs: number;
    p95LatencyMs: number;
    projectLevelCalls: number;
    projectLevelEstimatedUsd: number;
    projectLevelCredits: number;
  };
  byProvider: ProviderTelemetryDto[];
  byOperation: OperationTelemetryDto[];
  grids: GridTelemetryDto[];
  resolutionBreakdown: ProjectResolutionBreakdownDto;
  recentLogs: RecentTelemetryLogDto[];
}
