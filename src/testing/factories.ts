import { Club } from '../domain/model/club';
import { Court } from '../domain/model/court';
import { Slot } from '../domain/model/slot';

export function aClub(overrides: Partial<Club> & { id: number }): Club {
  return {
    permalink: `club-${overrides.id}`,
    name: `Club ${overrides.id}`,
    logo: 'logo.png',
    logo_url: 'http://example.com/logo.png',
    background: 'bg.png',
    background_url: 'http://example.com/bg.png',
    location: { name: 'Calle 123', city: 'Rosario', lat: '0', lng: '0' },
    zone: {
      id: 1,
      name: 'Rosario',
      full_name: 'Rosario, Santa Fe, Argentina',
      placeid: 'place-1',
      country: { id: 1, name: 'Argentina', iso_code: 'ar' },
    },
    props: { sponsor: false, favorite: false, stars: '5.00', payment: false },
    attributes: [],
    openhours: [],
    _priority: 0,
    ...overrides,
  };
}

export function aCourt(overrides: Partial<Court> & { id: number }): Court {
  return {
    name: `Cancha ${overrides.id}`,
    attributes: {
      floor: 'synthetic',
      light: true,
      roofed: false,
      beelup: false,
    },
    sports: [],
    ...overrides,
  };
}

export function aSlot(start: string, overrides: Partial<Slot> = {}): Slot {
  const [hour, minutes] = start.split(':');
  const end = `${String(Number(hour) + 1).padStart(2, '0')}:${minutes}`;
  return {
    price: 1000,
    duration: 60,
    datetime: `2022-08-20 ${start}`,
    start,
    end,
    _priority: 0,
    ...overrides,
  };
}
