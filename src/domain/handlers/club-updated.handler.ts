import { Inject, Logger } from '@nestjs/common';
import { EventsHandler, IEventHandler } from '@nestjs/cqrs';

import { ClubUpdatedEvent } from '../events/club-updated.event';
import {
  ALQUILA_TU_CANCHA_CLIENT,
  AlquilaTuCanchaClient,
} from '../ports/aquila-tu-cancha.client';
import { CLUB_REPOSITORY, ClubRepository } from '../ports/club-repository';
import { AvailabilitySyncService } from '../services/availability-sync.service';

/**
 * Refreshes the club's static metadata with one cheap detail fetch.
 * Only when `openhours` changed can availability be affected, in which
 * case the whole availability window of the club is resynced (coalesced
 * by the sync service so event storms collapse into one pass).
 */
@EventsHandler(ClubUpdatedEvent)
export class ClubUpdatedHandler implements IEventHandler<ClubUpdatedEvent> {
  private readonly logger = new Logger(ClubUpdatedHandler.name);

  constructor(
    @Inject(ALQUILA_TU_CANCHA_CLIENT)
    private readonly client: AlquilaTuCanchaClient,
    @Inject(CLUB_REPOSITORY)
    private readonly repository: ClubRepository,
    private readonly syncService: AvailabilitySyncService,
  ) {}

  async handle(event: ClubUpdatedEvent): Promise<void> {
    try {
      const club = await this.client.getClub(event.clubId, {
        priority: 'normal',
      });
      await this.repository.patchClub(event.clubId, {
        attributes: club.attributes,
        openhours: club.openhours,
        logo: club.logo,
        logo_url: club.logo_url,
        background: club.background,
        background_url: club.background_url,
      });
      this.logger.log(`Club ${event.clubId} metadata refreshed`);
    } catch (error) {
      this.logger.warn(
        `Could not refresh club ${event.clubId}: ${(error as Error).message}`,
      );
    }

    if (event.fields.includes('openhours')) {
      this.logger.log(
        `Club ${event.clubId} openhours changed, resyncing availability`,
      );
      this.syncService
        .syncClubAvailability(event.clubId, 'normal')
        .catch((error) =>
          this.logger.warn(
            `Availability resync for club ${event.clubId} failed: ${error.message}`,
          ),
        );
    }
  }
}
