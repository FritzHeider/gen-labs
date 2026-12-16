/**
 * Client-safe workflow preset catalog, aspect ratios, prompt starters, and custom preset validation.
 * Zero Prisma or Node-only imports so `"use client"` components can share exact constraints with
 * `src/lib/grids/presets.ts`.
 */

export const CUSTOM_PRESET_PREFIX = "custom:";

export interface AspectRatioOption {
  id: "16:9" | "9:16" | "1:1" | "2.39:1";
  label: string;
  css: string;
}

export const ASPECT_RATIO_OPTIONS: readonly AspectRatioOption[] = [
  { id: "16:9", label: "16:9 Landscape", css: "16 / 9" },
  { id: "9:16", label: "9:16 Vertical / Shorts", css: "9 / 16" },
  { id: "1:1", label: "1:1 Square", css: "1 / 1" },
  { id: "2.39:1", label: "2.39:1 Anamorphic", css: "2.39 / 1" },
];

export type BuiltInWorkflowPresetId =
  | "cinematic_default"
  | "youtube_thumbnail"
  | "narrative_storyboard"
  | "product_commercial"
  | "anime_animation"
  | "game_environment"
  | "architectural_viz";

export interface CustomPresetSlotDraft {
  frame_index: number;
  shot_type: string;
  lens_and_camera: string;
  focal_length_mm?: number;
  aperture?: string;
  camera_azimuth_deg?: number;
  camera_elevation_deg?: number;
  notes?: string;
}

export interface CustomWorkflowPresetDto {
  id: string;
  name: string;
  description: string;
  slots: CustomPresetSlotDraft[];
  createdAt: string;
}

export interface BuiltInWorkflowPreset {
  id: BuiltInWorkflowPresetId;
  label: string;
  shortLabel: string;
  tagline: string;
  badge: string;
  defaultSlots: CustomPresetSlotDraft[];
}

