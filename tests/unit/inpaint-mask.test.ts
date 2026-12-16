import { describe, expect, it } from "vitest";
import {
  INPAINT_MAX_SEED,
  INPAINT_PROMPT_MAX_CHARS,
  buildInpaintRequestPayload,
  clampBlurPx,
  clampBrushPx,
  clampParallaxIntensityPx,
  clampParallaxTilt,
  computeParallaxDisplacementPx,
  countMaskedRgbaPixels,
  displaceRgbaByDepth,
  invertMaskRgba,
  parseOptionalInpaintSeed,
} from "@/lib/grids/inpaint-mask";

describe("inpaint-mask helpers (task 9.4)", () => {
  describe("clamping and seed parsing", () => {
    it("clamps brush size to [4, 200] and defaults non-finite values", () => {
      expect(clampBrushPx(1)).toBe(4);
      expect(clampBrushPx(320)).toBe(200);
      expect(clampBrushPx(64.6)).toBe(65);
      expect(clampBrushPx(Number.NaN)).toBe(40);
    });

    it("clamps blur to [0, 64] and parallax intensity to [0, 32]", () => {
      expect(clampBlurPx(-3)).toBe(0);
      expect(clampBlurPx(120)).toBe(64);
      expect(clampBlurPx(7.4)).toBe(7);
      expect(clampBlurPx(Number.NaN)).toBe(4);

      expect(clampParallaxIntensityPx(-5)).toBe(0);
      expect(clampParallaxIntensityPx(99)).toBe(32);
      expect(clampParallaxIntensityPx(12.5)).toBe(12.5);
      expect(clampParallaxIntensityPx(Number.NaN)).toBe(16);
    });

    it("parses optional seeds strictly within [0, 2147483647]", () => {
      expect(parseOptionalInpaintSeed("")).toBeUndefined();
      expect(parseOptionalInpaintSeed("   ")).toBeUndefined();
      expect(parseOptionalInpaintSeed("0")).toBe(0);
      expect(parseOptionalInpaintSeed("424242")).toBe(424242);
      expect(parseOptionalInpaintSeed(String(INPAINT_MAX_SEED))).toBe(INPAINT_MAX_SEED);
      expect(parseOptionalInpaintSeed("-1")).toBeNull();
      expect(parseOptionalInpaintSeed("12.5")).toBeNull();
      expect(parseOptionalInpaintSeed("abc")).toBeNull();
      expect(parseOptionalInpaintSeed(String(INPAINT_MAX_SEED + 1))).toBeNull();
    });
  });

  describe("mask pixel counting and inversion", () => {
    it("counts pixels whose alpha meets threshold >= 128", () => {
      const rgba = new Uint8ClampedArray([
        255, 255, 255, 0,
        255, 255, 255, 127,
        255, 255, 255, 128,
        10, 20, 30, 255,
      ]);
      expect(countMaskedRgbaPixels(rgba)).toBe(2);
    });

    it("inverts an empty mask into 100% opaque white and back to 0%", () => {
      const rgba = new Uint8ClampedArray(4 * 4); // 4 transparent pixels
      expect(countMaskedRgbaPixels(rgba)).toBe(0);

      const selectedAfterFirstInvert = invertMaskRgba(rgba);
      expect(selectedAfterFirstInvert).toBe(4);
      expect(countMaskedRgbaPixels(rgba)).toBe(4);
      for (let i = 0; i < rgba.length; i++) {
        expect(rgba[i]).toBe(255);
      }

      const selectedAfterSecondInvert = invertMaskRgba(rgba);
      expect(selectedAfterSecondInvert).toBe(0);
      expect(countMaskedRgbaPixels(rgba)).toBe(0);
      for (let i = 0; i < rgba.length; i++) {
        expect(rgba[i]).toBe(0);
      }
    });

    it("swaps painted and unpainted pixels accurately on a partial mask", () => {
      // 3 pixels: [unmasked, masked, unmasked(alpha=100)]
      const rgba = new Uint8ClampedArray([
        0, 0, 0, 0,
        255, 255, 255, 255,
        12, 34, 56, 100,
      ]);

      const selected = invertMaskRgba(rgba);
      expect(selected).toBe(2);
      expect(Array.from(rgba)).toEqual([
        255, 255, 255, 255,
        0, 0, 0, 0,
        255, 255, 255, 255,
      ]);
    });
  });

  describe("inpaint payload builder", () => {
    it("normalizes editPrompt, clamps blur, and includes valid integer seed only", () => {
      const withSeed = buildInpaintRequestPayload({
        maskDataUrl: "data:image/png;base64,AAAA",
        editPrompt: "  add soft mist around the lantern  ",
        maskBlurPx: 999,
        seed: 1337,
      });
      expect(withSeed).toEqual({
        maskDataUrl: "data:image/png;base64,AAAA",
        editPrompt: "add soft mist around the lantern",
        maskBlurPx: 64,
        seed: 1337,
      });

      const withoutSeed = buildInpaintRequestPayload({
        maskDataUrl: "data:image/png;base64,BBBB",
        editPrompt: "x".repeat(INPAINT_PROMPT_MAX_CHARS + 50),
        maskBlurPx: -4,
        seed: null,
      });
      expect(withoutSeed.editPrompt).toHaveLength(INPAINT_PROMPT_MAX_CHARS);
      expect(withoutSeed.maskBlurPx).toBe(0);
      expect("seed" in withoutSeed).toBe(false);
    });
  });

  describe("2.5D depth-parallax math", () => {
    it("clamps tilt coordinates into [-1, 1] without negative zero", () => {
      expect(clampParallaxTilt(-2.5, 3)).toEqual({ x: -1, y: 1 });
      expect(clampParallaxTilt(Number.NaN, -0)).toEqual({ x: 0, y: 0 });
      expect(clampParallaxTilt(0.4, -0.6)).toEqual({ x: 0.4, y: -0.6 });
    });

    it("computes opposite parallax displacement for foreground vs background around focal plane", () => {
      const mid = computeParallaxDisplacementPx(127.5, 1, 0, 20, 0.5);
      expect(mid.dx).toBeCloseTo(0, 4);
      expect(mid.dy).toBe(0);

      const near = computeParallaxDisplacementPx(255, 1, -0.5, 20, 0.5);
      expect(near.dx).toBeCloseTo(10, 4);
      expect(near.dy).toBeCloseTo(-5, 4);

      const far = computeParallaxDisplacementPx(0, 1, -0.5, 20, 0.5);
      expect(far.dx).toBeCloseTo(-10, 4);
      expect(far.dy).toBeCloseTo(5, 4);
    });

    it("returns an unchanged copy when tilt or intensity is zero", () => {
      const color = new Uint8ClampedArray([
        255, 0, 0, 255,
        0, 255, 0, 255,
        0, 0, 255, 255,
        255, 255, 255, 255,
      ]);
      const depth = new Uint8ClampedArray(color.length).fill(200);

      const noTilt = displaceRgbaByDepth(color, depth, 2, 2, 0, 0, 16);
      expect(Array.from(noTilt)).toEqual(Array.from(color));

      const noIntensity = displaceRgbaByDepth(color, depth, 2, 2, 0.8, -0.4, 0);
      expect(Array.from(noIntensity)).toEqual(Array.from(color));
    });

    it("shifts foreground pixels across horizontal scanlines proportionally to depth", () => {
      // 4x1 strip: [red, green, blue, white]
      const width = 4;
      const height = 1;
      const color = new Uint8ClampedArray([
        255, 0, 0, 255,
        0, 255, 0, 255,
        0, 0, 255, 255,
        255, 255, 255, 255,
      ]);
      // Uniform near depth (255) -> factor = (1 - 0.5) * 2 = 1px shift
      const depth = new Uint8ClampedArray(width * height * 4).fill(255);

      const out = displaceRgbaByDepth(color, depth, width, height, 1, 0, 2, 0.5);
      // At x=2, srcX = 2 - 1 = 1 -> samples pixel 1 (green: 0, 255, 0, 255)
      expect([out[8], out[9], out[10], out[11]]).toEqual([0, 255, 0, 255]);
      // At x=3, srcX = 3 - 1 = 2 -> samples pixel 2 (blue: 0, 0, 255, 255)
      expect([out[12], out[13], out[14], out[15]]).toEqual([0, 0, 255, 255]);
    });

    it("rejects mismatched buffer dimensions", () => {
      expect(() =>
        displaceRgbaByDepth(new Uint8ClampedArray(16), new Uint8ClampedArray(12), 2, 2, 1, 0, 10)
      ).toThrow(/mismatch/i);
      expect(() =>
        displaceRgbaByDepth(new Uint8ClampedArray(0), new Uint8ClampedArray(0), 0, 2, 1, 0, 10)
      ).toThrow(/Invalid dimensions/i);
    });
  });
});
