import { Injectable } from '@nestjs/common';

import { Club } from '../../domain/model/club';
import { Court } from '../../domain/model/court';
import { Slot } from '../../domain/model/slot';
import {
  insertSlotSorted,
  removeSlotByStart,
} from '../../domain/model/slot-list';
import { ClubRepository } from '../../domain/ports/club-repository';

/**
 * Single-process fallback store. Functionally equivalent to the Redis
 * adapter, used when no REDIS_URL is configured (local dev, unit tests).
 * Not suitable for multi-instance deployments: each replica would hold
 * its own copy and event-driven patches would diverge.
 */
@Injectable()
export class InMemoryClubRepository implements ClubRepository {
  private clubIdsByPlace = new Map<string, number[]>();
  private clubs = new Map<number, Club>();
  private courts = new Map<number, Court[]>();
  private slots = new Map<string, Slot[]>();

  private slotKey(clubId: number, courtId: number, date: string): string {
    return `${clubId}:${courtId}:${date}`;
  }

  async getClubIds(placeId: string): Promise<number[] | undefined> {
    return this.clubIdsByPlace.get(placeId);
  }

  async getClub(clubId: number): Promise<Club | undefined> {
    return this.clubs.get(clubId);
  }

  async setClubs(placeId: string, clubs: Club[]): Promise<void> {
    this.clubIdsByPlace.set(
      placeId,
      clubs.map((club) => club.id),
    );
    for (const club of clubs) {
      this.clubs.set(club.id, club);
    }
  }

  async patchClub(clubId: number, patch: Partial<Club>): Promise<void> {
    const club = this.clubs.get(clubId);
    if (club) {
      this.clubs.set(clubId, { ...club, ...patch });
    }
  }

  async getCourts(clubId: number): Promise<Court[] | undefined> {
    return this.courts.get(clubId);
  }

  async setCourts(clubId: number, courts: Court[]): Promise<void> {
    this.courts.set(clubId, courts);
  }

  async patchCourt(
    clubId: number,
    courtId: number,
    patch: Partial<Court>,
  ): Promise<void> {
    const courts = this.courts.get(clubId);
    if (courts) {
      this.courts.set(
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
    return this.slots.get(this.slotKey(clubId, courtId, date));
  }

  async setSlots(
    clubId: number,
    courtId: number,
    date: string,
    slots: Slot[],
  ): Promise<void> {
    this.slots.set(this.slotKey(clubId, courtId, date), slots);
  }

  async removeSlot(clubId: number, courtId: number, slot: Slot): Promise<void> {
    for (const [key, slots] of this.slots) {
      if (key.startsWith(`${clubId}:${courtId}:`)) {
        this.slots.set(key, removeSlotByStart(slots, slot));
      }
    }
  }

  async addSlot(clubId: number, courtId: number, slot: Slot): Promise<void> {
    const prefix = `${clubId}:${courtId}:`;
    for (const [key, slots] of this.slots) {
      if (key.startsWith(prefix)) {
        const date = key.slice(prefix.length);
        this.slots.set(key, insertSlotSorted(slots, slot, date));
      }
    }
  }

  async getKnownPlaceIds(): Promise<string[]> {
    return [...this.clubIdsByPlace.keys()];
  }

  async pruneDatesOutside(dates: string[]): Promise<void> {
    const keep = new Set(dates);
    for (const key of this.slots.keys()) {
      const date = key.split(':')[2];
      if (!keep.has(date)) {
        this.slots.delete(key);
      }
    }
  }
}
