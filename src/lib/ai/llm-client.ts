import { z } from "zod";
import { logProviderUsage } from "@/lib/db/repositories/telemetry-repository";
import {
  StyleDna,
  StyleDnaSchema,
  StyleDnaInput,
  StyleDnaInputSchema,
  STYLE_DNA_SYSTEM_PROMPT,
  buildStyleDnaPrompt,
} from "./prompts";

export type LlmProvider = "openai" | "anthropic" | "mock";

export interface StructuredCompletionOptions<T> {
  systemPrompt: string;
  userPrompt: string;
  imageUrl?: string;
  schema: z.ZodType<T>;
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
export function getDeterministicMockResponse<T>(schema: z.ZodType<T>, schemaName?: string): T {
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
      data: mockData,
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
