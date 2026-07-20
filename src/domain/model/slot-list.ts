import { Slot } from './slot';

/**
 * Pure helpers to mutate an availability list the same way the legacy
 * system does.
 *
 * The legacy system stores every slot against a fixed base date
 * (2022-08-20) and rewrites it per request with
 * `datetime.replace('2022-08-20', date)`. Two consequences we must
 * replicate exactly:
 *
 * - Booking events carry the *raw* datetime, so slots are matched by
 *   time-of-day (`start`), never by date.
 * - Past-midnight slots (raw datetime on 2022-08-21) are not rewritten
 *   and always sort last, so ordering follows the raw datetime, not the
 *   rewritten one.
 */
const LEGACY_BASE_DATE = '2022-08-20';
// covers both the base date and the past-midnight day (2022-08-21)
const LEGACY_BASE_MONTH = '2022-08-2';

/** Reconstructs the raw (legacy) datetime of a cached slot. */
function rawDatetime(slot: Slot, date: string): string {
  return slot.datetime.startsWith(date)
    ? `${LEGACY_BASE_DATE} ${slot.start}`
    : slot.datetime;
}

export function removeSlotByStart(slots: Slot[], slot: Slot): Slot[] {
  return slots.filter((s) => s.start !== slot.start);
}

/**
 * Inserts the slot preserving the legacy ordering, rewriting `datetime`
 * for the target date. No-op if a slot with the same `start` is already
 * present (idempotency against duplicated events).
 *
 * The incoming slot usually carries the raw legacy datetime (that is
 * what the mock puts in its event payloads), but a datetime already
 * rewritten to some concrete date is normalized back first, so ordering
 * is stable either way.
 */
export function insertSlotSorted(
  slots: Slot[],
  slot: Slot,
  date: string,
): Slot[] {
  if (slots.some((s) => s.start === slot.start)) {
    return slots;
  }
  const raw = slot.datetime.startsWith(LEGACY_BASE_MONTH)
    ? slot.datetime
    : `${LEGACY_BASE_DATE} ${slot.start}`;
  const inserted: Slot = {
    price: slot.price,
    duration: slot.duration,
    datetime: raw.replace(LEGACY_BASE_DATE, date),
    start: slot.start,
    end: slot.end,
    _priority: slot._priority,
  };
  const index = slots.findIndex((s) => rawDatetime(s, date) > raw);
  const result = [...slots];
  result.splice(index === -1 ? slots.length : index, 0, inserted);
  return result;
}
