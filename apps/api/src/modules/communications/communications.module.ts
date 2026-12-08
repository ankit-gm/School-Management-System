import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { CommunicationsController } from './communications.controller';
import { CommunicationsRepository } from './communications.repository';
import { CommunicationsService } from './communications.service';
import { NotificationsProcessor } from './notifications.processor';

@Module({
  imports: [BullModule.registerQueue({ name: 'notifications' })],
  controllers: [CommunicationsController],
  providers: [CommunicationsRepository, CommunicationsService, NotificationsProcessor],
  exports: [CommunicationsService],
})
export class CommunicationsModule {}
