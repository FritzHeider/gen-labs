import { describe, expect, it } from "vitest";
import { WorkflowPresetEnum } from "@/lib/ai/prompts/grid-director";
import { CreateCustomPresetSchema } from "@/lib/grids/presets";
import {
  ASPECT_RATIO_OPTIONS,
  BUILT_IN_WORKFLOW_PRESETS,
  PROMPT_STARTERS,
  cloneBuiltInPresetSlots,
  sanitizeCustomPresetDraft,
  validateCustomPresetDraft,
} from "@/lib/grids/preset-catalog";

describe("preset-catalog", () => {
  it("defines all 7 built-in workflow presets aligned with WorkflowPresetEnum and 9 unique slots", () => {
    expect(BUILT_IN_WORKFLOW_PRESETS).toHaveLength(7);
    const enumIds = WorkflowPresetEnum.options.filter((id) => id !== "custom");
    expect(BUILT_IN_WORKFLOW_PRESETS.map((p) => p.id)).toEqual(enumIds);

    for (const preset of BUILT_IN_WORKFLOW_PRESETS) {
      expect(preset.defaultSlots).toHaveLength(9);
      expect(preset.defaultSlots.map((s) => s.frame_index)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
      expect(
        validateCustomPresetDraft({
          name: preset.label,
          description: preset.tagline,
          slots: preset.defaultSlots,
        })
      ).toBeNull();

      // Verify exact compatibility with server-side CreateCustomPresetSchema
      const serverCheck = CreateCustomPresetSchema.safeParse(
        sanitizeCustomPresetDraft({
          name: preset.label,
          description: preset.tagline,
          slots: preset.defaultSlots,
        })
      );
      expect(serverCheck.success).toBe(true);
    }
  });

  it("provides valid aspect ratios and prompt starters", () => {
    expect(ASPECT_RATIO_OPTIONS.map((a) => a.id)).toEqual(["16:9", "9:16", "1:1", "2.39:1"]);
    expect(PROMPT_STARTERS.length).toBeGreaterThanOrEqual(4);
    for (const starter of PROMPT_STARTERS) {
      expect(BUILT_IN_WORKFLOW_PRESETS.some((p) => p.id === starter.preset)).toBe(true);
      expect(ASPECT_RATIO_OPTIONS.some((a) => a.id === starter.aspectRatio)).toBe(true);
      expect(starter.prompt.trim().length).toBeGreaterThan(20);
    }
  });

  it("enforces server validation constraints in validateCustomPresetDraft", () => {
    const validSlots = cloneBuiltInPresetSlots("cinematic_default");
    expect(validateCustomPresetDraft({ name: "  ", slots: validSlots })).toMatch(/name is required/i);
    expect(validateCustomPresetDraft({ name: "x".repeat(81), slots: validSlots })).toMatch(/80/);
    expect(
      validateCustomPresetDraft({ name: "Valid", description: "d".repeat(501), slots: validSlots })
    ).toMatch(/500/);
    expect(
      validateCustomPresetDraft({ name: "Valid", slots: validSlots.slice(0, 8) })
    ).toMatch(/exactly 9 slots/i);

    const dupSlots = cloneBuiltInPresetSlots("cinematic_default");
    dupSlots[8] = { ...dupSlots[8], frame_index: 1 };
    expect(validateCustomPresetDraft({ name: "Valid", slots: dupSlots })).toMatch(/more than once/i);

    const emptyShot = cloneBuiltInPresetSlots("cinematic_default");
    emptyShot[0] = { ...emptyShot[0], shot_type: "   " };
    expect(validateCustomPresetDraft({ name: "Valid", slots: emptyShot })).toMatch(/shot_type/i);

    const badFocal = cloneBuiltInPresetSlots("cinematic_default");
    badFocal[2] = { ...badFocal[2], focal_length_mm: 5 };
    expect(validateCustomPresetDraft({ name: "Valid", slots: badFocal })).toMatch(/focal_length_mm/i);

    const badAzimuth = cloneBuiltInPresetSlots("cinematic_default");
    badAzimuth[3] = { ...badAzimuth[3], camera_azimuth_deg: 200 };
    expect(validateCustomPresetDraft({ name: "Valid", slots: badAzimuth })).toMatch(/camera_azimuth_deg/i);

    const badElevation = cloneBuiltInPresetSlots("cinematic_default");
    badElevation[4] = { ...badElevation[4], camera_elevation_deg: -95 };
    expect(validateCustomPresetDraft({ name: "Valid", slots: badElevation })).toMatch(/camera_elevation_deg/i);
  });

  it("sanitizes drafts by trimming strings and stripping empty optional fields", () => {
    const slots = cloneBuiltInPresetSlots("youtube_thumbnail");
    slots[0] = {
      ...slots[0],
      shot_type: "  Hook Wide  ",
      lens_and_camera: "  24mm prime  ",
      aperture: "   ",
      notes: "  keep left clear  ",
      focal_length_mm: Number.NaN,
    };

    const sanitized = sanitizeCustomPresetDraft({
      name: "  Creator Pack  ",
      description: "  High CTR  ",
      slots: [...slots].reverse(),
    });

    expect(sanitized.name).toBe("Creator Pack");
    expect(sanitized.description).toBe("High CTR");
    expect(sanitized.slots.map((s) => s.frame_index)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(sanitized.slots[0].shot_type).toBe("Hook Wide");
    expect(sanitized.slots[0].aperture).toBeUndefined();
    expect(sanitized.slots[0].focal_length_mm).toBeUndefined();
    expect(sanitized.slots[0].notes).toBe("keep left clear");
  });
});