export const BUILT_IN_WORKFLOW_PRESETS: readonly BuiltInWorkflowPreset[] = [
  {
    id: "cinematic_default",
    label: "Cinematic Default (Panavision / 35mm)",
    shortLabel: "Cinematic",
    tagline: "Balanced 9-angle coverage from 24mm establishing to 100mm macro & silhouette outro",
    badge: "Mode A",
    defaultSlots: [
      { frame_index: 1, shot_type: "Establishing Wide Shot", lens_and_camera: "24mm anamorphic, eye-level, full environment context", focal_length_mm: 24, aperture: "f/5.6", camera_azimuth_deg: 0, camera_elevation_deg: 0, notes: "Full environment context & lighting mood" },
      { frame_index: 2, shot_type: "Medium Hero Shot", lens_and_camera: "50mm prime, classic rule-of-thirds subject framing", focal_length_mm: 50, aperture: "f/2.8", camera_azimuth_deg: 15, camera_elevation_deg: 0, notes: "Balanced rule-of-thirds subject presentation" },
      { frame_index: 3, shot_type: "Dynamic Low-Angle Shot", lens_and_camera: "35mm wide prime, looking upward +25 deg", focal_length_mm: 35, aperture: "f/2.8", camera_azimuth_deg: -25, camera_elevation_deg: -25, notes: "Heroic scale and upward tension" },
      { frame_index: 4, shot_type: "Over-the-Shoulder / POV", lens_and_camera: "35mm cinema lens, foreground depth framing", focal_length_mm: 35, aperture: "f/2.0", camera_azimuth_deg: -45, camera_elevation_deg: 5, notes: "Immersive foreground depth" },
      { frame_index: 5, shot_type: "Signature Hero Close-Up", lens_and_camera: "85mm portrait prime, shallow DOF", focal_length_mm: 85, aperture: "f/1.4", camera_azimuth_deg: 0, camera_elevation_deg: 0, notes: "Peak expression and facial/subject detail" },
      { frame_index: 6, shot_type: "High-Angle 45° Elevated", lens_and_camera: "28mm wide, 45° elevated spatial blocking", focal_length_mm: 28, aperture: "f/4.0", camera_azimuth_deg: 45, camera_elevation_deg: 45, notes: "Spatial layout and blocking" },
      { frame_index: 7, shot_type: "Extreme Macro Detail", lens_and_camera: "100mm macro lens, tactile texture focus", focal_length_mm: 100, aperture: "f/2.8", camera_azimuth_deg: 30, camera_elevation_deg: -5, notes: "Materiality, hands, props, reflections" },
      { frame_index: 8, shot_type: "Dynamic Dutch Angle", lens_and_camera: "24mm wide, 15° canted roll, action energy", focal_length_mm: 24, aperture: "f/4.0", camera_azimuth_deg: -35, camera_elevation_deg: 10, notes: "15° roll energy and motion momentum" },
      { frame_index: 9, shot_type: "Atmospheric Silhouette Outro", lens_and_camera: "35mm anamorphic, rim-lit negative space", focal_length_mm: 35, aperture: "f/5.6", camera_azimuth_deg: 135, camera_elevation_deg: 5, notes: "Rim lighting and strong negative space" },
    ],
  },
  {
    id: "youtube_thumbnail",
    label: "YouTube Thumbnail (High CTR / Expressive)",
    shortLabel: "YouTube CTR",
    tagline: "High-contrast rim lighting, expressive reactions & clean title safe-zones",
    badge: "Mode B",
    defaultSlots: [
      { frame_index: 1, shot_type: "Left-Space Shock Reaction", lens_and_camera: "35mm sharp prime, subject right, clean left third", focal_length_mm: 35, aperture: "f/2.0", camera_azimuth_deg: -15, camera_elevation_deg: 0, notes: "Uncluttered left third for bold thumbnail title" },
      { frame_index: 2, shot_type: "Extreme Expressive Close-Up", lens_and_camera: "50mm high-contrast punchy rim light", focal_length_mm: 50, aperture: "f/1.8", camera_azimuth_deg: 0, camera_elevation_deg: 0, notes: "High CTR eye contact and clear silhouette" },
      { frame_index: 3, shot_type: "Right-Space Reveal Pose", lens_and_camera: "28mm wide, subject left, clean right third", focal_length_mm: 28, aperture: "f/2.8", camera_azimuth_deg: 20, camera_elevation_deg: 0, notes: "Clean right third; keep bottom-right clear of timestamp" },
      { frame_index: 4, shot_type: "Before/After Split Tension", lens_and_camera: "35mm crisp studio rim, left negative space", focal_length_mm: 35, aperture: "f/2.8", camera_azimuth_deg: -30, camera_elevation_deg: 5, notes: "Comparison framing with clear focal separation" },
      { frame_index: 5, shot_type: "Center Hero Pointing / Prop", lens_and_camera: "24mm dynamic wide, exaggerated foreground object", focal_length_mm: 24, aperture: "f/2.8", camera_azimuth_deg: 0, camera_elevation_deg: -10, notes: "Bold focal prop separation for 168x94 mobile legibility" },
      { frame_index: 6, shot_type: "Action Reaction Medium", lens_and_camera: "50mm punchy rim, clean right-third title zone", focal_length_mm: 50, aperture: "f/2.0", camera_azimuth_deg: 30, camera_elevation_deg: 10, notes: "High-saturation contrast against clean backdrop" },
      { frame_index: 7, shot_type: "Impossible Scale Comparison", lens_and_camera: "20mm ultra-wide, clean upper-left sky", focal_length_mm: 20, aperture: "f/4.0", camera_azimuth_deg: -20, camera_elevation_deg: -20, notes: "Left-third safe zone for text overlay" },
      { frame_index: 8, shot_type: "Peak Emotion Close-Up", lens_and_camera: "85mm razor-sharp eyes, vibrant rim separation", focal_length_mm: 85, aperture: "f/1.4", camera_azimuth_deg: 10, camera_elevation_deg: 0, notes: "Instant mobile readability" },
      { frame_index: 9, shot_type: "Payoff Reveal Angle", lens_and_camera: "35mm dramatic rim, clean right-third zone", focal_length_mm: 35, aperture: "f/2.8", camera_azimuth_deg: 40, camera_elevation_deg: 15, notes: "Avoid bottom-right corner timestamp overlap" },
    ],
  },
  {
    id: "narrative_storyboard",
    label: "Narrative Storyboard (9-Beat Arc)",
    shortLabel: "Storyboard",
    tagline: "Temporal 3-Act progression: Setup (1–3) → Escalation (4–6) → Payoff (7–9)",
    badge: "Mode C",
    defaultSlots: [
      { frame_index: 1, shot_type: "Act I: World-Building Wide", lens_and_camera: "24mm spherical, establishing location & tone", focal_length_mm: 24, aperture: "f/5.6", camera_azimuth_deg: 0, camera_elevation_deg: 5, notes: "Act I Setup — establish setting and atmosphere" },
      { frame_index: 2, shot_type: "Act I: Character Introduction", lens_and_camera: "50mm medium shot, 180-deg screen direction", focal_length_mm: 50, aperture: "f/2.8", camera_azimuth_deg: 15, camera_elevation_deg: 0, notes: "Act I Setup — introduce protagonist" },
      { frame_index: 3, shot_type: "Act I: Inciting Visual Cue", lens_and_camera: "65mm insert/medium, directional gaze", focal_length_mm: 65, aperture: "f/2.2", camera_azimuth_deg: -20, camera_elevation_deg: 0, notes: "Act I Setup — inciting trigger" },
      { frame_index: 4, shot_type: "Act II: Action Begins", lens_and_camera: "35mm tracking medium, forward kinetic energy", focal_length_mm: 35, aperture: "f/2.8", camera_azimuth_deg: -35, camera_elevation_deg: 0, notes: "Act II Escalation — movement starts" },
      { frame_index: 5, shot_type: "Act II: Reaction & Tension CU", lens_and_camera: "85mm intimate close-up, high tension", focal_length_mm: 85, aperture: "f/1.4", camera_azimuth_deg: 10, camera_elevation_deg: 0, notes: "Act II Escalation — emotional stakes" },
      { frame_index: 6, shot_type: "Act II: Turning Point Dynamic", lens_and_camera: "28mm low-angle push, decisive shift", focal_length_mm: 28, aperture: "f/2.8", camera_azimuth_deg: 45, camera_elevation_deg: -15, notes: "Act II Escalation — midpoint reversal" },
      { frame_index: 7, shot_type: "Act III: Climax Impact Frame", lens_and_camera: "24mm kinetic wide-close impact", focal_length_mm: 24, aperture: "f/4.0", camera_azimuth_deg: -15, camera_elevation_deg: -20, notes: "Act III Payoff — peak dramatic confrontation" },
      { frame_index: 8, shot_type: "Act III: Aftermath Detail", lens_and_camera: "85mm shallow DOF prop/expression beat", focal_length_mm: 85, aperture: "f/2.0", camera_azimuth_deg: 25, camera_elevation_deg: 10, notes: "Act III Payoff — quiet consequence" },
      { frame_index: 9, shot_type: "Act III: Lingering Wide Outro", lens_and_camera: "35mm wide pullback, negative space resolution", focal_length_mm: 35, aperture: "f/5.6", camera_azimuth_deg: 0, camera_elevation_deg: 10, notes: "Act III Payoff — final poetic outro" },
    ],
  },
  {
    id: "product_commercial",
    label: "Product Commercial (Hero / Macro / Studio)",
    shortLabel: "Commercial",
    tagline: "Studio 3/4 hero, profile, flat-lay, macro craft & aspirational lifestyle suite",
    badge: "Mode D",
    defaultSlots: [
      { frame_index: 1, shot_type: "Studio 3/4 Front Hero", lens_and_camera: "50mm medium-format studio, sculpted softbox rim", focal_length_mm: 50, aperture: "f/4.0", camera_azimuth_deg: 35, camera_elevation_deg: 10, notes: "Clean 3/4 front hero geometry" },
      { frame_index: 2, shot_type: "Clean Profile Silhouette", lens_and_camera: "85mm tele-studio, crisp edge highlight", focal_length_mm: 85, aperture: "f/5.6", camera_azimuth_deg: 90, camera_elevation_deg: 0, notes: "Side/profile silhouette precision" },
      { frame_index: 3, shot_type: "Elevated Top-Down Flat-Lay", lens_and_camera: "35mm overhead rig, balanced geometric grid", focal_length_mm: 35, aperture: "f/8.0", camera_azimuth_deg: 0, camera_elevation_deg: 85, notes: "Clean top-down commercial layout" },
      { frame_index: 4, shot_type: "Extreme Macro Materiality", lens_and_camera: "100mm macro, micro-grain & surface finish", focal_length_mm: 100, aperture: "f/2.8", camera_azimuth_deg: 20, camera_elevation_deg: 5, notes: "Craftsmanship & surface texture macro" },
      { frame_index: 5, shot_type: "Specular Finish Reflection", lens_and_camera: "85mm studio strip-light sweep", focal_length_mm: 85, aperture: "f/2.8", camera_azimuth_deg: -25, camera_elevation_deg: 15, notes: "Precision highlight roll-off" },
      { frame_index: 6, shot_type: "Functional Feature Close-Up", lens_and_camera: "65mm macro-detail, tactile control focus", focal_length_mm: 65, aperture: "f/2.8", camera_azimuth_deg: -40, camera_elevation_deg: 20, notes: "Key functional detail callout" },
      { frame_index: 7, shot_type: "Real-World Lifestyle Use", lens_and_camera: "35mm natural warm daylight interior", focal_length_mm: 35, aperture: "f/2.0", camera_azimuth_deg: 15, camera_elevation_deg: 5, notes: "Product in authentic environment" },
      { frame_index: 8, shot_type: "Human Hand-Held Scale", lens_and_camera: "50mm shallow DOF ergonomic interaction", focal_length_mm: 50, aperture: "f/2.0", camera_azimuth_deg: -30, camera_elevation_deg: 15, notes: "Tactile human-scale reference" },
      { frame_index: 9, shot_type: "Aspirational Brand Hero", lens_and_camera: "35mm golden-hour editorial wide", focal_length_mm: 35, aperture: "f/2.8", camera_azimuth_deg: 0, camera_elevation_deg: -10, notes: "Closing luxury brand statement" },
    ],
  },
  {
    id: "anime_animation",
    label: "Anime / Animation (Sakuga / Cel-Shaded)",
    shortLabel: "Anime Sakuga",
    tagline: "Makoto Shinkai background layouts, key poses, impact frames & cel highlights",
    badge: "Mode E",
    defaultSlots: [
      { frame_index: 1, shot_type: "Wide Scenic Background Layout", lens_and_camera: "24mm painted sky & volumetric light shafts", focal_length_mm: 24, aperture: "f/5.6", camera_azimuth_deg: 0, camera_elevation_deg: 10, notes: "Painterly anime establishing vista" },
      { frame_index: 2, shot_type: "Character Key Pose", lens_and_camera: "50mm crisp cel linework & rim highlight", focal_length_mm: 50, aperture: "f/2.8", camera_azimuth_deg: 20, camera_elevation_deg: 0, notes: "Iconic silhouette & clean pose readability" },
      { frame_index: 3, shot_type: "Dramatic Foreshortened Angle", lens_and_camera: "18mm dynamic anime perspective", focal_length_mm: 18, aperture: "f/2.8", camera_azimuth_deg: -35, camera_elevation_deg: -25, notes: "Exaggerated foreground-to-horizon depth" },
      { frame_index: 4, shot_type: "Sakuga Speed-Line Impact", lens_and_camera: "28mm kinetic smear & shockwave lines", focal_length_mm: 28, aperture: "f/2.8", camera_azimuth_deg: -20, camera_elevation_deg: 5, notes: "High-energy action impact beat" },
      { frame_index: 5, shot_type: "Emotional Eye-Catch Close-Up", lens_and_camera: "85mm luminous eye reflections & cel bloom", focal_length_mm: 85, aperture: "f/1.4", camera_azimuth_deg: 0, camera_elevation_deg: 0, notes: "Expressive character eye-catch" },
      { frame_index: 6, shot_type: "Over-Shoulder Confrontation", lens_and_camera: "50mm tense two-shot staging", focal_length_mm: 50, aperture: "f/2.0", camera_azimuth_deg: 130, camera_elevation_deg: 0, notes: "Dramatic confrontation framing" },
      { frame_index: 7, shot_type: "Hands / Prop Insert Cut", lens_and_camera: "100mm crisp cel-shaded insert", focal_length_mm: 100, aperture: "f/2.8", camera_azimuth_deg: 25, camera_elevation_deg: -10, notes: "Symbolic prop or gesture insert" },
      { frame_index: 8, shot_type: "Airborne Motion-Arc Keyframe", lens_and_camera: "24mm sweeping mid-air trajectory", focal_length_mm: 24, aperture: "f/4.0", camera_azimuth_deg: -50, camera_elevation_deg: -15, notes: "Fluid sakuga motion arc" },
      { frame_index: 9, shot_type: "Poetic Wind-Blown Wide Outro", lens_and_camera: "35mm twilight particles & flowing fabric", focal_length_mm: 35, aperture: "f/4.0", camera_azimuth_deg: 15, camera_elevation_deg: 15, notes: "Emotional lyrical closing frame" },
    ],
  },
  {
    id: "game_environment",
    label: "Game Environment (Level Design / Concept)",
    shortLabel: "Game Level",
    tagline: "Spawn vista, landmark sightline, traversal chokepoint, tactical overhead & boss arena",
    badge: "Mode F",
    defaultSlots: [
      { frame_index: 1, shot_type: "Player Spawn Vista (90° FOV)", lens_and_camera: "18mm ultra-wide first-person sightline", focal_length_mm: 18, aperture: "f/8.0", camera_azimuth_deg: 0, camera_elevation_deg: 0, notes: "Immediate player orientation & landmark lure" },
      { frame_index: 2, shot_type: "Landmark Focal Point Hero", lens_and_camera: "35mm architectural scale & silhouette", focal_length_mm: 35, aperture: "f/5.6", camera_azimuth_deg: 20, camera_elevation_deg: -10, notes: "Primary navigation weenie / beacon" },
      { frame_index: 3, shot_type: "Low-Angle Scale Comparison", lens_and_camera: "24mm with player silhouette scale reference", focal_length_mm: 24, aperture: "f/4.0", camera_azimuth_deg: -30, camera_elevation_deg: -25, notes: "Monumental scale vs player height" },
      { frame_index: 4, shot_type: "Traversal Chokepoint Path", lens_and_camera: "28mm clear affordance & leading lines", focal_length_mm: 28, aperture: "f/5.6", camera_azimuth_deg: -15, camera_elevation_deg: 10, notes: "Readable gameplay pathing & cover" },
      { frame_index: 5, shot_type: "Interactive Prop / Terminal CU", lens_and_camera: "50mm diegetic UI & emissive cue", focal_length_mm: 50, aperture: "f/2.8", camera_azimuth_deg: 10, camera_elevation_deg: 5, notes: "Interactable focal object close-up" },
      { frame_index: 6, shot_type: "Top-Down Tactical Minimap", lens_and_camera: "24mm orthographic-feel overhead blockout", focal_length_mm: 24, aperture: "f/8.0", camera_azimuth_deg: 0, camera_elevation_deg: 80, notes: "Level topology & flanking routes" },
      { frame_index: 7, shot_type: "Surface Shader / Material Callout", lens_and_camera: "85mm PBR stone, metal & foliage detail", focal_length_mm: 85, aperture: "f/4.0", camera_azimuth_deg: 30, camera_elevation_deg: -5, notes: "Material roughness & weathering study" },
      { frame_index: 8, shot_type: "Atmospheric Weather Stress Test", lens_and_camera: "28mm volumetric fog & god-rays", focal_length_mm: 28, aperture: "f/4.0", camera_azimuth_deg: -45, camera_elevation_deg: 15, notes: "Dynamic lighting & visibility pass" },
      { frame_index: 9, shot_type: "Boss Arena / Extraction Vista", lens_and_camera: "20mm dramatic wide combat stage", focal_length_mm: 20, aperture: "f/5.6", camera_azimuth_deg: 15, camera_elevation_deg: 20, notes: "Climax encounter arena framing" },
    ],
  },
  {
    id: "architectural_viz",
    label: "Architectural Viz (Exterior / Interior Study)",
    shortLabel: "ArchViz",
    tagline: "2-point tilt-shift exteriors, 45° aerial massing, interior daylight & blue hour",
    badge: "Mode G",
    defaultSlots: [
      { frame_index: 1, shot_type: "Exterior 2-Point Perspective", lens_and_camera: "24mm tilt-shift, true vertical lines", focal_length_mm: 24, aperture: "f/8.0", camera_azimuth_deg: 25, camera_elevation_deg: 0, notes: "Street-level architectural hero elevation" },
      { frame_index: 2, shot_type: "Aerial 45° Massing & Site", lens_and_camera: "35mm drone perspective, site context", focal_length_mm: 35, aperture: "f/8.0", camera_azimuth_deg: -45, camera_elevation_deg: 45, notes: "Roofline, massing & landscape integration" },
      { frame_index: 3, shot_type: "Entry Threshold Transition", lens_and_camera: "28mm axial framing into foyer", focal_length_mm: 28, aperture: "f/5.6", camera_azimuth_deg: 0, camera_elevation_deg: 0, notes: "Exterior-to-interior arrival sequence" },
      { frame_index: 4, shot_type: "Main Atrium / Living Hero Wide", lens_and_camera: "20mm wide interior, balanced daylight", focal_length_mm: 20, aperture: "f/5.6", camera_azimuth_deg: -20, camera_elevation_deg: 0, notes: "Primary spatial volume & ceiling height" },
      { frame_index: 5, shot_type: "Material Palette & Joinery CU", lens_and_camera: "85mm crisp timber, stone & brass detail", focal_length_mm: 85, aperture: "f/2.8", camera_azimuth_deg: 15, camera_elevation_deg: 0, notes: "Bespoke materiality & millwork craft" },
      { frame_index: 6, shot_type: "Daylight Sun-Path Study", lens_and_camera: "35mm sculptural shadow geometry", focal_length_mm: 35, aperture: "f/8.0", camera_azimuth_deg: 45, camera_elevation_deg: 15, notes: "Natural light traversal across volume" },
      { frame_index: 7, shot_type: "Courtyard / Landscape Axis", lens_and_camera: "35mm glazed threshold to garden", focal_length_mm: 35, aperture: "f/4.0", camera_azimuth_deg: -30, camera_elevation_deg: 0, notes: "Indoor-outdoor visual continuity" },
      { frame_index: 8, shot_type: "Twilight Blue-Hour Exterior", lens_and_camera: "24mm tilt-shift, warm interior glow", focal_length_mm: 24, aperture: "f/5.6", camera_azimuth_deg: 30, camera_elevation_deg: 5, notes: "Blue-hour sky vs warm architectural lighting" },
      { frame_index: 9, shot_type: "Minimalist Vignette Corner", lens_and_camera: "50mm serene architectural still-life", focal_length_mm: 50, aperture: "f/2.8", camera_azimuth_deg: -15, camera_elevation_deg: 0, notes: "Editorial vignette detail" },
    ],
  },
];

