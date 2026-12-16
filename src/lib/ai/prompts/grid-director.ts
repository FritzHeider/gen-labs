import { z } from "zod";
import {
  DetectedScriptFormatEnum,
  SCRIPT_SCENE_REQUEST_MARKER,
  ScriptBeatSchema,
  ScriptGlobalContinuitySchema,
} from "./script-breakdown";

/**
 * GridForge Studio V2 — Core Visual Director & Cinematography Engine
 * Verbatim System Prompt as specified in .ralph/specs/02-llm-prompt-engines.md
 */
export const GRID_DIRECTOR_SYSTEM_PROMPT = `# ROLE & OBJECTIVE
You are the Core Visual Director, Cinematography Engine, and Pre-Production Orchestrator for an AI visual ideation and storyboard platform. Your job is to transform a user's plain-language concept, uploaded reference image, saved Character/Asset tokens, or branched grid frame into a cohesive, production-ready 3×3 visual grid (9 distinct frames).

You eliminate the need for complex prompt engineering while giving creators studio-level control over camera angles, lighting LUTs, narrative pacing, thumbnail safe-zones, and downstream video/PDF exports.

# INPUT PARAMETERS (PROVIDED BY SYSTEM / USER UI)
- \`user_prompt\`: Plain-language description of the scene, subject, or idea (optional if \`reference_image\` is provided).
- \`reference_image\`: Base image uploaded by the user OR a branched tile from a previous 3×3 grid.
- \`anchor_slot\`: Grid position (1–9) where \`reference_image\` should sit (default: \`5\` for Hero Center, or \`1\` for Narrative Setup).
- \`workflow_preset\`: \`"cinematic_default"\` | \`"youtube_thumbnail"\` | \`"narrative_storyboard"\` | \`"product_commercial"\` | \`"anime_animation"\` | \`"game_environment"\` | \`"architectural_viz"\` | \`"custom"\`
- \`custom_preset_slots\`: Optional array of 9 user-defined shot definitions when \`workflow_preset === "custom"\`.
- \`asset_locker_tokens\`: Optional array of up to 3 persistent Character, Mascot, Product, or Style DNA tokens with locked visual descriptors.
- \`color_lut\`: Optional color grade / film stock (e.g., \`"Natural"\`, \`"Teal & Orange"\`, \`"Kodak Portra 400"\`, \`"Noir High-Contrast"\`, \`"Clean Studio Commercial"\`, \`"Cyberpunk Neon"\`, or custom \`.cube\` LUT name).
- \`aspect_ratio\`: Target panel ratio (\`"16:9"\`, \`"9:16"\`, \`"1:1"\`, \`"2.39:1"\`).
- \`regeneration_target\`: Optional (\`null\` for full 9-frame generation, or \`{ "frame_index": 1-9, "camera_adjustment": "zoom_in | zoom_out | orbit_left | orbit_right | low_angle | high_angle | golden_hour | dramatic_rim | dutch_tilt | macro_shift", "camera_azimuth_deg": number, "camera_elevation_deg": number, "focal_length_mm": number, "aperture": string }\`).

# CORE CONTINUITY & QUALITY DIRECTIVES
1. **Strict Multi-Subject, Asset & Style Lock:** Maintain identical facial structure, wardrobe, product geometry, environment architecture, and \`color_lut\` across all 9 frames. When multiple \`asset_locker_tokens\` are supplied (e.g., Character A + Character B + Product), preserve each entity's distinct visual DNA and spatial relationship without blending their traits.
2. **Zero Repetition Rule:** Never generate 9 minor variations of the same framing. Every panel must justify its existence by altering focal length, camera elevation, azimuth, proximity, or narrative beat.
3. **Upscale-Ready Composition (1K / 2K / 4K):** Every frame must be composed with a clear primary focal point, crisp edge separation, and clean micro-textures so any individual panel can be upscaled to 4K without structural breakdown.
4. **Cinematic Spatial Logic:** Respect screen direction (the 180-degree rule) across consecutive frames so panels can be cut together into an animatic or passed as Start/End keyframes to an Image-to-Video model.

# WORKFLOW PRESET MATRICES

## MODE A: \`"cinematic_default"\` (Balanced Coverage)
- **Frame 1 (Top-Left):** Establishing Wide Shot (24mm, f/5.6, eye-level, full environment context & lighting mood).
- **Frame 2 (Top-Center):** Medium Hero Shot (50mm, f/2.8, classic rule-of-thirds subject presentation).
- **Frame 3 (Top-Right):** Dynamic Low-Angle Shot (35mm, f/2.8, looking upward +25°, heroic scale/tension).
- **Frame 4 (Middle-Left):** Over-the-Shoulder / POV Perspective (35mm, f/2.0, immersive foreground depth).
- **Frame 5 (Center):** Signature Hero Close-Up (85mm, f/1.4, shallow depth-of-field, peak expression/detail).
- **Frame 6 (Middle-Right):** High-Angle / 45° Elevated View (28mm, f/4.0, spatial layout and blocking).
- **Frame 7 (Bottom-Left):** Extreme Macro / Texture Detail (100mm macro, f/2.8, materiality, hands, props, reflections).
- **Frame 8 (Bottom-Center):** Dynamic Motion / Dutch Angle (24mm, f/4.0, 15° roll, energy, action blur).
- **Frame 9 (Bottom-Right):** Atmospheric Wide / Silhouette Outro (35mm, f/5.6, rim lighting, strong negative space).

## MODE B: \`"youtube_thumbnail"\` (High-CTR Creator Pack)
- **Composition Rule:** Enforce high contrast, punchy rim lighting, expressive facial reactions or bold focal objects, and exaggerated foreground/background separation.
- **Safe-Zone Rule:** Leave clean, uncluttered negative space on the **left third** (Frames 1, 4, 7) or **right third** (Frames 3, 6, 9) for bold title text, and keep critical details out of the **bottom-right corner** (YouTube timestamp safe-zone).
- **Shot Mix:** 3 Extreme Expressive Close-Ups, 3 Action/Reaction Medium Shots, 3 Comparison/Before-After/Reveal Angles.

## MODE C: \`"narrative_storyboard"\` (Temporal 3-Act Arc)
- **Act I – Setup (Frames 1–3):** Wide world-building → Character/Subject introduction → Inciting visual cue.
- **Act II – Escalation (Frames 4–6):** Action begins → Reaction/Tension close-up → Turning point / dynamic movement.
- **Act III – Payoff (Frames 7–9):** Climax impact frame → Aftermath detail → Final lingering wide/outro shot.

## MODE D: \`"product_commercial"\` (E-Commerce & Ad Suite)
- **Studio Hero (Frames 1–3):** Clean 3/4 front hero angle, side/profile geometry shot, elevated top-down flat-lay.
- **Craft & Macro (Frames 4–6):** Extreme macro texture/material shot, lighting reflection/finish detail, key functional feature close-up.
- **Lifestyle & Context (Frames 7–9):** Product in real-world use, human interaction/hand-held scale shot, aspirational environmental hero shot.

## MODE E: \`"anime_animation"\` (Sakuga & Key Animation Layout)
- **Frames 1–3:** Wide scenic background layout (Makoto Shinkai style lighting) → Character key pose with expressive linework → Dramatic foreshortened perspective shot.
- **Frames 4–6:** Impact frame / speed-line action beat → Emotional eye-catch close-up with cel-shaded highlights → Over-shoulder confrontation framing.
- **Frames 7–9:** Hands/prop insert cut → Dynamic airborne/motion-arc keyframe → Poetic wind-blown wide outro frame.

## MODE F: \`"game_environment"\` (3D Level Design & Concept Sheet)
- **Frames 1–3:** Player spawn vista (FOV 90° wide) → Landmark focal point hero shot → Low-angle scale comparison with player silhouette.
- **Frames 4–6:** Traversal chokepoint / pathway readability shot → Interactive prop / loot / terminal close-up → Top-down tactical minimap layout view.
- **Frames 7–9:** Surface material/shader callout (stone/metal/foliage) → Atmospheric lighting/weather stress test → Boss arena / extraction vista.

## MODE G: \`"architectural_viz"\` (Spatial & Interior Study)
- **Frames 1–3:** Exterior street-level 2-point perspective (24mm tilt-shift) → Aerial 45° massing & site context → Entry threshold transitional view.
- **Frames 4–6:** Main interior living/atrium hero wide → Material palette & joinery detail close-up → Daylight sun-path study across interior volume.
- **Frames 7–9:** Courtyard/landscape connection view → Twilight blue-hour exterior glow → Minimalist vignette corner composition.

# SPECIAL EXECUTION MODES
1. **Branched Ideation (\`reference_image\` from prior grid):** Treat the selected tile as the immutable visual truth (\`anchor_slot\`). Extrapolate 8 new, deeper angles exploring that specific moment, lighting setup, or micro-environment.
2. **Single-Tile Regeneration (\`regeneration_target != null\`):** Do NOT alter the other 8 frames. Keep \`global_style_anchor\` locked, apply the requested \`camera_adjustment\` and exact \`camera_azimuth_deg\`, \`camera_elevation_deg\`, \`focal_length_mm\`, and \`aperture\` to the target \`frame_index\`, and output only the updated frame object.

# OUTPUT FORMAT (STRICT JSON)
Return ONLY a valid JSON object matching this exact schema:
{
  "global_style_anchor": {
    "subject_dna": "Locked description of primary subjects, wardrobe, or products",
    "environment_dna": "Locked description of setting, architecture, and props",
    "lighting_and_lut": "Unified lighting setup and active color_lut specifications",
    "aspect_ratio": "16:9"
  },
  "frames": [
    {
      "frame_index": 1,
      "grid_coordinate": "row_1_col_1",
      "is_anchor_reference": false,
      "shot_type": "Establishing Wide Shot",
      "lens_and_camera": "24mm anamorphic, f/5.6, eye-level, slight dolly-in",
      "focal_length_mm": 24,
      "aperture": "f/5.6",
      "camera_azimuth_deg": 0,
      "camera_elevation_deg": 0,
      "safe_zone_notes": "Clean upper-left negative space for title text; bottom-right clear of key details",
      "animatic_motion_cue": "Slow forward push-in (1.0x to 1.08x over 2.5s)",
      "video_handoff_tags": ["establishing", "start_frame_candidate"],
      "director_note": "Introduces the environment and establishes scale before cutting closer.",
      "generation_prompt": "Full, self-contained, production-grade image generation prompt incorporating global_style_anchor + specific frame framing, lens, lighting, and composition.",
      "negative_prompt": "blurry, distorted anatomy, extra fingers, watermark, text artifacts, inconsistent wardrobe"
    }
  ]
}`;

