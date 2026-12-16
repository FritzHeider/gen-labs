import { describe, it, expect } from "vitest";
import {
  clampSplitPercent,
  findTileComparison,
  nextTileComparisonKind,
  planTileComparisons,
  computeSplitPercentFromPointer,
  formatResolutionLabel,
  formatSphericalRig,
  parseVideoHandoffTags,
} from "@/lib/grids/tile-inspector";
import { slotsFromFrames, type GridFrameDto } from "@/components/canvas/GridCanvas";

describe("tile-inspector helpers", () => {
  describe("parseVideoHandoffTags", () => {
    it("parses JSON array strings, trims, and deduplicates preserving order", () => {
      expect(
        parseVideoHandoffTags('["establishing", " start_frame_candidate ", "establishing", ""]')
      ).toEqual(["establishing", "start_frame_candidate"]);
    });

    it("falls back to comma-separated strings when not JSON", () => {
      expect(parseVideoHandoffTags("hero, dolly_in, hero, , outro")).toEqual([
        "hero",
        "dolly_in",
        "outro",
      ]);
    });

    it("accepts string arrays directly", () => {
      expect(parseVideoHandoffTags(["  macro ", "macro", "texture_detail"])).toEqual([
        "macro",
        "texture_detail",
      ]);
    });

    it("returns empty array for empty or missing inputs", () => {
      expect(parseVideoHandoffTags(null)).toEqual([]);
      expect(parseVideoHandoffTags(undefined)).toEqual([]);
      expect(parseVideoHandoffTags("   ")).toEqual([]);
      expect(parseVideoHandoffTags("[broken json")).toEqual(["[broken json"]);
    });
  });

  describe("clampSplitPercent", () => {
    it("clamps values to [0, 100] and defaults non-finite values to 50", () => {
      expect(clampSplitPercent(-10)).toBe(0);
      expect(clampSplitPercent(0)).toBe(0);
      expect(clampSplitPercent(37.5)).toBe(37.5);
      expect(clampSplitPercent(150)).toBe(100);
      expect(clampSplitPercent(Number.NaN)).toBe(50);
      expect(clampSplitPercent(Number.POSITIVE_INFINITY)).toBe(50);
    });
  });

  describe("computeSplitPercentFromPointer", () => {
    it("maps pointer X inside rect to rounded integer percentage", () => {
      expect(computeSplitPercentFromPointer(100, 100, 400)).toBe(0);
      expect(computeSplitPercentFromPointer(300, 100, 400)).toBe(50);
      expect(computeSplitPercentFromPointer(500, 100, 400)).toBe(100);
      expect(computeSplitPercentFromPointer(180, 100, 400)).toBe(20);
    });

    it("clamps outside the rect and returns 50 for invalid rect widths", () => {
      expect(computeSplitPercentFromPointer(20, 100, 400)).toBe(0);
      expect(computeSplitPercentFromPointer(650, 100, 400)).toBe(100);
      expect(computeSplitPercentFromPointer(200, 100, 0)).toBe(50);
      expect(computeSplitPercentFromPointer(200, 100, -10)).toBe(50);
      expect(computeSplitPercentFromPointer(Number.NaN, 100, 400)).toBe(50);
    });
  });

  describe("formatResolutionLabel", () => {
    it("formats positive dimensions and returns null otherwise", () => {
      expect(formatResolutionLabel(1280, 720)).toBe("1280 × 720 px");
      expect(formatResolutionLabel(1920.4, 1079.6)).toBe("1920 × 1080 px");
      expect(formatResolutionLabel(0, 720)).toBeNull();
      expect(formatResolutionLabel(1280, undefined)).toBeNull();
      expect(formatResolutionLabel(null, null)).toBeNull();
    });
  });

  describe("formatSphericalRig", () => {
    it("formats signed azimuth and elevation angles", () => {
      expect(formatSphericalRig(0, 0)).toBe("Az 0° • El 0°");
      expect(formatSphericalRig(-0, 25)).toBe("Az 0° • El +25°");
      expect(formatSphericalRig(-35, 12.5)).toBe("Az -35° • El +12.5°");
      expect(formatSphericalRig(undefined, null)).toBe("Az 0° • El 0°");
    });
  });

  describe("slotsFromFrames", () => {
    it("maps full inspector metadata and sorts by frameIndex", () => {
      const dto2: GridFrameDto = {
        id: "frame-2",
        frameIndex: 2,
        gridCoordinate: "row_1_col_2",
        isAnchorReference: true,
        shotType: "Hero Medium",
        lensAndCamera: "50mm anamorphic",
        focalLengthMm: 50,
        aperture: "f/2.0",
        cameraAzimuthDeg: 15,
        cameraElevationDeg: -5,
        seed: 424242,
        safeZoneNotes: "Keep lower-right corner clean",
        animaticMotionCue: "Slow push-in 1.0x -> 1.08x",
        videoHandoffTags: '["hero", "start_frame"]',
        directorNote: "Subject centered on monolith",
        generationPrompt: "A cinematic sci-fi explorer before an ancient monolith",
        width: 1280,
        height: 720,
        version: 3,
        imageUrl: "/media/grids/g1/frame_2.webp",
        previousImageUrl: "/media/grids/g1/frame_1.webp",
      };

      const dto1: GridFrameDto = {
        id: "frame-1",
        frameIndex: 1,
        gridCoordinate: "row_1_col_1",
        shotType: "Establishing Wide",
        lensAndCamera: "24mm spherical",
        focalLengthMm: 24,
        aperture: "f/5.6",
        directorNote: "Wide vista",
        imageUrl: "/media/grids/g1/frame_1.webp",
      };

      const slots = slotsFromFrames([dto2, dto1]);
      expect(slots.map((s) => s.frameIndex)).toEqual([1, 2]);
      expect(slots[0].approvalStatus).toBe("pending");
      expect(slots[0].videoHandoffTags).toEqual([]);

      expect(slots[1]).toMatchObject({
        id: "frame-2",
        frameIndex: 2,
        isAnchorReference: true,
        cameraAzimuthDeg: 15,
        cameraElevationDeg: -5,
        seed: 424242,
        safeZoneNotes: "Keep lower-right corner clean",
        animaticMotionCue: "Slow push-in 1.0x -> 1.08x",
        videoHandoffTags: ["hero", "start_frame"],
        directorNote: "Subject centered on monolith",
        generationPrompt: "A cinematic sci-fi explorer before an ancient monolith",
        width: 1280,
        height: 720,
        version: 3,
        imageUrl: "/media/grids/g1/frame_2.webp",
        previousImageUrl: "/media/grids/g1/frame_1.webp",
        status: "completed",
      });
    });
  });

  describe("planTileComparisons", () => {
    const TILE_URL = "/media/grids/g1/frame_4.webp";
    const OLD_URL = "/media/grids/g1/frame_4_v1.webp";
    const upscale = (tier: string, source: string, imageUrl: unknown, format = "png") => ({
      resolutionTier: tier,
      format,
      faceEnhance: true,
      upscaleConfigJson: JSON.stringify({
        renderId: `render-${tier}`,
        masterKey: `upscales/${tier}/master.png`,
        sourceImageUrl: source,
      }),
      createdAt: "2026-01-01T00:00:00.000Z",
      imageUrl,
    });

    it("offers the tile-vs-upscale wipe for a tile that was upscaled but never regenerated", () => {
      const comparisons = planTileComparisons({ imageUrl: TILE_URL, previousImageUrl: null }, [
        upscale("4K", TILE_URL, "/media/upscales/frame_4_4k.png"),
      ]);
      expect(comparisons).toEqual([
        {
          kind: "upscale",
          beforeUrl: TILE_URL,
          afterUrl: "/media/upscales/frame_4_4k.png",
          beforeLabel: "Original",
          afterLabel: "4K",
        },
      ]);
    });

    it("offers both wipes for a regenerated tile whose current render was upscaled", () => {
      const comparisons = planTileComparisons({ imageUrl: TILE_URL, previousImageUrl: OLD_URL }, [
        upscale("2K", TILE_URL, "/media/upscales/frame_4_2k.png"),
      ]);
      expect(comparisons.map((entry) => entry.kind)).toEqual(["previous", "upscale"]);
      expect(comparisons[0]).toMatchObject({ beforeUrl: OLD_URL, afterUrl: TILE_URL, afterLabel: "After" });
      expect(comparisons[1]).toMatchObject({
        beforeUrl: TILE_URL,
        afterUrl: "/media/upscales/frame_4_2k.png",
        afterLabel: "2K",
      });
    });

    it("compares against the highest current tier", () => {
      const comparisons = planTileComparisons({ imageUrl: TILE_URL }, [
        upscale("2K", TILE_URL, "/media/upscales/frame_4_2k.png"),
        upscale("4K", TILE_URL, "/media/upscales/frame_4_4k.jpg", "jpg"),
        upscale("1K", TILE_URL, "/media/upscales/frame_4_1k.png"),
      ]);
      expect(comparisons).toHaveLength(1);
      expect(comparisons[0]).toMatchObject({ afterUrl: "/media/upscales/frame_4_4k.jpg", afterLabel: "4K" });
    });

    it("never offers a stale export, a 1K export or a row without a stored file", () => {
      expect(
        planTileComparisons({ imageUrl: TILE_URL, previousImageUrl: OLD_URL }, [
          upscale("4K", OLD_URL, "/media/upscales/frame_4_v1_4k.png"),
          upscale("1K", TILE_URL, "/media/upscales/frame_4_1k.png"),
          upscale("4K", TILE_URL, ""),
          upscale("2K", TILE_URL, null),
        ]).map((entry) => entry.kind)
      ).toEqual(["previous"]);
    });

    it("skips a 4K row without a file in favour of a 2K row that has one", () => {
      const comparisons = planTileComparisons({ imageUrl: TILE_URL }, [
        upscale("4K", TILE_URL, undefined),
        upscale("2K", TILE_URL, "/media/upscales/frame_4_2k.png"),
      ]);
      expect(comparisons.map((entry) => entry.afterLabel)).toEqual(["2K"]);
    });

    it("offers nothing for a tile without a picture or without anything to compare", () => {
      expect(planTileComparisons({ imageUrl: null }, [upscale("4K", TILE_URL, "/media/u.png")])).toEqual([]);
      expect(planTileComparisons({ imageUrl: TILE_URL })).toEqual([]);
    });
  });

  describe("findTileComparison", () => {
    const comparisons = planTileComparisons(
      { imageUrl: "/media/a.webp", previousImageUrl: "/media/a_v1.webp" },
      []
    );

    it("returns the comparison of the wanted kind", () => {
      expect(findTileComparison(comparisons, "previous")?.beforeUrl).toBe("/media/a_v1.webp");
    });

    it("returns null when the tile no longer offers that wipe or none is wanted", () => {
      expect(findTileComparison(comparisons, "upscale")).toBeNull();
      expect(findTileComparison(comparisons, null)).toBeNull();
      expect(findTileComparison(comparisons, undefined)).toBeNull();
    });
  });

  describe("nextTileComparisonKind", () => {
    const upscaleRow = {
      resolutionTier: "4K",
      format: "png",
      faceEnhance: false,
      upscaleConfigJson: JSON.stringify({ renderId: "r", masterKey: "m", sourceImageUrl: "/media/a.webp" }),
      createdAt: "2026-01-01T00:00:00.000Z",
      imageUrl: "/media/a_4k.png",
    };
    const both = planTileComparisons({ imageUrl: "/media/a.webp", previousImageUrl: "/media/a_v1.webp" }, [
      upscaleRow,
    ]);
    const upscaleOnly = planTileComparisons({ imageUrl: "/media/a.webp" }, [upscaleRow]);

    it("steps closed, previous, upscale, closed on a tile that offers both wipes", () => {
      expect(nextTileComparisonKind(both, null)).toBe("previous");
      expect(nextTileComparisonKind(both, "previous")).toBe("upscale");
      expect(nextTileComparisonKind(both, "upscale")).toBeNull();
    });

    it("toggles the only wipe of an upscaled tile that was never regenerated", () => {
      expect(nextTileComparisonKind(upscaleOnly, undefined)).toBe("upscale");
      expect(nextTileComparisonKind(upscaleOnly, "upscale")).toBeNull();
    });

    it("treats a wipe the tile no longer offers as closed, and offers nothing without wipes", () => {
      expect(nextTileComparisonKind(upscaleOnly, "previous")).toBe("upscale");
      expect(nextTileComparisonKind([], null)).toBeNull();
    });
  });
});
