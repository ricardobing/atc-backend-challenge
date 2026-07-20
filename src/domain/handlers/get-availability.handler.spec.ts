import * as moment from 'moment';

import { InMemoryClubRepository } from '../../infrastructure/repositories/in-memory-club.repository';
import { aClub, aCourt, aSlot } from '../../testing/factories';
import { GetAvailabilityQuery } from '../commands/get-availaiblity.query';
import { Club } from '../model/club';
import { Court } from '../model/court';
import { Slot } from '../model/slot';
import {
  AlquilaTuCanchaClient,
  RequestOptions,
} from '../ports/aquila-tu-cancha.client';
import { GetAvailabilityHandler } from './get-availability.handler';

describe('GetAvailabilityHandler', () => {
  let handler: GetAvailabilityHandler;
  let client: FakeAlquilaTuCanchaClient;
  let repository: InMemoryClubRepository;

  const placeId = '123';
  const date = moment('2022-12-05').toDate();
  const query = new GetAvailabilityQuery(placeId, date);

  beforeEach(() => {
    client = new FakeAlquilaTuCanchaClient();
    repository = new InMemoryClubRepository();
    handler = new GetAvailabilityHandler(client, repository);
  });

  it('fetches from the client and caches on a cold miss', async () => {
    const slot = aSlot('10:00');
    client.clubs = { [placeId]: [aClub({ id: 1 })] };
    client.courts = { '1': [aCourt({ id: 10 })] };
    client.slots = { '1_10_2022-12-05': [slot] };

    const response = await handler.execute(query);

    expect(response).toEqual([
      {
        ...aClub({ id: 1 }),
        courts: [{ ...aCourt({ id: 10 }), available: [slot] }],
      },
    ]);
    expect(client.calls).toEqual(3);
    // second call is served entirely from the read model
    await handler.execute(query);
    expect(client.calls).toEqual(3);
  });

  it('serves from the read model without touching the client', async () => {
    await repository.setClubs(placeId, [aClub({ id: 1 })]);
    await repository.setCourts(1, [aCourt({ id: 10 })]);
    await repository.setSlots(1, 10, '2022-12-05', [aSlot('09:00')]);

    const response = await handler.execute(query);

    expect(response[0].courts[0].available).toEqual([aSlot('09:00')]);
    expect(client.calls).toEqual(0);
  });

  it('returns cached (stale) data when the client is down', async () => {
    await repository.setClubs(placeId, [aClub({ id: 1 })]);
    await repository.setCourts(1, [aCourt({ id: 10 })]);
    await repository.setSlots(1, 10, '2022-12-05', [aSlot('09:00')]);
    client.failing = true;

    const response = await handler.execute(query);

    expect(response).toHaveLength(1);
    expect(response[0].courts[0].available).toEqual([aSlot('09:00')]);
  });

  it('degrades to empty availability instead of throwing when a miss cannot be fetched', async () => {
    await repository.setClubs(placeId, [aClub({ id: 1 })]);
    await repository.setCourts(1, [aCourt({ id: 10 })]);
    // no slots cached for the date and the client is down
    client.failing = true;

    const response = await handler.execute(query);

    expect(response).toEqual([
      {
        ...aClub({ id: 1 }),
        courts: [{ ...aCourt({ id: 10 }), available: [] }],
      },
    ]);
  });

  it('returns an empty list for an unknown place with the client down', async () => {
    client.failing = true;

    await expect(handler.execute(query)).resolves.toEqual([]);
  });

  it('requests misses with high priority', async () => {
    client.clubs = { [placeId]: [] };

    await handler.execute(query);

    expect(client.lastOptions?.priority).toEqual('high');
  });
});

class FakeAlquilaTuCanchaClient implements AlquilaTuCanchaClient {
  clubs: Record<string, Club[]> = {};
  courts: Record<string, Court[]> = {};
  slots: Record<string, Slot[]> = {};
  failing = false;
  calls = 0;
  lastOptions?: RequestOptions;

  private answer<T>(value: T, options?: RequestOptions): Promise<T> {
    this.calls++;
    this.lastOptions = options;
    if (this.failing) {
      return Promise.reject(new Error('mock is down'));
    }
    return Promise.resolve(value);
  }

  async getZones(): Promise<never[]> {
    return this.answer([]);
  }
  async getClubs(placeId: string, options?: RequestOptions): Promise<Club[]> {
    return this.answer(this.clubs[placeId], options);
  }
  async getClub(clubId: number, options?: RequestOptions): Promise<Club> {
    return this.answer(aClub({ id: clubId }), options);
  }
  async getCourts(clubId: number, options?: RequestOptions): Promise<Court[]> {
    return this.answer(this.courts[String(clubId)], options);
  }
  async getCourt(
    clubId: number,
    courtId: number,
    options?: RequestOptions,
  ): Promise<Court> {
    return this.answer(aCourt({ id: courtId }), options);
  }
  async getAvailableSlots(
    clubId: number,
    courtId: number,
    date: Date,
    options?: RequestOptions,
  ): Promise<Slot[]> {
    return this.answer(
      this.slots[`${clubId}_${courtId}_${moment(date).format('YYYY-MM-DD')}`],
      options,
    );
  }
}
