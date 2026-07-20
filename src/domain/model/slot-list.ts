import { Slot } from './slot';

/**
 * Pure helpers to mutate an availability list the same way the legacy
 * system does. Slots are identified by their time-of-day (`start`): the
 * booking events carry a fixed base date in `datetime`, so matching by
 * date would never hit the cached, date-rewritten entries.
 */

export function removeSlotByStart(slots: Slot[], slot: Slot): Slot[] {
  return slots.filter((s) => s.start !== slot.start);
}

/**
 * Inserts the slot keeping the list sorted by `start`, rewriting the date
 * part of `datetime` to the target date. No-op if a slot with the same
 * `start` is already present (idempotency against duplicated events).
 */
export function insertSlotSorted(
  slots: Slot[],
  slot: Slot,
  date: string,
): Slot[] {
  if (slots.some((s) => s.start === slot.start)) {
    return slots;
  }
  const inserted: Slot = {
    price: slot.price,
    duration: slot.duration,
    datetime: `${date} ${slot.start}`,
    start: slot.start,
    end: slot.end,
    _priority: slot._priority,
  };
  const index = slots.findIndex((s) => s.start > slot.start);
  const result = [...slots];
  result.splice(index === -1 ? slots.length : index, 0, inserted);
  return result;
}
