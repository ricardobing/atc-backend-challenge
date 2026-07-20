import { HttpModule } from '@nestjs/axios';
import { Logger, Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { CqrsModule } from '@nestjs/cqrs';
import * as Redis from 'ioredis';

import { ClubUpdatedHandler } from './domain/handlers/club-updated.handler';
import { CourtUpdatedHandler } from './domain/handlers/court-updated.handler';
import { GetAvailabilityHandler } from './domain/handlers/get-availability.handler';
import { SlotBookedHandler } from './domain/handlers/slot-booked.handler';
import { SlotCancelledHandler } from './domain/handlers/slot-cancelled.handler';
import { ALQUILA_TU_CANCHA_CLIENT } from './domain/ports/aquila-tu-cancha.client';
import { CLUB_REPOSITORY } from './domain/ports/club-repository';
import { AvailabilitySyncService } from './domain/services/availability-sync.service';
import { HTTPAlquilaTuCanchaClient } from './infrastructure/clients/http-alquila-tu-cancha.client';
import { ResilientAlquilaTuCanchaClient } from './infrastructure/clients/resilient-alquila-tu-cancha.client';
import { EventsController } from './infrastructure/controllers/events.controller';
import { SearchController } from './infrastructure/controllers/search.controller';
import { InMemoryClubRepository } from './infrastructure/repositories/in-memory-club.repository';
import { RedisClubRepository } from './infrastructure/repositories/redis-club.repository';

@Module({
  imports: [HttpModule, CqrsModule, ConfigModule.forRoot()],
  controllers: [SearchController, EventsController],
  providers: [
    HTTPAlquilaTuCanchaClient,
    {
      provide: ALQUILA_TU_CANCHA_CLIENT,
      useClass: ResilientAlquilaTuCanchaClient,
    },
    {
      // Redis when configured (shared read model across replicas),
      // in-memory otherwise (local development and tests).
      provide: CLUB_REPOSITORY,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const redisUrl = config.get<string>('REDIS_URL');
        if (!redisUrl) {
          new Logger('AppModule').log(
            'REDIS_URL not set, using in-memory read model',
          );
          return new InMemoryClubRepository();
        }
        return new RedisClubRepository(
          new Redis(redisUrl, {
            maxRetriesPerRequest: 2,
            enableOfflineQueue: false,
          }),
        );
      },
    },
    GetAvailabilityHandler,
    SlotBookedHandler,
    SlotCancelledHandler,
    ClubUpdatedHandler,
    CourtUpdatedHandler,
    AvailabilitySyncService,
  ],
})
export class AppModule {}
