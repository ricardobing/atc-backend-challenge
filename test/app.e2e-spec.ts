import { HttpService } from '@nestjs/axios';
import { INestApplication } from '@nestjs/common';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { Test, TestingModule } from '@nestjs/testing';
import * as moment from 'moment';
import * as request from 'supertest';

import { ClubWithAvailability } from '../src/domain/commands/get-availaiblity.query';
import { AppModule } from './../src/app.module';

jest.setTimeout(120_000);

/**
 * These tests compare our /search against the mock's /test oracle.
 *
 * Notes on the setup:
 * - SYNC_ENABLED=false: the background warmup would consume the mock's
 *   60 req/min budget that the tests themselves need. The cache-miss
 *   fallback path exercises the same fetch+store code.
 * - The whole file is budgeted to stay under 60 mock requests (cold
 *   searches reuse the clubs/courts already cached by earlier tests).
 * - Run the mock with a high EVENT_INTERVAL_SECONDS (e.g. 3600) for
 *   deterministic runs: random booking events mutate the oracle while
 *   the suite runs, and those events cannot reach this app instance
 *   (supertest binds an ephemeral port).
 */
describe('AppController (e2e)', () => {
  let app: INestApplication;
  let http: HttpService;

  const ROSARIO = 'ChIJW9fXNZNTtpURV6VYAumGQOw';
  const LA_PLATA = 'ChIJoYUAHyvmopUR4xJzVPBE_Lw';
  const today = moment().format('YYYY-MM-DD');
  const inTwoDays = moment().add(2, 'days').format('YYYY-MM-DD');

  beforeAll(async () => {
    process.env.SYNC_ENABLED = 'false';
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication(
      new FastifyAdapter({ logger: true }),
    );
    http = app.get(HttpService);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app.close();
  });

  function search(placeId: string, date: string) {
    return request(app.getHttpServer()).get(
      `/search?placeId=${placeId}&date=${date}`,
    );
  }

  async function oracle(placeId: string, date: string) {
    const response = await http.axiosRef.get(
      `http://localhost:4000/test?placeId=${placeId}&date=${date}`,
    );
    return response.data;
  }

  it('/search (GET) matches the oracle for Rosario today (cold cache)', async () => {
    const response = await search(ROSARIO, today).expect(200);

    expect(response.body).toEqual(await oracle(ROSARIO, today));
    expect(response.body.length).toBeGreaterThan(0);
  });

  it('serves the same search from the read model and still matches', async () => {
    const started = Date.now();
    const response = await search(ROSARIO, today).expect(200);
    const elapsed = Date.now() - started;

    expect(response.body).toEqual(await oracle(ROSARIO, today));
    // cached: no 300ms-3s mock latencies in the hot path
    expect(elapsed).toBeLessThan(1_000);
  });

  it('matches the oracle for the other available place', async () => {
    const response = await search(LA_PLATA, today).expect(200);

    expect(response.body).toEqual(await oracle(LA_PLATA, today));
  });

  it('matches the oracle for another date inside the 7-day window', async () => {
    const response = await search(ROSARIO, inTwoDays).expect(200);

    expect(response.body).toEqual(await oracle(ROSARIO, inTwoDays));
  });

  it('returns an empty list for an unknown placeId', async () => {
    const response = await search('ChIJUnknownPlaceId', today).expect(200);

    expect(response.body).toEqual([]);
  });

  it('rejects an invalid date with 400 without hitting the mock', async () => {
    await search(ROSARIO, '2022-99-99').expect(400);
  });

  it('rejects a missing placeId with 400', async () => {
    await request(app.getHttpServer()).get(`/search?date=${today}`).expect(400);
  });

  it('applies booking and cancellation events to the read model', async () => {
    const before: ClubWithAvailability[] = (
      await search(ROSARIO, today).expect(200)
    ).body;
    const club = before.find((c) => c.courts.some((x) => x.available.length));
    if (!club) throw new Error('expected a club with availability');
    const court = club.courts.find((x) => x.available.length);
    if (!court) throw new Error('expected a court with availability');
    const slot = court.available[0];

    await request(app.getHttpServer())
      .post('/events')
      .send({
        type: 'booking_created',
        clubId: club.id,
        courtId: court.id,
        slot,
      })
      .expect(201);

    const afterBooking: ClubWithAvailability[] = (
      await search(ROSARIO, today).expect(200)
    ).body;
    const bookedCourt = afterBooking
      .find((c) => c.id === club.id)
      ?.courts.find((c) => c.id === court.id);
    expect(bookedCourt?.available).toEqual(court.available.slice(1));

    await request(app.getHttpServer())
      .post('/events')
      .send({
        type: 'booking_cancelled',
        clubId: club.id,
        courtId: court.id,
        slot,
      })
      .expect(201);

    // the cancellation restores the slot in its original position
    const afterCancel = (await search(ROSARIO, today).expect(200)).body;
    expect(afterCancel).toEqual(before);
  });
});
