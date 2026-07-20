import { Club } from '../model/club';
import { Court } from '../model/court';
import { Slot } from '../model/slot';
import { Zone } from '../model/zone';

export const ALQUILA_TU_CANCHA_CLIENT = 'ALQUILA_TU_CANCHA_CLIENT';

/**
 * `high` is reserved for user-facing cache misses, `normal` for event-driven
 * resyncs and `low` for background warmup/reconciliation, so bulk syncs never
 * starve interactive traffic when the upstream rate limit is under pressure.
 */
export type RequestPriority = 'high' | 'normal' | 'low';

export interface RequestOptions {
  priority?: RequestPriority;
  /** Give up if the request cannot start within this time. */
  timeoutMs?: number;
}

export interface AlquilaTuCanchaClient {
  getZones(options?: RequestOptions): Promise<Zone[]>;
  getClubs(placeId: string, options?: RequestOptions): Promise<Club[]>;
  getClub(clubId: number, options?: RequestOptions): Promise<Club>;
  getCourts(clubId: number, options?: RequestOptions): Promise<Court[]>;
  getCourt(
    clubId: number,
    courtId: number,
    options?: RequestOptions,
  ): Promise<Court>;
  getAvailableSlots(
    clubId: number,
    courtId: number,
    date: Date,
    options?: RequestOptions,
  ): Promise<Slot[]>;
}
