import { Module } from '@nestjs/common';
import { FeeReceiptPdfService } from './fee-receipt-pdf.service';
import { FeesController } from './fees.controller';
import { FeesRepository } from './fees.repository';
import { FeesService } from './fees.service';
import { RazorpayService } from './razorpay.service';

@Module({
  controllers: [FeesController],
  providers: [FeesRepository, FeesService, RazorpayService, FeeReceiptPdfService],
  exports: [FeesService],
})
export class FeesModule {}
