import { Module } from '@nestjs/common';
import { AdmissionsController } from './admissions.controller';
import { AdmissionsRepository } from './admissions.repository';
import { AdmissionsService } from './admissions.service';

@Module({
  controllers: [AdmissionsController],
  providers: [AdmissionsRepository, AdmissionsService],
  exports: [AdmissionsService],
})
export class AdmissionsModule {}
