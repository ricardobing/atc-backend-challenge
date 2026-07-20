import { ConfigService } from '@nestjs/config';

import { InMemoryClubRepository } from '../../infrastructure/repositories/in-memory-club.repository';
import { aClub, aCourt, aSlot } from '../../testing/factories';
import { AlquilaTuCanchaClient } from '../ports/aquila-tu-cancha.client';
import {
  AvailabilitySyncService,
  availabilityWindow,
} from './availability-sync.service';

describe('AvailabilitySyncService', () => {
  let repo: InMemoryClubRepository;
  let client: jest.Mocked<AlquilaTuCanchaClient>;
  let service: AvailabilitySyncService;

  beforeEach(() => {
    repo = new InMemoryClubRepository();
    client = {
      getZones: jest.fn().mockResolvedValue([
        aClub({ id: 1 }).zone, // placeid: 'place-1'
      ]),
      getClubs: jest.fn().mockResolvedValue([aClub({ id: 1 })]),
      getClub: jest.fn(),
      getCourts: jest
        .fn()
        .mockResolvedValue([aCourt({ id: 10 }), aCourt({ id: 11 })]),
      getCourt: jest.fn(),
      getAvailableSlots: jest.fn().mockResolvedValue([aSlot('09:00')]),
    };
    service = new AvailabilitySyncService(
      client,
      repo,
      new ConfigService({ SYNC_ENABLED: 'false' }),
    );
  });

  it('computes a 7-day window starting today', () => {
    const window = availabilityWindow(new Date('2026-07-20T10:00:00'));

    expect(window).toHaveLength(7);
    expect(window[0]).toEqual('2026-07-20');
    expect(window[6]).toEqual('2026-07-26');
  });

  it('warms up the whole dataset: zones, clubs, courts and the full window', async () => {
    await service.syncAll('low');

    expect(await repo.getClubIds('place-1')).toEqual([1]);
    expect(await repo.getCourts(1)).toHaveLength(2);
    for (const date of availabilityWindow()) {
      expect(await repo.getSlots(1, 10, date)).toEqual([aSlot('09:00')]);
      expect(await repo.getSlots(1, 11, date)).toEqual([aSlot('09:00')]);
    }
    // 2 courts x 7 dates
    expect(client.getAvailableSlots).toHaveBeenCalledTimes(14);
    // everything was requested at the given priority
    expect(client.getClubs).toHaveBeenCalledWith('place-1', {
      priority: 'low',
    });
  });

  it('prefers known places from the store over asking the mock for zones', async () => {
    await repo.setClubs('cached-place', []);

    await service.syncAll('low');

    expect(client.getZones).not.toHaveBeenCalled();
    expect(client.getClubs).toHaveBeenCalledWith('cached-place', {
      priority: 'low',
    });
  });

  it('coalesces concurrent resyncs of the same club', async () => {
    await repo.setCourts(1, [aCourt({ id: 10 })]);

    await Promise.all([
      service.syncClubAvailability(1, 'normal'),
      service.syncClubAvailability(1, 'normal'),
    ]);

    // one court x 7 dates, not two passes
    expect(client.getAvailableSlots).toHaveBeenCalledTimes(7);
  });

  it('reconciliation refreshes and prunes dates that left the window', async () => {
    await repo.setSlots(1, 10, '2020-01-01', [aSlot('09:00')]);

    await service.reconcile();

    expect(await repo.getSlots(1, 10, '2020-01-01')).toBeUndefined();
    expect(await repo.getSlots(1, 10, availabilityWindow()[0])).toBeDefined();
  });
});
