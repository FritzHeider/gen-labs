import { describe, it, expect } from "vitest";
import { RegenerationTargetSchema, buildGridDirectorPrompt } from "@/lib/ai/prompts";
import { ASSET_PRESENCE_MARKER } from "@/lib/assets/presence";
import {
  CAMERA_RIG_MARKER,
  RegenerateFrameRequestSchema,
  buildCameraRigClause,
  composeRegeneratedPrompt,
  isRigChange,
  parseAperture,
  parseFrameIndexParam,
  splitPromptClauses,
} from "@/lib/grids/frame-regenerate";

describe("single-tile regenerate helpers (task 4.1)", () => {
  it("builds a regeneration prompt with the locked anchor, the current frame and the user instruction", () => {
    const prompt = buildGridDirectorPrompt({
      user_prompt: "Storm at the lighthouse",
      regeneration_target: { frame_index: 4, camera_adjustment: "orbit_right", focal_length_mm: 35 },
      locked_global_style_anchor: {
        subject_dna: "keeper in oilskin coat",
        environment_dna: "granite lighthouse",
        lighting_and_lut: "cold storm light",
        aspect_ratio: "16:9",
      },
      current_frame: {
        shot_type: "Over-the-Shoulder",
        lens_and_camera: "35mm prime",
        focal_length_mm: 35,
        aperture: "f/2.0",
        camera_azimuth_deg: -45,
        camera_elevation_deg: 5,
        generation_prompt: "Keeper seen from behind",
      },
      custom_prompt_override: "  add heavy rain  ",
    });
    expect(prompt).toContain("SINGLE-TILE REGENERATION REQUEST");
    expect(prompt).toContain("Camera Adjustment Cue: orbit_right");
    expect(prompt).toContain("subject_dna: keeper in oilskin coat");
    expect(prompt).toContain("environment_dna: granite lighthouse");
    expect(prompt).toContain("lighting_and_lut: cold storm light");
    expect(prompt).toContain("Current Definition of Frame 4:");
    expect(prompt).toContain("shot_type: Over-the-Shoulder");
    expect(prompt).toContain("focal_length_mm: 35, aperture: f/2.0, camera_azimuth_deg: -45, camera_elevation_deg: 5");
    expect(prompt).toContain("generation_prompt: Keeper seen from behind");
    expect(prompt).toContain('User Instruction for Frame 4: "add heavy rain"');
    expect(prompt).toContain("Regenerate ONLY Frame 4");
  });

  it("leaves the regeneration extras out of a full-grid prompt and an empty anchor out of the block", () => {
    const full = buildGridDirectorPrompt({
      user_prompt: "x",
      locked_global_style_anchor: { subject_dna: "s" },
      custom_prompt_override: "y",
    });
    expect(full).not.toContain("Locked global_style_anchor");
    expect(full).not.toContain("User Instruction");
    const noAnchor = buildGridDirectorPrompt({
      user_prompt: "x",
      regeneration_target: { frame_index: 1 },
      locked_global_style_anchor: {},
    });
    expect(noAnchor).not.toContain("Locked global_style_anchor");
  });

  it("accepts only the ten camera adjustments", () => {
    expect(RegenerationTargetSchema.safeParse({ frame_index: 1, camera_adjustment: "dutch_tilt" }).success).toBe(true);
    expect(RegenerationTargetSchema.safeParse({ frame_index: 1, camera_adjustment: "spin" }).success).toBe(false);
    expect(() =>
      buildGridDirectorPrompt({
        user_prompt: "x",
        regeneration_target: { frame_index: 1, camera_adjustment: "spin" as "zoom_in" },
      })
    ).toThrow();
  });

  it("validates the request ranges", () => {
    const ok = (body: unknown) => RegenerateFrameRequestSchema.safeParse(body).success;
    expect(ok({})).toBe(true);
    expect(ok({ focalLengthMm: 14 })).toBe(true);
    expect(ok({ focalLengthMm: 135 })).toBe(true);
    expect(ok({ focalLengthMm: 13 })).toBe(false);
    expect(ok({ focalLengthMm: 136 })).toBe(false);
    expect(ok({ focalLengthMm: 24.5 })).toBe(false);
    expect(ok({ aperture: "f/1.2" })).toBe(true);
    expect(ok({ aperture: "f/16" })).toBe(true);
    expect(ok({ aperture: "f/1.1" })).toBe(false);
    expect(ok({ aperture: "f/16.5" })).toBe(false);
    expect(ok({ aperture: "F/2.8" })).toBe(false);
    expect(ok({ aperture: "f/2.8; drop" })).toBe(false);
    expect(ok({ cameraElevationDeg: 85 })).toBe(true);
    expect(ok({ cameraElevationDeg: 85.1 })).toBe(false);
    expect(ok({ seed: 2147483647 })).toBe(true);
    expect(ok({ seed: 2147483648 })).toBe(false);
    expect(ok({ extra: true })).toBe(false);
    expect(RegenerateFrameRequestSchema.parse({ customPromptOverride: "  rain  " }).customPromptOverride).toBe("rain");
  });

  it("reads slot numbers and apertures strictly", () => {
    expect(parseFrameIndexParam("1")).toBe(1);
    expect(parseFrameIndexParam("9")).toBe(9);
    for (const raw of ["0", "10", "01", "1.0", " 1", "abc", "", "-3", "1e0"]) {
      expect(parseFrameIndexParam(raw), raw).toBeNull();
    }
    expect(parseAperture("f/2.8")).toBe(2.8);
    expect(parseAperture("f/4.0")).toBe(4);
    expect(parseAperture("2.8")).toBeNull();
    expect(parseAperture("f/")).toBeNull();
  });

  it("tells a re-roll from a rig change", () => {
    expect(isRigChange({})).toBe(false);
    expect(isRigChange({ seed: 1, lockSeed: true, expectedFrameId: "f" })).toBe(false);
    expect(isRigChange({ cameraAzimuthDeg: 0 })).toBe(true);
    expect(isRigChange({ customPromptOverride: "x" })).toBe(true);
  });

  it("keeps one rig clause and one asset clause, in that order, however often it is applied", () => {
    const rig = { focalLengthMm: 85, aperture: "f/1.4", cameraAzimuthDeg: 30, cameraElevationDeg: -10 };
    expect(buildCameraRigClause(rig)).toBe(" [Camera Rig] 85mm, f/1.4, azimuth 30°, elevation -10°");
    expect(buildCameraRigClause({ ...rig, cameraAdjustment: "golden_hour" })).toMatch(/, golden hour$/);

    const assetClause = `${ASSET_PRESENCE_MARKER} Present in this frame: Lantern (product) — brass.`;
    const once = composeRegeneratedPrompt("A keeper at the rail.  ", rig, assetClause);
    expect(once).toBe(`A keeper at the rail. [Camera Rig] 85mm, f/1.4, azimuth 30°, elevation -10°${assetClause}`);

    // A director answer that echoes old clauses does not stack them
    const twice = composeRegeneratedPrompt(once, { ...rig, focalLengthMm: 24 }, assetClause);
    expect(twice.split(CAMERA_RIG_MARKER)).toHaveLength(2);
    expect(twice.split(ASSET_PRESENCE_MARKER)).toHaveLength(2);
    expect(twice).toContain("[Camera Rig] 24mm");

    expect(splitPromptClauses(once)).toEqual({ base: "A keeper at the rail.", assetClause });
    expect(splitPromptClauses("plain")).toEqual({ base: "plain", assetClause: "" });
    expect(splitPromptClauses(`plain${assetClause}`)).toEqual({ base: "plain", assetClause });
  });
});
