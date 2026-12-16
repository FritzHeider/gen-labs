import type {
  GridDirectorOutput,
  ScriptBreakdownOutput,
  StyleDna,
  UpscaleDirectorOutput,
  VideoDirectorOutput,
} from "../../src/lib/ai/prompts";

/**
 * Canned director answers served by the provider stub (`provider-stub-server.ts`). They are valid
 * against `StyleDnaSchema` and `GridDirectorOutputSchema`; test data only, never imported by `src/`.
 */
export const STYLE_DNA_FIXTURE: StyleDna = {
  subject_dna:
    "Cinematic human subject with tailored neutral wool coat, natural skin texture, and sharp eye catchlights.",
  environment_dna:
    "Minimalist brutalist architectural interior with textured raw concrete and high-contrast ambient shadows.",
  lighting_and_lut:
    "Low-key 3:1 contrast ratio, soft 5600K daylight key light from 45-degree angle, gentle warm fill.",
  color_palette: [
    { name: "Obsidian Slate", hex: "#1e293b", role: "dominant" },
    { name: "Concrete Grey", hex: "#64748b", role: "secondary" },
    { name: "Amber Ochre", hex: "#f59e0b", role: "accent" },
    { name: "Abyssal Shadow", hex: "#0f172a", role: "shadow" },
    { name: "Soft Alabaster", hex: "#f8fafc", role: "highlight" },
  ],
  lens_and_composition:
    "50mm prime lens, f/2.0 aperture, medium close-up shot at eye level with shallow depth of field.",
  artistic_medium: "35mm anamorphic film photography with subtle organic grain.",
  suggested_cube_lut: "Kodak Portra 400",
  negative_cues:
    "harsh digital clipping, neon oversaturation, plastic skin smoothing, cartoon outlines",
  confidence_score: 0.95,
};

