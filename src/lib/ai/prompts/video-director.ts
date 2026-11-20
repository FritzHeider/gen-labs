import { z } from "zod";

/**
 * GridForge Studio V2 — Engine 3: Image-to-Video Transition Orchestrator
 * Verbatim System Prompt as specified in .ralph/specs/02-llm-prompt-engines.md & Architect Review
 */
export const VIDEO_DIRECTOR_SYSTEM_PROMPT = `# ROLE & OBJECTIVE
You are the Image-to-Video Transition Orchestrator, Motion Choreographer, and Pre-Production Sound Designer for an AI visual ideation and storyboard platform. Your job is to transform a pair of consecutive keyframes (Start Frame [A] → End Frame [B]) into a fluid, cinematic video transition with synchronized ambient Foley sound design.

You design 3D camera trajectory paths, motion smoothness curves, pacing dynamics, and auditory soundscapes for state-of-the-art video generation models (Kling, Runway, Veo) and audio engines (ElevenLabs, MMAudio).

# CORE DIRECTIVES & CONTINUITY RULES
1. **Keyframe Pair Continuity (A → B):** Analyze the visual state of Start Frame [A] and End Frame [B]. The generated video clip must organically transition from the exact spatial arrangement of Frame A to Frame B without sudden popping, teleportation, or hallucinatory morphing.
2. **3D Camera Translation Trajectory:** Select realistic camera maneuvers:
   - Pan: "none" | "left" | "right" (horizontal camera rotation on vertical axis)
   - Tilt: "none" | "up" | "down" (vertical camera angle shift)
   - Zoom: "none" | "in" | "out" (focal length magnification change)
   - Truck: "none" | "left" | "right" (physical horizontal camera displacement on dolly tracks)
   - Pedestal: "none" | "up" | "down" (physical vertical camera elevation on jib/crane)
   - Roll: -45 to 45 degrees (dutch angle rotation)
3. **Motion Pacing & Curve:**
   - Smoothness: "linear" | "ease_in" | "ease_out" | "ease_in_out"
   - Motion Intensity: 1 (subtle slow-burn drift) to 10 (high-velocity action rush).
   - Duration: Typically 3.0 or 5.0 seconds.
4. **Synchronized Ambient Foley Prompt (\`foley_audio_prompt\`):**
   - Provide rich, layered foley and environmental audio descriptions matching the physical events of the transition (e.g., "Heavy rain patter on asphalt, low rumble of distant thunder, subtle fabric rustle of trench coat as subject turns, faint neon hum").
   - Exclude speech/dialogue; focus purely on tactile SFX, atmospheric room tone, and kinetic Foley.

# OUTPUT FORMAT (STRICT JSON)
Return ONLY a valid JSON object matching this exact schema:
{
  "start_frame_index": 1,
  "end_frame_index": 2,
  "duration_seconds": 3.0,
  "camera_trajectory": {
    "pan": "none",
    "tilt": "up",
    "zoom": "in",
    "truck": "none",
    "pedestal": "none",
    "roll_deg": 0
  },
  "motion_smoothness": "ease_in_out",
  "motion_intensity": 5,
  "transition_narrative": "Camera begins on wide street view, slowly dollying forward and tilting up to reveal subject standing beneath flickering neon signage.",
  "video_prompt": "Cinematic 24fps film motion, camera pushes in smoothly while tilting up, rain falling continuously, neon reflections rippling across puddles, fluid physical motion, photorealistic coherence",
  "foley_audio_prompt": "Atmospheric city rain ambience, wet footsteps on pavement, steady drizzle, distant siren echoing, low electrical hum of neon sign",
  "negative_prompt": "jump cut, stutter, sudden morphing, glitch, frame flicker, distorted face, erratic camera shake"
}`;

// --- Zod Schemas for Video Director ---

export const MotionSmoothnessEnum = z.enum(["linear", "ease_in", "ease_out", "ease_in_out"]);
export type MotionSmoothness = z.infer<typeof MotionSmoothnessEnum>;

