import { Inject, Logger } from '@nestjs/common';
import { EventsHandler, IEventHandler } from '@nestjs/cqrs';

import { CourtUpdatedEvent } from '../events/court-updated.event';
import {
  ALQUILA_TU_CANCHA_CLIENT,
  AlquilaTuCanchaClient,
} from '../ports/aquila-tu-cancha.client';
import { CLUB_REPOSITORY, ClubRepository } from '../ports/club-repository';

/**
 * Court updates (`name`, `attributes`) never affect availability: one
 * cheap detail fetch refreshes the static metadata in the read model.
 */
@EventsHandler(CourtUpdatedEvent)
export class CourtUpdatedHandler implements IEventHandler<CourtUpdatedEvent> {
  private readonly logger = new Logger(CourtUpdatedHandler.name);

  constructor(
    @Inject(ALQUILA_TU_CANCHA_CLIENT)
    private readonly client: AlquilaTuCanchaClient,
    @Inject(CLUB_REPOSITORY)
    private readonly repository: ClubRepository,
  ) {}

  async handle(event: CourtUpdatedEvent): Promise<void> {
    try {
      const court = await this.client.getCourt(event.clubId, event.courtId, {
        priority: 'normal',
      });
      await this.repository.patchCourt(event.clubId, event.courtId, {
        name: court.name,
        attributes: court.attributes,
        sports: court.sports,
      });
      this.logger.log(
        `Court ${event.courtId} of club ${event.clubId} metadata refreshed`,
      );
    } catch (error) {
      this.logger.warn(
        `Could not refresh court ${event.courtId} of club ${event.clubId}: ${
          (error as Error).message
        }`,
      );
    }
  }
}