export const GRID_DIRECTOR_FIXTURE: GridDirectorOutput = {
  global_style_anchor: {
    subject_dna:
      "Cinematic hero subject with tailored neutral wool coat, natural skin texture, and sharp eye catchlights.",
    environment_dna:
      "Moody architectural interior with textured raw concrete and high-contrast ambient shadows.",
    lighting_and_lut:
      "Low-key 3:1 contrast ratio, soft 5600K daylight key light with Kodak Portra 400 filmic grade.",
    aspect_ratio: "16:9",
  },
  frames: [
    {
      frame_index: 1,
      grid_coordinate: "row_1_col_1",
      is_anchor_reference: false,
      shot_type: "Establishing Wide Shot",
      lens_and_camera: "24mm anamorphic, f/5.6, eye-level, slight dolly-in",
      focal_length_mm: 24,
      aperture: "f/5.6",
      camera_azimuth_deg: 0,
      camera_elevation_deg: 0,
      safe_zone_notes: "Clean upper-left negative space for title text; bottom-right clear of key details",
      animatic_motion_cue: "Slow forward push-in (1.0x to 1.08x over 2.5s)",
      video_handoff_tags: ["establishing", "start_frame_candidate"],
      director_note: "Introduces the environment and establishes scale before cutting closer.",
      generation_prompt: "Cinematic establishing wide shot of architectural interior, 24mm anamorphic lens, f/5.6, dramatic lighting.",
      negative_prompt: "blurry, low quality, artifacts, watermark",
    },
    {
      frame_index: 2,
      grid_coordinate: "row_1_col_2",
      is_anchor_reference: false,
      shot_type: "Medium Hero Shot",
      lens_and_camera: "50mm prime, f/2.8, eye-level",
      focal_length_mm: 50,
      aperture: "f/2.8",
      camera_azimuth_deg: -15,
      camera_elevation_deg: 0,
      safe_zone_notes: "Centered subject safe zone",
      animatic_motion_cue: "Gentle lateral track right",
      video_handoff_tags: ["hero", "transition_candidate"],
      director_note: "Classic rule-of-thirds subject presentation.",
      generation_prompt: "Cinematic medium hero shot of subject, 50mm prime, f/2.8 aperture, balanced composition, soft bokeh.",
      negative_prompt: "blurry, low quality, artifacts, watermark",
    },
    {
      frame_index: 3,
      grid_coordinate: "row_1_col_3",
      is_anchor_reference: false,
      shot_type: "Dynamic Low-Angle Shot",
      lens_and_camera: "35mm prime, f/2.8, looking upward +25°",
      focal_length_mm: 35,
      aperture: "f/2.8",
      camera_azimuth_deg: 20,
      camera_elevation_deg: -25,
      safe_zone_notes: "Heroic scale with negative space in upper third",
      animatic_motion_cue: "Upward pedestal boom",
      video_handoff_tags: ["dynamic", "scale_contrast"],
      director_note: "Heroic scale and tension looking upward.",
      generation_prompt: "Dramatic low-angle cinematic shot looking upward +25°, 35mm prime, heroic scale, atmospheric rim light.",
      negative_prompt: "blurry, low quality, artifacts, watermark",
    },
    {
      frame_index: 4,
      grid_coordinate: "row_2_col_1",
      is_anchor_reference: false,
      shot_type: "Over-the-Shoulder / POV Perspective",
      lens_and_camera: "35mm prime, f/2.0, foreground shoulder depth",
      focal_length_mm: 35,
      aperture: "f/2.0",
      camera_azimuth_deg: -45,
      camera_elevation_deg: 5,
      safe_zone_notes: "Left third occupied by foreground silhouette",
      animatic_motion_cue: "Slow rack focus from foreground to midground",
      video_handoff_tags: ["pov", "narrative_arc"],
      director_note: "Immersive foreground depth and spatial blocking.",
      generation_prompt: "Cinematic over-the-shoulder POV perspective, 35mm prime, f/2.0, deep foreground silhouette leading to focal subject.",
      negative_prompt: "blurry, low quality, artifacts, watermark",
    },
    {
      frame_index: 5,
      grid_coordinate: "row_2_col_2",
      is_anchor_reference: false,
      shot_type: "Signature Hero Close-Up",
      lens_and_camera: "85mm portrait prime, f/1.4, shallow DOF",
      focal_length_mm: 85,
      aperture: "f/1.4",
      camera_azimuth_deg: 0,
      camera_elevation_deg: 0,
      safe_zone_notes: "Tight crop centered within safe zone",
      animatic_motion_cue: "Micro slow-motion push-in",
      video_handoff_tags: ["hero_anchor", "emotion_peak"],
      director_note: "Signature emotional peak and micro-texture detail.",
      generation_prompt: "Signature hero close-up portrait, 85mm f/1.4 lens, shallow depth-of-field, exquisite skin texture and eye catchlights.",
      negative_prompt: "blurry, low quality, artifacts, watermark",
    },
    {
      frame_index: 6,
      grid_coordinate: "row_2_col_3",
      is_anchor_reference: false,
      shot_type: "High-Angle / 45° Elevated View",
      lens_and_camera: "28mm wide, f/4.0, elevated looking down",
      focal_length_mm: 28,
      aperture: "f/4.0",
      camera_azimuth_deg: 30,
      camera_elevation_deg: 45,
      safe_zone_notes: "Downward perspective with clean margins",
      animatic_motion_cue: "Crane descent along 45-degree axis",
      video_handoff_tags: ["spatial_blocking", "overview"],
      director_note: "Spatial layout and blocking from an elevated vantage.",
      generation_prompt: "High-angle 45-degree elevated cinematic view, 28mm wide lens, architectural perspective looking down on scene.",
      negative_prompt: "blurry, low quality, artifacts, watermark",
    },
    {
      frame_index: 7,
      grid_coordinate: "row_3_col_1",
      is_anchor_reference: false,
      shot_type: "Extreme Macro / Texture Detail",
      lens_and_camera: "100mm macro, f/2.8, 1:1 reproduction",
      focal_length_mm: 100,
      aperture: "f/2.8",
      camera_azimuth_deg: 0,
      camera_elevation_deg: -10,
      safe_zone_notes: "High-detail macro texture filling frame",
      animatic_motion_cue: "Slow linear horizontal macro crawl",
      video_handoff_tags: ["macro", "texture_synthesis"],
      director_note: "Extreme macro detail highlighting materiality and tactile texture.",
      generation_prompt: "Extreme macro detail shot, 100mm macro lens, f/2.8, tactile fabric weave and material reflection, crisp sharpness.",
      negative_prompt: "blurry, low quality, artifacts, watermark",
    },
    {
      frame_index: 8,
      grid_coordinate: "row_3_col_2",
      is_anchor_reference: false,
      shot_type: "Dynamic Motion / Dutch Angle",
      lens_and_camera: "24mm wide, f/4.0, 15° roll angle",
      focal_length_mm: 24,
      aperture: "f/4.0",
      camera_azimuth_deg: -20,
      camera_elevation_deg: 10,
      safe_zone_notes: "Angled horizon line; keep critical elements in diagonal bounds",
      animatic_motion_cue: "Fast whip-pan transition cue",
      video_handoff_tags: ["dynamic_motion", "dutch_angle"],
      director_note: "Energetic Dutch tilt delivering urgency and dynamic kinetic rhythm.",
      generation_prompt: "Dynamic Dutch tilt angle shot, 24mm wide lens with 15-degree roll, energetic motion lines and kinetic tension.",
      negative_prompt: "blurry, low quality, artifacts, watermark",
    },
    {
      frame_index: 9,
      grid_coordinate: "row_3_col_3",
      is_anchor_reference: false,
      shot_type: "Atmospheric Wide / Silhouette Outro",
      lens_and_camera: "35mm prime, f/5.6, strong rim backlight",
      focal_length_mm: 35,
      aperture: "f/5.6",
      camera_azimuth_deg: 0,
      camera_elevation_deg: 0,
      safe_zone_notes: "Dramatic negative space across upper half; bottom-right timestamp safe",
      animatic_motion_cue: "Slow fade-out with gradual pull-back",
      video_handoff_tags: ["outro", "end_frame_candidate"],
      director_note: "Atmospheric rim-lit outro silhouette creating closure.",
      generation_prompt: "Atmospheric wide cinematic outro shot, 35mm lens, golden rim backlighting with deep dramatic silhouette and atmospheric haze.",
      negative_prompt: "blurry, low quality, artifacts, watermark",
    },
  ],
};

