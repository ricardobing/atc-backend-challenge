import { aSlot } from '../../testing/factories';
import { insertSlotSorted, removeSlotByStart } from './slot-list';

describe('slot-list helpers', () => {
  const date = '2026-07-25';
  const cached = (start: string) =>
    aSlot(start, { datetime: `${date} ${start}` });

  describe('removeSlotByStart', () => {
    it('removes the slot matching by time-of-day, ignoring the date', () => {
      const slots = [cached('09:00'), cached('10:00'), cached('11:00')];

      // events carry the legacy base date, not the cached one
      const result = removeSlotByStart(slots, aSlot('10:00'));

      expect(result.map((s) => s.start)).toEqual(['09:00', '11:00']);
    });

    it('is idempotent', () => {
      const slots = [cached('09:00')];
      const once = removeSlotByStart(slots, aSlot('09:00'));

      expect(removeSlotByStart(once, aSlot('09:00'))).toEqual([]);
    });
  });

  describe('insertSlotSorted', () => {
    it('inserts in order rewriting the datetime for the cached date', () => {
      const slots = [cached('09:00'), cached('11:00')];

      const result = insertSlotSorted(slots, aSlot('10:00'), date);

      expect(result.map((s) => s.start)).toEqual(['09:00', '10:00', '11:00']);
      expect(result[1].datetime).toEqual('2026-07-25 10:00');
    });

    it('is idempotent against duplicated events', () => {
      const slots = [cached('09:00'), cached('10:00')];

      const result = insertSlotSorted(slots, aSlot('10:00'), date);

      expect(result).toEqual(slots);
    });

    it('keeps past-midnight slots last with their raw datetime, like the legacy system', () => {
      // a club closing at 25h has a 00:00 slot dated on the *next* legacy
      // day; the mock never rewrites it and returns it at the end
      const midnight = aSlot('00:00', { datetime: '2022-08-21 00:00' });
      const slots = [cached('22:00'), { ...midnight }];

      const result = insertSlotSorted(slots, aSlot('23:00'), date);

      expect(result.map((s) => s.start)).toEqual(['22:00', '23:00', '00:00']);
      expect(result[2].datetime).toEqual('2022-08-21 00:00');
    });

    it('re-inserts a cancelled past-midnight slot at the end', () => {
      const midnight = aSlot('00:00', { datetime: '2022-08-21 00:00' });
      const slots = [cached('22:00'), cached('23:00')];

      const result = insertSlotSorted(slots, midnight, date);

      expect(result.map((s) => s.start)).toEqual(['22:00', '23:00', '00:00']);
      expect(result[2].datetime).toEqual('2022-08-21 00:00');
    });
  });
});