export interface PromptStarter {
  id: string;
  label: string;
  preset: BuiltInWorkflowPresetId;
  aspectRatio: AspectRatioOption["id"];
  prompt: string;
}

export const PROMPT_STARTERS: readonly PromptStarter[] = [
  {
    id: "sci-fi-monolith",
    label: "Sci-Fi Monolith",
    preset: "cinematic_default",
    aspectRatio: "16:9",
    prompt:
      "Cinematic sci-fi explorer in textured hazard gear standing before an ancient humming monolith in a desolate obsidian canyon, anamorphic lens flares, volumetric fog, dramatic rim lighting",
  },
  {
    id: "youtube-creator",
    label: "YouTube Creator Hook",
    preset: "youtube_thumbnail",
    aspectRatio: "16:9",
    prompt:
      "Shocked tech creator holding a glowing custom quantum camera prototype in a moody neon workshop, dramatic cyan and orange rim lighting, crisp subject separation",
  },
  {
    id: "espresso-ad",
    label: "Luxury Product Ad",
    preset: "product_commercial",
    aspectRatio: "1:1",
    prompt:
      "Sleek matte-black Italian espresso machine on dark honed basalt countertop, rising steam backlit by warm tungsten studio rim light, rich golden crema pour",
  },
  {
    id: "sakuga-rooftop",
    label: "Anime Rooftop",
    preset: "anime_animation",
    aspectRatio: "16:9",
    prompt:
      "High-school courier in windblown scarf standing on a rain-slicked Tokyo rooftop at golden dusk, towering cumulus clouds, luminous cel-shaded highlights and power lines",
  },
  {
    id: "concrete-villa",
    label: "Brutalist Villa",
    preset: "architectural_viz",
    aspectRatio: "2.39:1",
    prompt:
      "Cantilevered board-formed concrete and warm cedar cliffside residence overlooking misty coastal pines at twilight blue hour, architectural reflection pool",
  },
];

