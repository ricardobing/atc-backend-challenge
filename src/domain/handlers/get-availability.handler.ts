import { Inject, Logger } from '@nestjs/common';
import { IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import * as moment from 'moment';

import {
  ClubWithAvailability,
  GetAvailabilityQuery,
} from '../commands/get-availaiblity.query';
import { Club } from '../model/club';
import { Court } from '../model/court';
import { Slot } from '../model/slot';
import {
  ALQUILA_TU_CANCHA_CLIENT,
  AlquilaTuCanchaClient,
  RequestOptions,
} from '../ports/aquila-tu-cancha.client';
import { CLUB_REPOSITORY, ClubRepository } from '../ports/club-repository';

/**
 * Serves availability from the local read model. The legacy API is only
 * hit on a cache miss (cold start, unknown place), with high priority
 * and a bounded wait; whatever it returns is cached for the next call.
 *
 * This handler never throws: if a piece of data cannot be obtained it
 * degrades to the last known value or an empty list — stale beats down.
 */
@QueryHandler(GetAvailabilityQuery)
export class GetAvailabilityHandler
  implements IQueryHandler<GetAvailabilityQuery>
{
  private readonly logger = new Logger(GetAvailabilityHandler.name);
  private readonly missOptions: RequestOptions = {
    priority: 'high',
    timeoutMs: 15_000,
  };

  constructor(
    @Inject(ALQUILA_TU_CANCHA_CLIENT)
    private client: AlquilaTuCanchaClient,
    @Inject(CLUB_REPOSITORY)
    private repository: ClubRepository,
  ) {}

  async execute(query: GetAvailabilityQuery): Promise<ClubWithAvailability[]> {
    const dateKey = moment(query.date).format('YYYY-MM-DD');
    const clubs = await this.getClubs(query.placeId);
    return Promise.all(
      clubs.map(async (club) => {
        const courts = await this.getCourts(club.id);
        const courts_with_availability = await Promise.all(
          courts.map(async (court) => ({
            ...court,
            available: await this.getSlots(
              club.id,
              court.id,
              query.date,
              dateKey,
            ),
          })),
        );
        return { ...club, courts: courts_with_availability };
      }),
    );
  }

  private async getClubs(placeId: string): Promise<Club[]> {
    const cached = await this.fromStore(async () => {
      const ids = await this.repository.getClubIds(placeId);
      if (!ids) return undefined;
      const clubs = await Promise.all(
        ids.map((id) => this.repository.getClub(id)),
      );
      return clubs.every((club): club is Club => club !== undefined)
        ? (clubs as Club[])
        : undefined;
    });
    if (cached) return cached;

    return this.fromUpstream([], async () => {
      const clubs = await this.client.getClubs(placeId, this.missOptions);
      await this.repository.setClubs(placeId, clubs);
      return clubs;
    });
  }

  private async getCourts(clubId: number): Promise<Court[]> {
    const cached = await this.fromStore(() =>
      this.repository.getCourts(clubId),
    );
    if (cached) return cached;

    return this.fromUpstream([], async () => {
      const courts = await this.client.getCourts(clubId, this.missOptions);
      await this.repository.setCourts(clubId, courts);
      return courts;
    });
  }

  private async getSlots(
    clubId: number,
    courtId: number,
    date: Date,
    dateKey: string,
  ): Promise<Slot[]> {
    const cached = await this.fromStore(() =>
      this.repository.getSlots(clubId, courtId, dateKey),
    );
    if (cached) return cached;

    return this.fromUpstream([], async () => {
      const slots = await this.client.getAvailableSlots(
        clubId,
        courtId,
        date,
        this.missOptions,
      );
      await this.repository.setSlots(clubId, courtId, dateKey, slots);
      return slots;
    });
  }

  private async fromStore<T>(
    read: () => Promise<T | undefined>,
  ): Promise<T | undefined> {
    try {
      return await read();
    } catch (error) {
      this.logger.warn(`Read model unavailable: ${(error as Error).message}`);
      return undefined;
    }
  }

  private async fromUpstream<T>(
    fallback: T,
    fetch: () => Promise<T>,
  ): Promise<T> {
    try {
      return await fetch();
    } catch (error) {
      this.logger.warn(
        `Upstream unavailable, degrading to fallback: ${
          (error as Error).message
        }`,
      );
      return fallback;
    }
  }
}
