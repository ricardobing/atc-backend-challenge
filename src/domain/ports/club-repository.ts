import { Club } from '../model/club';
import { Court } from '../model/court';
import { Slot } from '../model/slot';

export const CLUB_REPOSITORY = 'CLUB_REPOSITORY';

/**
 * Read-model store for clubs, courts and availability.
 *
 * `undefined` means "never cached" (miss), while an empty array is a valid
 * cached value (e.g. a place without clubs). Dates are `YYYY-MM-DD` strings.
 */
export interface ClubRepository {
  getClubIds(placeId: string): Promise<number[] | undefined>;
  getClub(clubId: number): Promise<Club | undefined>;
  setClubs(placeId: string, clubs: Club[]): Promise<void>;
  patchClub(clubId: number, patch: Partial<Club>): Promise<void>;

  getCourts(clubId: number): Promise<Court[] | undefined>;
  setCourts(clubId: number, courts: Court[]): Promise<void>;
  patchCourt(
    clubId: number,
    courtId: number,
    patch: Partial<Court>,
  ): Promise<void>;

  getSlots(
    clubId: number,
    courtId: number,
    date: string,
  ): Promise<Slot[] | undefined>;
  setSlots(
    clubId: number,
    courtId: number,
    date: string,
    slots: Slot[],
  ): Promise<void>;
  /**
   * A booking in the legacy system marks the slot as taken for the whole
   * window (the event payload carries a fixed base date), so these two
   * mutate every cached date of the court. Both are idempotent.
   */
  removeSlot(clubId: number, courtId: number, slot: Slot): Promise<void>;
  addSlot(clubId: number, courtId: number, slot: Slot): Promise<void>;

  /** Every placeId that has ever been cached, for reconciliation. */
  getKnownPlaceIds(): Promise<string[]>;
  /** Drop availability entries for dates outside the given window. */
  pruneDatesOutside(dates: string[]): Promise<void>;
}
