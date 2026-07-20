import { CircuitBreaker, CircuitOpenError } from './circuit-breaker';

describe('CircuitBreaker', () => {
  const failing = async () => {
    throw new Error('upstream down');
  };
  const ok = async () => 'ok';

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['performance'] });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('stays closed on success and resets the failure count', async () => {
    const breaker = new CircuitBreaker({ failureThreshold: 2 });

    await expect(breaker.execute(failing)).rejects.toThrow('upstream down');
    await expect(breaker.execute(ok)).resolves.toEqual('ok');
    await expect(breaker.execute(failing)).rejects.toThrow('upstream down');

    // never two consecutive failures, so still closed
    expect(breaker.currentState).toEqual('closed');
  });

  it('opens after the failure threshold and fails fast', async () => {
    const breaker = new CircuitBreaker({ failureThreshold: 2 });

    await expect(breaker.execute(failing)).rejects.toThrow('upstream down');
    await expect(breaker.execute(failing)).rejects.toThrow('upstream down');
    expect(breaker.currentState).toEqual('open');

    const fn = jest.fn(ok);
    await expect(breaker.execute(fn)).rejects.toBeInstanceOf(CircuitOpenError);
    expect(fn).not.toHaveBeenCalled();
  });

  it('half-opens after the reset timeout and closes on a successful probe', async () => {
    const breaker = new CircuitBreaker({
      failureThreshold: 1,
      resetTimeoutMs: 30_000,
    });

    await expect(breaker.execute(failing)).rejects.toThrow('upstream down');
    jest.advanceTimersByTime(30_000);

    await expect(breaker.execute(ok)).resolves.toEqual('ok');
    expect(breaker.currentState).toEqual('closed');
  });

  it('re-opens when the probe fails', async () => {
    const breaker = new CircuitBreaker({
      failureThreshold: 1,
      resetTimeoutMs: 30_000,
    });

    await expect(breaker.execute(failing)).rejects.toThrow('upstream down');
    jest.advanceTimersByTime(30_000);
    await expect(breaker.execute(failing)).rejects.toThrow('upstream down');

    expect(breaker.currentState).toEqual('open');
    await expect(breaker.execute(ok)).rejects.toBeInstanceOf(CircuitOpenError);
  });

  it('does not count ignored errors as upstream failures', async () => {
    const breaker = new CircuitBreaker({
      failureThreshold: 1,
      ignore: (error) => (error as Error).message === 'client gave up',
    });

    await expect(
      breaker.execute(async () => {
        throw new Error('client gave up');
      }),
    ).rejects.toThrow('client gave up');

    expect(breaker.currentState).toEqual('closed');
  });
});
