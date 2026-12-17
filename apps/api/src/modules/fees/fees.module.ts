import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { FeeReceiptPdfService } from './fee-receipt-pdf.service';
import {
  FeesReconciliationProcessor,
  FeesReconciliationService,
} from './fees-reconciliation.service';
import { FeesController } from './fees.controller';
import { FeesRepository } from './fees.repository';
import { FeesService } from './fees.service';
import { RazorpayService } from './razorpay.service';

@Module({
  imports: [BullModule.registerQueue({ name: 'fees-reconciliation' }, { name: 'notifications' })],
  controllers: [FeesController],
  providers: [
    FeesRepository,
    FeesService,
    RazorpayService,
    FeeReceiptPdfService,
    FeesReconciliationService,
    FeesReconciliationProcessor,
  ],
  exports: [FeesService, FeesReconciliationService, FeesRepository],
})
export class FeesModule {}
