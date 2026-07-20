export class CircuitOpenError extends Error {
  constructor() {
    super('Circuit breaker is open, refusing to call upstream');
    this.name = 'CircuitOpenError';
  }
}

type State = 'closed' | 'open' | 'half-open';

export interface CircuitBreakerOptions {
  /** Consecutive failures needed to open the circuit. */
  failureThreshold?: number;
  /** How long the circuit stays open before probing again. */
  resetTimeoutMs?: number;
  /** Errors matching this predicate do not count as upstream failures. */
  ignore?: (error: unknown) => boolean;
}

/**
 * Minimal circuit breaker: after N consecutive failures it fails fast for
 * `resetTimeoutMs`, then lets a single probe request through (half-open).
 * A successful probe closes the circuit, a failed one re-opens it.
 */
export class CircuitBreaker {
  private state: State = 'closed';
  private failures = 0;
  private openedAt = 0;
  private probing = false;
  private readonly failureThreshold: number;
  private readonly resetTimeoutMs: number;
  private readonly ignore: (error: unknown) => boolean;

  constructor(options: CircuitBreakerOptions = {}) {
    this.failureThreshold = options.failureThreshold ?? 3;
    this.resetTimeoutMs = options.resetTimeoutMs ?? 30_000;
    this.ignore = options.ignore ?? (() => false);
  }

  get currentState(): State {
    return this.state;
  }

  async execute<T>(fn: () => Promise<T>): Promise<T> {
    if (this.state === 'open') {
      if (Date.now() - this.openedAt < this.resetTimeoutMs) {
        throw new CircuitOpenError();
      }
      this.state = 'half-open';
    }
    if (this.state === 'half-open') {
      if (this.probing) {
        throw new CircuitOpenError();
      }
      this.probing = true;
    }
    try {
      const result = await fn();
      this.onSuccess();
      return result;
    } catch (error) {
      if (this.ignore(error)) {
        this.probing = false;
        throw error;
      }
      this.onFailure();
      throw error;
    }
  }

  private onSuccess(): void {
    this.state = 'closed';
    this.failures = 0;
    this.probing = false;
  }

  private onFailure(): void {
    this.failures++;
    this.probing = false;
    if (this.state === 'half-open' || this.failures >= this.failureThreshold) {
      this.state = 'open';
      this.openedAt = Date.now();
    }
  }
}
