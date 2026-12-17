import { BullModule } from '@nestjs/bullmq';
import { Global, Module } from '@nestjs/common';
import { AuditController } from './audit.controller';
import { AuditExportProcessor } from './audit-export.processor';
import { AuditService } from './audit.service';

@Global()
@Module({
  imports: [BullModule.registerQueue({ name: 'audit-export' })],
  controllers: [AuditController],
  providers: [AuditService, AuditExportProcessor],
  exports: [AuditService],
})
export class AuditModule {}
