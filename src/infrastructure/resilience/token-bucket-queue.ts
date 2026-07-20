import { RequestPriority } from '../../domain/ports/aquila-tu-cancha.client';

export class QueueTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Timed out after ${timeoutMs}ms waiting for a request token`);
    this.name = 'QueueTimeoutError';
  }
}

interface Waiter {
  resolve: () => void;
  reject: (error: Error) => void;
  timer?: NodeJS.Timeout;
}

const PRIORITY_ORDER: RequestPriority[] = ['high', 'normal', 'low'];

/**
 * Token bucket that mirrors the mock's sliding-window rate limiter: at
 * most `capacity` requests may start within any `windowMs` window. Each
 * consumed token is returned `windowMs` after the request *settled* — a
 * deliberately conservative reading of the upstream limiter (which
 * counts from receive time), so we can never run ahead of it no matter
 * the network jitter.
 *
 * Excess work queues up and is released in priority order (high before
 * normal before low, FIFO within a priority).
 */
export class TokenBucketQueue {
  private tokens: number;
  private readonly waiting: Record<RequestPriority, Waiter[]> = {
    high: [],
    normal: [],
    low: [],
  };
  private readonly refundTimers = new Set<NodeJS.Timeout>();

  constructor(
    private readonly capacity: number,
    private readonly windowMs = 60_000,
  ) {
    this.tokens = capacity;
  }

  get availableTokens(): number {
    return this.tokens;
  }

  get pending(): number {
    return PRIORITY_ORDER.reduce((n, p) => n + this.waiting[p].length, 0);
  }

  async run<T>(
    fn: () => Promise<T>,
    priority: RequestPriority = 'normal',
    timeoutMs?: number,
  ): Promise<T> {
    await this.acquire(priority, timeoutMs);
    try {
      return await fn();
    } finally {
      // Refund only once the request settled: the mock releases its own
      // counter 60s after *receiving* a request, so counting from our
      // send time could overlap ahead of it under network jitter. The
      // response time is always later than the receive time, so this can
      // never outpace the upstream window.
      this.scheduleRefund();
    }
  }

  private acquire(
    priority: RequestPriority,
    timeoutMs?: number,
  ): Promise<void> {
    if (this.tokens > 0) {
      this.tokens--;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const waiter: Waiter = { resolve, reject };
      if (timeoutMs !== undefined) {
        waiter.timer = setTimeout(() => {
          const queue = this.waiting[priority];
          const index = queue.indexOf(waiter);
          if (index !== -1) {
            queue.splice(index, 1);
            reject(new QueueTimeoutError(timeoutMs));
          }
        }, timeoutMs);
        waiter.timer.unref?.();
      }
      this.waiting[priority].push(waiter);
    });
  }

  private scheduleRefund(): void {
    const timer = setTimeout(() => {
      this.refundTimers.delete(timer);
      this.refund();
    }, this.windowMs);
    timer.unref?.();
    this.refundTimers.add(timer);
  }

  private refund(): void {
    for (const priority of PRIORITY_ORDER) {
      const waiter = this.waiting[priority].shift();
      if (waiter) {
        // Hand the token straight to the next waiter; its run() will
        // schedule the next refund once its own request settles.
        if (waiter.timer) clearTimeout(waiter.timer);
        waiter.resolve();
        return;
      }
    }
    this.tokens++;
  }

  /** Cancels pending work and timers (used on application shutdown). */
  dispose(): void {
    for (const timer of this.refundTimers) clearTimeout(timer);
    this.refundTimers.clear();
    for (const priority of PRIORITY_ORDER) {
      for (const waiter of this.waiting[priority]) {
        if (waiter.timer) clearTimeout(waiter.timer);
        waiter.reject(new Error('Queue disposed'));
      }
      this.waiting[priority] = [];
    }
  }
}
