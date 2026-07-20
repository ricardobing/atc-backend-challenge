import { HttpService } from '@nestjs/axios';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AxiosError } from 'axios';
import * as moment from 'moment';

import { Club } from '../../domain/model/club';
import { Court } from '../../domain/model/court';
import { Slot } from '../../domain/model/slot';
import { Zone } from '../../domain/model/zone';
import { AlquilaTuCanchaClient } from '../../domain/ports/aquila-tu-cancha.client';

@Injectable()
export class HTTPAlquilaTuCanchaClient implements AlquilaTuCanchaClient {
  private base_url: string;
  private timeout: number;

  constructor(private httpService: HttpService, config: ConfigService) {
    this.base_url = config.get<string>('ATC_BASE_URL', 'http://localhost:4000');
    this.timeout = Number(config.get('ATC_HTTP_TIMEOUT_MS', 10_000));
  }

  getZones(): Promise<Zone[]> {
    return this.get<Zone[]>('zones');
  }

  getClubs(placeId: string): Promise<Club[]> {
    return this.get<Club[]>('clubs', { placeId });
  }

  getClub(clubId: number): Promise<Club> {
    return this.get<Club>(`/clubs/${clubId}`);
  }

  getCourts(clubId: number): Promise<Court[]> {
    // The mock responds 404 for clubs without courts: that is an empty
    // list, not an error.
    return this.get<Court[]>(`/clubs/${clubId}/courts`, undefined, []);
  }

  getCourt(clubId: number, courtId: number): Promise<Court> {
    return this.get<Court>(`/clubs/${clubId}/courts/${courtId}`);
  }

  getAvailableSlots(
    clubId: number,
    courtId: number,
    date: Date,
  ): Promise<Slot[]> {
    // Same as courts: a fully booked court yields 404 from the mock.
    return this.get<Slot[]>(
      `/clubs/${clubId}/courts/${courtId}/slots`,
      { date: moment(date).format('YYYY-MM-DD') },
      [],
    );
  }

  private async get<T>(
    path: string,
    params?: Record<string, string>,
    emptyOn404?: T,
  ): Promise<T> {
    try {
      const res = await this.httpService.axiosRef.get(path, {
        baseURL: this.base_url,
        params,
        timeout: this.timeout,
      });
      return res.data;
    } catch (error) {
      if (
        emptyOn404 !== undefined &&
        (error as AxiosError).response?.status === 404
      ) {
        return emptyOn404;
      }
      throw error;
    }
  }
}