export function cloneBuiltInPresetSlots(presetId: string): CustomPresetSlotDraft[] {
  const found =
    BUILT_IN_WORKFLOW_PRESETS.find((preset) => preset.id === presetId) ??
    BUILT_IN_WORKFLOW_PRESETS[0];
  return found.defaultSlots.map((slot) => ({ ...slot }));
}

export function clonePresetSlots(slots: readonly CustomPresetSlotDraft[]): CustomPresetSlotDraft[] {
  return [...slots]
    .sort((a, b) => a.frame_index - b.frame_index)
    .map((slot) => ({ ...slot }));
}

/**
 * Mirrors `CreateCustomPresetSchema` / `PresetSlotsSchema` from `src/lib/grids/presets.ts`.
 * Returns `null` when valid, otherwise a human-readable error message.
 */
export function validateCustomPresetDraft(input: {
  name: string;
  description?: string;
  slots: CustomPresetSlotDraft[];
}): string | null {
  const name = input.name.trim();
  if (name.length === 0) {
    return "Preset name is required";
  }
  if (name.length > 80) {
    return "Preset name must be at most 80 characters";
  }

  const description = (input.description ?? "").trim();
  if (description.length > 500) {
    return "Description must be at most 500 characters";
  }

  if (!Array.isArray(input.slots) || input.slots.length !== 9) {
    return "A custom workflow preset must define exactly 9 slots";
  }

  const seen = new Set<number>();
  for (const slot of input.slots) {
    if (!Number.isInteger(slot.frame_index) || slot.frame_index < 1 || slot.frame_index > 9) {
      return `Invalid frame_index ${slot.frame_index}; slots must be 1..9`;
    }
    if (seen.has(slot.frame_index)) {
      return `frame_index ${slot.frame_index} is used more than once; slots must cover 1..9 exactly once`;
    }
    seen.add(slot.frame_index);

    const shotType = slot.shot_type.trim();
    if (shotType.length === 0 || shotType.length > 200) {
      return `Slot ${slot.frame_index}: shot_type must be 1 to 200 characters`;
    }

    const lens = slot.lens_and_camera.trim();
    if (lens.length === 0 || lens.length > 200) {
      return `Slot ${slot.frame_index}: lens_and_camera must be 1 to 200 characters`;
    }

    if (slot.focal_length_mm !== undefined) {
      if (!Number.isFinite(slot.focal_length_mm) || slot.focal_length_mm < 8 || slot.focal_length_mm > 600) {
        return `Slot ${slot.frame_index}: focal_length_mm must be between 8 and 600`;
      }
    }

    if (slot.aperture !== undefined) {
      const aperture = slot.aperture.trim();
      if (aperture.length === 0 || aperture.length > 20) {
        return `Slot ${slot.frame_index}: aperture must be 1 to 20 characters`;
      }
    }

    if (slot.camera_azimuth_deg !== undefined) {
      if (
        !Number.isFinite(slot.camera_azimuth_deg) ||
        slot.camera_azimuth_deg < -180 ||
        slot.camera_azimuth_deg > 180
      ) {
        return `Slot ${slot.frame_index}: camera_azimuth_deg must be between -180 and 180`;
      }
    }

    if (slot.camera_elevation_deg !== undefined) {
      if (
        !Number.isFinite(slot.camera_elevation_deg) ||
        slot.camera_elevation_deg < -90 ||
        slot.camera_elevation_deg > 90
      ) {
        return `Slot ${slot.frame_index}: camera_elevation_deg must be between -90 and 90`;
      }
    }

    if (slot.notes !== undefined && slot.notes.length > 1000) {
      return `Slot ${slot.frame_index}: notes must be at most 1000 characters`;
    }
  }

  return null;
}

