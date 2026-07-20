import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Redis } from 'ioredis';

import { Club } from '../../domain/model/club';
import { Court } from '../../domain/model/court';
import { Slot } from '../../domain/model/slot';
import {
  insertSlotSorted,
  removeSlotByStart,
} from '../../domain/model/slot-list';
import { ClubRepository } from '../../domain/ports/club-repository';

/**
 * Redis-backed read model, shared by every API replica so that the
 * warmup, the event-driven patches and the reconciliation job only need
 * to happen once for the whole fleet.
 *
 * Key layout:
 *   places                      SET of known placeIds
 *   place:{placeId}             JSON number[] of club ids (order matters)
 *   club:{clubId}               JSON Club
 *   courts:{clubId}             JSON Court[] (order matters)
 *   slots:{clubId}:{courtId}:{date}  JSON Slot[] (order matters)
 *
 * No TTLs: stale data is explicitly preferred over no data, and the
 * reconciliation job is responsible for freshness and pruning.
 */
@Injectable()
export class RedisClubRepository implements ClubRepository, OnModuleDestroy {
  private readonly logger = new Logger(RedisClubRepository.name);

  constructor(private readonly redis: Redis) {}

  private slotKey(clubId: number, courtId: number, date: string): string {
    return `slots:${clubId}:${courtId}:${date}`;
  }

  private async getJSON<T>(key: string): Promise<T | undefined> {
    const raw = await this.redis.get(key);
    return raw === null ? undefined : (JSON.parse(raw) as T);
  }

  async getClubIds(placeId: string): Promise<number[] | undefined> {
    return this.getJSON<number[]>(`place:${placeId}`);
  }

  async getClub(clubId: number): Promise<Club | undefined> {
    return this.getJSON<Club>(`club:${clubId}`);
  }

  async setClubs(placeId: string, clubs: Club[]): Promise<void> {
    const pipeline = this.redis.pipeline();
    pipeline.sadd('places', placeId);
    pipeline.set(`place:${placeId}`, JSON.stringify(clubs.map((c) => c.id)));
    for (const club of clubs) {
      pipeline.set(`club:${club.id}`, JSON.stringify(club));
    }
    await pipeline.exec();
  }

  async patchClub(clubId: number, patch: Partial<Club>): Promise<void> {
    const club = await this.getClub(clubId);
    if (club) {
      await this.redis.set(
        `club:${clubId}`,
        JSON.stringify({ ...club, ...patch }),
      );
    }
  }

  async getCourts(clubId: number): Promise<Court[] | undefined> {
    return this.getJSON<Court[]>(`courts:${clubId}`);
  }

  async setCourts(clubId: number, courts: Court[]): Promise<void> {
    await this.redis.set(`courts:${clubId}`, JSON.stringify(courts));
  }

  async patchCourt(
    clubId: number,
    courtId: number,
    patch: Partial<Court>,
  ): Promise<void> {
    const courts = await this.getCourts(clubId);
    if (courts) {
      await this.setCourts(
        clubId,
        courts.map((court) =>
          court.id === courtId ? { ...court, ...patch } : court,
        ),
      );
    }
  }

  async getSlots(
    clubId: number,
    courtId: number,
    date: string,
  ): Promise<Slot[] | undefined> {
    return this.getJSON<Slot[]>(this.slotKey(clubId, courtId, date));
  }

  async setSlots(
    clubId: number,
    courtId: number,
    date: string,
    slots: Slot[],
  ): Promise<void> {
    await this.redis.set(
      this.slotKey(clubId, courtId, date),
      JSON.stringify(slots),
    );
  }

  async removeSlot(clubId: number, courtId: number, slot: Slot): Promise<void> {
    await this.mutateCourtDates(clubId, courtId, (slots) =>
      removeSlotByStart(slots, slot),
    );
  }

  async addSlot(clubId: number, courtId: number, slot: Slot): Promise<void> {
    await this.mutateCourtDates(clubId, courtId, (slots, date) =>
      insertSlotSorted(slots, slot, date),
    );
  }

  private async mutateCourtDates(
    clubId: number,
    courtId: number,
    mutate: (slots: Slot[], date: string) => Slot[],
  ): Promise<void> {
    const prefix = `slots:${clubId}:${courtId}:`;
    const keys = await this.scan(`${prefix}*`);
    for (const key of keys) {
      const date = key.slice(prefix.length);
      const slots = await this.getJSON<Slot[]>(key);
      if (slots) {
        await this.redis.set(key, JSON.stringify(mutate(slots, date)));
      }
    }
  }

  async getKnownPlaceIds(): Promise<string[]> {
    return this.redis.smembers('places');
  }

  async pruneDatesOutside(dates: string[]): Promise<void> {
    const keep = new Set(dates);
    const keys = await this.scan('slots:*');
    const expired = keys.filter((key) => !keep.has(key.split(':')[3]));
    if (expired.length) {
      await this.redis.del(...expired);
      this.logger.log(`Pruned ${expired.length} expired availability keys`);
    }
  }

  private async scan(pattern: string): Promise<string[]> {
    const keys: string[] = [];
    let cursor = '0';
    do {
      const [next, batch] = await this.redis.scan(
        cursor,
        'MATCH',
        pattern,
        'COUNT',
        100,
      );
      cursor = next;
      keys.push(...batch);
    } while (cursor !== '0');
    return keys;
  }

  async onModuleDestroy(): Promise<void> {
    await this.redis.quit();
  }
}