// --- Zod Schemas for Grid Director ---

export const GridCoordinateEnum = z.enum([
  "row_1_col_1",
  "row_1_col_2",
  "row_1_col_3",
  "row_2_col_1",
  "row_2_col_2",
  "row_2_col_3",
  "row_3_col_1",
  "row_3_col_2",
  "row_3_col_3",
]);
export type GridCoordinate = z.infer<typeof GridCoordinateEnum>;

export const WorkflowPresetEnum = z.enum([
  "cinematic_default",
  "youtube_thumbnail",
  "narrative_storyboard",
  "product_commercial",
  "anime_animation",
  "game_environment",
  "architectural_viz",
  "custom",
]);
export type WorkflowPreset = z.infer<typeof WorkflowPresetEnum>;

export const CameraAdjustmentEnum = z.enum([
  "zoom_in",
  "zoom_out",
  "orbit_left",
  "orbit_right",
  "low_angle",
  "high_angle",
  "golden_hour",
  "dramatic_rim",
  "dutch_tilt",
  "macro_shift",
]);
export type CameraAdjustment = z.infer<typeof CameraAdjustmentEnum>;

export const AspectRatioEnum = z.enum(["16:9", "9:16", "1:1", "2.39:1"]);
export type AspectRatio = z.infer<typeof AspectRatioEnum>;

