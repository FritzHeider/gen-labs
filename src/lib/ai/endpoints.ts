import { AIProviderEndpointError } from "./errors";

export type AIEndpointProvider = "gemini" | "openai" | "anthropic" | "fal" | "fal_queue" | "replicate";

const ENDPOINTS: Record<AIEndpointProvider, { variable: string; defaultUrl: string }> = {
  // Google's OpenAI-compatible endpoint
  gemini: {
    variable: "GEMINI_BASE_URL",
    defaultUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
  },
  openai: { variable: "OPENAI_BASE_URL", defaultUrl: "https://api.openai.com/v1" },
  anthropic: { variable: "ANTHROPIC_BASE_URL", defaultUrl: "https://api.anthropic.com/v1" },
  fal: { variable: "FAL_BASE_URL", defaultUrl: "https://fal.run" },
  // Fal's queue API, used for models that render for minutes (video)
  fal_queue: { variable: "FAL_QUEUE_BASE_URL", defaultUrl: "https://queue.fal.run" },
  replicate: { variable: "REPLICATE_BASE_URL", defaultUrl: "https://api.replicate.com/v1" },
};

/**
 * Base URL of a provider API without a trailing slash. The optional environment override (for an
 * API gateway or proxy) is read at call time; an unset or blank variable means the public endpoint.
 */
export function getProviderBaseUrl(provider: AIEndpointProvider): string {
  const { variable, defaultUrl } = ENDPOINTS[provider];
  const raw = process.env[variable]?.trim();
  if (!raw) {
    return defaultUrl;
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new AIProviderEndpointError(variable, "it cannot be parsed as a URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new AIProviderEndpointError(variable, `protocol "${parsed.protocol}" is not http or https`);
  }
  if (parsed.search || parsed.hash) {
    throw new AIProviderEndpointError(variable, "it must not carry a query string or fragment");
  }
  if (parsed.username || parsed.password) {
    throw new AIProviderEndpointError(variable, "it must not carry credentials");
  }
  return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, "");
}
