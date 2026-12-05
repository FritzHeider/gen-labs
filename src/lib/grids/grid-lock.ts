// One promise chain per grid id. Pinned on globalThis for the same reason as gridStreamManager:
// Next.js compiles each route into its own bundle, and the reorder and restore routes must share it.
const globalForGridLocks = globalThis as unknown as {
  gridLockTails: Map<string, Promise<void>> | undefined;
};

const tails: Map<string, Promise<void>> = globalForGridLocks.gridLockTails ?? new Map();
globalForGridLocks.gridLockTails = tails;

/**
 * Runs `fn` while holding the lock of one grid: calls for the same grid run one after another in
 * the order they arrived; calls for different grids do not wait for each other.
 *
 * The lock lives in this process only. With several server instances two of them can still work on
 * the same grid at once; the position check inside the layout transaction is what stops a lost
 * update in that case.
 */
export async function withGridLock<T>(gridId: string, fn: () => Promise<T>): Promise<T> {
  const previous = tails.get(gridId) ?? Promise.resolve();
  let release: () => void = () => undefined;
  const mine = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => mine);
  tails.set(gridId, tail);

  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (tails.get(gridId) === tail) {
      tails.delete(gridId);
    }
  }
}

/**
 * Runs `fn` while holding the export lock of one frame, so two identical upscale requests for the
 * same frame run one after the other and the second finds the first one's result. It is a lock of
 * its own: it does not wait for, or hold up, changes to the frame's grid.
 */
export function withFrameExportLock<T>(frameId: string, fn: () => Promise<T>): Promise<T> {
  return withGridLock(`frame-export:${frameId}`, fn);
}
