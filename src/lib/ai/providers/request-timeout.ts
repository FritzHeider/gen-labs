import { AIProviderTimeoutError } from "../errors";
import { AIOperation, AIProviderName } from "./types";

/**
 * Default deadline of one provider call, by operation. Tile-sized image work stays under the
 * circuit breaker's 60 s trial wait (`probeWaitTimeoutMs`), so calls waiting on a trial call get
 * its outcome; upscale, audio and video are allowed to run longer.
 */
export const DEFAULT_PROVIDER_TIMEOUT_MS: Record<AIOperation, number> = {
  tile_image: 45_000,
  tile_inpaint: 45_000,
  depth_map: 45_000,
  remove_bg: 45_000,
  upscale_4k: 120_000,
  foley_audio: 120_000,
  video_gen: 300_000,
};

/** Largest delay a Node timer takes without overflowing to 1 ms. */
const MAX_TIMER_MS = 2_147_483_647;

function readTimeoutVariable(name: string): number | null {
  const raw = process.env[name]?.trim();
  if (!raw || !/^\d+$/.test(raw)) {
    return null;
  }
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? Math.min(value, MAX_TIMER_MS) : null;
}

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
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new AIProviderTimeoutError(provider, operation, timeoutMs);
      // Reject first, so the caller sees the timeout and not the abort error of the fetch.
      reject(error);
      controller.abort(error);
    }, timeoutMs);
  });

  // `run` is called inside a promise chain so that a synchronous throw is a rejection too.
  const work = Promise.resolve().then(() => run(controller.signal, timeoutMs));
  // After a timeout the abandoned call usually rejects with the abort error; nobody awaits it.
  work.catch(() => undefined);

  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
}
