import { z } from "zod";
import { logProviderUsage } from "@/lib/db/repositories/telemetry-repository";
import {
  StyleDna,
  StyleDnaSchema,
  StyleDnaInput,
  StyleDnaInputSchema,
  STYLE_DNA_SYSTEM_PROMPT,
  buildStyleDnaPrompt,
  GridDirectorOutput,
  GridDirectorOutputSchema,
} from "./prompts";

export type LlmProvider = "openai" | "anthropic" | "mock";

export interface StructuredCompletionOptions<T> {
  systemPrompt: string;
  userPrompt: string;
  imageUrl?: string;
  schema: z.ZodType<T, z.ZodTypeDef, unknown>;
  schemaName?: string;
  preferredProvider?: "openai" | "anthropic";
  projectId?: string | null;
  operation?: string;
  fetchFn?: typeof fetch;
  model?: string;
  temperature?: number;
  maxTokens?: number;
}

export interface StructuredCompletionResult<T> {
  data: T;
  rawJson: string;
  provider: LlmProvider;
  model: string;
  latencyMs: number;
  estimatedUsd: number;
}

/**
 * Strips markdown code blocks, extracts JSON objects/arrays, and cleans whitespace.
 */
export function cleanJsonString(text: string): string {
  let cleaned = text.trim();

  // Strip ```json ... ``` or ``` ... ```
  if (cleaned.startsWith("```")) {
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  }

  // If there is still surrounding text, attempt to find first '{' or '[' and matching end
  const firstBrace = cleaned.indexOf("{");
  const firstBracket = cleaned.indexOf("[");

  let start = -1;
  let isObject = true;

  if (firstBrace !== -1 && (firstBracket === -1 || firstBrace < firstBracket)) {
    start = firstBrace;
    isObject = true;
  } else if (firstBracket !== -1) {
    start = firstBracket;
    isObject = false;
  }

  if (start !== -1) {
    const end = isObject ? cleaned.lastIndexOf("}") : cleaned.lastIndexOf("]");
    if (end > start) {
      cleaned = cleaned.slice(start, end + 1);
    }
  }

  return cleaned.trim();
}

/**
 * Calculates estimated USD cost for OpenAI completions.
 * Default gpt-4o pricing: $2.50 / 1M prompt tokens, $10.00 / 1M completion tokens.
 */
function estimateOpenAiCost(usage?: { prompt_tokens?: number; completion_tokens?: number } | null): number {
  const promptTokens = usage?.prompt_tokens ?? 1000;
  const completionTokens = usage?.completion_tokens ?? 400;
  const cost = promptTokens * 0.0000025 + completionTokens * 0.00001;
  return Number(cost.toFixed(6));
}

/**
 * Calculates estimated USD cost for Anthropic completions.
 * Default claude-3-5-sonnet pricing: $3.00 / 1M prompt tokens, $15.00 / 1M completion tokens.
 */
function estimateAnthropicCost(usage?: { input_tokens?: number; output_tokens?: number } | null): number {
  const inputTokens = usage?.input_tokens ?? 1000;
  const outputTokens = usage?.output_tokens ?? 400;
  const cost = inputTokens * 0.000003 + outputTokens * 0.000015;
  return Number(cost.toFixed(6));
}

/**
 * Deterministic mock data generator when no live API keys are provided or MOCK_LLM=true.
 */
