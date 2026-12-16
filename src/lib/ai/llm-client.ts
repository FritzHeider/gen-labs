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
import { getProviderBaseUrl } from "./endpoints";
import { getLlmTimeoutMs, withDeadline } from "./deadline";
import {
  AIProviderEndpointError,
  AIProviderNotConfiguredError,
  LlmProvidersFailedError,
  LlmRequestTimeoutError,
} from "./errors";

export type LlmProvider = "openai" | "anthropic";

export interface StructuredCompletionOptions<T> {
  systemPrompt: string;
  userPrompt: string;
  imageUrl?: string;
  schema: z.ZodType<T, z.ZodTypeDef, unknown>;
  schemaName?: string;
  preferredProvider?: "openai" | "anthropic";
  projectId?: string | null;
  gridId?: string | null;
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
  usageLogIds?: string[];
}

/** What one provider attempt yields; the caller adds the measured latency. */
type ProviderAttemptResult<T> = Omit<StructuredCompletionResult<T>, "latencyMs">;

/**
 * A provider answered 2xx but its content was unusable (empty, not JSON, or not matching the
 * schema). The call was billed, so the error carries the cost for the failed usage row.
 */
class LlmResponseRejectedError extends Error {
  public readonly estimatedUsd: number;

  constructor(message: string, estimatedUsd: number) {
    super(message);
    this.name = "LlmResponseRejectedError";
    this.estimatedUsd = estimatedUsd;
  }
}

/**
 * Turns the text of a 2xx answer into validated data. `billedUsd` is the cost of the answer
 * according to its usage block (0 when it has none) and is attached to a rejection.
 */
