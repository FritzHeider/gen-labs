import { describe, it, expect } from "vitest";
import {
  clampSplitPercent,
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
});