/** Marks a Grid Director user message that asks for one frame only (written by `buildGridDirectorPrompt`). */
export const REGENERATION_REQUEST_MARKER = "SINGLE-TILE REGENERATION REQUEST";

/**
 * The director's answer to a single-tile regeneration request: one frame, built from the request
 * itself (target frame, camera cue and the exact numbers it names), so different requests give
 * different prompts and therefore different stub pictures.
 */
export function buildRegenerationFixture(userMessage: string): GridDirectorOutput {
  const frameIndex = Number(userMessage.match(/Target Frame to Regenerate: Frame (\d)/)?.[1] ?? 1);
  const base = GRID_DIRECTOR_FIXTURE.frames[frameIndex - 1] ?? GRID_DIRECTOR_FIXTURE.frames[0];
  const numberAfter = (label: string): number | undefined => {
    const found = userMessage.match(new RegExp(`${label}: (-?\\d+(?:\\.\\d+)?)`))?.[1];
    return found === undefined ? undefined : Number(found);
  };
  const adjustment = userMessage.match(/Camera Adjustment Cue: (\w+)/)?.[1];
  const instruction = userMessage.match(/User Instruction for Frame \d: "([^"]*)"/)?.[1];
  const focal = numberAfter("Specific Focal Length") ?? base.focal_length_mm;
  const aperture = userMessage.match(/Specific Aperture: (\S+)/)?.[1] ?? base.aperture;
  const azimuth = numberAfter("Specific Camera Azimuth") ?? base.camera_azimuth_deg;
  const elevation = numberAfter("Specific Camera Elevation") ?? base.camera_elevation_deg;
  const cue = adjustment ? adjustment.replace(/_/g, " ") : "re-framed";

  return {
    global_style_anchor: GRID_DIRECTOR_FIXTURE.global_style_anchor,
    frames: [
      {
        ...base,
        frame_index: frameIndex,
        shot_type: `${base.shot_type} (${cue})`,
        lens_and_camera: `${focal}mm, ${aperture}, azimuth ${azimuth}°, elevation ${elevation}°`,
        focal_length_mm: focal,
        aperture,
        camera_azimuth_deg: azimuth,
        camera_elevation_deg: elevation,
        director_note: `Regenerated with ${cue}.`,
        generation_prompt: `Regenerated frame ${frameIndex}, ${cue}: ${focal}mm at ${aperture}, camera azimuth ${azimuth}°, elevation ${elevation}°.${
          instruction ? ` ${instruction}.` : ""
        } ${base.generation_prompt}`,
      },
    ],
  };
}

