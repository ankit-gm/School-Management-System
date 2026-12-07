import { Module } from '@nestjs/common';
import { AcademicsController } from './academics.controller';
import { AcademicsRepository } from './academics.repository';
import { AcademicsService } from './academics.service';

@Module({
  controllers: [AcademicsController],
  providers: [AcademicsRepository, AcademicsService],
  exports: [AcademicsService],
})
export class AcademicsModule {}
