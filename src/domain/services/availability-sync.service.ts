import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as moment from 'moment';

import {
  ALQUILA_TU_CANCHA_CLIENT,
  AlquilaTuCanchaClient,
  RequestPriority,
} from '../ports/aquila-tu-cancha.client';
import { CLUB_REPOSITORY, ClubRepository } from '../ports/club-repository';

export const AVAILABILITY_WINDOW_DAYS = 7;

/** The dates we must keep warm: today plus the next 6 days. */
export function availabilityWindow(now = new Date()): string[] {
  return Array.from({ length: AVAILABILITY_WINDOW_DAYS }, (_, i) =>
    moment(now).add(i, 'days').format('YYYY-MM-DD'),
  );
}

/**
 * Keeps the read model in sync with the legacy API:
 *
 * - initial warmup on boot (zones -> clubs -> courts -> slots for the
 *   whole 7-day window) at low priority;
 * - targeted resyncs requested by event handlers (normal priority);
 * - a periodic reconciliation pass, as a safety net against missed or
 *   duplicated events and process restarts, which also rolls the date
 *   window forward and prunes expired entries.
 *
 * Concurrent syncs for the same scope are coalesced: an openhours change
 * storm on one club results in a single in-flight resync.
 */
@Injectable()
export class AvailabilitySyncService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(AvailabilitySyncService.name);
  private readonly enabled: boolean;
  private readonly reconcileIntervalMs: number;
  private reconcileTimer?: NodeJS.Timeout;
  private readonly inFlight = new Map<string, Promise<void>>();

  constructor(
    @Inject(ALQUILA_TU_CANCHA_CLIENT)
    private readonly client: AlquilaTuCanchaClient,
    @Inject(CLUB_REPOSITORY)
    private readonly repository: ClubRepository,
    config: ConfigService,
  ) {
    this.enabled = config.get('SYNC_ENABLED', 'true') !== 'false';
    this.reconcileIntervalMs =
      Number(config.get('RECONCILE_INTERVAL_SECONDS', 300)) * 1000;
  }

  onApplicationBootstrap(): void {
    if (!this.enabled) {
      this.logger.log('Background sync disabled (SYNC_ENABLED=false)');
      return;
    }
    this.syncAll('low').catch((error) =>
      this.logger.warn(`Initial warmup failed: ${error.message}`),
    );
    this.reconcileTimer = setInterval(() => {
      this.reconcile().catch((error) =>
        this.logger.warn(`Reconciliation failed: ${error.message}`),
      );
    }, this.reconcileIntervalMs);
    this.reconcileTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.reconcileTimer) clearInterval(this.reconcileTimer);
  }

  /** Full pass over every zone. Used for warmup and reconciliation. */
  async syncAll(priority: RequestPriority): Promise<void> {
    return this.coalesced('all', async () => {
      const started = Date.now();
      const placeIds = await this.knownOrRemotePlaceIds(priority);
      for (const placeId of placeIds) {
        await this.doSyncPlace(placeId, priority);
      }
      this.logger.log(
        `Synced ${placeIds.length} zones in ${Date.now() - started}ms`,
      );
    });
  }

  /** Refreshes clubs of a place, their courts and their availability. */
  syncPlace(placeId: string, priority: RequestPriority): Promise<void> {
    return this.coalesced(`place:${placeId}`, () =>
      this.doSyncPlace(placeId, priority),
    );
  }

  /**
   * Refreshes the full availability window of every court of a club.
   * Used when a club's openhours change.
   */
  syncClubAvailability(
    clubId: number,
    priority: RequestPriority,
  ): Promise<void> {
    return this.coalesced(`club-availability:${clubId}`, async () => {
      const courts =
        (await this.repository.getCourts(clubId)) ??
        (await this.syncCourts(clubId, priority));
      for (const court of courts) {
        await this.syncCourtSlots(clubId, court.id, priority);
      }
    });
  }

  /** Reconciliation pass: refresh everything and drop expired dates. */
  async reconcile(): Promise<void> {
    await this.syncAll('low');
    await this.repository.pruneDatesOutside(availabilityWindow());
  }

  private async doSyncPlace(
    placeId: string,
    priority: RequestPriority,
  ): Promise<void> {
    const clubs = await this.client.getClubs(placeId, { priority });
    await this.repository.setClubs(placeId, clubs);
    for (const club of clubs) {
      await this.syncCourts(club.id, priority);
      await this.syncClubAvailability(club.id, priority);
    }
  }

  private async syncCourts(clubId: number, priority: RequestPriority) {
    const courts = await this.client.getCourts(clubId, { priority });
    await this.repository.setCourts(clubId, courts);
    return courts;
  }

  private async syncCourtSlots(
    clubId: number,
    courtId: number,
    priority: RequestPriority,
  ): Promise<void> {
    for (const date of availabilityWindow()) {
      const slots = await this.client.getAvailableSlots(
        clubId,
        courtId,
        moment(date, 'YYYY-MM-DD').toDate(),
        { priority },
      );
      await this.repository.setSlots(clubId, courtId, date, slots);
    }
  }

  private async knownOrRemotePlaceIds(
    priority: RequestPriority,
  ): Promise<string[]> {
    const known = await this.repository.getKnownPlaceIds();
    if (known.length) return known;
    const zones = await this.client.getZones({ priority });
    return zones.map((zone) => zone.placeid);
  }

  private coalesced(key: string, work: () => Promise<void>): Promise<void> {
    const existing = this.inFlight.get(key);
    if (existing) return existing;
    const promise = work().finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, promise);
    return promise;
  }
}
