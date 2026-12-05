import { CircuitBreakerConfig, CircuitBreakerStats, CircuitState } from "./types";

interface InternalProviderStats extends CircuitBreakerStats {
  /** Probe calls admitted through `acquire()` that have not reported back yet. */
  probePermits: Set<symbol>;
  /** Probe calls admitted through `canExecute()`; they report back by provider name. */
  namedProbes: number;
  /** Callers of `acquire()` waiting for a probe to report back. */
  waiters: Set<() => void>;
}

/**
 * Permission for one call to a provider, handed out by `CircuitBreaker.acquire()`. The caller
 * reports the outcome through it, exactly once; later reports do nothing.
 */
export interface CircuitPermit {
  readonly provider: string;
  /** True when this call is the trial call of a half-open circuit. */
  readonly isProbe: boolean;
  /** The call succeeded. */
  success(): void;
  /** The provider failed the call. */
  failure(error?: unknown): void;
  /** The call ended without saying anything about the provider's health (e.g. our own misconfiguration). */
  release(): void;
}

export class CircuitBreaker {
  private readonly config: Required<CircuitBreakerConfig>;
  private readonly stats: Map<string, InternalProviderStats> = new Map();

  constructor(config?: CircuitBreakerConfig) {
    this.config = {
      failureThreshold: config?.failureThreshold ?? 3,
      resetTimeoutMs: config?.resetTimeoutMs ?? 30000,
      halfOpenMaxAttempts: config?.halfOpenMaxAttempts ?? 1,
      probeWaitTimeoutMs: config?.probeWaitTimeoutMs ?? 60000,
    };
  }

  private getOrCreateStats(provider: string): InternalProviderStats {
    let stat = this.stats.get(provider);
    if (!stat) {
      stat = {
        state: "closed",
        failureCount: 0,
        successCount: 0,
        lastFailureTime: null,
        probePermits: new Set(),
        namedProbes: 0,
        waiters: new Set(),
      };
      this.stats.set(provider, stat);
    }
    return stat;
  }

  private cooldownOver(stats: InternalProviderStats): boolean {
    return (
      stats.lastFailureTime !== null &&
      Date.now() - stats.lastFailureTime >= this.config.resetTimeoutMs
    );
  }

  private probesInFlight(stats: InternalProviderStats): number {
    return stats.probePermits.size + stats.namedProbes;
  }

  private wakeWaiters(stats: InternalProviderStats): void {
    const waiters = [...stats.waiters];
    stats.waiters.clear();
    for (const wake of waiters) wake();
  }

  /** Leaves half-open (or stays closed): the circuit is closed and every waiter may proceed. */
  private close(stats: InternalProviderStats): void {
    stats.failureCount = 0;
    stats.state = "closed";
    stats.probePermits.clear();
    stats.namedProbes = 0;
    this.wakeWaiters(stats);
  }

  /** Opens the circuit; `failedNow` restarts the cooldown. */
  private open(stats: InternalProviderStats, failedNow: boolean): void {
    stats.state = "open";
    if (failedNow) stats.lastFailureTime = Date.now();
    stats.probePermits.clear();
    stats.namedProbes = 0;
    this.wakeWaiters(stats);
  }

  /**
   * Evaluates if a request to the provider is allowed.
   * If in OPEN state and reset timeout has elapsed, transitions to HALF-OPEN.
   * The outcome is reported with `recordSuccess` / `recordFailure`. Code that may run several
   * calls at once should use `acquire()` instead, which waits for a half-open trial call.
   */
  public canExecute(provider: string): boolean {
    const stats = this.getOrCreateStats(provider);

    if (stats.state === "closed") {
      return true;
    }

    if (stats.state === "open") {
      if (this.cooldownOver(stats)) {
        stats.state = "half-open";
        stats.namedProbes = 1;
        return true;
      }
      return false;
    }

    if (this.probesInFlight(stats) < this.config.halfOpenMaxAttempts) {
      stats.namedProbes += 1;
      return true;
    }
    return false;
  }

