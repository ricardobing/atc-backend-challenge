import { Zone } from './zone';

export interface Location {
  name: string;
  city: string;
  lat: string;
  lng: string;
}

export interface OpenHours {
  day_of_week: number;
  open_time: number;
  close_time: number;
  open: boolean;
}

export interface ClubProps {
  sponsor: boolean;
  favorite: boolean;
  stars: string;
  payment: boolean;
}

export interface Club {
  id: number;
  permalink: string;
  name: string;
  logo: string;
  logo_url: string;
  background: string;
  background_url: string;
  location: Location;
  zone: Zone;
  props: ClubProps;
  attributes: string[];
  openhours: OpenHours[];
  _priority: number;
}