export function getDeterministicMockResponse<T>(
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  schemaName?: string
): T {
  if (schemaName === "StyleDna" || schema === (StyleDnaSchema as unknown as z.ZodType<T>)) {
    const mockStyleDna: StyleDna = {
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
    return schema.parse(mockStyleDna);
  }

  if (
    schemaName === "GridDirectorOutput" ||
    schema === (GridDirectorOutputSchema as unknown as z.ZodType<T>)
  ) {
    const mockGridDirector: GridDirectorOutput = {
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
    return schema.parse(mockGridDirector);
  }

  // Fallback generic parse attempt
  return schema.parse({} as unknown as T);
}

/**
 * Executes an OpenAI multimodal structured chat completion.
 */
async function callOpenAi<T>(
  options: StructuredCompletionOptions<T>,
  apiKey: string,
  fetcher: typeof fetch
): Promise<StructuredCompletionResult<T>> {
  const model = options.model || process.env.OPENAI_MODEL || "gpt-4o";
  const startTime = Date.now();

  const userContent: Array<{ type: string; text?: string; image_url?: { url: string } }> = [
    { type: "text", text: options.userPrompt },
  ];

  if (options.imageUrl) {
    userContent.push({
      type: "image_url",
      image_url: { url: options.imageUrl },
    });
  }

  const payload = {
    model,
    messages: [
      { role: "system", content: options.systemPrompt },
      { role: "user", content: userContent },
    ],
    response_format: { type: "json_object" },
    temperature: options.temperature ?? 0.2,
    max_tokens: options.maxTokens ?? 4096,
  };

  const response = await fetcher("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  const latencyMs = Date.now() - startTime;

  if (!response.ok) {
    const errorBody = await response.text();
    throw new Error(`OpenAI HTTP ${response.status}: ${errorBody}`);
  }

  const responseJson = await response.json();
  const rawText = responseJson?.choices?.[0]?.message?.content;

  if (!rawText) {
    throw new Error("OpenAI returned empty message content");
  }

  const rawJson = cleanJsonString(rawText);
  const parsedData = JSON.parse(rawJson);
  const validated = options.schema.parse(parsedData);
  const estimatedUsd = estimateOpenAiCost(responseJson?.usage);

  return {
    data: validated,
    rawJson,
    provider: "openai",
    model,
    latencyMs,
    estimatedUsd,
  };
}

/**
 * Executes an Anthropic multimodal structured message completion.
 */
async function callAnthropic<T>(
  options: StructuredCompletionOptions<T>,
  apiKey: string,
  fetcher: typeof fetch
): Promise<StructuredCompletionResult<T>> {
  const model = options.model || process.env.ANTHROPIC_MODEL || "claude-3-5-sonnet-20241022";
  const startTime = Date.now();

  const userContent: Array<
    | { type: "text"; text: string }
    | { type: "image"; source: { type: "base64"; media_type: string; data: string } | { type: "url"; url: string } }
  > = [];

  if (options.imageUrl) {
    if (options.imageUrl.startsWith("data:")) {
      const match = options.imageUrl.match(/^data:([^;]+);base64,(.+)$/s);
      if (match) {
        userContent.push({
          type: "image",
          source: {
            type: "base64",
            media_type: match[1],
            data: match[2],
          },
        });
      } else {
        userContent.push({
          type: "image",
          source: {
            type: "url",
            url: options.imageUrl,
          },
        });
      }
    } else {
      userContent.push({
        type: "image",
        source: {
          type: "url",
          url: options.imageUrl,
        },
      });
    }
  }

  userContent.push({
    type: "text",
    text: `${options.userPrompt}\n\nIMPORTANT: Output ONLY the strict JSON object with no preamble, markdown fences, or markdown comments.`,
  });

  const payload = {
    model,
    max_tokens: options.maxTokens ?? 4096,
    system: options.systemPrompt,
    messages: [{ role: "user", content: userContent }],
    temperature: options.temperature ?? 0.2,
  };

  const response = await fetcher("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  const latencyMs = Date.now() - startTime;

  if (!response.ok) {
    const errorBody = await response.text();
    throw new Error(`Anthropic HTTP ${response.status}: ${errorBody}`);
  }

  const responseJson = await response.json();
  const rawText = responseJson?.content?.[0]?.text;

  if (!rawText) {
    throw new Error("Anthropic returned empty message content");
  }

  const rawJson = cleanJsonString(rawText);
  const parsedData = JSON.parse(rawJson);
  const validated = options.schema.parse(parsedData);
  const estimatedUsd = estimateAnthropicCost(responseJson?.usage);

  return {
    data: validated,
    rawJson,
    provider: "anthropic",
    model,
    latencyMs,
    estimatedUsd,
  };
}

/**
 * Universal Structured Completion with Automatic Failover:
 * Primary: OpenAI (`gpt-4o`) -> Fallback: Anthropic (`claude-3-5-sonnet-20241022`)
 * Fully logs telemetry and handles multimodal base64 / URL payloads.
 */
export async function generateStructuredCompletion<T>(
  options: StructuredCompletionOptions<T>
): Promise<StructuredCompletionResult<T>> {
  const fetcher = options.fetchFn || fetch;
  const operation = options.operation || "structured_llm";
  const openAiKey = process.env.OPENAI_API_KEY;
  const anthropicKey = process.env.ANTHROPIC_API_KEY;

  const providerOrder: Array<"openai" | "anthropic"> =
    options.preferredProvider === "anthropic" ? ["anthropic", "openai"] : ["openai", "anthropic"];

  const errors: string[] = [];

  for (const provider of providerOrder) {
    if (provider === "openai" && openAiKey) {
      try {
        const result = await callOpenAi(options, openAiKey, fetcher);
        try {
          await logProviderUsage({
            projectId: options.projectId,
            operation,
            provider: "openai",
            latencyMs: result.latencyMs,
            estimatedUsd: result.estimatedUsd,
            success: true,
          });
        } catch {
          // Non-fatal telemetry error
        }
        return result;
      } catch (err: unknown) {
        const errorMsg = err instanceof Error ? err.message : String(err);
        errors.push(`OpenAI: ${errorMsg}`);
        try {
          await logProviderUsage({
            projectId: options.projectId,
            operation,
            provider: "openai",
            latencyMs: 100,
            estimatedUsd: 0,
            success: false,
          });
        } catch {
          // Non-fatal
        }
      }
    } else if (provider === "anthropic" && anthropicKey) {
      try {
        const result = await callAnthropic(options, anthropicKey, fetcher);
        try {
          await logProviderUsage({
            projectId: options.projectId,
            operation,
            provider: "anthropic",
            latencyMs: result.latencyMs,
            estimatedUsd: result.estimatedUsd,
            success: true,
          });
        } catch {
          // Non-fatal telemetry error
        }
        return result;
      } catch (err: unknown) {
        const errorMsg = err instanceof Error ? err.message : String(err);
        errors.push(`Anthropic: ${errorMsg}`);
        try {
          await logProviderUsage({
            projectId: options.projectId,
            operation,
            provider: "anthropic",
            latencyMs: 100,
            estimatedUsd: 0,
            success: false,
          });
        } catch {
          // Non-fatal
        }
      }
    }
  }

  // If live providers failed or were not configured:
  const isMockAllowed =
    process.env.MOCK_LLM === "true" ||
    (process.env.NODE_ENV === "test" && !openAiKey && !anthropicKey);

  if (isMockAllowed) {
    const mockData = getDeterministicMockResponse(options.schema, options.schemaName);
    const mockJson = JSON.stringify(mockData, null, 2);
    try {
      await logProviderUsage({
        projectId: options.projectId,
        operation,
        provider: "mock",
        latencyMs: 15,
        estimatedUsd: 0.0001,
        success: true,
      });
    } catch {
      // Non-fatal
    }

    return {
      data: mockData as T,
      rawJson: mockJson,
      provider: "mock",
      model: "mock-director-v2",
      latencyMs: 15,
      estimatedUsd: 0.0001,
    };
  }

  throw new Error(
    `All LLM providers failed or no API keys configured. Errors: [${errors.join("; ") || "Missing OPENAI_API_KEY or ANTHROPIC_API_KEY"}]`
  );
}

/**
 * Extracts comprehensive visual Style DNA and 5-swatch palette from reference imagery.
 */
export async function extractStyleDna(
  input: StyleDnaInput,
  options?: {
    projectId?: string | null;
    preferredProvider?: "openai" | "anthropic";
    fetchFn?: typeof fetch;
    model?: string;
  }
): Promise<StructuredCompletionResult<StyleDna>> {
  const validatedInput = StyleDnaInputSchema.parse(input);

  return generateStructuredCompletion<StyleDna>({
    systemPrompt: STYLE_DNA_SYSTEM_PROMPT,
    userPrompt: buildStyleDnaPrompt(validatedInput),
    imageUrl: validatedInput.imageUrl,
    schema: StyleDnaSchema,
    schemaName: "StyleDna",
    preferredProvider: options?.preferredProvider,
    projectId: options?.projectId ?? validatedInput.projectId ?? null,
    operation: "style_dna",
    fetchFn: options?.fetchFn,
    model: options?.model,
  });
}