/** Marks a Grid Director user message of a branched grid (written by `buildGridDirectorPrompt`). */
export const BRANCH_REQUEST_MARKER = "SPECIAL MODE: BRANCHED IDEATION";
/** Marks a Grid Director user message of a pinboard grid. */
export const PINBOARD_REQUEST_MARKER = "SPECIAL MODE: PINBOARD BEST-OF GRID";

/**
 * The director's answer to a branch request: 9 frames whose prompts name the mode, the source frame
 * and the concept, so a child grid's tiles differ from its parent's and from another branch's.
 */
export function buildBranchFixture(userMessage: string): GridDirectorOutput {
  const sourceSlot = userMessage.match(/This grid expands Frame (\d)/)?.[1] ?? "?";
  const sourceShot = userMessage.match(/Source Frame Definition:\n {2}shot_type: (.*)/)?.[1] ?? "source shot";
  const concept = userMessage.match(/User Concept \/ Prompt: "([^"]*)"/)?.[1] ?? "";
  return {
    global_style_anchor: GRID_DIRECTOR_FIXTURE.global_style_anchor,
    frames: GRID_DIRECTOR_FIXTURE.frames.map((frame) => ({
      ...frame,
      shot_type: `Branch: ${frame.shot_type}`,
      director_note: `Deeper angle of frame ${sourceSlot} (${sourceShot}).`,
      generation_prompt: `Branched ideation from frame ${sourceSlot} (${sourceShot}), angle ${frame.frame_index}, concept "${concept}": ${frame.generation_prompt}`,
    })),
  };
}

/** The director's answer to a pinboard request: 9 frames, the open ones written for the pinboard. */
export function buildPinboardFixture(userMessage: string): GridDirectorOutput {
  const pinned = Number(userMessage.match(/Pinned frames: (\d)/)?.[1] ?? 0);
  const concept = userMessage.match(/User Concept \/ Prompt: "([^"]*)"/)?.[1] ?? "";
  return {
    global_style_anchor: {
      ...GRID_DIRECTOR_FIXTURE.global_style_anchor,
      subject_dna: `Unified pinboard subject. ${GRID_DIRECTOR_FIXTURE.global_style_anchor.subject_dna}`,
    },
    frames: GRID_DIRECTOR_FIXTURE.frames.map((frame) =>
      frame.frame_index <= pinned
        ? frame
        : {
            ...frame,
            shot_type: `Pinboard fill: ${frame.shot_type}`,
            director_note: `Complements the ${pinned} pinned frames.`,
            generation_prompt: `Pinboard fill frame ${frame.frame_index} of "${concept}" around ${pinned} pinned frames: ${frame.generation_prompt}`,
          }
    ),
  };
}