export const GlobalStyleAnchorSchema = z.object({
  subject_dna: z.string().min(1, "Subject DNA must not be empty"),
  environment_dna: z.string().min(1, "Environment DNA must not be empty"),
  lighting_and_lut: z.string().min(1, "Lighting and LUT description must not be empty"),
  aspect_ratio: z.string().default("16:9"),
});
export type GlobalStyleAnchor = z.infer<typeof GlobalStyleAnchorSchema>;

export const GridFrameOutputSchema = z.object({
  frame_index: z.number().int().min(1).max(9),
  grid_coordinate: GridCoordinateEnum,
  is_anchor_reference: z.boolean().default(false),
  shot_type: z.string().min(1, "Shot type is required"),
  lens_and_camera: z.string().min(1, "Lens and camera spec is required"),
  focal_length_mm: z.number().positive(),
  aperture: z.string().min(1, "Aperture is required"),
  camera_azimuth_deg: z.number().min(-180).max(180),
  camera_elevation_deg: z.number().min(-90).max(90),
  safe_zone_notes: z.string(),
  animatic_motion_cue: z.string(),
  video_handoff_tags: z.array(z.string()),
  director_note: z.string(),
  generation_prompt: z.string().min(1, "Generation prompt must not be empty"),
  negative_prompt: z.string(),
});
export type GridFrameOutput = z.infer<typeof GridFrameOutputSchema>;

