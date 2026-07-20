import { Inject, Logger } from '@nestjs/common';
import { EventsHandler, IEventHandler } from '@nestjs/cqrs';

import { SlotAvailableEvent } from '../events/slot-cancelled.event';
import { CLUB_REPOSITORY, ClubRepository } from '../ports/club-repository';

/**
 * Mirror of SlotBookedHandler: a cancellation returns the slot to every
 * cached date of the court, using only the event payload.
 */
@EventsHandler(SlotAvailableEvent)
export class SlotCancelledHandler implements IEventHandler<SlotAvailableEvent> {
  private readonly logger = new Logger(SlotCancelledHandler.name);

  constructor(
    @Inject(CLUB_REPOSITORY)
    private readonly repository: ClubRepository,
  ) {}

  async handle(event: SlotAvailableEvent): Promise<void> {
    try {
      await this.repository.addSlot(event.clubId, event.courtId, event.slot);
      this.logger.log(
        `Slot ${event.slot.start} freed on club ${event.clubId} court ${event.courtId}`,
      );
    } catch (error) {
      this.logger.warn(
        `Could not apply cancellation to read model: ${
          (error as Error).message
        }`,
      );
    }
  }
}
