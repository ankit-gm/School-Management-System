import { Module } from '@nestjs/common';
import { FeesModule } from '../fees/fees.module';
import { HealthController } from './health.controller';

@Module({
  imports: [FeesModule],
  controllers: [HealthController],
})
export class HealthModule {}
