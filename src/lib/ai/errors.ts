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