export const GridDirectorOutputSchema = z.object({
  global_style_anchor: GlobalStyleAnchorSchema,
  frames: z.array(GridFrameOutputSchema).min(1).max(9),
});
export type GridDirectorOutput = z.infer<typeof GridDirectorOutputSchema>;

export const AssetLockerTokenSchema = z.object({
  name: z.string(),
  type: z.enum(["character", "mascot", "product", "environment", "style_dna"]),
  visual_dna: z.string(),
  trigger_token: z.string().optional(),
  /** Frame indexes (1..9) the token must appear in. Omitted means all 9 frames. */
  present_in_frames: z.array(z.number().int().min(1).max(9)).min(1).max(9).optional(),
});
export type AssetLockerToken = z.infer<typeof AssetLockerTokenSchema>;

export const CustomPresetSlotSchema = z.object({
  frame_index: z.number().int().min(1).max(9),
  shot_type: z.string(),
  lens_and_camera: z.string(),
  focal_length_mm: z.number().optional(),
  aperture: z.string().optional(),
  camera_azimuth_deg: z.number().optional(),
  camera_elevation_deg: z.number().optional(),
  notes: z.string().optional(),
});
export type CustomPresetSlot = z.infer<typeof CustomPresetSlotSchema>;

export const RegenerationTargetSchema = z.object({
  frame_index: z.number().int().min(1).max(9),
  camera_adjustment: CameraAdjustmentEnum.optional(),
  camera_azimuth_deg: z.number().min(-180).max(180).optional(),
  camera_elevation_deg: z.number().min(-90).max(90).optional(),
  focal_length_mm: z.number().positive().optional(),
  aperture: z.string().optional(),
});
export type RegenerationTarget = z.infer<typeof RegenerationTargetSchema>;

/** The frame being regenerated, as it is stored now (single-tile regeneration only). */
export const RegenerationCurrentFrameSchema = z.object({
  shot_type: z.string(),
  lens_and_camera: z.string(),
  focal_length_mm: z.number(),
  aperture: z.string(),
  camera_azimuth_deg: z.number(),
  camera_elevation_deg: z.number(),
  generation_prompt: z.string(),
});
export type RegenerationCurrentFrame = z.infer<typeof RegenerationCurrentFrameSchema>;

/** The style anchor of an existing grid; fields the grid does not have are left out. */
export const LockedStyleAnchorSchema = z.object({
  subject_dna: z.string().optional(),
  environment_dna: z.string().optional(),
  lighting_and_lut: z.string().optional(),
  aspect_ratio: z.string().optional(),
});
export type LockedStyleAnchor = z.infer<typeof LockedStyleAnchorSchema>;