  /**
   * Asks for permission to call the provider.
   * - closed: a permit at once;
   * - open, cooldown running: `null` (skip this provider);
   * - open, cooldown over: the circuit goes half-open and the caller gets the probe permit;
   * - half-open with every probe slot taken: waits until a probe reports back, then decides again
   *   (closed → permit, reopened → `null`, slot released → the first waiter becomes the probe).
   * The whole wait is bounded by `probeWaitTimeoutMs`; past it the answer is `null`.
   */
  public async acquire(provider: string): Promise<CircuitPermit | null> {
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let wakeCurrent: (() => void) | undefined;

    try {
      for (;;) {
        // Looked up on every round: `reset()` replaces the entry.
        const stats = this.getOrCreateStats(provider);

        if (stats.state === "closed") {
          return this.createPermit(stats, provider, null);
        }

        if (stats.state === "open") {
          if (!this.cooldownOver(stats)) return null;
          stats.state = "half-open";
          return this.createProbePermit(stats, provider);
        }

        if (this.probesInFlight(stats) < this.config.halfOpenMaxAttempts) {
          return this.createProbePermit(stats, provider);
        }

        if (timedOut) return null;

        if (timer === undefined) {
          timer = setTimeout(() => {
            timedOut = true;
            wakeCurrent?.();
          }, this.config.probeWaitTimeoutMs);
        }

        await new Promise<void>((resolve) => {
          wakeCurrent = resolve;
          stats.waiters.add(resolve);
        });
        if (wakeCurrent) stats.waiters.delete(wakeCurrent);
        wakeCurrent = undefined;
      }
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  private createProbePermit(stats: InternalProviderStats, provider: string): CircuitPermit {
    const token = Symbol(provider);
    stats.probePermits.add(token);
    return this.createPermit(stats, provider, token);
  }

  private createPermit(
    stats: InternalProviderStats,
    provider: string,
    probeToken: symbol | null
  ): CircuitPermit {
    let settled = false;
    const settle = (action: () => void) => {
      if (settled) return;
      settled = true;
      action();
    };
    // A probe permit decides the circuit only while its own trial is still the open question.
    const isLiveProbe = () =>
      probeToken !== null && stats.state === "half-open" && stats.probePermits.has(probeToken);

    return {
      provider,
      isProbe: probeToken !== null,
      success: () =>
        settle(() => {
          stats.successCount += 1;
          // A call admitted while closed says nothing about a trial that started since.
          if (isLiveProbe() || stats.state === "closed") this.close(stats);
        }),
      failure: (error?: unknown) =>
        settle(() => {
          void error;
          stats.failureCount += 1;
          if (isLiveProbe()) {
            this.open(stats, true);
          } else if (stats.state === "closed") {
            stats.lastFailureTime = Date.now();
            if (stats.failureCount >= this.config.failureThreshold) this.open(stats, false);
          }
        }),
      release: () =>
        settle(() => {
          if (!isLiveProbe() || probeToken === null) return;
          stats.probePermits.delete(probeToken);
          if (this.probesInFlight(stats) === 0) {
            // Back to open with the cooldown still over, so the next caller becomes the probe.
            stats.state = "open";
          }
          this.wakeWaiters(stats);
        }),
    };
  }

  /**
   * Records a successful execution. Resets failure count and closes the circuit.
   */
  public recordSuccess(provider: string): void {
    const stats = this.getOrCreateStats(provider);
    stats.successCount += 1;
    this.close(stats);
  }

  /**
   * Records a failure. Trips circuit to OPEN if threshold exceeded or if failing in HALF-OPEN.
   */
  public recordFailure(provider: string, _error?: unknown): void {
    void _error;
    const stats = this.getOrCreateStats(provider);
    stats.failureCount += 1;
    stats.lastFailureTime = Date.now();

    if (stats.state === "half-open") {
      this.open(stats, false);
    } else if (stats.state === "closed" && stats.failureCount >= this.config.failureThreshold) {
      this.open(stats, false);
    }
  }

  /**
   * Gets current circuit state for a provider.
   */
  public getState(provider: string): CircuitState {
    const stats = this.getOrCreateStats(provider);
    if (stats.state === "open" && this.cooldownOver(stats)) {
      return "half-open";
    }
    return stats.state;
  }

  /**
   * Returns snapshot of statistics for a provider.
   */
  public getStats(provider: string): CircuitBreakerStats {
    const stats = this.getOrCreateStats(provider);
    return {
      state: this.getState(provider),
      failureCount: stats.failureCount,
      successCount: stats.successCount,
      lastFailureTime: stats.lastFailureTime,
    };
  }

  /**
   * Resets statistics and closes circuit for one or all providers. Callers waiting in
   * `acquire()` are woken and find a closed circuit; permits handed out earlier no longer count.
   */
  public reset(provider?: string): void {
    const targets = provider ? [provider] : [...this.stats.keys()];
    for (const name of targets) {
      const stats = this.stats.get(name);
      if (!stats) continue;
      this.stats.delete(name);
      stats.probePermits.clear();
      stats.namedProbes = 0;
      this.wakeWaiters(stats);
    }
  }
}
