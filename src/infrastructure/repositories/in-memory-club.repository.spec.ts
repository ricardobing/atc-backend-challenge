import { aClub, aCourt, aSlot } from '../../testing/factories';
import { InMemoryClubRepository } from './in-memory-club.repository';

describe('InMemoryClubRepository', () => {
  let repo: InMemoryClubRepository;

  beforeEach(() => {
    repo = new InMemoryClubRepository();
  });

  it('distinguishes a miss (undefined) from a cached empty list', async () => {
    expect(await repo.getClubIds('unknown')).toBeUndefined();

    await repo.setClubs('empty-place', []);

    expect(await repo.getClubIds('empty-place')).toEqual([]);
  });

  it('stores clubs preserving order and exposes them individually', async () => {
    await repo.setClubs('place', [aClub({ id: 2 }), aClub({ id: 1 })]);

    expect(await repo.getClubIds('place')).toEqual([2, 1]);
    expect((await repo.getClub(1))?.id).toEqual(1);
    expect(await repo.getKnownPlaceIds()).toEqual(['place']);
  });

  it('patches club metadata without touching other fields', async () => {
    await repo.setClubs('place', [aClub({ id: 1, name: 'Old' })]);

    await repo.patchClub(1, { name: 'New' });

    const club = await repo.getClub(1);
    expect(club?.name).toEqual('New');
    expect(club?.permalink).toEqual('club-1');
  });

  it('patches a single court in place', async () => {
    await repo.setCourts(1, [aCourt({ id: 10 }), aCourt({ id: 11 })]);

    await repo.patchCourt(1, 11, { name: 'Renamed' });

    const courts = await repo.getCourts(1);
    expect(courts?.map((c) => c.name)).toEqual(['Cancha 10', 'Renamed']);
  });

  it('removes a booked slot from every cached date of the court', async () => {
    await repo.setSlots(1, 10, '2026-07-20', [aSlot('09:00'), aSlot('10:00')]);
    await repo.setSlots(1, 10, '2026-07-21', [aSlot('10:00')]);
    await repo.setSlots(1, 99, '2026-07-20', [aSlot('10:00')]);

    await repo.removeSlot(1, 10, aSlot('10:00'));

    expect(await repo.getSlots(1, 10, '2026-07-20')).toEqual([aSlot('09:00')]);
    expect(await repo.getSlots(1, 10, '2026-07-21')).toEqual([]);
    // other courts are untouched
    expect(await repo.getSlots(1, 99, '2026-07-20')).toHaveLength(1);
  });

  it('adds a cancelled slot back to every cached date, rewriting its date', async () => {
    await repo.setSlots(1, 10, '2026-07-20', [aSlot('09:00')]);
    await repo.setSlots(1, 10, '2026-07-21', [aSlot('09:00')]);

    await repo.addSlot(1, 10, aSlot('08:00'));

    const day1 = await repo.getSlots(1, 10, '2026-07-20');
    const day2 = await repo.getSlots(1, 10, '2026-07-21');
    expect(day1?.map((s) => s.datetime)).toEqual([
      '2026-07-20 08:00',
      '2022-08-20 09:00',
    ]);
    expect(day2?.[0].datetime).toEqual('2026-07-21 08:00');
  });

  it('prunes availability outside the window', async () => {
    await repo.setSlots(1, 10, '2026-07-19', [aSlot('09:00')]);
    await repo.setSlots(1, 10, '2026-07-20', [aSlot('09:00')]);

    await repo.pruneDatesOutside(['2026-07-20', '2026-07-21']);

    expect(await repo.getSlots(1, 10, '2026-07-19')).toBeUndefined();
    expect(await repo.getSlots(1, 10, '2026-07-20')).toBeDefined();
  });
});