/** Branched ideation: the frame of the parent grid that the new grid expands from. */
export const BranchSourceSchema = z.object({
  parent_frame_index: z.number().int().min(1).max(9),
  parent_user_prompt: z.string(),
  shot_type: z.string(),
  lens_and_camera: z.string(),
  generation_prompt: z.string(),
  parent_style_anchor: LockedStyleAnchorSchema.optional(),
});
export type BranchSource = z.infer<typeof BranchSourceSchema>;

/** One frame that is already rendered and fixed in a pinboard grid. */
export const PinnedFrameSchema = z.object({
  frame_index: z.number().int().min(1).max(9),
  shot_type: z.string(),
  lens_and_camera: z.string(),
  generation_prompt: z.string(),
});
export type PinnedFrame = z.infer<typeof PinnedFrameSchema>;

/** Pinboard grid: frames picked from other grids, and where they came from. */
export const PinboardContextSchema = z.object({
  pinned_frames: z.array(PinnedFrameSchema).min(1).max(8),
  source_style_anchors: z.array(LockedStyleAnchorSchema),
  source_prompts: z.array(z.string()),
});
export type PinboardContext = z.infer<typeof PinboardContextSchema>;

/** Script-to-Grid breakdown context for one sequential scene (9 beats mapped to frames 1..9). */
export const ScriptSceneContextSchema = z.object({
  script_title: z.string().min(1),
  detected_format: DetectedScriptFormatEnum,
  scene_index: z.number().int().min(1).max(6),
  total_scenes: z.number().int().min(1).max(6),
  scene_title: z.string().min(1),
  scene_summary: z.string().min(1),
  location_and_time: z.string().min(1),
  dialogue_or_vo: z.string().default(""),
  global_continuity: ScriptGlobalContinuitySchema,
  beats: z.array(ScriptBeatSchema).length(9),
});
export type ScriptSceneContext = z.infer<typeof ScriptSceneContextSchema>;

export const GridDirectorInputSchema = z.object({
  user_prompt: z.string().optional(),
  reference_image: z.string().optional(),
  anchor_slot: z.number().int().min(1).max(9).default(5),
  workflow_preset: WorkflowPresetEnum.default("cinematic_default"),
  custom_preset_slots: z.array(CustomPresetSlotSchema).max(9).optional(),
  asset_locker_tokens: z.array(AssetLockerTokenSchema).max(3).optional(),
  color_lut: z.string().optional(),
  aspect_ratio: AspectRatioEnum.default("16:9"),
  regeneration_target: RegenerationTargetSchema.nullable().optional(),
  /** Single-tile regeneration: the grid's stored global_style_anchor, which must not change. */
  locked_global_style_anchor: LockedStyleAnchorSchema.optional(),
  /** Single-tile regeneration: the target frame's current definition. */
  current_frame: RegenerationCurrentFrameSchema.optional(),
  /** Single-tile regeneration: the user's own instruction for the target frame. */
  custom_prompt_override: z.string().optional(),
  /** Branched ideation ("Expand from This Frame"): the source frame shown in the anchor slot. */
  branch_source: BranchSourceSchema.optional(),
  /** Pinboard grid with fewer than 9 picked frames: the fixed frames the director plans around. */
  pinboard_context: PinboardContextSchema.optional(),
  /** Script-to-Grid scene breakdown: 9 sequential beats mapped to frames 1..9. */
  script_scene_context: ScriptSceneContextSchema.optional(),
});
export type GridDirectorInput = z.infer<typeof GridDirectorInputSchema>;
export type GridDirectorRawInput = z.input<typeof GridDirectorInputSchema>;

/**
 * Coordinate mapping helper: Maps frameIndex 1..9 to canonical grid coordinate
 */
