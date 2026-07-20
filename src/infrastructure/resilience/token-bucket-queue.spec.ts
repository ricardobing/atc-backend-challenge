import { QueueTimeoutError, TokenBucketQueue } from './token-bucket-queue';

describe('TokenBucketQueue', () => {
  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['performance'] });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  // jest 28 has no advanceTimersByTimeAsync (added in 29): advance the
  // clock and drain the microtask queue so promise chains settle
  async function advance(ms: number): Promise<void> {
    jest.advanceTimersByTime(ms);
    for (let i = 0; i < 10; i++) {
      await Promise.resolve();
    }
  }

  const task = (log: string[], name: string) => async () => {
    log.push(name);
    return name;
  };

  it('runs immediately while tokens are available', async () => {
    const queue = new TokenBucketQueue(2);
    const log: string[] = [];

    await queue.run(task(log, 'a'));
    await queue.run(task(log, 'b'));

    expect(log).toEqual(['a', 'b']);
    expect(queue.availableTokens).toEqual(0);
  });

  it('holds work beyond capacity until a token is refunded after the window', async () => {
    const queue = new TokenBucketQueue(1, 60_000);
    const log: string[] = [];

    await queue.run(task(log, 'first'));
    const second = queue.run(task(log, 'second'));

    await advance(59_000);
    expect(log).toEqual(['first']);

    await advance(1_000);
    await second;
    expect(log).toEqual(['first', 'second']);
  });

  it('releases waiters by priority, FIFO within the same priority', async () => {
    const queue = new TokenBucketQueue(1, 60_000);
    const log: string[] = [];

    await queue.run(task(log, 'warm'));
    const pending = [
      queue.run(task(log, 'low-1'), 'low'),
      queue.run(task(log, 'normal-1'), 'normal'),
      queue.run(task(log, 'high-1'), 'high'),
      queue.run(task(log, 'high-2'), 'high'),
    ];

    // one token is refunded per window per settled request
    for (let i = 0; i < 5; i++) {
      await advance(60_000);
    }
    await Promise.all(pending);

    expect(log).toEqual(['warm', 'high-1', 'high-2', 'normal-1', 'low-1']);
  });

  it('rejects with QueueTimeoutError when the wait exceeds the timeout', async () => {
    const queue = new TokenBucketQueue(1, 60_000);
    const log: string[] = [];

    await queue.run(task(log, 'first'));
    const timedOut = queue.run(task(log, 'second'), 'high', 5_000);
    const expectation =
      expect(timedOut).rejects.toBeInstanceOf(QueueTimeoutError);

    await advance(5_000);
    await expectation;

    // the timed out task never runs, even once tokens come back
    await advance(60_000);
    expect(log).toEqual(['first']);
  });

  it('propagates task failures without losing the token accounting', async () => {
    const queue = new TokenBucketQueue(1, 60_000);

    await expect(
      queue.run(async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');

    await advance(60_000);
    expect(queue.availableTokens).toEqual(1);
  });
});
