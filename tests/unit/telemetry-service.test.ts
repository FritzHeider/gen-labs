import { describe, it, expect } from "vitest";
import {
  CREDITS_PER_USD,
  TelemetryQuerySchema,
  buildProjectTelemetryDto,
  computeLatencyStats,
  getOperationLabel,
  usdToCredits,
} from "@/lib/telemetry";

describe("Telemetry Service — Unit", () => {
  describe("usdToCredits", () => {
    it("converts USD to credits at 100 credits per USD", () => {
      expect(CREDITS_PER_USD).toBe(100);
      expect(usdToCredits(0.01)).toBe(1);
      expect(usdToCredits(0.125)).toBe(12.5);
      expect(usdToCredits(1.2345)).toBe(123.45);
    });

    it("returns 0 for zero, negative, or non-finite values", () => {
      expect(usdToCredits(0)).toBe(0);
      expect(usdToCredits(-0.5)).toBe(0);
      expect(usdToCredits(Number.NaN)).toBe(0);
      expect(usdToCredits(Number.POSITIVE_INFINITY)).toBe(0);
    });
  });

  describe("computeLatencyStats", () => {
    it("returns zeros for empty input", () => {
      expect(computeLatencyStats([])).toEqual({
        avgLatencyMs: 0,
        minLatencyMs: 0,
        maxLatencyMs: 0,
        p95LatencyMs: 0,
      });
    });

    it("computes exact stats for a single measurement", () => {
      expect(computeLatencyStats([420])).toEqual({
        avgLatencyMs: 420,
        minLatencyMs: 420,
        maxLatencyMs: 420,
        p95LatencyMs: 420,
      });
    });

    it("computes avg, min, max, and nearest-rank p95 for multiple measurements", () => {
      // 20 elements: 100..2000 step 100 -> 95th percentile rank = ceil(0.95 * 20) = 19 -> 1900
      const samples = Array.from({ length: 20 }, (_, i) => (i + 1) * 100);
      expect(computeLatencyStats(samples)).toEqual({
        avgLatencyMs: 1050,
        minLatencyMs: 100,
        maxLatencyMs: 2000,
        p95LatencyMs: 1900,
      });
    });

    it("ignores invalid negative or NaN values", () => {
      expect(computeLatencyStats([-10, Number.NaN, 100, 300])).toEqual({
        avgLatencyMs: 200,
        minLatencyMs: 100,
        maxLatencyMs: 300,
        p95LatencyMs: 300,
      });
    });
  });

  describe("TelemetryQuerySchema", () => {
    it("applies default limit=25 when omitted", () => {
      expect(TelemetryQuerySchema.parse({})).toEqual({ limit: 25 });
      expect(TelemetryQuerySchema.parse({ gridId: " grid_123 ", limit: "10" })).toEqual({
        gridId: "grid_123",
        limit: 10,
      });
    });

    it("rejects invalid gridId and out-of-range or non-integer limits", () => {
      expect(TelemetryQuerySchema.safeParse({ gridId: "" }).success).toBe(false);
      expect(TelemetryQuerySchema.safeParse({ gridId: "   " }).success).toBe(false);
      expect(TelemetryQuerySchema.safeParse({ limit: "0" }).success).toBe(false);
      expect(TelemetryQuerySchema.safeParse({ limit: "-3" }).success).toBe(false);
      expect(TelemetryQuerySchema.safeParse({ limit: "101" }).success).toBe(false);
      expect(TelemetryQuerySchema.safeParse({ limit: "12.5" }).success).toBe(false);
      expect(TelemetryQuerySchema.safeParse({ limit: "abc" }).success).toBe(false);
    });
  });

  describe("buildProjectTelemetryDto", () => {
    it("aggregates per-grid credits, project-level credits, provider/operation stats, and resolution breakdown", () => {
      const now = new Date("2026-12-16T03:00:00.000Z");
      const dto = buildProjectTelemetryDto({
        project: {
          id: "proj_1",
          title: "Neon Noir",
          studioBrand: "GridForge",
          createdAt: now,
        },
        grids: [
          {
            id: "grid_1",
            userPrompt: "Cyberpunk rain alley",
            workflowPreset: "cinematic_default",
            aspectRatio: "16:9",
            status: "completed",
            createdAt: now,
            frames: [
              {
                id: "f1",
                frameIndex: 1,
                imageUrl: "/media/grids/grid_1/frame_1.webp",
                width: 1024,
                height: 576,
                depthMapUrl: "/media/derived/f1/depth.png",
                cutoutImageUrl: null,
                upscales: [
                  {
                    id: "up1",
                    resolutionTier: "4K",
                    format: "png",
                    faceEnhance: true,
                    width: 3840,
                    height: 2160,
                  },
                ],
              },
              {
                id: "f2",
                frameIndex: 2,
                imageUrl: "",
                width: 1024,
                height: 576,
                depthMapUrl: null,
                cutoutImageUrl: "/media/derived/f2/cutout.png",
                upscales: [],
              },
            ],
          },
        ],
        usageLogs: [
          {
            id: "log_1",
            gridId: "grid_1",
            operation: "grid_director_plan",
            provider: "openai",
            latencyMs: 500,
            estimatedUsd: 0.02,
            success: true,
            createdAt: new Date("2026-12-16T03:01:00.000Z"),
          },
          {
            id: "log_2",
            gridId: "grid_1",
            operation: "tile_image",
            provider: "fal",
            latencyMs: 1200,
            estimatedUsd: 0,
            success: false,
            createdAt: new Date("2026-12-16T03:02:00.000Z"),
          },
          {
            id: "log_3",
            gridId: "grid_1",
            operation: "tile_image",
            provider: "replicate",
            latencyMs: 1800,
            estimatedUsd: 0.05,
            success: true,
            createdAt: new Date("2026-12-16T03:03:00.000Z"),
          },
          {
            id: "log_4",
            gridId: null,
            operation: "style_dna",
            provider: "openai",
            latencyMs: 700,
            estimatedUsd: 0.015,
            success: true,
            createdAt: new Date("2026-12-16T03:04:00.000Z"),
          },
        ],
        videoTransitionsCount: 2,
        videoSequencesCount: 1,
        gridId: null,
        limit: 2,
      });

      expect(dto.summary.totalCalls).toBe(4);
      expect(dto.summary.successfulCalls).toBe(3);
      expect(dto.summary.failedCalls).toBe(1);
      expect(dto.summary.successRate).toBe(75);
      expect(dto.summary.totalEstimatedUsd).toBe(0.085);
      expect(dto.summary.totalCredits).toBe(8.5);
      expect(dto.summary.projectLevelCalls).toBe(1);
      expect(dto.summary.projectLevelCredits).toBe(1.5);
      expect(dto.grids[0].credits).toBe(7);
      expect(dto.grids[0].credits + dto.summary.projectLevelCredits).toBe(dto.summary.totalCredits);

      expect(dto.summary.avgLatencyMs).toBe(1050);
      expect(dto.summary.minLatencyMs).toBe(500);
      expect(dto.summary.maxLatencyMs).toBe(1800);
      expect(dto.summary.p95LatencyMs).toBe(1800);

      expect(dto.byProvider.map((p) => p.provider)).toEqual(["replicate", "openai", "fal"]);
      expect(dto.grids[0].renderedTiles).toBe(1);
      expect(dto.grids[0].totalFrames).toBe(2);
      expect(dto.grids[0].upscaledCount).toBe(1);
      expect(dto.grids[0].derivedAssetsCount).toBe(2);
      expect(dto.grids[0].resolutionBreakdown.upscalesByTier["4K"]).toBe(1);

      expect(dto.resolutionBreakdown.tiles.totalRenderedTiles).toBe(1);
      expect(dto.resolutionBreakdown.tiles.totalPlannedTiles).toBe(2);
      expect(dto.resolutionBreakdown.upscales.byTier["4K"]).toEqual({
        count: 1,
        faceEnhancedCount: 1,
      });
      expect(dto.resolutionBreakdown.upscales.byFormat).toEqual({ png: 1, jpg: 0, webp: 0 });
      expect(dto.resolutionBreakdown.derived).toEqual({
        depthMapsCount: 1,
        cutoutsCount: 1,
        videoTransitionsCount: 2,
        videoSequencesCount: 1,
      });

      expect(dto.recentLogs).toHaveLength(2);
      expect(getOperationLabel("custom_op_name")).toBe("Custom Op Name");
    });
  });
});