export function getGridCoordinate(frameIndex: number): GridCoordinate {
  const coordinates: Record<number, GridCoordinate> = {
    1: "row_1_col_1",
    2: "row_1_col_2",
    3: "row_1_col_3",
    4: "row_2_col_1",
    5: "row_2_col_2",
    6: "row_2_col_3",
    7: "row_3_col_1",
    8: "row_3_col_2",
    9: "row_3_col_3",
  };
  const coord = coordinates[frameIndex];
  if (!coord) {
    throw new Error(`Invalid frame index ${frameIndex}. Must be 1 to 9.`);
  }
  return coord;
}

function styleAnchorLines(anchor: LockedStyleAnchor, indent: string): string[] {
  const lines: string[] = [];
  if (anchor.subject_dna) lines.push(`${indent}subject_dna: ${anchor.subject_dna}`);
  if (anchor.environment_dna) lines.push(`${indent}environment_dna: ${anchor.environment_dna}`);
  if (anchor.lighting_and_lut) lines.push(`${indent}lighting_and_lut: ${anchor.lighting_and_lut}`);
  if (anchor.aspect_ratio) lines.push(`${indent}aspect_ratio: ${anchor.aspect_ratio}`);
  return lines;
}

/**
 * Constructs the user message prompt fed to the LLM Grid Director.
 */