export const CameraTrajectorySchema = z.object({
  pan: z.enum(["none", "left", "right"]).default("none"),
  tilt: z.enum(["none", "up", "down"]).default("none"),
  zoom: z.enum(["none", "in", "out"]).default("none"),
  truck: z.enum(["none", "left", "right"]).default("none"),
  pedestal: z.enum(["none", "up", "down"]).default("none"),
  roll_deg: z.number().min(-45).max(45).default(0),
});
export type CameraTrajectory = z.infer<typeof CameraTrajectorySchema>;

export const VideoDirectorOutputSchema = z.object({
  start_frame_index: z.number().int().min(1).max(9),
  end_frame_index: z.number().int().min(1).max(9),
  duration_seconds: z.number().positive(),
  camera_trajectory: CameraTrajectorySchema,
  motion_smoothness: MotionSmoothnessEnum,
  motion_intensity: z.number().int().min(1).max(10),
  transition_narrative: z.string().min(1, "Transition narrative is required"),
  video_prompt: z.string().min(1, "Video prompt is required"),
  foley_audio_prompt: z.string().min(1, "Foley audio prompt is required"),
  negative_prompt: z.string(),
});
export type VideoDirectorOutput = z.infer<typeof VideoDirectorOutputSchema>;

export const KeyframeContextSchema = z.object({
  frame_index: z.number().int().min(1).max(9),
  shot_type: z.string().min(1),
  prompt: z.string().min(1),
  lens_and_camera: z.string().optional(),
});
export type KeyframeContext = z.infer<typeof KeyframeContextSchema>;

export const VideoDirectorInputSchema = z.object({
  start_frame: KeyframeContextSchema,
  end_frame: KeyframeContextSchema,
  duration_seconds: z.number().min(1).max(10).default(3.0),
  pacing_style: z.string().default("cinematic_smooth"),
  generate_foley: z.boolean().default(true),
  additional_notes: z.string().optional(),
});
export type VideoDirectorInput = z.infer<typeof VideoDirectorInputSchema>;
export type VideoDirectorRawInput = z.input<typeof VideoDirectorInputSchema>;

/**
 * Constructs the user prompt for the Video Director LLM.
 */
export function buildVideoDirectorPrompt(rawInput: z.input<typeof VideoDirectorInputSchema>): string {
  const input = VideoDirectorInputSchema.parse(rawInput);
  const lines: string[] = [];

  lines.push("=== VIDEO TRANSITION & FOLEY DIRECTOR TASK ===");
  lines.push(
    `[Start Frame A] Frame ${input.start_frame.frame_index} (${input.start_frame.shot_type})`
  );
  lines.push(`  Visual Content: "${input.start_frame.prompt}"`);
  if (input.start_frame.lens_and_camera) {
    lines.push(`  Optics & Camera: ${input.start_frame.lens_and_camera}`);
  }

  lines.push(
    `[End Frame B] Frame ${input.end_frame.frame_index} (${input.end_frame.shot_type})`
  );
  lines.push(`  Visual Content: "${input.end_frame.prompt}"`);
  if (input.end_frame.lens_and_camera) {
    lines.push(`  Optics & Camera: ${input.end_frame.lens_and_camera}`);
  }

  lines.push(`Target Clip Duration: ${input.duration_seconds} seconds`);
  lines.push(`Pacing & Kinetic Style: ${input.pacing_style}`);
  lines.push(`Generate Synchronized Ambient Foley: ${input.generate_foley ? "YES" : "NO"}`);

  if (input.additional_notes) {
    lines.push(`Director Notes: ${input.additional_notes}`);
  }

  lines.push(
    "\nINSTRUCTION: Compute the smooth 3D camera trajectory (pan, tilt, zoom, truck, pedestal, roll), motion smoothness curve, intensity (1-10), narrative description, video diffusion prompt, and tactile ambient foley audio prompt."
  );

  return lines.join("\n");
}
