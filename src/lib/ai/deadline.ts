/** Largest delay a Node timer takes without overflowing to 1 ms. */
const MAX_TIMER_MS = 2_147_483_647;

/** Default deadline of one LLM provider attempt (request, body read, parsing and schema check). */
export const DEFAULT_LLM_TIMEOUT_MS = 90_000;

/**
 * Reads a timeout in milliseconds from an environment variable. Returns `null` when the variable
 * is unset or is not a positive integer; a value too large for a Node timer is capped.
 */
export function readTimeoutVariable(name: string): number | null {
  const raw = process.env[name]?.trim();
  if (!raw || !/^\d+$/.test(raw)) {
    return null;
  }
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? Math.min(value, MAX_TIMER_MS) : null;
}

/**
 * Deadline in milliseconds for one LLM provider attempt, read from `LLM_TIMEOUT_MS` at call time.
 * A value that is not a positive integer is ignored.
 */
export function getLlmTimeoutMs(): number {
  return readTimeoutVariable("LLM_TIMEOUT_MS") ?? DEFAULT_LLM_TIMEOUT_MS;
}

/**
 * Runs `run` under a single deadline. `run` receives an `AbortSignal` (to hand to every `fetch` it
 * makes) and the deadline in milliseconds. When the deadline passes the signal is aborted and the
 * returned promise rejects with the error from `makeError`, also when `run` ignores the signal. An
 * error from `run` that arrives first passes through unchanged.
 */
export async function withDeadline<T>(
  timeoutMs: number,
  makeError: () => Error,
  run: (signal: AbortSignal, timeoutMs: number) => Promise<T>
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = makeError();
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
