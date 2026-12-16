import { z } from "zod";

export const ScriptFormatEnum = z.enum(["auto", "screenplay", "youtube", "commercial"]);
export type ScriptFormat = z.infer<typeof ScriptFormatEnum>;

export const DetectedScriptFormatEnum = z.enum(["screenplay", "youtube", "commercial"]);
export type DetectedScriptFormat = z.infer<typeof DetectedScriptFormatEnum>;

export const SCRIPT_BREAKDOWN_REQUEST_MARKER = "SCRIPT-TO-GRID BREAKDOWN REQUEST";
export const SCRIPT_SCENE_REQUEST_MARKER = "*** SPECIAL MODE: SCRIPT-TO-GRID SCENE BREAKDOWN ***";

export const ScriptBeatSchema = z.object({
  beat_index: z.number().int().min(1).max(9),
  beat_title: z.string().min(1, "Beat title is required"),
  visual_action: z.string().min(1, "Visual action is required"),
  dialogue_cue: z.string().default(""),
  camera_suggestion: z.string().min(1, "Camera suggestion is required"),
  mood: z.string().min(1, "Mood is required"),
});
export type ScriptBeat = z.infer<typeof ScriptBeatSchema>;

export const ScriptSceneBreakdownSchema = z
  .object({
    scene_index: z.number().int().min(1).max(6),
    scene_title: z.string().min(1, "Scene title is required"),
    scene_summary: z.string().min(1, "Scene summary is required"),
    location_and_time: z.string().min(1, "Location and time is required"),
    dialogue_or_vo: z.string().default(""),
    beats: z.array(ScriptBeatSchema).length(9, "Each scene must contain exactly 9 beats"),
  })
  .superRefine((scene, ctx) => {
    const seen = new Set<number>();
    for (const beat of scene.beats) {
      if (seen.has(beat.beat_index)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["beats"],
          message: `Duplicate beat_index ${beat.beat_index} in scene ${scene.scene_index}`,
        });
      }
      seen.add(beat.beat_index);
    }
  });
export type ScriptSceneBreakdown = z.infer<typeof ScriptSceneBreakdownSchema>;

export const ScriptGlobalContinuitySchema = z.object({
  subject_dna: z.string().min(1, "subject_dna is required"),
  environment_dna: z.string().min(1, "environment_dna is required"),
  lighting_and_lut: z.string().min(1, "lighting_and_lut is required"),
  visual_style: z.string().min(1, "visual_style is required"),
});
export type ScriptGlobalContinuity = z.infer<typeof ScriptGlobalContinuitySchema>;

export const ScriptBreakdownOutputSchema = z
  .object({
    script_title: z.string().min(1, "script_title is required"),
    detected_format: DetectedScriptFormatEnum,
    global_continuity: ScriptGlobalContinuitySchema,
    scenes: z
      .array(ScriptSceneBreakdownSchema)
      .min(1, "At least 1 scene is required")
      .max(6, "At most 6 scenes are allowed"),
  })
  .superRefine((output, ctx) => {
    const seen = new Set<number>();
    for (const scene of output.scenes) {
      if (seen.has(scene.scene_index)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["scenes"],
          message: `Duplicate scene_index ${scene.scene_index}`,
        });
      }
      seen.add(scene.scene_index);
    }
    const sorted = [...seen].sort((a, b) => a - b);
    for (let i = 0; i < sorted.length; i++) {
      if (sorted[i] !== i + 1) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["scenes"],
          message: "Scene indexes must be sequential starting at 1",
        });
        break;
      }
    }
  });
export type ScriptBreakdownOutput = z.infer<typeof ScriptBreakdownOutputSchema>;

