export type CircuitState = "CLOSED" | "OPEN" | "HALF_OPEN";

export interface CircuitBreakerOptions {
  failureThreshold?: number;
  resetTimeoutMs?: number;
  halfOpenMaxProbes?: number;
  now?: () => number;
}

export interface CircuitSnapshot {
  state: CircuitState;
  consecutiveFailures: number;
  openedAt: number | null;
}

export class CircuitOpenError extends Error {
  readonly serverName: string;
  readonly retryAfterMs: number;

  constructor(serverName: string, retryAfterMs: number) {
    super(
      `Circuit breaker is OPEN for upstream server "${serverName}" (retry after ${retryAfterMs}ms)`,
    );
    this.name = "CircuitOpenError";
    this.serverName = serverName;
    this.retryAfterMs = retryAfterMs;
  }
}

/**
 * Three-state (CLOSED / OPEN / HALF_OPEN) circuit breaker protecting workers from
 * cascading stalls when an upstream MCP server becomes unhealthy.
 */
export class CircuitBreaker {
  private readonly failureThreshold: number;
  private readonly resetTimeoutMs: number;
  private readonly halfOpenMaxProbes: number;
  private readonly now: () => number;

  private state: CircuitState = "CLOSED";
  private consecutiveFailures = 0;
  private openedAt: number | null = null;
  private halfOpenInFlight = 0;

  constructor(
    private readonly serverName: string,
    options: CircuitBreakerOptions = {},
  ) {
    this.failureThreshold = Math.max(1, options.failureThreshold ?? 5);
    this.resetTimeoutMs = Math.max(10, options.resetTimeoutMs ?? 30_000);
    this.halfOpenMaxProbes = Math.max(1, options.halfOpenMaxProbes ?? 1);
    this.now = options.now ?? (() => Date.now());
  }

  getSnapshot(): CircuitSnapshot {
    this.maybeTransitionToHalfOpen();
    return {
      state: this.state,
      consecutiveFailures: this.consecutiveFailures,
      openedAt: this.openedAt,
    };
  }

  async execute<T>(fn: () => Promise<T>): Promise<T> {
    this.maybeTransitionToHalfOpen();

    if (this.state === "OPEN") {
      const elapsed = this.openedAt !== null ? this.now() - this.openedAt : 0;
      const retryAfterMs = Math.max(1, this.resetTimeoutMs - elapsed);
      throw new CircuitOpenError(this.serverName, retryAfterMs);
    }

    const isProbe = this.state === "HALF_OPEN";
    if (isProbe) {
      if (this.halfOpenInFlight >= this.halfOpenMaxProbes) {
        throw new CircuitOpenError(this.serverName, this.resetTimeoutMs);
      }
      this.halfOpenInFlight += 1;
    }

    try {
      const result = await fn();
      this.recordSuccess();
      return result;
    } catch (err) {
      this.recordFailure();
      throw err;
    } finally {
      if (isProbe) {
        this.halfOpenInFlight = Math.max(0, this.halfOpenInFlight - 1);
      }
    }
  }

  private maybeTransitionToHalfOpen(): void {
    if (
      this.state === "OPEN" &&
      this.openedAt !== null &&
      this.now() - this.openedAt >= this.resetTimeoutMs
    ) {
      this.state = "HALF_OPEN";
      this.halfOpenInFlight = 0;
    }
  }

  private recordSuccess(): void {
    this.state = "CLOSED";
    this.consecutiveFailures = 0;
    this.openedAt = null;
  }

  private recordFailure(): void {
    this.consecutiveFailures += 1;
    if (this.state === "HALF_OPEN" || this.consecutiveFailures >= this.failureThreshold) {
      this.state = "OPEN";
      this.openedAt = this.now();
    }
  }
}

/**
 * Per-server circuit breaker registry.
 */
export class CircuitBreakerRegistry {
  private readonly breakers = new Map<string, CircuitBreaker>();

  constructor(private readonly defaultOptions: CircuitBreakerOptions = {}) {}

  get(serverName: string): CircuitBreaker {
    let breaker = this.breakers.get(serverName);
    if (!breaker) {
      breaker = new CircuitBreaker(serverName, this.defaultOptions);
      this.breakers.set(serverName, breaker);
    }
    return breaker;
  }

  execute<T>(serverName: string, fn: () => Promise<T>): Promise<T> {
    return this.get(serverName).execute(fn);
  }

  getAllSnapshots(): Record<string, CircuitSnapshot> {
    const snapshots: Record<string, CircuitSnapshot> = {};
    for (const [name, breaker] of this.breakers.entries()) {
      snapshots[name] = breaker.getSnapshot();
    }
    return snapshots;
  }
}