function parseStructuredContent<T>(
  providerLabel: string,
  rawText: unknown,
  schema: StructuredCompletionOptions<T>["schema"],
  billedUsd: number
): { data: T; rawJson: string } {
  try {
    if (!rawText || typeof rawText !== "string") {
      throw new Error(`${providerLabel} returned empty message content`);
    }
    const rawJson = cleanJsonString(rawText);
    return { data: schema.parse(JSON.parse(rawJson)), rawJson };
  } catch (err: unknown) {
    throw new LlmResponseRejectedError(err instanceof Error ? err.message : String(err), billedUsd);
  }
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
 * Executes an OpenAI multimodal structured chat completion.
 */
async function callOpenAi<T>(
  options: StructuredCompletionOptions<T>,
  apiKey: string,
  fetcher: typeof fetch,
  signal: AbortSignal
): Promise<ProviderAttemptResult<T>> {
  const model = options.model || process.env.OPENAI_MODEL || "gpt-4o";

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

  const response = await fetcher(`${getProviderBaseUrl("openai")}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
    signal,
  });

  if (!response.ok) {
    const errorBody = await response.text();
    throw new Error(`OpenAI HTTP ${response.status}: ${errorBody}`);
  }

  const responseJson = await response.json();
  const { data, rawJson } = parseStructuredContent(
    "OpenAI",
    responseJson?.choices?.[0]?.message?.content,
    options.schema,
    responseJson?.usage ? estimateOpenAiCost(responseJson.usage) : 0
  );

  return {
    data,
    rawJson,
    provider: "openai",
    model,
    estimatedUsd: estimateOpenAiCost(responseJson?.usage),
  };
}

/**
 * Executes an Anthropic multimodal structured message completion.
 */
async function callAnthropic<T>(
  options: StructuredCompletionOptions<T>,
  apiKey: string,
  fetcher: typeof fetch,
  signal: AbortSignal
): Promise<ProviderAttemptResult<T>> {
  const model = options.model || process.env.ANTHROPIC_MODEL || "claude-3-5-sonnet-20241022";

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

  const response = await fetcher(`${getProviderBaseUrl("anthropic")}/messages`, {
    method: "POST",
    headers: {
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
    signal,
  });

  if (!response.ok) {
    const errorBody = await response.text();
    throw new Error(`Anthropic HTTP ${response.status}: ${errorBody}`);
  }

  const responseJson = await response.json();
  const { data, rawJson } = parseStructuredContent(
    "Anthropic",
    responseJson?.content?.[0]?.text,
    options.schema,
    responseJson?.usage ? estimateAnthropicCost(responseJson.usage) : 0
  );

  return {
    data,
    rawJson,
    provider: "anthropic",
    model,
    estimatedUsd: estimateAnthropicCost(responseJson?.usage),
  };
}

/**
 * Runs one provider attempt under the LLM deadline (`LLM_TIMEOUT_MS`, default 90 s). The deadline
 * covers the request, the body read, JSON parsing and the schema check; when it passes, the fetch
 * is aborted and the attempt fails with `LlmRequestTimeoutError`.
 */
function callWithLlmDeadline<T>(
  provider: LlmProvider,
  operation: string,
  run: (signal: AbortSignal) => Promise<ProviderAttemptResult<T>>
): Promise<ProviderAttemptResult<T>> {
  const timeoutMs = getLlmTimeoutMs();
  return withDeadline(timeoutMs, () => new LlmRequestTimeoutError(provider, operation, timeoutMs), run);
}

const LLM_KEY_VARIABLES = ["OPENAI_API_KEY", "ANTHROPIC_API_KEY"];

/** True when at least one LLM provider has its API key set. */
export function isLlmConfigured(): boolean {
  return Boolean(process.env.OPENAI_API_KEY || process.env.ANTHROPIC_API_KEY);
}

/** Throws `AIProviderNotConfiguredError` when no LLM provider has its API key set. */
export function assertLlmConfigured(): void {
  if (!isLlmConfigured()) {
    throw new AIProviderNotConfiguredError("LLM", LLM_KEY_VARIABLES);
  }
}

/**
 * Universal Structured Completion with Automatic Failover:
 * Primary: OpenAI (`gpt-4o`) -> Fallback: Anthropic (`claude-3-5-sonnet-20241022`)
 * Each provider attempt runs under its own deadline (`LLM_TIMEOUT_MS`); a timeout fails over like
 * any other provider error. Logs telemetry and handles multimodal base64 / URL payloads.
 */
export async function generateStructuredCompletion<T>(
  options: StructuredCompletionOptions<T>
): Promise<StructuredCompletionResult<T>> {
  const fetcher = options.fetchFn || fetch;
  const operation = options.operation || "structured_llm";
  const openAiKey = process.env.OPENAI_API_KEY;
  const anthropicKey = process.env.ANTHROPIC_API_KEY;

  if (!openAiKey && !anthropicKey) {
    throw new AIProviderNotConfiguredError("LLM", LLM_KEY_VARIABLES);
  }

  const providerOrder: Array<"openai" | "anthropic"> =
    options.preferredProvider === "anthropic" ? ["anthropic", "openai"] : ["openai", "anthropic"];

  const errors: string[] = [];
  const usageLogIds: string[] = [];

  for (const provider of providerOrder) {
    const apiKey = provider === "openai" ? openAiKey : anthropicKey;
    if (!apiKey) continue;

    // One clock per attempt: read when the attempt ends, whether it succeeded, failed or timed out.
    const startedAt = performance.now();
    const elapsedMs = () => Math.round(performance.now() - startedAt);
    const logUsage = async (latencyMs: number, estimatedUsd: number, success: boolean) => {
      try {
        const created = await logProviderUsage({
          projectId: options.projectId,
          gridId: options.gridId,
          operation,
          provider,
          latencyMs,
          estimatedUsd,
          success,
        });
        if (created?.id) {
          usageLogIds.push(created.id);
        }
      } catch {
        // Telemetry must not fail the completion
      }
    };

    try {
      const attempt = await callWithLlmDeadline(provider, operation, (signal) =>
        provider === "openai"
          ? callOpenAi(options, apiKey, fetcher, signal)
          : callAnthropic(options, apiKey, fetcher, signal)
      );
      const result: StructuredCompletionResult<T> = { ...attempt, latencyMs: elapsedMs() };
      await logUsage(result.latencyMs, result.estimatedUsd, true);
      return { ...result, usageLogIds };
    } catch (err: unknown) {
      const latencyMs = elapsedMs();
      // A broken base URL setting is our own misconfiguration, not a provider failure
      if (err instanceof AIProviderEndpointError) throw err;
      const errorMsg = err instanceof Error ? err.message : String(err);
      errors.push(`${provider === "openai" ? "OpenAI" : "Anthropic"}: ${errorMsg}`);
      // An answer we rejected was still billed; errors before any answer cost nothing
      await logUsage(latencyMs, err instanceof LlmResponseRejectedError ? err.estimatedUsd : 0, false);
    }
  }

  throw new LlmProvidersFailedError(errors);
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
