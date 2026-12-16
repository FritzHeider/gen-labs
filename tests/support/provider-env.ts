import { afterAll, afterEach, beforeAll, beforeEach } from "vitest";
import { resetCircuitBreaker } from "@/lib/ai/providers/registry";
import { ProviderStub, startProviderStub } from "./provider-stub-server";

const PROVIDER_VARIABLES = [
  "GEMINI_API_KEY",
  "GEMINI_BASE_URL",
  "GEMINI_MODEL",
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  "OPENAI_MODEL",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_MODEL",
  "FAL_KEY",
  "FAL_BASE_URL",
  "FAL_QUEUE_BASE_URL",
  "REPLICATE_API_TOKEN",
  "REPLICATE_BASE_URL",
] as const;

/** Removes every provider key and base URL from the environment (the "nothing configured" state). */
export function clearProviderEnv(): void {
  for (const name of PROVIDER_VARIABLES) {
    delete process.env[name];
  }
}

/**
 * For a Vitest file whose code under test calls the AI providers: starts the provider stub once,
 * and before each test points all four providers at it with the stub key, clears the stub's request
 * log and failure rules, and closes every circuit. The environment is put back after each test.
 *
 * With `{ configure: false }` each test starts with no provider configured at all and opts in with
 * `Object.assign(process.env, stub.env())`; use that in files that also test the public endpoints.
 *
 * Call it after any `beforeEach` of the file that replaces `process.env` as a whole (hooks run in
 * registration order); a test may then change `process.env` (e.g. delete a key) for its own run. Returns a getter because the stub exists only after `beforeAll`.
 */
export function useProviderStub(options?: { configure?: boolean }): () => ProviderStub {
  const configure = options?.configure ?? true;
  let stub: ProviderStub | undefined;
  let saved: Record<string, string | undefined> = {};

  beforeAll(async () => {
    stub = await startProviderStub();
  });

  beforeEach(() => {
    if (!stub) throw new Error("provider stub did not start");
    saved = Object.fromEntries(PROVIDER_VARIABLES.map((name) => [name, process.env[name]]));
    clearProviderEnv();
    if (configure) Object.assign(process.env, stub.env());
    stub.reset();
    resetCircuitBreaker();
  });

  afterEach(() => {
    for (const name of PROVIDER_VARIABLES) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
    resetCircuitBreaker();
  });

  afterAll(async () => {
    await stub?.close();
  });

  return () => {
    if (!stub) throw new Error("provider stub is only available inside tests");
    return stub;
  };
}
