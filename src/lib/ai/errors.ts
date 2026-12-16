/** Providers that can serve the structured LLM calls. */
export type LlmProvider = "gemini" | "openai" | "anthropic";

/**
 * Raised before any provider call when none of the providers that could serve a request has its
 * credentials set. Routes map it to HTTP 503.
 */
export class AIProviderNotConfiguredError extends Error {
  /** Environment variables of which at least one must be set. */
  public readonly missing: string[];

  constructor(kind: "LLM" | "image", missing: string[]) {
    super(`No ${kind} provider is configured: set ${missing.join(" or ")}`);
    this.name = "AIProviderNotConfiguredError";
    this.missing = missing;
  }
}

/** Raised when every configured LLM provider was called and none returned a usable answer. */
export class LlmProvidersFailedError extends Error {
  public readonly providerErrors: string[];

  constructor(providerErrors: string[]) {
    super(`All LLM providers failed. Errors: [${providerErrors.join("; ")}]`);
    this.name = "LlmProvidersFailedError";
    this.providerErrors = providerErrors;
  }
}

/** Raised when a provider base URL environment variable holds a value that is not an http(s) URL. */
export class AIProviderEndpointError extends Error {
  public readonly variable: string;

  constructor(variable: string, reason: string) {
    super(`${variable} is not a usable base URL: ${reason}`);
    this.name = "AIProviderEndpointError";
    this.variable = variable;
  }
}

const TIMEOUT_PROVIDER_LABELS: Record<"fal" | "replicate", string> = {
  fal: "Fal.ai",
  replicate: "Replicate",
};

/**
 * Raised when one call to an image / video / audio provider (request, body read and any polling)
 * did not finish within its deadline. The failover registry treats it as an ordinary provider
 * failure: it counts against the circuit and the next provider is tried.
 */
export class AIProviderTimeoutError extends Error {
  public readonly provider: "fal" | "replicate";
  public readonly operation: string;
  public readonly timeoutMs: number;

  constructor(provider: "fal" | "replicate", operation: string, timeoutMs: number) {
    super(`[${TIMEOUT_PROVIDER_LABELS[provider]}] ${operation} timed out after ${timeoutMs} ms`);
    this.name = "AIProviderTimeoutError";
    this.provider = provider;
    this.operation = operation;
    this.timeoutMs = timeoutMs;
  }
}

/**
 * Raised when one attempt on an LLM provider (request, body read, parsing and schema check) did not
 * finish within `LLM_TIMEOUT_MS`. The LLM client treats it as an ordinary provider failure: the
 * next provider is tried. The message carries no provider name, because the client prefixes it.
 */
export class LlmRequestTimeoutError extends Error {
  public readonly provider: LlmProvider;
  public readonly operation: string;
  public readonly timeoutMs: number;

  constructor(provider: LlmProvider, operation: string, timeoutMs: number) {
    super(`request timed out after ${timeoutMs} ms`);
    this.name = "LlmRequestTimeoutError";
    this.provider = provider;
    this.operation = operation;
    this.timeoutMs = timeoutMs;
  }
}
