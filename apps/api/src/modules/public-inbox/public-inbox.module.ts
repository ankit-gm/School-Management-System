import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { PublicInboxController } from './public-inbox.controller';
import { PublicInboxRepository } from './public-inbox.repository';
import { PublicInboxService } from './public-inbox.service';

@Module({
  imports: [AuditModule],
  controllers: [PublicInboxController],
  providers: [PublicInboxRepository, PublicInboxService],
})
export class PublicInboxModule {}