/**
 * The Upscale Director's answer (Engine 2), built from the request: it repeats the tier and the
 * face mode the user message names. With face enhancement on it answers a denoise strength of
 * 0.15, below the 0.20 the engine's rules allow, so callers can be tested for clamping it.
 */
export function buildUpscaleDirectorFixture(userMessage: string): UpscaleDirectorOutput {
  const tier = (userMessage.match(/Target Resolution Tier: (1K|2K|4K)/)?.[1] ?? "4K") as "1K" | "2K" | "4K";
  const face = userMessage.includes("Face Enhancement Mode: ENABLED");
  return {
    target_resolution: tier,
    upscale_factor: tier === "4K" ? 4 : 2,
    denoise_strength: face ? 0.15 : 0.32,
    controlnet_tile_weight: 0.95,
    face_enhance: face,
    texture_preservation_notes: face
      ? "Preserve pore structure and iris detail; keep facial landmarks exactly in place"
      : "Preserve global texture balance and edge separation",
    enhanced_prompt: `Ultra-detailed ${tier} render, sharp focus, fine optical depth of field${
      face ? ", lifelike eye catchlights, natural pore definition" : ""
    }`,
    negative_prompt: "blurry, smudged, plastic skin, oversharpened halo, jpeg artifacts",
  };
}

/** Marks a Video Director user message (written by `buildVideoDirectorPrompt`). */
export const VIDEO_DIRECTOR_REQUEST_MARKER = "=== VIDEO TRANSITION & FOLEY DIRECTOR TASK ===";

/**
 * The Video Director's answer (Engine 3), built from the request: it repeats the two frame indexes
 * and the duration the user message names. The trajectory is fixed (zoom in, tilt up) and the
 * motion intensity is 9, above the range of most motion presets, so callers can be tested for
 * clamping it.
 */
export function buildVideoDirectorFixture(userMessage: string): VideoDirectorOutput {
  const start = Number(userMessage.match(/\[Start Frame A\] Frame (\d)/)?.[1] ?? 1);
  const end = Number(userMessage.match(/\[End Frame B\] Frame (\d)/)?.[1] ?? 2);
  const duration = Number(userMessage.match(/Target Clip Duration: (\d+(?:\.\d+)?) seconds/)?.[1] ?? 5);
  return {
    start_frame_index: start,
    end_frame_index: end,
    duration_seconds: duration,
    camera_trajectory: { pan: "none", tilt: "up", zoom: "in", truck: "none", pedestal: "none", roll_deg: 0 },
    motion_smoothness: "ease_in_out",
    motion_intensity: 9,
    transition_narrative: `Camera leaves frame ${start}, pushes in while tilting up and settles on the composition of frame ${end}.`,
    video_prompt: `Cinematic 24fps film motion from keyframe ${start} to keyframe ${end}, fluid physical motion, photorealistic coherence`,
    foley_audio_prompt: `Low room tone, soft cloth movement and distant wind as the view travels from frame ${start} to frame ${end}`,
    negative_prompt: "jump cut, stutter, sudden morphing, glitch, frame flicker",
  };
}

/** Marks a Script Breakdown user message (written by `buildScriptBreakdownPrompt`). */
export const SCRIPT_BREAKDOWN_REQUEST_MARKER = "SCRIPT-TO-GRID BREAKDOWN REQUEST";

/** Marks a Grid Director user message for one scene of a script breakdown. */
export const SCRIPT_SCENE_REQUEST_MARKER = "*** SPECIAL MODE: SCRIPT-TO-GRID SCENE BREAKDOWN ***";

