import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { AuditService } from '../audit/audit.service';
import { FeesRepository } from './fees.repository';
import { RazorpayService } from './razorpay.service';

@Injectable()
export class FeesReconciliationService {
  private readonly logger = new Logger(FeesReconciliationService.name);

  constructor(
    private readonly feesRepo: FeesRepository,
    private readonly razorpay: RazorpayService,
    private readonly audit: AuditService,
    @InjectQueue('notifications') private readonly notificationsQueue: Queue,
  ) {}

  async reconcilePendingPayments(graceMinutes = 5): Promise<{
    scanned: number;
    captured: number;
    expired: number;
  }> {
    const now = new Date();
    const pending = await this.feesRepo.listStalePendingRazorpayPayments(now, graceMinutes);

    let captured = 0;
    let expired = 0;

    for (const payment of pending) {
      if (!payment.razorpayOrderId) continue;

      const gatewayPayments = await this.razorpay
        .fetchOrderPayments(payment.razorpayOrderId)
        .catch((err) => {
          this.logger.warn(`Failed fetching Razorpay order ${payment.razorpayOrderId}: ${String(err)}`);
          return [];
        });

      const capturedPayment = gatewayPayments.find((gp) => gp.status === 'captured');
      if (capturedPayment) {
        const res = await this.feesRepo.processWebhookEventAtomic({
          eventId: `reconcile:${capturedPayment.id}`,
          eventType: 'payment.captured',
          payloadHash: `reconcile:${payment.razorpayOrderId}`,
          razorpayOrderId: payment.razorpayOrderId,
          razorpayPaymentId: capturedPayment.id,
          amountPaise: capturedPayment.amount,
        });
        if (res.status === 'RECONCILIATION_EXCEPTION') {
          await this.notificationsQueue
            .add('reconciliation-exception-alert', {
              exceptionId: res.exceptionId,
              eventType: 'reconciliation_capture',
              orderId: payment.razorpayOrderId,
            })
            .catch(() => undefined);
        }
        if (res.status === 'CAPTURED' || res.status === 'RECONCILIATION_EXCEPTION') {
          captured++;
        }
        continue;
      }

      const graceCutoff = new Date(now.getTime() - graceMinutes * 60_000);
      if (payment.expiresAt && payment.expiresAt <= graceCutoff) {
        const expRes = await this.feesRepo.expirePendingPayment(payment.id);
        if (expRes.count > 0) {
          expired++;
        }
      }
    }

    await this.audit.log({
      action: 'FEES_RECONCILIATION_RUN',
      resource: 'invoices_payments',
      status: 'SUCCESS',
      metadata: { scanned: pending.length, captured, expired },
    });

    return { scanned: pending.length, captured, expired };
  }
}

@Processor('fees-reconciliation')
export class FeesReconciliationProcessor extends WorkerHost implements OnModuleInit {
  constructor(
    @InjectQueue('fees-reconciliation') private readonly reconciliationQueue: Queue,
    private readonly reconciliationService: FeesReconciliationService,
  ) {
    super();
  }

  async onModuleInit(): Promise<void> {
    if (process.env['NODE_ENV'] !== 'test') {
      await this.reconciliationQueue.upsertJobScheduler(
        'razorpay-reconciliation-schedule',
        { every: 15 * 60_000 },
        { name: 'reconcile-pending-orders', data: {} },
      );
    }
  }

  async process(_job: Job): Promise<unknown> {
    return this.reconciliationService.reconcilePendingPayments();
  }
}
