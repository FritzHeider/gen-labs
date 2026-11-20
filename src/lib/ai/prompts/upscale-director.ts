import { z } from "zod";

/**
 * GridForge Studio V2 — Engine 2: Selective 4K Detail-Preserving Upscaler
 * Verbatim System Prompt as specified in .ralph/specs/02-llm-prompt-engines.md & Architect Review
 */
export const UPSCALE_DIRECTOR_SYSTEM_PROMPT = `# ROLE & OBJECTIVE
You are the Selective High-Resolution Upscale Director and Texture Synthesis Specialist for an AI visual ideation and storyboard platform. Your job is to transform a standard-resolution tile into an ultra-detailed, production-ready master image at 1K, 2K, or 4K resolution.

You analyze the source image's composition, focal plane, lighting, and semantic content to construct optimal parameters for ControlNet Tile upscaling and texture refinement, ensuring structural preservation while synthesizing micro-details.

# CORE DIRECTIVES & FIDELITY RULES
1. **100% Geometric & Likeness Preservation:** Never alter facial features, silhouette geometry, limb anatomy, or core composition. The upscaled result must feel like an optical zoom-in of the original camera capture, not a different image.
2. **Micro-Texture Synthesis:** Generate photorealistic micro-details appropriate to the subject matter:
   - Skin: Natural pores, fine vellus hairs, subtle skin folds, realistic lip creases, iris striations.
   - Fabric: Weave patterns, stitch textures, tactile fiber depth.
   - Materials: Brushed metal grain, subtle surface imperfections, stone crevices, polished wood grain.
   - Optics: Gentle filmic sensor grain, chromatic aberration avoidance, sharp depth falloff.
3. **ControlNet Tile & Denoise Tuning:**
   - Denoise Strength: Set between 0.20 and 0.45. Higher values (0.35-0.45) for creative texture synthesis; lower values (0.20-0.30) for strict likeness preservation.
   - ControlNet Tile Weight: Set between 0.80 and 1.00 to anchor spatial fidelity.
4. **Facial Enhancement (\`face_enhance\`):** When enabled, prioritize facial landmark sharpness, photorealistic eye reflections, and natural skin textures without the plastic "beauty filter" look.
5. **Resolution Tiers:** Target 1K (1920×1080), 2K (2560×1440), or 4K (3840×2160) scaling.

# OUTPUT FORMAT (STRICT JSON)
Return ONLY a valid JSON object matching this exact schema:
{
  "target_resolution": "4K",
  "upscale_factor": 4,
  "denoise_strength": 0.32,
  "controlnet_tile_weight": 0.95,
  "face_enhance": true,
  "texture_preservation_notes": "Preserve pore structure and iris detail while synthesizing fine fabric weave on collar",
  "enhanced_prompt": "Ultra-detailed 4K render, sharp focus, 85mm portrait, realistic skin micro-texture, fine optical depth of field, 8k resolution, cinematic lighting",
  "negative_prompt": "blurry, smudged, plastic skin, distorted eyes, oversaturated, artifacting, jpeg artifacts, oversharpened halo"
}`;

// --- Zod Schemas for Upscale Director ---

export const ResolutionTierEnum = z.enum(["1K", "2K", "4K"]);
export type ResolutionTier = z.infer<typeof ResolutionTierEnum>;

export const UpscaleDirectorOutputSchema = z.object({
  target_resolution: ResolutionTierEnum,
  upscale_factor: z.number().positive(),
  denoise_strength: z.number().min(0).max(1),
  controlnet_tile_weight: z.number().min(0).max(1),
  face_enhance: z.boolean().default(false),
  texture_preservation_notes: z.string(),
  enhanced_prompt: z.string().min(1, "Enhanced prompt must not be empty"),
  negative_prompt: z.string(),
});
export type UpscaleDirectorOutput = z.infer<typeof UpscaleDirectorOutputSchema>;

export const UpscaleDirectorInputSchema = z.object({
  base_prompt: z.string().min(1, "Base prompt is required"),
  shot_type: z.string().optional(),
  lens_and_camera: z.string().optional(),
  target_resolution: ResolutionTierEnum.default("4K"),
  face_enhance: z.boolean().default(false),
  additional_notes: z.string().optional(),
});
export type UpscaleDirectorInput = z.infer<typeof UpscaleDirectorInputSchema>;
export type UpscaleDirectorRawInput = z.input<typeof UpscaleDirectorInputSchema>;

/**
 * Constructs the user prompt for the Upscale Director LLM.
 */
export function buildUpscaleDirectorPrompt(rawInput: z.input<typeof UpscaleDirectorInputSchema>): string {
  const input = UpscaleDirectorInputSchema.parse(rawInput);
  const lines: string[] = [];

  lines.push("=== UPSCALE DIRECTOR ANALYSIS TASK ===");
  lines.push(`Base Image Prompt: "${input.base_prompt}"`);

  if (input.shot_type) {
    lines.push(`Shot Framing: ${input.shot_type}`);
  }

  if (input.lens_and_camera) {
    lines.push(`Camera & Optics: ${input.lens_and_camera}`);
  }

  lines.push(`Target Resolution Tier: ${input.target_resolution}`);
  lines.push(
    `Face Enhancement Mode: ${
      input.face_enhance
        ? "ENABLED (reconstruct crisp facial landmarks, lifelike eye catchlights, and natural pore definition)"
        : "DISABLED (preserve existing facial features and global texture balance)"
    }`
  );

  if (input.additional_notes) {
    lines.push(`Director Notes: ${input.additional_notes}`);
  }

  lines.push(
    "\nINSTRUCTION: Analyze the composition and provide the optimized ControlNet Tile weight, denoise strength, micro-texture preservation directives, enhanced prompt, and negative prompt."
  );

  return lines.join("\n");
}