function detectStubScriptFormat(
  requestedFormat: string,
  scriptText: string
): "screenplay" | "youtube" | "commercial" {
  if (
    requestedFormat === "screenplay" ||
    requestedFormat === "youtube" ||
    requestedFormat === "commercial"
  ) {
    return requestedFormat;
  }
  if (/\b(VO:|VISUAL:|SFX:|SUPER:)/i.test(scriptText)) return "commercial";
  if (/\[(HOOK|B-ROLL|A-ROLL|CHAPTER|CTA)\]/i.test(scriptText)) return "youtube";
  return "screenplay";
}

function splitScriptSegments(scriptText: string, maxGrids: number): string[] {
  const normalized = scriptText.replace(/\r\n/g, "\n").trim();
  const byMarkers = normalized
    .split(/\n(?=(?:INT\.|EXT\.|INT\/EXT\.|SCENE\s+\d+|\[(?:HOOK|CHAPTER|CTA)\]|---))/i)
    .map((part) => part.replace(/^---+\s*/g, "").trim())
    .filter((part) => part.length > 0);

  if (byMarkers.length > 1) {
    return byMarkers.slice(0, maxGrids);
  }

  const byParagraphs = normalized
    .split(/\n\s*\n+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (byParagraphs.length > 1) {
    return byParagraphs.slice(0, maxGrids);
  }

  return [normalized];
}

export function buildScriptBreakdownFixture(userMessage: string): ScriptBreakdownOutput {
  const maxGridsRaw = Number(userMessage.match(/Max Grids:\s*(\d+)/)?.[1] ?? 3);
  const maxGrids = Math.min(6, Math.max(1, Number.isFinite(maxGridsRaw) ? maxGridsRaw : 3));
  const requestedFormat = userMessage.match(/Script Format:\s*(\w+)/)?.[1] ?? "auto";
  const scriptMatch = userMessage.match(/--- SCRIPT START ---\n([\s\S]*?)\n--- SCRIPT END ---/);
  const scriptText = scriptMatch?.[1]?.trim() || "INT. STUDIO - DAY\nA filmmaker plans sequential visual beats.";

  const detectedFormat = detectStubScriptFormat(requestedFormat, scriptText);
  const segments = splitScriptSegments(scriptText, maxGrids);

  const beatTemplates = [
    { title: "Opening Establish", camera: "24mm wide establishing, eye-level", mood: "atmospheric" },
    { title: "Subject Introduction", camera: "35mm medium wide, rule of thirds", mood: "focused" },
    { title: "First Visual Cue", camera: "50mm medium shot, subtle push-in", mood: "curious" },
    { title: "Rising Action", camera: "35mm over-the-shoulder tracking", mood: "building tension" },
    { title: "Hero Peak Beat", camera: "85mm f/1.4 hero close-up", mood: "dramatic" },
    { title: "Counter Reaction", camera: "50mm tight reaction angle", mood: "urgent" },
    { title: "Detail Insert", camera: "100mm macro prop detail", mood: "tactile" },
    { title: "Climax Shift", camera: "24mm low-angle dynamic tilt", mood: "kinetic" },
    { title: "Scene Resolution", camera: "35mm wide atmospheric outro", mood: "lingering" },
  ];

  const scenes = segments.map((segment, index) => {
    const sceneIndex = index + 1;
    const lines = segment
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    const heading = lines[0] ?? `Scene ${sceneIndex}`;
    const bodyText = lines.slice(1).join(" ") || heading;
    const shortSummary = bodyText.slice(0, 140);
    const dialogueCueBase =
      lines.find((line) => /[:"]/.test(line) && !/^(INT\.|EXT\.)/i.test(line)) ??
      bodyText.slice(0, 80);

    return {
      scene_index: sceneIndex,
      scene_title: heading.replace(/^\[|\]$/g, "").slice(0, 64) || `Scene ${sceneIndex}`,
      scene_summary: `Scene ${sceneIndex}: ${shortSummary}`,
      location_and_time: /^(INT\.|EXT\.)/i.test(heading)
        ? heading.slice(0, 80)
        : `SCENE ${sceneIndex} LOCATION - CONTINUOUS`,
      dialogue_or_vo: dialogueCueBase.slice(0, 180),
      beats: beatTemplates.map((tpl, beatIdx) => {
        const beatIndex = beatIdx + 1;
        return {
          beat_index: beatIndex,
          beat_title: `${tpl.title} (S${sceneIndex})`,
          visual_action: `Scene ${sceneIndex} beat ${beatIndex}: ${shortSummary}`,
          dialogue_cue: beatIndex === 5 || beatIndex === 1 ? dialogueCueBase.slice(0, 100) : "",
          camera_suggestion: tpl.camera,
          mood: tpl.mood,
        };
      }),
    };
  });

  return {
    script_title:
      scenes[0]?.scene_title.slice(0, 48) || "Storyboard Script Sequence",
    detected_format: detectedFormat,
    global_continuity: {
      subject_dna: "Consistent lead character with tailored hazard jacket and expressive features",
      environment_dna: "Cohesive cinematic production design linked across sequential scenes",
      lighting_and_lut: "Unified 3:1 directional key light with natural filmic contrast",
      visual_style: "Anamorphic 35mm pre-production storyboard photography",
    },
    scenes,
  };
}

export function buildScriptSceneGridFixture(userMessage: string): GridDirectorOutput {
  const scriptTitle = userMessage.match(/Script Title:\s*"([^"]*)"/)?.[1] ?? "Script Sequence";
  const sceneMatch = userMessage.match(/Scene (\d+) of (\d+):\s*"([^"]*)"/);
  const sceneIndex = Number(sceneMatch?.[1] ?? 1);
  const sceneTitle = sceneMatch?.[3] ?? `Scene ${sceneIndex}`;

  const subjectDna =
    userMessage.match(/subject_dna:\s*(.+)/)?.[1]?.trim() ??
    GRID_DIRECTOR_FIXTURE.global_style_anchor.subject_dna;
  const environmentDna =
    userMessage.match(/environment_dna:\s*(.+)/)?.[1]?.trim() ??
    GRID_DIRECTOR_FIXTURE.global_style_anchor.environment_dna;
  const lightingAndLut =
    userMessage.match(/lighting_and_lut:\s*(.+)/)?.[1]?.trim() ??
    GRID_DIRECTOR_FIXTURE.global_style_anchor.lighting_and_lut;

  const beatLines = new Map<number, { title: string; action: string; cue?: string }>();
  const beatRegex = /^- Beat (\d+) \(([^)]+)\):\s*([^|\n]+)(?:\|[^\n]*?Cue:\s*"([^"]*)")?/gm;
  for (const match of userMessage.matchAll(beatRegex)) {
    beatLines.set(Number(match[1]), {
      title: match[2].trim(),
      action: match[3].trim(),
      cue: match[4]?.trim(),
    });
  }

  return {
    global_style_anchor: {
      subject_dna: subjectDna,
      environment_dna: environmentDna,
      lighting_and_lut: lightingAndLut,
      aspect_ratio: "16:9",
    },
    frames: GRID_DIRECTOR_FIXTURE.frames.map((frame) => {
      const beat = beatLines.get(frame.frame_index);
      const beatLabel = beat ? beat.title : `Beat ${frame.frame_index}`;
      const beatAction = beat ? beat.action : frame.generation_prompt;
      const cueSuffix = beat?.cue ? ` Cue: "${beat.cue}".` : "";
      return {
        ...frame,
        shot_type: `S${sceneIndex}·B${frame.frame_index}: ${beatLabel}`,
        director_note: `${scriptTitle} — Scene ${sceneIndex} (${sceneTitle}) Beat ${frame.frame_index}: ${beatLabel}.${cueSuffix}`,
        generation_prompt: `[Script "${scriptTitle}" | Scene ${sceneIndex}: ${sceneTitle} | Beat ${frame.frame_index}: ${beatLabel}] ${beatAction}. ${frame.generation_prompt}`,
      };
    }),
  };
}
