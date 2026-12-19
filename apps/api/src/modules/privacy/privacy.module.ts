import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { PublicContentModule } from '../public-content/public-content.module';
import { PrivacyRetentionProcessor } from './privacy-retention.processor';
import { PrivacyController } from './privacy.controller';
import { PrivacyRepository } from './privacy.repository';
import { PrivacyService } from './privacy.service';

@Module({
  imports: [BullModule.registerQueue({ name: 'privacy-retention' }), PublicContentModule],
  controllers: [PrivacyController],
  providers: [PrivacyRepository, PrivacyService, PrivacyRetentionProcessor],
  exports: [PrivacyService],
})
export class PrivacyModule {}
