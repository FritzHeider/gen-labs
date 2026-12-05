import { describe, it, expect } from "vitest";
import {
  GRID_DIRECTOR_SYSTEM_PROMPT,
  UPSCALE_DIRECTOR_SYSTEM_PROMPT,
  VIDEO_DIRECTOR_SYSTEM_PROMPT,
  GridDirectorOutputSchema,
  GridFrameOutputSchema,
  GlobalStyleAnchorSchema,
  GridDirectorInputSchema,
  WorkflowPresetEnum,
  getGridCoordinate,
  buildGridDirectorPrompt,
  UpscaleDirectorOutputSchema,
  UpscaleDirectorInputSchema,
  buildUpscaleDirectorPrompt,
  VideoDirectorOutputSchema,
  VideoDirectorInputSchema,
  CameraTrajectorySchema,
  buildVideoDirectorPrompt,
} from "@/lib/ai/prompts";

describe("Task 2.1: Verbatim V2 LLM Director Prompts & Strict Zod Schemas", () => {
  describe("Verbatim System Prompts Integrity", () => {
    it("verifies Grid Director system prompt contains all 7 workflow preset matrices", () => {
      expect(GRID_DIRECTOR_SYSTEM_PROMPT).toContain("MODE A: `\"cinematic_default\"`");
      expect(GRID_DIRECTOR_SYSTEM_PROMPT).toContain("MODE B: `\"youtube_thumbnail\"`");
      expect(GRID_DIRECTOR_SYSTEM_PROMPT).toContain("MODE C: `\"narrative_storyboard\"`");
      expect(GRID_DIRECTOR_SYSTEM_PROMPT).toContain("MODE D: `\"product_commercial\"`");
      expect(GRID_DIRECTOR_SYSTEM_PROMPT).toContain("MODE E: `\"anime_animation\"`");
      expect(GRID_DIRECTOR_SYSTEM_PROMPT).toContain("MODE F: `\"game_environment\"`");
      expect(GRID_DIRECTOR_SYSTEM_PROMPT).toContain("MODE G: `\"architectural_viz\"`");
    });

    it("verifies Grid Director system prompt contains camera parameters and special execution modes", () => {
      expect(GRID_DIRECTOR_SYSTEM_PROMPT).toContain("camera_azimuth_deg");
      expect(GRID_DIRECTOR_SYSTEM_PROMPT).toContain("camera_elevation_deg");
      expect(GRID_DIRECTOR_SYSTEM_PROMPT).toContain("focal_length_mm");
      expect(GRID_DIRECTOR_SYSTEM_PROMPT).toContain("Branched Ideation");
      expect(GRID_DIRECTOR_SYSTEM_PROMPT).toContain("Single-Tile Regeneration");
      expect(GRID_DIRECTOR_SYSTEM_PROMPT).toContain("Strict Multi-Subject, Asset & Style Lock");
      expect(GRID_DIRECTOR_SYSTEM_PROMPT).toContain("Zero Repetition Rule");
    });

    it("verifies Upscale Director system prompt contains micro-texture synthesis and face_enhance", () => {
      expect(UPSCALE_DIRECTOR_SYSTEM_PROMPT).toContain("Selective High-Resolution Upscale Director");
      expect(UPSCALE_DIRECTOR_SYSTEM_PROMPT).toContain("Micro-Texture Synthesis");
      expect(UPSCALE_DIRECTOR_SYSTEM_PROMPT).toContain("ControlNet Tile & Denoise Tuning");
      expect(UPSCALE_DIRECTOR_SYSTEM_PROMPT).toContain("face_enhance");
      expect(UPSCALE_DIRECTOR_SYSTEM_PROMPT).toContain("4K");
    });

    it("verifies Video Director system prompt contains keyframe pair continuity, 3D trajectory and foley audio", () => {
      expect(VIDEO_DIRECTOR_SYSTEM_PROMPT).toContain("Image-to-Video Transition Orchestrator");
      expect(VIDEO_DIRECTOR_SYSTEM_PROMPT).toContain("Keyframe Pair Continuity (A → B)");
      expect(VIDEO_DIRECTOR_SYSTEM_PROMPT).toContain("3D Camera Translation Trajectory");
      expect(VIDEO_DIRECTOR_SYSTEM_PROMPT).toContain("foley_audio_prompt");
      expect(VIDEO_DIRECTOR_SYSTEM_PROMPT).toContain("ElevenLabs");
    });
  });

  describe("Grid Coordinate Mapping Helper", () => {
    it("maps frames 1 through 9 to exact row_x_col_y coordinates", () => {
      expect(getGridCoordinate(1)).toBe("row_1_col_1");
      expect(getGridCoordinate(2)).toBe("row_1_col_2");
      expect(getGridCoordinate(3)).toBe("row_1_col_3");
      expect(getGridCoordinate(4)).toBe("row_2_col_1");
      expect(getGridCoordinate(5)).toBe("row_2_col_2");
      expect(getGridCoordinate(6)).toBe("row_2_col_3");
      expect(getGridCoordinate(7)).toBe("row_3_col_1");
      expect(getGridCoordinate(8)).toBe("row_3_col_2");
      expect(getGridCoordinate(9)).toBe("row_3_col_3");
    });

    it("throws error for out-of-range frame indices", () => {
      expect(() => getGridCoordinate(0)).toThrow("Invalid frame index 0");
      expect(() => getGridCoordinate(10)).toThrow("Invalid frame index 10");
    });
  });

  describe("Grid Director Output Schema Validation", () => {
    const validFrame = (index: number) => ({
      frame_index: index,
      grid_coordinate: getGridCoordinate(index),
      is_anchor_reference: index === 5,
      shot_type: "Establishing Wide Shot",
      lens_and_camera: "24mm anamorphic, f/5.6, eye-level",
      focal_length_mm: 24,
      aperture: "f/5.6",
      camera_azimuth_deg: 0,
      camera_elevation_deg: 0,
      safe_zone_notes: "Clear left third",
      animatic_motion_cue: "Slow push-in",
      video_handoff_tags: ["establishing"],
      director_note: "Intro scene context",
      generation_prompt: "Cinematic establishing wide shot of futuristic metropolis at dusk",
      negative_prompt: "blurry, artifacts",
    });

    it("parses valid full 9-frame output", () => {
      const payload = {
        global_style_anchor: {
          subject_dna: "Cyberpunk detective in weathered trenchcoat",
          environment_dna: "Neo-Tokyo rainy alleyways with neon signs",
          lighting_and_lut: "Teal and orange with high contrast",
          aspect_ratio: "16:9",
        },
        frames: [1, 2, 3, 4, 5, 6, 7, 8, 9].map(validFrame),
      };

      const parsed = GridDirectorOutputSchema.parse(payload);
      expect(parsed.frames).toHaveLength(9);
      expect(parsed.global_style_anchor.subject_dna).toBe(
        "Cyberpunk detective in weathered trenchcoat"
      );
      expect(parsed.frames[4].is_anchor_reference).toBe(true);
      expect(parsed.frames[4].grid_coordinate).toBe("row_2_col_2");
    });

    it("allows single-tile output (1 frame) for single-tile regeneration", () => {
      const payload = {
        global_style_anchor: {
          subject_dna: "Subject DNA",
          environment_dna: "Environment DNA",
          lighting_and_lut: "Natural Studio",
          aspect_ratio: "16:9",
        },
        frames: [validFrame(3)],
      };

      const parsed = GridDirectorOutputSchema.parse(payload);
      expect(parsed.frames).toHaveLength(1);
      expect(parsed.frames[0].frame_index).toBe(3);
    });

    it("rejects frame index out of 1..9 range", () => {
      const badFrame = {
        ...validFrame(1),
        frame_index: 0,
      };

      expect(() => GridFrameOutputSchema.parse(badFrame)).toThrow();
    });

    it("rejects invalid azimuth or elevation angles", () => {
      const badAzimuth = {
        ...validFrame(1),
        camera_azimuth_deg: 270, // Max 180
      };
      expect(() => GridFrameOutputSchema.parse(badAzimuth)).toThrow();

      const badElevation = {
        ...validFrame(1),
        camera_elevation_deg: -95, // Min -90
      };
      expect(() => GridFrameOutputSchema.parse(badElevation)).toThrow();
    });

    it("rejects empty style anchor fields", () => {
      expect(() =>
        GlobalStyleAnchorSchema.parse({
          subject_dna: "",
          environment_dna: "env",
          lighting_and_lut: "lut",
          aspect_ratio: "16:9",
        })
      ).toThrow();
    });
  });

  describe("Grid Director Prompt Builder (`buildGridDirectorPrompt`)", () => {
    it("formats prompt for standard cinematic_default workflow", () => {
      const prompt = buildGridDirectorPrompt({
        user_prompt: "Noir detective investigating an abandoned warehouse",
        workflow_preset: "cinematic_default",
        aspect_ratio: "16:9",
        color_lut: "Cinematic Teal & Orange",
      });

      expect(prompt).toContain('User Concept / Prompt: "Noir detective');
      expect(prompt).toContain("Workflow Preset: cinematic_default");
      expect(prompt).toContain("Target Color LUT / Filmic Stock: Cinematic Teal & Orange");
      expect(prompt).toContain("Target Aspect Ratio: 16:9");
    });

    it("formats prompt with reference image and custom anchor slot", () => {
      const prompt = buildGridDirectorPrompt({
        reference_image: "https://storage.gridforge.dev/media/ref.png",
        anchor_slot: 1,
        workflow_preset: "narrative_storyboard",
      });

      expect(prompt).toContain("Anchor Slot: Frame 1");
      expect(prompt).toContain("Workflow Preset: narrative_storyboard");
    });

    it("formats prompt with asset locker tokens", () => {
      const prompt = buildGridDirectorPrompt({
        user_prompt: "Sci-fi duel in desert",
        workflow_preset: "cinematic_default",
        asset_locker_tokens: [
          {
            name: "Commander Vance",
            type: "character",
            visual_dna: "Scar over left eye, titanium prosthetic arm, silver armor",
            trigger_token: "vance_char",
          },
          {
            name: "Plasma Carbine",
            type: "product",
            visual_dna: "Matte black energy rifle with cyan glowing emitter rails",
          },
        ],
      });

      expect(prompt).toContain("Persistent Asset Locker Tokens (Visual DNA Locks):");
      expect(prompt).toContain('[Token 1] Name: "Commander Vance"');
      expect(prompt).toContain("Scar over left eye");
      expect(prompt).toContain('[Token 2] Name: "Plasma Carbine"');
      expect(prompt).toContain("Matte black energy rifle");
    });

    it("formats prompt with custom preset slots", () => {
      const prompt = buildGridDirectorPrompt({
        user_prompt: "Architectural showcase",
        workflow_preset: "custom",
        custom_preset_slots: [
          {
            frame_index: 1,
            shot_type: "Exterior 2-Point Perspective",
            lens_and_camera: "17mm tilt-shift",
            focal_length_mm: 17,
            aperture: "f/8.0",
            camera_azimuth_deg: -30,
            camera_elevation_deg: 5,
            notes: "Morning sunlight hitting facade",
          },
        ],
      });

      expect(prompt).toContain("Custom Preset Slot Definitions:");
      expect(prompt).toContain(
        "- Frame 1: Exterior 2-Point Perspective (17mm tilt-shift), 17mm, f/8.0, Azimuth: -30°, Elevation: 5° — Morning sunlight hitting facade"
      );
    });

    it("formats prompt for single-tile regeneration with camera rig adjustments", () => {
      const prompt = buildGridDirectorPrompt({
        workflow_preset: "cinematic_default",
        regeneration_target: {
          frame_index: 5,
          camera_adjustment: "low_angle",
          camera_azimuth_deg: 45,
          camera_elevation_deg: -20,
          focal_length_mm: 85,
          aperture: "f/1.4",
        },
      });

      expect(prompt).toContain("*** SPECIAL MODE: SINGLE-TILE REGENERATION REQUEST ***");
      expect(prompt).toContain("Target Frame to Regenerate: Frame 5");
      expect(prompt).toContain("Camera Adjustment Cue: low_angle");
      expect(prompt).toContain("Specific Camera Azimuth: 45°");
      expect(prompt).toContain("Specific Camera Elevation: -20°");
      expect(prompt).toContain("Specific Focal Length: 85mm");
      expect(prompt).toContain("Specific Aperture: f/1.4");
      expect(prompt).toContain("Regenerate ONLY Frame 5");
    });

    it("adds the branched ideation block with the source frame and the parent's style anchor", () => {
      const prompt = buildGridDirectorPrompt({
        user_prompt: "Closer on the hands",
        reference_image: "/media/grids/p/frame_3.webp",
        anchor_slot: 1,
        branch_source: {
          parent_frame_index: 3,
          parent_user_prompt: "Lighthouse keeper in a storm",
          shot_type: "Dynamic Low-Angle Shot",
          lens_and_camera: "35mm prime, f/2.8",
          generation_prompt: "Low-angle shot of the keeper",
          parent_style_anchor: { subject_dna: "Keeper in oilskin", lighting_and_lut: "Storm light" },
        },
      });
      expect(prompt).toContain("*** SPECIAL MODE: BRANCHED IDEATION ***");
      expect(prompt).toContain("This grid expands Frame 3 of an earlier grid.");
      expect(prompt).toContain("Anchor Slot: Frame 1");
      expect(prompt).toContain('Concept of the earlier grid: "Lighthouse keeper in a storm"');
      expect(prompt).toContain("  shot_type: Dynamic Low-Angle Shot");
      expect(prompt).toContain("  generation_prompt: Low-angle shot of the keeper");
      expect(prompt).toContain("  subject_dna: Keeper in oilskin");
      expect(prompt).toContain("  lighting_and_lut: Storm light");
      expect(prompt).not.toContain("environment_dna:");
      expect(prompt).toContain("The other 8 frames are new, deeper angles");
      expect(prompt).not.toContain("PINBOARD");
      expect(prompt).not.toContain("Generate all 9 production-ready frames");
    });

    it("adds the pinboard block with the pinned frames, source concepts and the open slots", () => {
      const prompt = buildGridDirectorPrompt({
        user_prompt: "Best of the storm",
        pinboard_context: {
          pinned_frames: [
            { frame_index: 2, shot_type: "Macro", lens_and_camera: "100mm", generation_prompt: "Rope detail" },
            { frame_index: 1, shot_type: "Wide", lens_and_camera: "24mm", generation_prompt: "Harbour wide" },
          ],
          source_style_anchors: [{ subject_dna: "Keeper" }, { environment_dna: "Harbour" }, {}],
          source_prompts: ["Grid A", " ", "Grid B"],
        },
      });
      expect(prompt).toContain("*** SPECIAL MODE: PINBOARD BEST-OF GRID ***");
      expect(prompt).toContain("Pinned frames: 2.");
      expect(prompt.indexOf("- Frame 1 (fixed): Wide (24mm) — Harbour wide")).toBeLessThan(
        prompt.indexOf("- Frame 2 (fixed): Macro (100mm) — Rope detail")
      );
      expect(prompt).toContain('- "Grid A"\n- "Grid B"');
      expect(prompt).toContain("Style anchor of source grid 1:\n  subject_dna: Keeper");
      expect(prompt).toContain("Style anchor of source grid 2:\n  environment_dna: Harbour");
      expect(prompt).not.toContain("Style anchor of source grid 3");
      expect(prompt).toContain("Frames 3, 4, 5, 6, 7, 8, 9 are new shots");
      expect(prompt).not.toContain("BRANCHED IDEATION");
    });

    it("an ordinary request carries neither special block", () => {
      const prompt = buildGridDirectorPrompt({ user_prompt: "Plain grid" });
      expect(prompt).not.toContain("SPECIAL MODE");
      expect(prompt).toContain("Generate all 9 production-ready frames");
    });

    it("refuses a pinboard context with no pinned frame or with all nine", () => {
      const frame = (index: number) => ({ frame_index: index, shot_type: "s", lens_and_camera: "l", generation_prompt: "g" });
      const context = (count: number) => ({
        pinboard_context: {
          pinned_frames: Array.from({ length: count }, (_, idx) => frame(idx + 1)),
          source_style_anchors: [],
          source_prompts: [],
        },
      });
      expect(() => buildGridDirectorPrompt(context(0))).toThrow();
      expect(() => buildGridDirectorPrompt(context(9))).toThrow();
      expect(() => buildGridDirectorPrompt(context(8))).not.toThrow();
    });
  });

  describe("Upscale Director Schema & Prompt Builder", () => {
    it("validates UpscaleDirectorOutputSchema with face_enhance enabled", () => {
      const payload = {
        target_resolution: "4K" as const,
        upscale_factor: 4,
        denoise_strength: 0.35,
        controlnet_tile_weight: 0.95,
        face_enhance: true,
        texture_preservation_notes:
          "Preserve pore structure, refine iris striations, render fine weave in linen collar",
        enhanced_prompt:
          "Ultra-detailed 4K render, 85mm portrait, realistic skin micro-texture, cinematic lighting",
        negative_prompt: "blurry, smooth plastic skin, distorted eyes",
      };

      const parsed = UpscaleDirectorOutputSchema.parse(payload);
      expect(parsed.target_resolution).toBe("4K");
      expect(parsed.face_enhance).toBe(true);
      expect(parsed.denoise_strength).toBe(0.35);
      expect(parsed.controlnet_tile_weight).toBe(0.95);
    });

    it("rejects invalid denoise strength or controlnet weight", () => {
      const badDenoise = {
        target_resolution: "2K",
        upscale_factor: 2,
        denoise_strength: 1.5, // > 1
        controlnet_tile_weight: 0.9,
        face_enhance: false,
        texture_preservation_notes: "None",
        enhanced_prompt: "Prompt",
        negative_prompt: "Neg",
      };
      expect(() => UpscaleDirectorOutputSchema.parse(badDenoise)).toThrow();
    });

    it("builds Upscale Director prompt with all configuration options", () => {
      const prompt = buildUpscaleDirectorPrompt({
        base_prompt: "Hero portrait of cybernetic warrior in heavy armor",
        shot_type: "Medium Hero Shot",
        lens_and_camera: "85mm f/1.4 shallow depth of field",
        target_resolution: "4K",
        face_enhance: true,
        additional_notes: "Focus on brushed steel metal scratches and eye reflection",
      });

      expect(prompt).toContain("=== UPSCALE DIRECTOR ANALYSIS TASK ===");
      expect(prompt).toContain("Base Image Prompt: \"Hero portrait of cybernetic warrior");
      expect(prompt).toContain("Shot Framing: Medium Hero Shot");
      expect(prompt).toContain("Camera & Optics: 85mm f/1.4");
      expect(prompt).toContain("Target Resolution Tier: 4K");
      expect(prompt).toContain("Face Enhancement Mode: ENABLED");
      expect(prompt).toContain(
        "Director Notes: Focus on brushed steel metal scratches and eye reflection"
      );
    });
  });

  describe("Video Director Schema & Prompt Builder", () => {
    it("validates CameraTrajectorySchema with valid values and defaults", () => {
      const defaultTrajectory = CameraTrajectorySchema.parse({});
      expect(defaultTrajectory.pan).toBe("none");
      expect(defaultTrajectory.tilt).toBe("none");
      expect(defaultTrajectory.zoom).toBe("none");
      expect(defaultTrajectory.truck).toBe("none");
      expect(defaultTrajectory.pedestal).toBe("none");
      expect(defaultTrajectory.roll_deg).toBe(0);

      const customTrajectory = CameraTrajectorySchema.parse({
        pan: "left",
        tilt: "up",
        zoom: "in",
        truck: "right",
        pedestal: "down",
        roll_deg: 15,
      });
      expect(customTrajectory.pan).toBe("left");
      expect(customTrajectory.roll_deg).toBe(15);
    });

    it("rejects roll_deg outside of -45..45 range", () => {
      expect(() => CameraTrajectorySchema.parse({ roll_deg: 50 })).toThrow();
      expect(() => CameraTrajectorySchema.parse({ roll_deg: -50 })).toThrow();
    });

    it("validates full VideoDirectorOutputSchema", () => {
      const payload = {
        start_frame_index: 1,
        end_frame_index: 2,
        duration_seconds: 3.0,
        camera_trajectory: {
          pan: "none" as const,
          tilt: "up" as const,
          zoom: "in" as const,
          truck: "none" as const,
          pedestal: "none" as const,
          roll_deg: 0,
        },
        motion_smoothness: "ease_in_out" as const,
        motion_intensity: 6,
        transition_narrative:
          "Camera pushes smoothly forward from establishing wide shot to hero medium shot as rain intensifies.",
        video_prompt:
          "Cinematic camera dolly forward pushing into medium shot, rain dripping from brim of hat, flickering neon reflection, photorealistic, 24fps film motion",
        foley_audio_prompt:
          "Heavy urban rainfall on pavement, distant city traffic siren, muffled footsteps approaching",
        negative_prompt: "stutter, frame jump, morphing glitch, erratic shaking",
      };

      const parsed = VideoDirectorOutputSchema.parse(payload);
      expect(parsed.start_frame_index).toBe(1);
      expect(parsed.end_frame_index).toBe(2);
      expect(parsed.duration_seconds).toBe(3.0);
      expect(parsed.motion_intensity).toBe(6);
      expect(parsed.foley_audio_prompt).toContain("Heavy urban rainfall");
    });

    it("builds Video Director prompt with keyframe specifications", () => {
      const prompt = buildVideoDirectorPrompt({
        start_frame: {
          frame_index: 1,
          shot_type: "Establishing Wide Shot",
          prompt: "Wide street corner under pouring rain at midnight",
          lens_and_camera: "24mm anamorphic f/5.6",
        },
        end_frame: {
          frame_index: 2,
          shot_type: "Medium Hero Shot",
          prompt: "Detective standing beneath streetlamp looking down at glowing clue",
          lens_and_camera: "50mm prime f/2.8",
        },
        duration_seconds: 3.0,
        pacing_style: "slow_suspenseful",
        generate_foley: true,
        additional_notes: "Maintain continuous rain vector and neon signage flicker",
      });

      expect(prompt).toContain("=== VIDEO TRANSITION & FOLEY DIRECTOR TASK ===");
      expect(prompt).toContain("[Start Frame A] Frame 1 (Establishing Wide Shot)");
      expect(prompt).toContain('Visual Content: "Wide street corner under pouring rain');
      expect(prompt).toContain("[End Frame B] Frame 2 (Medium Hero Shot)");
      expect(prompt).toContain('Visual Content: "Detective standing beneath streetlamp');
      expect(prompt).toContain("Target Clip Duration: 3 seconds");
      expect(prompt).toContain("Pacing & Kinetic Style: slow_suspenseful");
      expect(prompt).toContain("Generate Synchronized Ambient Foley: YES");
      expect(prompt).toContain("Director Notes: Maintain continuous rain vector");
    });
  });
});
