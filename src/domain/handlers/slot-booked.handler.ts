import { Inject, Logger } from '@nestjs/common';
import { EventsHandler, IEventHandler } from '@nestjs/cqrs';

import { SlotBookedEvent } from '../events/slot-booked.event';
import { CLUB_REPOSITORY, ClubRepository } from '../ports/club-repository';

/**
 * A booking makes the slot unavailable for every date of the window (the
 * legacy system stores availability against a fixed base date), so the
 * event payload is enough to patch the read model directly — no call to
 * the legacy API needed.
 */
@EventsHandler(SlotBookedEvent)
export class SlotBookedHandler implements IEventHandler<SlotBookedEvent> {
  private readonly logger = new Logger(SlotBookedHandler.name);

  constructor(
    @Inject(CLUB_REPOSITORY)
    private readonly repository: ClubRepository,
  ) {}

  async handle(event: SlotBookedEvent): Promise<void> {
    try {
      await this.repository.removeSlot(event.clubId, event.courtId, event.slot);
      this.logger.log(
        `Slot ${event.slot.start} booked on club ${event.clubId} court ${event.courtId}`,
      );
    } catch (error) {
      this.logger.warn(
        `Could not apply booking to read model: ${(error as Error).message}`,
      );
    }
  }
}
