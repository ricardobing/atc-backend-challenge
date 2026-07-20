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
 * Token bucket that mirrors the mock's rate limiter: it allows at most
 * `capacity` request starts within any sliding 60s window (each consumed
 * token is returned `windowMs` after the request *started*, which is
 * exactly how the mock decrements its counter).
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
    this.scheduleRefund();
    return fn();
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
        // Hand the token straight to the next waiter, whose request
        // starts now: its own refund is scheduled from this moment.
        if (waiter.timer) clearTimeout(waiter.timer);
        this.scheduleRefund();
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