export const SCRIPT_BREAKDOWN_SYSTEM_PROMPT = `# ROLE & OBJECTIVE
You are a Narrative Script Supervisor & Storyboard Breakdown Engine for an AI pre-production platform. Your job is to parse raw creative scripts into sequential 9-beat visual scenes ready to feed into 3×3 storyboard grids while preserving strict subject, wardrobe, prop, and visual style continuity across every scene.

# SUPPORTED SCRIPT FORMATS
1. **"screenplay"**: Standard screenplay headings (\`INT.\`, \`EXT.\`), scene action lines, parentheticals, and character dialogue.
2. **"youtube"**: Creator video scripts with markers like \`[HOOK]\`, \`[B-ROLL]\`, \`[CHAPTER]\`, \`[A-ROLL]\`, \`[CTA]\`, and spoken narration.
3. **"commercial"**: Ad spot and voiceover scripts with cues like \`VO:\`, \`SFX:\`, \`VISUAL:\`, \`SUPER:\`, and product callouts.

When \`script_format\` is \`"auto"\`, infer the closest matching format from \`"screenplay"\`, \`"youtube"\`, or \`"commercial"\` and return it in \`detected_format\`.

# DECOMPOSITION RULES
1. **Sequential Scene Segmentation:** Break the script into 1 to \`max_grids\` chronological scenes (\`scene_index\` 1..N). Never exceed \`max_grids\`. Group very short beat clusters together so every scene sustains a complete 9-beat visual arc.
2. **Exact 9-Beat Grid Mapping:** Every scene MUST contain exactly 9 chronological visual beats (\`beat_index\` 1..9) that map naturally onto a 3×3 storyboard sequence (Setup → Escalation → Payoff / Transition).
3. **Cross-Scene Continuity Lock:** Establish a unified \`global_continuity\` descriptor (\`subject_dna\`, \`environment_dna\`, \`lighting_and_lut\`, \`visual_style\`) anchored to any supplied Asset Locker tokens and color LUT so Scene 1 through Scene N look like they belong to the same production.
4. **Actionable Visual Beats:** Each beat must specify \`visual_action\` (clear physical blocking), \`dialogue_cue\` (exact line or VO snippet for that beat, or empty string if silent), \`camera_suggestion\` (focal length, framing, angle), and \`mood\`.

# OUTPUT FORMAT (STRICT JSON)
Return ONLY a valid JSON object matching this exact schema:
{
  "script_title": "Short evocative title derived from the script",
  "detected_format": "screenplay",
  "global_continuity": {
    "subject_dna": "Locked description of recurring characters, wardrobe, and hero props",
    "environment_dna": "Locked architectural, world, and color palette context",
    "lighting_and_lut": "Cohesive lighting motivation and color LUT treatment",
    "visual_style": "Film stock, lens family, and directorial tone"
  },
  "scenes": [
    {
      "scene_index": 1,
      "scene_title": "Short scene heading",
      "scene_summary": "One-to-two sentence visual summary of the scene arc",
      "location_and_time": "INT. OBSERVATORY LAB - NIGHT",
      "dialogue_or_vo": "Combined key dialogue or voiceover lines for this scene",
      "beats": [
        {
          "beat_index": 1,
          "beat_title": "Establishing Reveal",
          "visual_action": "Camera sweeps across rain-streaked glass revealing the protagonist at the console",
          "dialogue_cue": "We only have one window before the signal drops.",
          "camera_suggestion": "24mm wide establishing shot, eye-level slow dolly-in",
          "mood": "tense anticipation"
        }
      ]
    }
  ]
}`;

export interface ScriptBreakdownAssetToken {
  name: string;
  type: string;
  visual_dna: string;
  trigger_token?: string;
}

export interface ScriptBreakdownPromptInput {
  scriptText: string;
  scriptFormat: ScriptFormat;
  maxGrids: number;
  workflowPreset: string;
  aspectRatio: string;
  colorLut: string;
  assetLockerTokens?: ScriptBreakdownAssetToken[];
}

export function buildScriptBreakdownPrompt(input: ScriptBreakdownPromptInput): string {
  const lines: string[] = [
    `=== ${SCRIPT_BREAKDOWN_REQUEST_MARKER} ===`,
    `Script Format: ${input.scriptFormat}`,
    `Max Grids: ${input.maxGrids}`,
    `Workflow Preset: ${input.workflowPreset}`,
    `Aspect Ratio: ${input.aspectRatio}`,
    `Color LUT: ${input.colorLut}`,
  ];

  if (input.assetLockerTokens && input.assetLockerTokens.length > 0) {
    lines.push("\nPersistent Asset Locker Tokens (Keep across all scenes):");
    for (const [idx, token] of input.assetLockerTokens.entries()) {
      lines.push(
        `[Token ${idx + 1}] Name: "${token.name}", Type: ${token.type}, Trigger: "${
          token.trigger_token || token.name
        }"\n  Visual DNA: ${token.visual_dna}`
      );
    }
  }

  lines.push("\n--- SCRIPT START ---");
  lines.push(input.scriptText.trim());
  lines.push("--- SCRIPT END ---");
  lines.push(
    `\nINSTRUCTION: Break this script into 1 to ${input.maxGrids} sequential scenes, each with exactly 9 chronological visual beats ready for 3×3 storyboard generation.`
  );

  return lines.join("\n");
}
