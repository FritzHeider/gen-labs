import { CircuitBreakerConfig, CircuitBreakerStats, CircuitState } from "./types";

interface InternalProviderStats extends CircuitBreakerStats {
  halfOpenAttempts: number;
}

export class CircuitBreaker {
  private readonly config: Required<CircuitBreakerConfig>;
  private readonly stats: Map<string, InternalProviderStats> = new Map();

  constructor(config?: CircuitBreakerConfig) {
    this.config = {
      failureThreshold: config?.failureThreshold ?? 3,
      resetTimeoutMs: config?.resetTimeoutMs ?? 30000,
      halfOpenMaxAttempts: config?.halfOpenMaxAttempts ?? 1,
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
        halfOpenAttempts: 0,
      };
      this.stats.set(provider, stat);
    }
    return stat;
  }

  /**
   * Evaluates if a request to the provider is allowed.
   * If in OPEN state and reset timeout has elapsed, transitions to HALF-OPEN.
   */
  public canExecute(provider: string): boolean {
    const stats = this.getOrCreateStats(provider);

    if (stats.state === "closed") {
      return true;
    }

    const now = Date.now();

    if (stats.state === "open") {
      if (stats.lastFailureTime !== null && now - stats.lastFailureTime >= this.config.resetTimeoutMs) {
        stats.state = "half-open";
        stats.halfOpenAttempts = 1;
        return true;
      }
      return false;
    }

    if (stats.state === "half-open") {
      if (stats.halfOpenAttempts < this.config.halfOpenMaxAttempts) {
        stats.halfOpenAttempts += 1;
        return true;
      }
      return false;
    }

    return false;
  }

  /**
   * Records a successful execution. Resets failure count and closes the circuit.
   */
  public recordSuccess(provider: string): void {
    const stats = this.getOrCreateStats(provider);
    stats.failureCount = 0;
    stats.halfOpenAttempts = 0;
    stats.state = "closed";
    stats.successCount += 1;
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
      stats.state = "open";
    } else if (stats.state === "closed" && stats.failureCount >= this.config.failureThreshold) {
      stats.state = "open";
    }
  }

  /**
   * Gets current circuit state for a provider.
   */
  public getState(provider: string): CircuitState {
    const stats = this.getOrCreateStats(provider);
    if (stats.state === "open" && stats.lastFailureTime !== null) {
      if (Date.now() - stats.lastFailureTime >= this.config.resetTimeoutMs) {
        return "half-open";
      }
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
   * Resets statistics and closes circuit for one or all providers.
   */
  public reset(provider?: string): void {
    if (provider) {
      this.stats.delete(provider);
    } else {
      this.stats.clear();
    }
  }
}
