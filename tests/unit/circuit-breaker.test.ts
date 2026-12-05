import { describe, it, expect } from "vitest";
import { CircuitBreaker, CircuitPermit } from "@/lib/ai/providers/circuit-breaker";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Lets every promise continuation that is already runnable run. */
const settleMicrotasks = () => sleep(0);

/** A breaker whose "fal" circuit is open with the cooldown already over. */
async function trippedBreaker(config: ConstructorParameters<typeof CircuitBreaker>[0] = {}) {
  const cb = new CircuitBreaker({ failureThreshold: 1, resetTimeoutMs: 20, ...config });
  cb.recordFailure("fal", new Error("outage"));
  expect(cb.getState("fal")).toBe("open");
  await sleep(30);
  return cb;
}

/** Starts `count` acquire calls together and tracks which have resolved. */
function acquireMany(cb: CircuitBreaker, count: number) {
  const results: Array<CircuitPermit | null | undefined> = Array.from({ length: count }, () => undefined);
  const promises = Array.from({ length: count }, (_, i) =>
    cb.acquire("fal").then((permit) => {
      results[i] = permit;
      return permit;
    })
  );
  const resolved = () => results.filter((entry) => entry !== undefined);
  return { results, promises, resolved };
}

describe("CircuitBreaker.acquire: concurrent calls around a half-open trial", () => {
  it("gives a permit at once while closed and refuses while the cooldown runs", async () => {
    const cb = new CircuitBreaker({ failureThreshold: 2, resetTimeoutMs: 1000 });
    const first = await cb.acquire("fal");
    expect(first).not.toBeNull();
    expect(first!.isProbe).toBe(false);
    first!.failure(new Error("one"));
    expect(cb.getState("fal")).toBe("closed");
    (await cb.acquire("fal"))!.failure(new Error("two"));
    expect(cb.getState("fal")).toBe("open");
    expect(await cb.acquire("fal")).toBeNull();
    expect(cb.getStats("fal").failureCount).toBe(2);
  });

  it("admits one probe out of nine concurrent calls and lets the other eight through once it succeeds", async () => {
    const cb = await trippedBreaker();
    const { results, promises, resolved } = acquireMany(cb, 9);
    await settleMicrotasks();

    expect(resolved()).toHaveLength(1);
    const probe = results[0]!;
    expect(probe.isProbe).toBe(true);
    expect(cb.getState("fal")).toBe("half-open");

    probe.success();
    const all = await Promise.all(promises);
    expect(all.every((permit) => permit !== null)).toBe(true);
    expect(all.slice(1).every((permit) => permit!.isProbe === false)).toBe(true);
    expect(cb.getState("fal")).toBe("closed");
    expect(cb.getStats("fal").failureCount).toBe(0);
  });

  it("refuses the eight waiting calls when the probe fails, and reopens the circuit", async () => {
    const cb = await trippedBreaker({ resetTimeoutMs: 20 });
    const { results, promises } = acquireMany(cb, 9);
    await settleMicrotasks();

    results[0]!.failure(new Error("still down"));
    const all = await Promise.all(promises);
    expect(all.slice(1)).toEqual(Array.from({ length: 8 }, () => null));
    expect(cb.getStats("fal").state).toBe("open");
    // The cooldown starts again from the failed probe
    expect(await cb.acquire("fal")).toBeNull();
    expect(cb.canExecute("fal")).toBe(false);
  });

  it("hands the probe to exactly one waiter when the probe is released", async () => {
    const cb = await trippedBreaker();
    const { results, promises, resolved } = acquireMany(cb, 9);
    await settleMicrotasks();

    results[0]!.release();
    await settleMicrotasks();
    expect(resolved()).toHaveLength(2);
    const next = results[1]!;
    expect(next.isProbe).toBe(true);
    expect(cb.getState("fal")).toBe("half-open");

    next.success();
    const all = await Promise.all(promises);
    expect(all.every((permit) => permit !== null)).toBe(true);
    expect(cb.getState("fal")).toBe("closed");
  });

  it("stops waiting after probeWaitTimeoutMs when the probe never reports back", async () => {
    const cb = await trippedBreaker({ probeWaitTimeoutMs: 30 });
    const { results, promises, resolved } = acquireMany(cb, 4);
    await settleMicrotasks();
    expect(resolved()).toHaveLength(1);

    const started = performance.now();
    const all = await Promise.all(promises);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(all.slice(1)).toEqual([null, null, null]);
    expect(results[0]!.isProbe).toBe(true);
    // The probe slot is still taken: a new call waits its own bound and is refused too
    expect(await cb.acquire("fal")).toBeNull();
  });

  it("leaves no timer running after a wait ends early", async () => {
    const cb = await trippedBreaker({ probeWaitTimeoutMs: 60000 });
    const { results, promises } = acquireMany(cb, 3);
    await settleMicrotasks();
    const timersBefore = process.getActiveResourcesInfo().filter((name) => name === "Timeout").length;
    results[0]!.success();
    await Promise.all(promises);
    const timersAfter = process.getActiveResourcesInfo().filter((name) => name === "Timeout").length;
    expect(timersBefore - timersAfter).toBe(2);
  });

  it("ignores the late result of a call admitted before the outage while a probe is in flight", async () => {
    const cb = new CircuitBreaker({ failureThreshold: 1, resetTimeoutMs: 20 });
    const earlyA = (await cb.acquire("fal"))!;
    const earlyB = (await cb.acquire("fal"))!;
    const earlyC = (await cb.acquire("fal"))!;
    earlyA.failure(new Error("outage"));
    expect(cb.getState("fal")).toBe("open");
    const openedAt = cb.getStats("fal").lastFailureTime;
    await sleep(30);

    const { results, promises, resolved } = acquireMany(cb, 3);
    await settleMicrotasks();
    expect(resolved()).toHaveLength(1);

    // A failure from before the outage neither reopens the circuit nor wakes the waiters
    earlyB.failure(new Error("late failure"));
    await settleMicrotasks();
    expect(cb.getState("fal")).toBe("half-open");
    expect(cb.getStats("fal").lastFailureTime).toBe(openedAt);
    expect(resolved()).toHaveLength(1);

    // ... and a success from before the outage does not close it
    earlyC.success();
    await settleMicrotasks();
    expect(cb.getState("fal")).toBe("half-open");
    expect(resolved()).toHaveLength(1);
    expect(cb.getStats("fal").successCount).toBe(1);
    expect(cb.getStats("fal").failureCount).toBe(2);

    results[0]!.success();
    await Promise.all(promises);
    expect(cb.getState("fal")).toBe("closed");
  });

  it("wakes waiting calls with a permit when the breaker is reset", async () => {
    const cb = await trippedBreaker();
    const { results, promises } = acquireMany(cb, 4);
    await settleMicrotasks();

    cb.reset();
    const all = await Promise.all(promises);
    expect(all.every((permit) => permit !== null)).toBe(true);
    expect(cb.getState("fal")).toBe("closed");

    // The probe handed out before the reset no longer decides anything
    results[0]!.failure(new Error("stale"));
    expect(cb.getState("fal")).toBe("closed");
    expect(cb.getStats("fal").failureCount).toBe(0);
  });

  it("takes only the first report of a permit", async () => {
    const cb = await trippedBreaker();
    const probe = (await cb.acquire("fal"))!;
    probe.success();
    probe.failure(new Error("ignored"));
    probe.release();
    expect(cb.getState("fal")).toBe("closed");
    expect(cb.getStats("fal")).toMatchObject({ failureCount: 0, successCount: 1 });

    const normal = (await cb.acquire("fal"))!;
    normal.release();
    normal.failure(new Error("ignored"));
    expect(cb.getState("fal")).toBe("closed");
    expect(cb.getStats("fal").failureCount).toBe(0);
  });

  it("admits halfOpenMaxAttempts probes at once", async () => {
    const cb = await trippedBreaker({ halfOpenMaxAttempts: 2 });
    const { results, promises, resolved } = acquireMany(cb, 5);
    await settleMicrotasks();
    expect(resolved()).toHaveLength(2);
    expect(results[0]!.isProbe && results[1]!.isProbe).toBe(true);

    // One of two probes released: its slot goes to a waiter, the circuit stays half-open
    results[0]!.release();
    await settleMicrotasks();
    expect(resolved()).toHaveLength(3);
    expect(cb.getState("fal")).toBe("half-open");

    results[1]!.success();
    const all = await Promise.all(promises);
    expect(all.every((permit) => permit !== null)).toBe(true);
    expect(cb.getState("fal")).toBe("closed");
  });

  it("settles waiters through the name-based recordSuccess / recordFailure used with canExecute", async () => {
    const cb = await trippedBreaker();
    expect(cb.canExecute("fal")).toBe(true);
    expect(cb.canExecute("fal")).toBe(false);
    const waiting = acquireMany(cb, 2);
    await settleMicrotasks();
    expect(waiting.resolved()).toHaveLength(0);
    cb.recordSuccess("fal");
    expect((await Promise.all(waiting.promises)).every((permit) => permit !== null)).toBe(true);

    const again = await trippedBreaker();
    expect(again.canExecute("fal")).toBe(true);
    const refused = acquireMany(again, 2);
    await settleMicrotasks();
    again.recordFailure("fal", new Error("still down"));
    expect(await Promise.all(refused.promises)).toEqual([null, null]);
  });

  it("keeps providers apart", async () => {
    const cb = await trippedBreaker();
    const probe = (await cb.acquire("fal"))!;
    const other = await cb.acquire("replicate");
    expect(other).not.toBeNull();
    expect(other!.isProbe).toBe(false);
    probe.failure();
    expect(cb.getState("replicate")).toBe("closed");
  });
});
