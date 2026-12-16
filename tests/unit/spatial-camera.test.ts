import { describe, expect, it } from "vitest";
import {
  FRAME_FRUSTUM_COLORS,
  SPATIAL_APERTURES,
  apertureToIndex,
  aspectCssToRatio,
  buildSpatialRegeneratePayload,
  cartesianToSpherical,
  clampAzimuthDeg,
  clampElevationDeg,
  clampFocalLengthMm,
  focalLengthToFrustumHalfAngleRad,
  focalLengthToVerticalFovDeg,
  getFrustumColor,
  indexToAperture,
  normalizeAzimuthDeg,
  parseSpatialAperture,
  slotOrbitRadius,
  sphericalToCartesian,
} from "@/lib/grids/spatial-camera";

describe("spatial-camera helpers", () => {
  describe("clamping and normalization", () => {
    it("clamps azimuth to [-180, 180] and defaults non-finite to 0", () => {
      expect(clampAzimuthDeg(-220)).toBe(-180);
      expect(clampAzimuthDeg(220)).toBe(180);
      expect(clampAzimuthDeg(-0)).toBe(0);
      expect(clampAzimuthDeg(42.34)).toBe(42.3);
      expect(clampAzimuthDeg(Number.NaN)).toBe(0);
    });

    it("wraps azimuth cleanly into (-180, 180] across boundaries", () => {
      expect(normalizeAzimuthDeg(0)).toBe(0);
      expect(normalizeAzimuthDeg(180)).toBe(180);
      expect(normalizeAzimuthDeg(-180)).toBe(180);
      expect(normalizeAzimuthDeg(190)).toBe(-170);
      expect(normalizeAzimuthDeg(-195)).toBe(165);
      expect(normalizeAzimuthDeg(540)).toBe(180);
      expect(normalizeAzimuthDeg(Number.POSITIVE_INFINITY)).toBe(0);
    });

    it("clamps elevation to [-45, 85]", () => {
      expect(clampElevationDeg(-70)).toBe(-45);
      expect(clampElevationDeg(110)).toBe(85);
      expect(clampElevationDeg(27.66)).toBe(27.7);
      expect(clampElevationDeg(Number.NaN)).toBe(0);
    });

    it("clamps focal length to whole integers in [14, 135]", () => {
      expect(clampFocalLengthMm(8)).toBe(14);
      expect(clampFocalLengthMm(200)).toBe(135);
      expect(clampFocalLengthMm(49.6)).toBe(50);
      expect(clampFocalLengthMm(Number.NaN)).toBe(50);
    });
  });

  describe("aperture index mapping", () => {
    it("maps stops back and forth cleanly", () => {
      SPATIAL_APERTURES.forEach((stop, index) => {
        expect(apertureToIndex(stop)).toBe(index);
        expect(indexToAperture(index)).toBe(stop);
      });
      expect(apertureToIndex("f/2.9")).toBe(3); // nearest f/2.8
      expect(apertureToIndex("invalid")).toBe(3);
      expect(indexToAperture(-5)).toBe("f/1.2");
      expect(indexToAperture(99)).toBe("f/16");
      expect(parseSpatialAperture("f/2.8")).toBe(2.8);
      expect(parseSpatialAperture("f/22")).toBeNull();
    });
  });

  describe("spherical <-> Cartesian conversions", () => {
    it("maps cardinal spherical directions to Three.js Y-up coordinates", () => {
      const front = sphericalToCartesian(0, 0, 3);
      expect(front.x).toBeCloseTo(0, 6);
      expect(front.y).toBeCloseTo(0, 6);
      expect(front.z).toBeCloseTo(3, 6);

      const right = sphericalToCartesian(90, 0, 3);
      expect(right.x).toBeCloseTo(3, 6);
      expect(right.y).toBeCloseTo(0, 6);
      expect(right.z).toBeCloseTo(0, 6);

      const left = sphericalToCartesian(-90, 0, 3);
      expect(left.x).toBeCloseTo(-3, 6);
      expect(left.y).toBeCloseTo(0, 6);
      expect(left.z).toBeCloseTo(0, 6);

      const back = sphericalToCartesian(180, 0, 3);
      expect(back.x).toBeCloseTo(0, 6);
      expect(back.y).toBeCloseTo(0, 6);
      expect(back.z).toBeCloseTo(-3, 6);
    });

    it("round-trips arbitrary azimuth and elevation values accurately", () => {
      const cases = [
        { az: 0, el: 0, r: 3.2 },
        { az: 35.5, el: 22.4, r: 3.2 },
        { az: -124.8, el: -31.2, r: 4.5 },
        { az: 168.0, el: 74.5, r: 2.8 },
        { az: 180, el: -45, r: 3.0 },
      ];
      for (const sample of cases) {
        const pt = sphericalToCartesian(sample.az, sample.el, sample.r);
        const back = cartesianToSpherical(pt.x, pt.y, pt.z);
        expect(back.radius).toBeCloseTo(sample.r, 5);
        expect(back.azimuthDeg).toBeCloseTo(sample.az, 1);
        expect(back.elevationDeg).toBeCloseTo(sample.el, 1);
      }
    });

    it("handles origin or non-finite Cartesian points safely", () => {
      expect(cartesianToSpherical(0, 0, 0)).toEqual({ azimuthDeg: 0, elevationDeg: 0, radius: 0 });
      expect(cartesianToSpherical(Number.NaN, 1, 2)).toEqual({ azimuthDeg: 0, elevationDeg: 0, radius: 0 });
    });
  });

  describe("focal length FOV & frustum helpers", () => {
    it("computes wider FOV and frustum half-angle for shorter focal lengths", () => {
      const fov14 = focalLengthToVerticalFovDeg(14);
      const fov50 = focalLengthToVerticalFovDeg(50);
      const fov135 = focalLengthToVerticalFovDeg(135);
      expect(fov14).toBeGreaterThan(fov50);
      expect(fov50).toBeGreaterThan(fov135);
      expect(fov50).toBeCloseTo(27.0, 1);

      expect(focalLengthToFrustumHalfAngleRad(14)).toBeGreaterThan(
        focalLengthToFrustumHalfAngleRad(50)
      );
      expect(focalLengthToFrustumHalfAngleRad(50)).toBeGreaterThan(
        focalLengthToFrustumHalfAngleRad(135)
      );
    });

    it("provides 9 unique frustum colors and distinct slot radii", () => {
      expect(new Set(FRAME_FRUSTUM_COLORS).size).toBe(9);
      expect(getFrustumColor(1)).toBe(FRAME_FRUSTUM_COLORS[0]);
      expect(getFrustumColor(9)).toBe(FRAME_FRUSTUM_COLORS[8]);
      expect(slotOrbitRadius(1)).toBeLessThan(slotOrbitRadius(5));
      expect(slotOrbitRadius(5)).toBeLessThan(slotOrbitRadius(9));
    });

    it("parses aspect CSS ratios safely", () => {
      expect(aspectCssToRatio("16 / 9")).toBeCloseTo(16 / 9, 4);
      expect(aspectCssToRatio("9 / 16")).toBeCloseTo(9 / 16, 4);
      expect(aspectCssToRatio("1 / 1")).toBe(1);
      expect(aspectCssToRatio("invalid")).toBeCloseTo(16 / 9, 4);
    });
  });

  describe("buildSpatialRegeneratePayload", () => {
    it("builds a valid integer-focal clamped regenerate request", () => {
      const payload = buildSpatialRegeneratePayload({
        azimuthDeg: 45.26,
        elevationDeg: -18.74,
        focalLengthMm: 85.4,
        aperture: "f/2.0" === "f/2.0" ? "f/2" : "f/2.8",
        cameraAdjustment: "dramatic_rim",
        seed: 12345,
        lockSeed: true,
        hasExistingSeed: true,
        customPromptOverride: "  moonlight rim highlight  ",
      });

      expect(payload).toEqual({
        cameraAzimuthDeg: 45.3,
        cameraElevationDeg: -18.7,
        focalLengthMm: 85,
        aperture: "f/2",
        cameraAdjustment: "dramatic_rim",
        seed: 12345,
        customPromptOverride: "moonlight rim highlight",
      });
    });

    it("uses lockSeed only when seed is omitted and slot already has a seed", () => {
      const withExisting = buildSpatialRegeneratePayload({
        azimuthDeg: -300,
        elevationDeg: 120,
        focalLengthMm: 10,
        aperture: "not-an-aperture",
        lockSeed: true,
        hasExistingSeed: true,
      });
      expect(withExisting).toEqual({
        cameraAzimuthDeg: -180,
        cameraElevationDeg: 85,
        focalLengthMm: 14,
        lockSeed: true,
      });

      const withoutExisting = buildSpatialRegeneratePayload({
        azimuthDeg: 10,
        elevationDeg: 15,
        focalLengthMm: 50,
        lockSeed: true,
        hasExistingSeed: false,
      });
      expect(withoutExisting.lockSeed).toBeUndefined();
    });
  });
});