/** Normalizes a custom preset draft before POST/PATCH to `/api/presets`. */
export function sanitizeCustomPresetDraft(input: {
  name: string;
  description?: string;
  slots: CustomPresetSlotDraft[];
}): {
  name: string;
  description: string;
  slots: CustomPresetSlotDraft[];
} {
  return {
    name: input.name.trim(),
    description: (input.description ?? "").trim(),
    slots: [...input.slots]
      .sort((a, b) => a.frame_index - b.frame_index)
      .map((slot) => {
        const cleaned: CustomPresetSlotDraft = {
          frame_index: slot.frame_index,
          shot_type: slot.shot_type.trim(),
          lens_and_camera: slot.lens_and_camera.trim(),
        };
        if (slot.focal_length_mm !== undefined && Number.isFinite(slot.focal_length_mm)) {
          cleaned.focal_length_mm = slot.focal_length_mm;
        }
        if (slot.aperture !== undefined && slot.aperture.trim().length > 0) {
          cleaned.aperture = slot.aperture.trim();
        }
        if (slot.camera_azimuth_deg !== undefined && Number.isFinite(slot.camera_azimuth_deg)) {
          cleaned.camera_azimuth_deg = slot.camera_azimuth_deg;
        }
        if (slot.camera_elevation_deg !== undefined && Number.isFinite(slot.camera_elevation_deg)) {
          cleaned.camera_elevation_deg = slot.camera_elevation_deg;
        }
        if (slot.notes !== undefined && slot.notes.trim().length > 0) {
          cleaned.notes = slot.notes.trim();
        }
        return cleaned;
      }),
  };
}
