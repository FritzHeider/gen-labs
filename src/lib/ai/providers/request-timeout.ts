import { readTimeoutVariable, withDeadline } from "../deadline";
import { AIProviderTimeoutError } from "../errors";
import { AIOperation, AIProviderName } from "./types";

/**
 * Default deadline of one provider call, by operation. Tile-sized image work stays under the
 * circuit breaker's 60 s trial wait (`probeWaitTimeoutMs`), so calls waiting on a trial call get
 * its outcome; upscale, audio and video are allowed to run longer (a queued video render takes
 * minutes).
 */
export const DEFAULT_PROVIDER_TIMEOUT_MS: Record<AIOperation, number> = {
  tile_image: 45_000,
  tile_inpaint: 45_000,
  depth_map: 45_000,
  remove_bg: 45_000,
  upscale_4k: 120_000,
  foley_audio: 120_000,
  video_gen: 600_000,
};

/**
 * Deadline in milliseconds for one provider call, read from the environment at call time:
 * `AI_PROVIDER_TIMEOUT_MS_<OPERATION>` (e.g. `AI_PROVIDER_TIMEOUT_MS_VIDEO_GEN`) wins over
 * `AI_PROVIDER_TIMEOUT_MS`, which wins over the default. A value that is not a positive integer
 * is ignored.
 */
export function getProviderTimeoutMs(operation: AIOperation): number {
  return (
    readTimeoutVariable(`AI_PROVIDER_TIMEOUT_MS_${operation.toUpperCase()}`) ??
    readTimeoutVariable("AI_PROVIDER_TIMEOUT_MS") ??
    DEFAULT_PROVIDER_TIMEOUT_MS[operation]
  );
}

/**
 * Runs one provider call under a single deadline. `run` receives an `AbortSignal` (to hand to
 * every `fetch` of the call) and the deadline in milliseconds. When the deadline passes the signal
 * is aborted and the returned promise rejects with `AIProviderTimeoutError`, also when `run`
 * ignores the signal. An error from `run` that arrives first passes through unchanged.
 */
export async function withProviderDeadline<T>(
  provider: AIProviderName,
  operation: AIOperation,
  run: (signal: AbortSignal, timeoutMs: number) => Promise<T>
): Promise<T> {
  const timeoutMs = getProviderTimeoutMs(operation);
  return withDeadline(timeoutMs, () => new AIProviderTimeoutError(provider, operation, timeoutMs), run);
}
