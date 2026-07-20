import { InMemoryClubRepository } from '../../infrastructure/repositories/in-memory-club.repository';
import { aClub, aCourt, aSlot } from '../../testing/factories';
import { ClubUpdatedEvent } from '../events/club-updated.event';
import { CourtUpdatedEvent } from '../events/court-updated.event';
import { SlotBookedEvent } from '../events/slot-booked.event';
import { SlotAvailableEvent } from '../events/slot-cancelled.event';
import { AlquilaTuCanchaClient } from '../ports/aquila-tu-cancha.client';
import { AvailabilitySyncService } from '../services/availability-sync.service';
import { ClubUpdatedHandler } from './club-updated.handler';
import { CourtUpdatedHandler } from './court-updated.handler';
import { SlotBookedHandler } from './slot-booked.handler';
import { SlotCancelledHandler } from './slot-cancelled.handler';

describe('event handlers', () => {
  let repo: InMemoryClubRepository;
  let client: jest.Mocked<AlquilaTuCanchaClient>;
  let syncService: jest.Mocked<AvailabilitySyncService>;

  beforeEach(async () => {
    repo = new InMemoryClubRepository();
    client = {
      getZones: jest.fn(),
      getClubs: jest.fn(),
      getClub: jest.fn(),
      getCourts: jest.fn(),
      getCourt: jest.fn(),
      getAvailableSlots: jest.fn(),
    };
    syncService = {
      syncClubAvailability: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<AvailabilitySyncService>;

    await repo.setClubs('place', [aClub({ id: 1, name: 'Original club' })]);
    await repo.setCourts(1, [aCourt({ id: 10, name: 'Original court' })]);
    await repo.setSlots(1, 10, '2026-07-20', [aSlot('09:00'), aSlot('10:00')]);
    await repo.setSlots(1, 10, '2026-07-21', [aSlot('09:00'), aSlot('10:00')]);
  });

  describe('SlotBookedHandler', () => {
    it('removes the slot from every cached date using only the payload', async () => {
      const handler = new SlotBookedHandler(repo);

      await handler.handle(new SlotBookedEvent(1, 10, aSlot('09:00')));

      expect(await repo.getSlots(1, 10, '2026-07-20')).toEqual([
        aSlot('10:00'),
      ]);
      expect(await repo.getSlots(1, 10, '2026-07-21')).toEqual([
        aSlot('10:00'),
      ]);
    });

    it('is idempotent against duplicated events', async () => {
      const handler = new SlotBookedHandler(repo);
      const event = new SlotBookedEvent(1, 10, aSlot('09:00'));

      await handler.handle(event);
      await handler.handle(event);

      expect(await repo.getSlots(1, 10, '2026-07-20')).toEqual([
        aSlot('10:00'),
      ]);
    });

    it('does not throw when the store fails', async () => {
      const failing = {
        removeSlot: jest.fn().mockRejectedValue(new Error('redis down')),
      } as unknown as InMemoryClubRepository;
      const handler = new SlotBookedHandler(failing);

      await expect(
        handler.handle(new SlotBookedEvent(1, 10, aSlot('09:00'))),
      ).resolves.toBeUndefined();
    });
  });

  describe('SlotCancelledHandler', () => {
    it('adds the slot back to every cached date, idempotently', async () => {
      const handler = new SlotCancelledHandler(repo);
      const event = new SlotAvailableEvent(1, 10, aSlot('08:00'));

      await handler.handle(event);
      await handler.handle(event);

      const slots = await repo.getSlots(1, 10, '2026-07-21');
      expect(slots?.map((s) => s.start)).toEqual(['08:00', '09:00', '10:00']);
      expect(slots?.[0].datetime).toEqual('2026-07-21 08:00');
    });
  });

  describe('ClubUpdatedHandler', () => {
    it('patches static metadata from a fresh club detail', async () => {
      client.getClub.mockResolvedValue(
        aClub({ id: 1, name: 'Ignored', attributes: ['parking'] }),
      );
      const handler = new ClubUpdatedHandler(client, repo, syncService);

      await handler.handle(new ClubUpdatedEvent(1, ['attributes']));

      const club = await repo.getClub(1);
      expect(club?.attributes).toEqual(['parking']);
      // name is not an updatable field for club events
      expect(club?.name).toEqual('Original club');
      expect(syncService.syncClubAvailability).not.toHaveBeenCalled();
    });

    it('triggers an availability resync only when openhours changed', async () => {
      client.getClub.mockResolvedValue(aClub({ id: 1 }));
      const handler = new ClubUpdatedHandler(client, repo, syncService);

      await handler.handle(new ClubUpdatedEvent(1, ['openhours', 'logo_url']));

      expect(syncService.syncClubAvailability).toHaveBeenCalledWith(
        1,
        'normal',
      );
    });

    it('still resyncs availability when the metadata fetch fails', async () => {
      client.getClub.mockRejectedValue(new Error('mock down'));
      const handler = new ClubUpdatedHandler(client, repo, syncService);

      await handler.handle(new ClubUpdatedEvent(1, ['openhours']));

      expect(syncService.syncClubAvailability).toHaveBeenCalled();
      expect((await repo.getClub(1))?.name).toEqual('Original club');
    });
  });

  describe('CourtUpdatedHandler', () => {
    it('patches the court metadata from a fresh detail', async () => {
      client.getCourt.mockResolvedValue(aCourt({ id: 10, name: 'Renamed' }));
      const handler = new CourtUpdatedHandler(client, repo);

      await handler.handle(new CourtUpdatedEvent(1, 10, ['name']));

      const courts = await repo.getCourts(1);
      expect(courts?.[0].name).toEqual('Renamed');
    });

    it('does not throw when the client fails', async () => {
      client.getCourt.mockRejectedValue(new Error('mock down'));
      const handler = new CourtUpdatedHandler(client, repo);

      await expect(
        handler.handle(new CourtUpdatedEvent(1, 10, ['name'])),
      ).resolves.toBeUndefined();

      expect((await repo.getCourts(1))?.[0].name).toEqual('Original court');
    });
  });
});
