import { describe, expect, it } from "vitest";
import {
  HEADLINE_FONT_MAX_PX,
  HEADLINE_FONT_MIN_PX,
  HEADLINE_SNAP_PRESETS,
  PLATFORM_PRESETS,
  PLATFORM_PRESET_ORDER,
  VISION_FILTERS,
  VISION_FILTER_ORDER,
  applyColorMatrixRgb,
  boxesOverlap,
  clampCropPan,
  clampHeadlineFontSize,
  clampHeadlinePosition,
  computeWcagContrastRatio,
  detectSafeZoneCollisions,
  estimateHeadlineBoxNormalized,
  evaluateHeadlineWcag,
  parseHexRgb,
  rgbToHex,
  srgbRelativeLuminance,
  suggestAccessibleTextStyle,
} from "@/lib/grids/thumbnail-preview";

describe("thumbnail-preview helpers (task 9.5)", () => {
  describe("platform presets and exact 168x94 mobile spec", () => {
    it("defines all 4 required platform presets with valid safe-zones", () => {
      expect(PLATFORM_PRESET_ORDER).toEqual([
        "youtube_desktop",
        "youtube_mobile",
        "shorts_tiktok",
        "instagram_reels",
      ]);

      expect(PLATFORM_PRESETS.youtube_desktop.aspectRatioCss).toBe("16 / 9");
      expect(PLATFORM_PRESETS.youtube_desktop.isVertical).toBe(false);

      expect(PLATFORM_PRESETS.youtube_mobile.exactCardPx).toEqual({ width: 168, height: 94 });
      expect(PLATFORM_PRESETS.shorts_tiktok.aspectRatioCss).toBe("9 / 16");
      expect(PLATFORM_PRESETS.shorts_tiktok.isVertical).toBe(true);

      expect(PLATFORM_PRESETS.instagram_reels.aspectRatioCss).toBe("9 / 16");
      expect(PLATFORM_PRESETS.instagram_reels.isVertical).toBe(true);

      for (const id of PLATFORM_PRESET_ORDER) {
        expect(PLATFORM_PRESETS[id].safeZones.length).toBeGreaterThan(0);
      }
    });
  });

  describe("clamping helpers", () => {
    it("clamps headline font size, crop pan, and normalized drag coordinates", () => {
      expect(clampHeadlineFontSize(4)).toBe(HEADLINE_FONT_MIN_PX);
      expect(clampHeadlineFontSize(220)).toBe(HEADLINE_FONT_MAX_PX);
      expect(clampHeadlineFontSize(Number.NaN)).toBe(44);

      expect(clampCropPan(-12)).toBe(0);
      expect(clampCropPan(140)).toBe(100);
      expect(clampCropPan(Number.NaN)).toBe(50);

      expect(clampHeadlinePosition(-0.2, 1.5)).toEqual({ x: 0.06, y: 0.92 });
      expect(clampHeadlinePosition(0.5, 0.35)).toEqual({ x: 0.5, y: 0.35 });
    });
  });

  describe("color matrices and WCAG luminance / contrast math", () => {
    it("parses and formats hex colors cleanly", () => {
      expect(parseHexRgb("#fff")).toEqual({ r: 255, g: 255, b: 255 });
      expect(parseHexRgb("#22D3EE")).toEqual({ r: 34, g: 211, b: 238 });
      expect(parseHexRgb("invalid")).toBeNull();
      expect(rgbToHex({ r: 34, g: 211, b: 238 })).toBe("#22D3EE");
    });

    it("computes standard WCAG 21:1 black-on-white and 1:1 equal color ratios", () => {
      const white = { r: 255, g: 255, b: 255 };
      const black = { r: 0, g: 0, b: 0 };
      expect(srgbRelativeLuminance(white)).toBeCloseTo(1, 5);
      expect(srgbRelativeLuminance(black)).toBeCloseTo(0, 5);
      expect(computeWcagContrastRatio(white, black)).toBeCloseTo(21, 2);
      expect(computeWcagContrastRatio(white, white)).toBeCloseTo(1, 5);
    });

    it("applies all 5 vision matrices identically to SVG feColorMatrix definitions", () => {
      expect(VISION_FILTER_ORDER).toEqual([
        "normal",
        "deuteranopia",
        "protanopia",
        "grayscale",
        "low_contrast_mobile",
      ]);

      const sample = { r: 239, g: 68, b: 68 };
      expect(applyColorMatrixRgb(sample, "normal")).toEqual(sample);

      const gray = applyColorMatrixRgb({ r: 255, g: 0, b: 0 }, "grayscale");
      expect(gray.r).toBe(gray.g);
      expect(gray.g).toBe(gray.b);
      expect(gray.r).toBe(54); // round(0.2126 * 255)

      const lowContrastBlack = applyColorMatrixRgb({ r: 0, g: 0, b: 0 }, "low_contrast_mobile");
      // Glare lifts pure black to 0.28 * 255 ≈ 71
      expect(lowContrastBlack).toEqual({ r: 71, g: 71, b: 71 });
      expect(VISION_FILTERS.deuteranopia.matrix).toHaveLength(20);
    });

    it("detects red-on-green legibility collapse under deuteranopia & protanopia and boosts with pill backdrop", () => {
      const redText = "#EF4444";
      const greenBg = { r: 22, g: 163, b: 74 };

      const normalEval = evaluateHeadlineWcag({
        textColorHex: redText,
        backdropMode: "none",
        backgroundSampleRgb: greenBg,
        filterId: "normal",
        fontSizePx: 44,
      });

      const deutEval = evaluateHeadlineWcag({
        textColorHex: redText,
        backdropMode: "none",
        backgroundSampleRgb: greenBg,
        filterId: "deuteranopia",
        fontSizePx: 44,
      });

      const protEval = evaluateHeadlineWcag({
        textColorHex: redText,
        backdropMode: "none",
        backgroundSampleRgb: greenBg,
        filterId: "protanopia",
        fontSizePx: 44,
      });

      expect(deutEval.ratio).toBeLessThan(2.5);
      expect(deutEval.grade).toBe("Fail");
      expect(protEval.ratio).toBeLessThan(2.5);
      expect(protEval.grade).toBe("Fail");
      expect(normalEval.simulatedTextHex).toBe("#EF4444");
      expect(deutEval.simulatedTextHex).not.toBe("#EF4444");
      expect(protEval.simulatedTextHex).not.toBe("#EF4444");

      const suggested = suggestAccessibleTextStyle(greenBg, "deuteranopia");
      expect(suggested.backdropMode).toBe("pill");
      const boosted = evaluateHeadlineWcag({
        textColorHex: suggested.textColorHex,
        backdropMode: suggested.backdropMode,
        backgroundSampleRgb: greenBg,
        filterId: "deuteranopia",
        fontSizePx: 44,
      });
      expect(boosted.passesAa).toBe(true);
      expect(boosted.ratio).toBeGreaterThanOrEqual(7);
      expect(boosted.grade).toBe("AAA");
    });

    it("models mobile screen glare reducing contrast on low_contrast_mobile", () => {
      const normal = evaluateHeadlineWcag({
        textColorHex: "#FFFFFF",
        backdropMode: "pill",
        backgroundSampleRgb: { r: 20, g: 24, b: 32 },
        filterId: "normal",
        fontSizePx: 44,
      });
      const glare = evaluateHeadlineWcag({
        textColorHex: "#FFFFFF",
        backdropMode: "pill",
        backgroundSampleRgb: { r: 20, g: 24, b: 32 },
        filterId: "low_contrast_mobile",
        fontSizePx: 44,
      });
      expect(glare.ratio).toBeLessThan(normal.ratio);
      expect(glare.passesAa).toBe(true);
    });
  });

  describe("safe-zone collision detection", () => {
    it("flags collisions with YouTube Desktop/Mobile bottom-right timestamp and keeps safe snap presets clear", () => {
      expect(boxesOverlap({ x: 0, y: 0, width: 0.2, height: 0.2 }, { x: 0.5, y: 0.5, width: 0.2, height: 0.2 })).toBe(
        false
      );

      const blockedTimestampBox = estimateHeadlineBoxNormalized({
        text: "WATCH NOW",
        x: 0.88,
        y: 0.88,
        fontSizePx: 44,
        uppercase: true,
        isVertical: false,
      });
      const desktopCollisions = detectSafeZoneCollisions(blockedTimestampBox, "youtube_desktop");
      expect(desktopCollisions.map((z) => z.id)).toContain("yt_desktop_timestamp");

      const mobileCollisions = detectSafeZoneCollisions(blockedTimestampBox, "youtube_mobile");
      expect(mobileCollisions.map((z) => z.id)).toContain("yt_mobile_timestamp");

      const leftThird = HEADLINE_SNAP_PRESETS.find((preset) => preset.id === "left_third")!;
      const clearBox = estimateHeadlineBoxNormalized({
        text: "EPISODE 01",
        x: leftThird.x,
        y: leftThird.y,
        fontSizePx: 40,
        uppercase: true,
        isVertical: false,
      });
      expect(detectSafeZoneCollisions(clearBox, "youtube_desktop")).toEqual([]);
      expect(detectSafeZoneCollisions(clearBox, "youtube_mobile")).toEqual([]);
    });

    it("flags vertical Shorts/TikTok and Reels bottom caption & right engagement rail collisions", () => {
      const bottomBox = estimateHeadlineBoxNormalized({
        text: "FULL REVEAL",
        x: 0.5,
        y: 0.86,
        fontSizePx: 44,
        uppercase: true,
        isVertical: true,
      });
      expect(detectSafeZoneCollisions(bottomBox, "shorts_tiktok").map((z) => z.id)).toContain(
        "shorts_bottom_captions"
      );
      expect(detectSafeZoneCollisions(bottomBox, "instagram_reels").map((z) => z.id)).toContain(
        "reels_bottom_meta"
      );

      const topSafe = HEADLINE_SNAP_PRESETS.find((preset) => preset.id === "top_center")!;
      const clearVerticalBox = estimateHeadlineBoxNormalized({
        text: "ACT I",
        x: topSafe.x,
        y: topSafe.y,
        fontSizePx: 36,
        uppercase: true,
        isVertical: true,
      });
      expect(detectSafeZoneCollisions(clearVerticalBox, "shorts_tiktok")).toEqual([]);
      expect(detectSafeZoneCollisions(clearVerticalBox, "instagram_reels")).toEqual([]);
    });

    it("clips the headline box at the left/top edge instead of shifting it right/down", () => {
      const cornerInput = {
        text: "WATCH THIS FIRST",
        x: 0.06,
        y: 0.12,
        fontSizePx: 52,
        uppercase: true,
        isVertical: false,
      };
      const cornerBox = estimateHeadlineBoxNormalized(cornerInput);
      const centredBox = estimateHeadlineBoxNormalized({ ...cornerInput, x: 0.5, y: 0.5 });

      // Unclipped, the headline is 0.86 wide and centred on the drag point.
      expect(centredBox.width).toBeCloseTo(0.86, 5);
      expect(centredBox.x + centredBox.width / 2).toBeCloseTo(0.5, 5);
      expect(centredBox.y + centredBox.height / 2).toBeCloseTo(0.5, 5);

      // In the top-left corner the overflow is clipped: the visible right/bottom edges stay at
      // centre + half-size, they do not move by the amount that fell outside the stage.
      expect(cornerBox.x).toBe(0);
      expect(cornerBox.y).toBeCloseTo(0.12 - centredBox.height / 2, 5);
      expect(cornerBox.x + cornerBox.width).toBeCloseTo(0.06 + centredBox.width / 2, 5);
      expect(cornerBox.y + cornerBox.height).toBeCloseTo(0.12 + centredBox.height / 2, 5);
      expect(cornerBox.x + cornerBox.width).toBeLessThan(0.78);
      expect(detectSafeZoneCollisions(cornerBox, "youtube_desktop")).toEqual([]);

      const topBox = estimateHeadlineBoxNormalized({ ...cornerInput, x: 0.5, y: 0.08, fontSizePx: 96 });
      expect(topBox.y).toBe(0);
      expect(topBox.height).toBeCloseTo(0.08 + (96 * 1.18 + 14) / 360 / 2, 5);
    });

    it("clips the headline box symmetrically at the right/bottom edge", () => {
      const box = estimateHeadlineBoxNormalized({
        text: "WATCH THIS FIRST",
        x: 0.94,
        y: 0.92,
        fontSizePx: 52,
        uppercase: true,
        isVertical: false,
      });
      expect(box.x).toBeCloseTo(0.94 - 0.43, 5);
      expect(box.x + box.width).toBeCloseTo(1, 5);
      expect(box.y + box.height).toBeCloseTo(1, 5);
      expect(detectSafeZoneCollisions(box, "youtube_desktop").map((z) => z.id)).toEqual([
        "yt_desktop_timestamp",
      ]);
    });
  });
});
