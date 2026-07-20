import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { Club } from '../../domain/model/club';
import { Court } from '../../domain/model/court';
import { Slot } from '../../domain/model/slot';
import { Zone } from '../../domain/model/zone';
import {
  AlquilaTuCanchaClient,
  RequestOptions,
} from '../../domain/ports/aquila-tu-cancha.client';
import {
  CircuitBreaker,
  CircuitOpenError,
} from '../resilience/circuit-breaker';
import {
  QueueTimeoutError,
  TokenBucketQueue,
} from '../resilience/token-bucket-queue';
import { HTTPAlquilaTuCanchaClient } from './http-alquila-tu-cancha.client';

/**
 * Decorates the HTTP client with the two safety nets every call to the
 * legacy API must go through:
 *
 * - a token-bucket queue that keeps us under the upstream rate limit
 *   (with priorities, so user-facing misses jump ahead of bulk syncs);
 * - a circuit breaker so a dead upstream fails fast instead of piling up
 *   queued requests.
 *
 * Queue timeouts (the caller not wanting to wait) do not count as
 * upstream failures for the breaker.
 */
@Injectable()
export class ResilientAlquilaTuCanchaClient
  implements AlquilaTuCanchaClient, OnModuleDestroy
{
  private readonly logger = new Logger(ResilientAlquilaTuCanchaClient.name);
  readonly queue: TokenBucketQueue;
  readonly breaker: CircuitBreaker;

  constructor(
    private readonly http: HTTPAlquilaTuCanchaClient,
    config: ConfigService,
  ) {
    this.queue = new TokenBucketQueue(
      Number(config.get('ATC_MAX_REQUESTS_PER_MINUTE', 55)),
    );
    this.breaker = new CircuitBreaker({
      failureThreshold: Number(config.get('CIRCUIT_FAILURE_THRESHOLD', 3)),
      resetTimeoutMs: Number(config.get('CIRCUIT_RESET_TIMEOUT_MS', 30_000)),
      ignore: (error) => error instanceof QueueTimeoutError,
    });
  }

  getZones(options?: RequestOptions): Promise<Zone[]> {
    return this.call(() => this.http.getZones(), options);
  }

  getClubs(placeId: string, options?: RequestOptions): Promise<Club[]> {
    return this.call(() => this.http.getClubs(placeId), options);
  }

  getClub(clubId: number, options?: RequestOptions): Promise<Club> {
    return this.call(() => this.http.getClub(clubId), options);
  }

  getCourts(clubId: number, options?: RequestOptions): Promise<Court[]> {
    return this.call(() => this.http.getCourts(clubId), options);
  }

  getCourt(
    clubId: number,
    courtId: number,
    options?: RequestOptions,
  ): Promise<Court> {
    return this.call(() => this.http.getCourt(clubId, courtId), options);
  }

  getAvailableSlots(
    clubId: number,
    courtId: number,
    date: Date,
    options?: RequestOptions,
  ): Promise<Slot[]> {
    return this.call(
      () => this.http.getAvailableSlots(clubId, courtId, date),
      options,
    );
  }

  private call<T>(fn: () => Promise<T>, options?: RequestOptions): Promise<T> {
    return this.breaker
      .execute(() =>
        this.queue.run(fn, options?.priority ?? 'normal', options?.timeoutMs),
      )
      .catch((error) => {
        if (error instanceof CircuitOpenError) {
          this.logger.warn('Upstream circuit open, failing fast');
        }
        throw error;
      });
  }

  onModuleDestroy(): void {
    this.queue.dispose();
  }
}