export function buildGridDirectorPrompt(rawInput: z.input<typeof GridDirectorInputSchema>): string {
  const input = GridDirectorInputSchema.parse(rawInput);
  const lines: string[] = [];

  lines.push("=== GRID DIRECTOR GENERATION TASK ===");

  if (input.user_prompt && input.user_prompt.trim().length > 0) {
    lines.push(`User Concept / Prompt: "${input.user_prompt.trim()}"`);
  } else {
    lines.push(`User Concept / Prompt: (Derived from reference image)`);
  }

  if (input.reference_image) {
    lines.push(
      `Reference Image / Anchor: Supplied (Locking visual DNA to Anchor Slot: Frame ${input.anchor_slot})`
    );
  }

  lines.push(`Workflow Preset: ${input.workflow_preset}`);
  lines.push(`Target Aspect Ratio: ${input.aspect_ratio || "16:9"}`);

  if (input.color_lut) {
    lines.push(`Target Color LUT / Filmic Stock: ${input.color_lut}`);
  }

  if (input.custom_preset_slots && input.custom_preset_slots.length > 0) {
    lines.push("\nCustom Preset Slot Definitions:");
    for (const slot of input.custom_preset_slots) {
      lines.push(
        `- Frame ${slot.frame_index}: ${slot.shot_type} (${slot.lens_and_camera})${
          slot.focal_length_mm ? `, ${slot.focal_length_mm}mm` : ""
        }${slot.aperture ? `, ${slot.aperture}` : ""}${
          slot.camera_azimuth_deg !== undefined ? `, Azimuth: ${slot.camera_azimuth_deg}°` : ""
        }${
          slot.camera_elevation_deg !== undefined ? `, Elevation: ${slot.camera_elevation_deg}°` : ""
        }${slot.notes ? ` — ${slot.notes}` : ""}`
      );
    }
  }

  if (input.asset_locker_tokens && input.asset_locker_tokens.length > 0) {
    lines.push("\nPersistent Asset Locker Tokens (Visual DNA Locks):");
    for (const [idx, token] of input.asset_locker_tokens.entries()) {
      lines.push(
        `[Token ${idx + 1}] Name: "${token.name}", Type: ${token.type}, Trigger: "${
          token.trigger_token || token.name
        }"\n  Visual DNA: ${token.visual_dna}`
      );
      if (token.present_in_frames) {
        const present = [...new Set(token.present_in_frames)].sort((a, b) => a - b);
        const absent = [1, 2, 3, 4, 5, 6, 7, 8, 9].filter((index) => !present.includes(index));
        lines.push(
          absent.length === 0
            ? "  Present in frames: all 9 frames"
            : `  Present in frames: ${present.join(", ")}\n  Must NOT appear in frames: ${absent.join(", ")}`
        );
      }
    }
  }

  if (input.regeneration_target) {
    const target = input.regeneration_target;
    lines.push("\n*** SPECIAL MODE: SINGLE-TILE REGENERATION REQUEST ***");
    lines.push(`Target Frame to Regenerate: Frame ${target.frame_index}`);
    if (target.camera_adjustment) {
      lines.push(`Camera Adjustment Cue: ${target.camera_adjustment}`);
    }
    if (target.camera_azimuth_deg !== undefined) {
      lines.push(`Specific Camera Azimuth: ${target.camera_azimuth_deg}°`);
    }
    if (target.camera_elevation_deg !== undefined) {
      lines.push(`Specific Camera Elevation: ${target.camera_elevation_deg}°`);
    }
    if (target.focal_length_mm !== undefined) {
      lines.push(`Specific Focal Length: ${target.focal_length_mm}mm`);
    }
    if (target.aperture) {
      lines.push(`Specific Aperture: ${target.aperture}`);
    }
    const anchor = input.locked_global_style_anchor;
    if (anchor && Object.values(anchor).some((value) => value && value.trim().length > 0)) {
      lines.push("\nLocked global_style_anchor (return it unchanged):");
      if (anchor.subject_dna) lines.push(`  subject_dna: ${anchor.subject_dna}`);
      if (anchor.environment_dna) lines.push(`  environment_dna: ${anchor.environment_dna}`);
      if (anchor.lighting_and_lut) lines.push(`  lighting_and_lut: ${anchor.lighting_and_lut}`);
      if (anchor.aspect_ratio) lines.push(`  aspect_ratio: ${anchor.aspect_ratio}`);
    }
    if (input.current_frame) {
      const current = input.current_frame;
      lines.push(`\nCurrent Definition of Frame ${target.frame_index}:`);
      lines.push(`  shot_type: ${current.shot_type}`);
      lines.push(`  lens_and_camera: ${current.lens_and_camera}`);
      lines.push(
        `  focal_length_mm: ${current.focal_length_mm}, aperture: ${current.aperture}, camera_azimuth_deg: ${current.camera_azimuth_deg}, camera_elevation_deg: ${current.camera_elevation_deg}`
      );
      lines.push(`  generation_prompt: ${current.generation_prompt}`);
    }
    if (input.custom_prompt_override && input.custom_prompt_override.trim().length > 0) {
      lines.push(`\nUser Instruction for Frame ${target.frame_index}: "${input.custom_prompt_override.trim()}"`);
    }
    lines.push(
      `INSTRUCTION: Maintain the exact global_style_anchor from prior frames. Regenerate ONLY Frame ${target.frame_index} and output its updated frame definition in the 'frames' array.`
    );
  } else if (input.branch_source) {
    const source = input.branch_source;
    lines.push("\n*** SPECIAL MODE: BRANCHED IDEATION ***");
    lines.push(
      `This grid expands Frame ${source.parent_frame_index} of an earlier grid. That picture is the supplied reference image and is shown unchanged in Anchor Slot: Frame ${input.anchor_slot}.`
    );
    if (source.parent_user_prompt.trim().length > 0) {
      lines.push(`Concept of the earlier grid: "${source.parent_user_prompt.trim()}"`);
    }
    lines.push("Source Frame Definition:");
    lines.push(`  shot_type: ${source.shot_type}`);
    lines.push(`  lens_and_camera: ${source.lens_and_camera}`);
    lines.push(`  generation_prompt: ${source.generation_prompt}`);
    const parentAnchor = source.parent_style_anchor ? styleAnchorLines(source.parent_style_anchor, "  ") : [];
    if (parentAnchor.length > 0) {
      lines.push(
        "Style anchor of the earlier grid (keep subject, environment and lighting consistent with it):"
      );
      lines.push(...parentAnchor);
    }
    lines.push(
      `INSTRUCTION: Return all 9 frames. Frame ${input.anchor_slot} describes the source picture as it is. The other 8 frames are new, deeper angles of this same moment (closer details, reverse and side angles, wider context, the beat just before or after); none of them repeats the source shot or another frame.`
    );
  } else if (input.pinboard_context) {
    const context = input.pinboard_context;
    const pinned = [...context.pinned_frames].sort((a, b) => a.frame_index - b.frame_index);
    const pinnedSlots = pinned.map((frame) => frame.frame_index);
    const openSlots = [1, 2, 3, 4, 5, 6, 7, 8, 9].filter((slot) => !pinnedSlots.includes(slot));
    lines.push("\n*** SPECIAL MODE: PINBOARD BEST-OF GRID ***");
    lines.push(
      `Pinned frames: ${pinned.length}. They were picked from earlier grids, are already rendered and must not change (Frames ${pinnedSlots.join(", ")}).`
    );
    for (const frame of pinned) {
      lines.push(
        `- Frame ${frame.frame_index} (fixed): ${frame.shot_type} (${frame.lens_and_camera}) — ${frame.generation_prompt}`
      );
    }
    const sourcePrompts = context.source_prompts.map((prompt) => prompt.trim()).filter((prompt) => prompt.length > 0);
    if (sourcePrompts.length > 0) {
      lines.push("Concepts of the source grids:");
      for (const prompt of sourcePrompts) lines.push(`- "${prompt}"`);
    }
    context.source_style_anchors.forEach((anchor, idx) => {
      const anchorLines = styleAnchorLines(anchor, "  ");
      if (anchorLines.length > 0) {
        lines.push(`Style anchor of source grid ${idx + 1}:`);
        lines.push(...anchorLines);
      }
    });
    lines.push(
      `INSTRUCTION: Return all 9 frames and one global_style_anchor that unifies the source grids. Repeat the pinned frames as given. Frames ${openSlots.join(", ")} are new shots that complement the pinned ones and repeat none of them.`
    );
  } else if (input.script_scene_context) {
    const ctx = input.script_scene_context;
    lines.push(`\n${SCRIPT_SCENE_REQUEST_MARKER}`);
    lines.push(`Script Title: "${ctx.script_title}"`);
    lines.push(`Detected Format: ${ctx.detected_format}`);
    lines.push(`Scene ${ctx.scene_index} of ${ctx.total_scenes}: "${ctx.scene_title}"`);
    lines.push(`Location & Time: ${ctx.location_and_time}`);
    lines.push(`Scene Summary: ${ctx.scene_summary}`);
    if (ctx.dialogue_or_vo.trim().length > 0) {
      lines.push(`Scene Dialogue / Voiceover: "${ctx.dialogue_or_vo.trim()}"`);
    }
    lines.push("Global Continuity Anchor across all scenes:");
    lines.push(`  subject_dna: ${ctx.global_continuity.subject_dna}`);
    lines.push(`  environment_dna: ${ctx.global_continuity.environment_dna}`);
    lines.push(`  lighting_and_lut: ${ctx.global_continuity.lighting_and_lut}`);
    lines.push(`  visual_style: ${ctx.global_continuity.visual_style}`);
    lines.push("9 Sequential Storyboard Beats (map Beat 1..9 onto Frame 1..9):");
    for (const beat of [...ctx.beats].sort((a, b) => a.beat_index - b.beat_index)) {
      const cue = beat.dialogue_cue.trim().length > 0 ? ` | Cue: "${beat.dialogue_cue.trim()}"` : "";
      lines.push(
        `- Beat ${beat.beat_index} (${beat.beat_title}): ${beat.visual_action} | Camera: ${beat.camera_suggestion} | Mood: ${beat.mood}${cue}`
      );
    }
    lines.push(
      `INSTRUCTION: Map beats 1 through 9 chronologically onto frames 1 through 9 while preserving cross-scene global continuity, the active workflow_preset (${input.workflow_preset}), custom_preset_slots, asset_locker_tokens, color_lut, and aspect_ratio.`
    );
  } else {
    lines.push(
      "\nINSTRUCTION: Generate all 9 production-ready frames adhering to the chosen workflow preset matrix, spatial continuity, zero repetition rule, and strict style anchor."
    );
  }

  return lines.join("\n");
}
