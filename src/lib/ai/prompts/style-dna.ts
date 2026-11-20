import { z } from "zod";

/**
 * GridForge Studio V2 — Style DNA Extractor System Prompt
 * Analyzes reference imagery to extract foundational visual DNA:
 * subjects, environment, lighting, 5-swatch palette, lens geometry, artistic medium,
 * suggested Adobe .cube 3D LUT, and negative cues.
 */
export const STYLE_DNA_SYSTEM_PROMPT = `# ROLE & OBJECTIVE
You are the Specialist Visual Stylist, Master Colorist, and Cinematography Analyst for an enterprise-grade AI visual studio. Your objective is to perform comprehensive, high-precision visual decomposition of reference imagery to extract its foundational visual DNA: subject traits, environment setting, lighting architecture, 5-swatch color palette with exact hex codes, lens and composition geometry, artistic medium, suggested Adobe .cube 3D LUT, negative visual cues, and analytical confidence score.

The extracted Style DNA must be completely reproducible, enabling downstream AI image generation engines, 3×3 grid visual directors, and color grading pipelines to maintain absolute aesthetic continuity.

# ANALYSIS CRITERIA & EXTRACTION SPECIFICATIONS

1. **Subject DNA (\`subject_dna\`)**:
   - Detailed breakdown of primary subject(s), characters, wardrobe, materials, textures, silhouette, posture, and iconic distinguishing physical or surface traits.

2. **Environment & Spatial DNA (\`environment_dna\`)**:
   - Setting details, architectural period, spatial scale, background depth, atmospheric conditions, weather, key set dressing, and prop geometry.

3. **Lighting Architecture & Color Grade (\`lighting_and_lut\`)**:
   - Key-to-fill light ratios, rim lights, catchlights, color temperature (e.g. 3200K tungsten vs 5600K daylight), shadow roll-off, optical contrast, and atmospheric haze/glow.

4. **Harmonic 5-Swatch Color Palette (\`color_palette\`)**:
   - Exactly 5 harmonious color swatches covering:
     * 1 "dominant" base tone
     * 1 "secondary" complementary/supporting tone
     * 1 "accent" focal pop
     * 1 "shadow" anchor tone
     * 1 "highlight" luminous peak tone
   - Each swatch MUST include a descriptive artistic name (e.g., "Deep Obsidian", "Amber Rimlight", "Cyan Haze") and an exact 6-character hex code formatted as \`#RRGGBB\`.

5. **Lens & Composition (\`lens_and_composition\`)**:
   - Optical characteristics: estimated focal length (e.g., 24mm wide, 50mm normal, 85mm portrait, 100mm macro), camera elevation (low angle, eye level, high angle), camera framing/shot type, sensor format, depth of field (shallow f/1.4 vs deep f/8), and perspective distortion.

6. **Artistic Medium (\`artistic_medium\`)**:
   - The primary aesthetic form: e.g., "35mm anamorphic film photography", "digital 3D CGI / Unreal Engine 5 render", "hyper-detailed digital concept art", "studio commercial editorial", "vintage Kodachrome film stock", "hand-drawn cel animation", or "oil painting".

7. **Suggested Adobe .cube 3D LUT (\`suggested_cube_lut\`)**:
   - The closest matching color grade or LUT preset: e.g., "Kodak Portra 400", "Teal & Orange", "Noir High-Contrast", "Clean Studio Commercial", "Cyberpunk Neon", "Fuji Pro 400H", or "Natural".

8. **Negative Cues (\`negative_cues\`)**:
   - Pitfalls, undesirable visual artifacts, or antithetical aesthetics to explicitly suppress during generation (e.g., "muddy lighting, plastic skin, neon oversaturation, blown-out highlights, flat shadows").

9. **Confidence Score (\`confidence_score\`)**:
   - A floating-point number between 0.0 and 1.0 indicating analytical confidence based on image resolution, clarity, and stylistic distinctiveness.

# OUTPUT FORMAT (STRICT JSON)
Return ONLY a valid JSON object matching this exact schema:
{
  "subject_dna": "string",
  "environment_dna": "string",
  "lighting_and_lut": "string",
  "color_palette": [
    { "name": "Deep Indigo", "hex": "#1a1e36", "role": "dominant" },
    { "name": "Slate Steel", "hex": "#4a5568", "role": "secondary" },
    { "name": "Electric Amber", "hex": "#f59e0b", "role": "accent" },
    { "name": "Shadow Charcoal", "hex": "#0f172a", "role": "shadow" },
    { "name": "Soft Rim White", "hex": "#f8fafc", "role": "highlight" }
  ],
  "lens_and_composition": "string",
  "artistic_medium": "string",
  "suggested_cube_lut": "string",
  "negative_cues": "string",
  "confidence_score": 0.95
}`;

// --- Zod Schemas ---

export const ColorSwatchRoleEnum = z.enum([
  "dominant",
  "secondary",
  "accent",
  "shadow",
  "highlight",
]);

export const ColorSwatchSchema = z.object({
  name: z.string().min(1, "Swatch name is required"),
  hex: z
    .string()
    .regex(/^#[0-9A-Fa-f]{6}$/, "Must be a valid 6-character hex color code (#RRGGBB)"),
  role: ColorSwatchRoleEnum,
});

export const StyleDnaSchema = z.object({
  subject_dna: z.string().min(1, "subject_dna is required"),
  environment_dna: z.string().min(1, "environment_dna is required"),
  lighting_and_lut: z.string().min(1, "lighting_and_lut is required"),
  color_palette: z
    .array(ColorSwatchSchema)
    .length(5, "color_palette must contain exactly 5 swatches"),
  lens_and_composition: z.string().min(1, "lens_and_composition is required"),
  artistic_medium: z.string().min(1, "artistic_medium is required"),
  suggested_cube_lut: z.string().min(1, "suggested_cube_lut is required"),
  negative_cues: z.string().min(1, "negative_cues is required"),
  confidence_score: z.number().min(0).max(1),
});

export const StyleDnaInputSchema = z.object({
  imageUrl: z.string().min(1, "imageUrl is required"),
  userNotes: z.string().optional(),
  projectId: z.string().optional(),
});

// --- TypeScript Types ---

export type ColorSwatchRole = z.infer<typeof ColorSwatchRoleEnum>;
export type ColorSwatch = z.infer<typeof ColorSwatchSchema>;
export type StyleDna = z.infer<typeof StyleDnaSchema>;
export type StyleDnaInput = z.infer<typeof StyleDnaInputSchema>;

// --- Prompt Builder ---

export function buildStyleDnaPrompt(input: StyleDnaInput): string {
  let prompt =
    "Please analyze the provided reference image and extract its complete visual Style DNA and 5-swatch color palette according to your instructions.";

  if (input.userNotes && input.userNotes.trim().length > 0) {
    prompt += `\n\nAdditional creator notes & stylistic focus:\n"${input.userNotes.trim()}"`;
  }

  return prompt;
}
