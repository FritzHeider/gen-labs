import { describe, it, expect } from "vitest";
import {
  MOTION_CURVES,
  MOTION_PRESETS,
  MOTION_PRESET_KEYS,
  composeProviderPrompt,
  describeCameraTrajectory,
  isMotionPresetKey,
  isTransitionStale,
  providerDurationFor,
  resolveMotion,
  sampleMotionCurve,
  transitionRequestKey,
} from "@/lib/videos/motion-plan";

const STATIC = { pan: "none", tilt: "none", zoom: "none", truck: "none", pedestal: "none", roll_deg: 0 } as const;

describe("Motion plan of a keyframe transition (task 6.1)", () => {
  it("has six presets with a valid curve, an intensity range inside 1 to 10 and a cfg scale inside 0 to 1", () => {
    expect(Object.keys(MOTION_PRESETS).sort()).toEqual([...MOTION_PRESET_KEYS].sort());
    expect(MOTION_PRESET_KEYS).toHaveLength(6);
    for (const key of MOTION_PRESET_KEYS) {
      const preset = MOTION_PRESETS[key];
      expect(MOTION_CURVES).toContain(preset.curve);
      expect(preset.minIntensity).toBeGreaterThanOrEqual(1);
      expect(preset.maxIntensity).toBeLessThanOrEqual(10);
      expect(preset.minIntensity).toBeLessThanOrEqual(preset.maxIntensity);
      expect(preset.cfgScale).toBeGreaterThan(0);
      expect(preset.cfgScale).toBeLessThanOrEqual(1);
      expect(preset.label.length).toBeGreaterThan(0);
      expect(preset.pacing.length).toBeGreaterThan(10);
    }
    expect(isMotionPresetKey("slow_burn")).toBe(true);
    expect(isMotionPresetKey("cinematic_smooth")).toBe(false);
    expect(isMotionPresetKey(3)).toBe(false);
  });

  it("clamps the director's intensity into the preset's range and takes the preset's curve", () => {
    const director = { camera_trajectory: { ...STATIC, zoom: "in" as const }, motion_intensity: 9 };
    expect(resolveMotion(director, "slow_burn")).toEqual({
      motionCurve: "linear",
      motionIntensity: 3,
      cameraTrajectory: { ...STATIC, zoom: "in" },
      cfgScale: 0.6,
    });
    expect(resolveMotion({ ...director, motion_intensity: 1 }, "dynamic_action").motionIntensity).toBe(7);
    expect(resolveMotion({ ...director, motion_intensity: 8 }, "dynamic_action").motionIntensity).toBe(8);
    expect(resolveMotion({ ...director, motion_intensity: 4 }, "smooth_cinematic").motionIntensity).toBe(4);
  });

  it("replaces only the camera axes and the curve the request names, without changing its input", () => {
    const director = { camera_trajectory: { ...STATIC, tilt: "up" as const, zoom: "in" as const }, motion_intensity: 5 };
    const resolved = resolveMotion(director, "smooth_cinematic", {
      motionCurve: "ease_in",
      camera: { zoom: "none", truck: "right", roll_deg: 12 },
    });
    expect(resolved.motionCurve).toBe("ease_in");
    expect(resolved.cameraTrajectory).toEqual({ pan: "none", tilt: "up", zoom: "none", truck: "right", pedestal: "none", roll_deg: 12 });
    expect(director.camera_trajectory.zoom).toBe("in");
  });

  it("describes the camera move in one sentence", () => {
    expect(describeCameraTrajectory(STATIC, "linear", 2)).toBe("Static locked-off camera, subtle, slow motion within the scene.");
    expect(describeCameraTrajectory({ ...STATIC, pan: "right" }, "ease_in", 5)).toBe(
      "Camera pans right, starting slowly and accelerating, moderate, steady motion."
    );
    expect(
      describeCameraTrajectory(
        { pan: "left", tilt: "down", zoom: "out", truck: "right", pedestal: "up", roll_deg: 15 },
        "ease_in_out",
        10
      )
    ).toBe(
      "Camera pans left, tilts down, zooms out, trucks right, pedestals up and rolls 15 degrees clockwise, easing in and easing out, fast, high-velocity motion."
    );
    expect(describeCameraTrajectory({ ...STATIC, roll_deg: -20 }, "ease_out", 7)).toBe(
      "Camera rolls 20 degrees counter-clockwise, starting fast and settling gently, brisk, energetic motion."
    );
    // A roll that rounds to zero is no roll
    expect(describeCameraTrajectory({ ...STATIC, roll_deg: 0.3 }, "linear", 2)).toContain("Static locked-off camera");
  });

  it("joins the director's video prompt and the camera sentence", () => {
    expect(composeProviderPrompt("Rain falls on neon streets.  ", "Camera pans left.")).toBe(
      "Rain falls on neon streets. Camera pans left."
    );
    expect(composeProviderPrompt("fluid motion", "Camera pans left.")).toBe("fluid motion. Camera pans left.");
  });

  it("samples every curve from 0 to 1 without going backwards", () => {
    for (const curve of MOTION_CURVES) {
      const points = sampleMotionCurve(curve, 24);
      expect(points).toHaveLength(24);
      expect(points[0]).toEqual({ t: 0, value: 0 });
      expect(points[23].t).toBe(1);
      expect(points[23].value).toBeCloseTo(1, 10);
      for (let i = 1; i < points.length; i++) {
        expect(points[i].value).toBeGreaterThanOrEqual(points[i - 1].value);
      }
    }
    const middle = (curve: (typeof MOTION_CURVES)[number]) => sampleMotionCurve(curve, 5)[1].value;
    // A quarter of the way in: ease_in is behind linear, ease_out is ahead
    expect(middle("linear")).toBeCloseTo(0.25);
    expect(middle("ease_in")).toBeLessThan(0.25);
    expect(middle("ease_out")).toBeGreaterThan(0.25);
    expect(middle("ease_in_out")).toBeLessThan(0.25);
    expect(sampleMotionCurve("linear", 1)).toHaveLength(2);
  });

  it("asks the provider for 5 s for both transition lengths", () => {
    expect([3, 5, 6, 10].map(providerDurationFor)).toEqual([5, 5, 10, 10]);
  });

  it("gives the same key for the same request and a different key when any input changes", () => {
    const base = {
      startImageUrl: "/media/grids/g/frame_1.webp",
      endImageUrl: "/media/grids/g/frame_5.webp",
      durationSeconds: 5,
      preset: "smooth_cinematic" as const,
    };
    const key = transitionRequestKey(base);
    expect(key).toMatch(/^[0-9a-f]{32}$/);
    expect(transitionRequestKey({ ...base })).toBe(key);
    expect(transitionRequestKey({ ...base, motionCurve: null, camera: {}, notes: "  " })).toBe(key);
    const variants = [
      { ...base, startImageUrl: "/media/grids/g/frame_1_abc.webp" },
      { ...base, endImageUrl: "/media/grids/g/frame_6.webp" },
      { ...base, startImageUrl: base.endImageUrl, endImageUrl: base.startImageUrl },
      { ...base, durationSeconds: 3 },
      { ...base, preset: "slow_burn" as const },
      { ...base, motionCurve: "linear" as const },
      { ...base, camera: { pan: "left" as const } },
      { ...base, camera: { roll_deg: 0 } },
      { ...base, notes: "more fog" },
    ];
    const keys = variants.map(transitionRequestKey);
    expect(new Set([key, ...keys]).size).toBe(variants.length + 1);
  });

  it("calls a render stale when one of its two source pictures is no longer shown", () => {
    const render = { sourceStartImageUrl: "/a.webp", sourceEndImageUrl: "/b.webp" };
    expect(isTransitionStale(render, "/a.webp", "/b.webp")).toBe(false);
    expect(isTransitionStale(render, "/a2.webp", "/b.webp")).toBe(true);
    expect(isTransitionStale(render, "/a.webp", "/b2.webp")).toBe(true);
    // The end frame was deleted
    expect(isTransitionStale(render, "/a.webp", null)).toBe(true);
    expect(isTransitionStale({}, "/a.webp", "/b.webp")).toBe(true);
  });
});
