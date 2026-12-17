import { createHash, randomUUID } from 'node:crypto';
import { Injectable, Logger, Optional } from '@nestjs/common';
import type { AuditStatus, Prisma } from '@prisma/client';
import { MetricsService } from '../../common/metrics/metrics.service';
import { PrismaService, type RlsActorContext } from '../../common/prisma/prisma.service';

export interface CreateAuditEntryInput {
  actorUserId?: string;
  actorEmail?: string;
  actorRole?: string;
  action: string;
  resource: string;
  resourceId?: string;
  status: AuditStatus;
  ipAddress?: string;
  userAgent?: string;
  requestId?: string;
  metadata?: Record<string, unknown>;
}

export interface AuditChainVerificationResult {
  valid: boolean;
  checkedCount: number;
  firstChainSeq: number | null;
  lastChainSeq: number | null;
  headHash: string | null;
  brokenAtSeq: number | null;
  reason?: string;
}

const SYSTEM_AUDIT_ACTOR_FALLBACK = '00000000-0000-0000-0000-000000000000';
const GENESIS_PREV_HASH = '0'.repeat(64);

export function computeAuditEntryHash(row: {
  chainSeq: number;
  prevHash: string;
  id: string;
  actorRole: string | null;
  action: string;
  resource: string;
  resourceId: string | null;
  status: string;
  createdAt: Date;
}): string {
  const payload = [
    String(row.chainSeq),
    row.prevHash,
    row.id,
    row.actorRole ?? '',
    row.action,
    row.resource,
    row.resourceId ?? '',
    row.status,
    row.createdAt.toISOString(),
  ].join('|');
  return createHash('sha256').update(payload, 'utf8').digest('hex');
}

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly metrics?: MetricsService,
  ) {}

  /**
   * Fail-closed security & governance audit logger.
   * Executes inside dedicated blind INSERT-only SYSTEM_AUDIT RLS context.
   * Any persistence failure increments `sms_audit_write_failures_total`, logs a critical error,
   * and re-throws so privileged mutations cannot complete un-audited.
   */
  async log(entry: CreateAuditEntryInput): Promise<void> {
    if (
      entry.action === 'AUTH_LOGIN_FAILED' ||
      entry.action === 'AUTH_LOCKOUT' ||
      entry.action === 'AUTH_MFA_FAILED'
    ) {
      this.metrics?.incFailedLogin();
    } else if (entry.action.startsWith('RAZORPAY_WEBHOOK') && entry.status !== 'SUCCESS') {
      this.metrics?.incWebhookFailure();
    }
    const actorUserId = entry.actorUserId && entry.actorUserId.trim().length > 0
      ? entry.actorUserId
      : SYSTEM_AUDIT_ACTOR_FALLBACK;

    try {
      await this.prisma.withRlsContext(
        { userId: actorUserId, roleCodes: ['SYSTEM_AUDIT'] },
        async (tx) => {
          const id = randomUUID();
          const now = new Date();
          const metadataJson = entry.metadata ? JSON.stringify(entry.metadata) : null;
          // SYSTEM_AUDIT intentionally holds INSERT-only permission without SELECT on audit_logs;
          // avoid Prisma's INSERT...RETURNING which Postgres rejects when SELECT policy denies the writer.
          await tx.$executeRaw`
            INSERT INTO "audit_logs" (
              "id", "actorUserId", "actorEmail", "actorRole",
              "action", "resource", "resourceId", "status",
              "ipAddress", "userAgent", "requestId", "metadata", "createdAt"
            ) VALUES (
              ${id},
              ${entry.actorUserId ?? null},
              ${entry.actorEmail ?? null},
              ${entry.actorRole ?? null},
              ${entry.action},
              ${entry.resource},
              ${entry.resourceId ?? null},
              ${entry.status}::"AuditStatus",
              ${entry.ipAddress ?? null},
              ${entry.userAgent ?? null},
              ${entry.requestId ?? null},
              ${metadataJson}::jsonb,
              ${now}
            )
          `;
        },
      );
    } catch (error) {
      this.metrics?.incAuditWriteFailure();
      this.logger.error(
        {
          action: entry.action,
          resource: entry.resource,
          requestId: entry.requestId,
          err: error instanceof Error ? error.message : String(error),
        },
        'CRITICAL: Audit persistence failed; failing closed',
      );
      throw error;
    }
  }

  async verifyHashChain(
    actor: RlsActorContext,
    limit = 5000,
  ): Promise<AuditChainVerificationResult> {
    const rows = await this.prisma.withRlsContext(actor, (tx) =>
      tx.auditLog.findMany({
        where: { chainSeq: { not: null } },
        orderBy: { chainSeq: 'asc' },
        take: limit,
      }),
    );

    if (rows.length === 0) {
      return {
        valid: true,
        checkedCount: 0,
        firstChainSeq: null,
        lastChainSeq: null,
        headHash: null,
        brokenAtSeq: null,
      };
    }

    let expectedPrev =
      rows[0]!.chainSeq === 1 ? GENESIS_PREV_HASH : (rows[0]!.prevHash ?? GENESIS_PREV_HASH);
    let expectedSeq = rows[0]!.chainSeq!;

    for (const row of rows) {
      if (row.chainSeq !== expectedSeq) {
        return {
          valid: false,
          checkedCount: rows.indexOf(row),
          firstChainSeq: rows[0]!.chainSeq,
          lastChainSeq: row.chainSeq,
          headHash: expectedPrev,
          brokenAtSeq: expectedSeq,
          reason: `Gap or out-of-order chainSeq: expected ${expectedSeq}, got ${row.chainSeq}`,
        };
      }
      if (row.prevHash !== expectedPrev) {
        return {
          valid: false,
          checkedCount: rows.indexOf(row),
          firstChainSeq: rows[0]!.chainSeq,
          lastChainSeq: row.chainSeq,
          headHash: expectedPrev,
          brokenAtSeq: row.chainSeq,
          reason: `prevHash mismatch at chainSeq=${row.chainSeq}`,
        };
      }
      const computed = computeAuditEntryHash({
        chainSeq: row.chainSeq,
        prevHash: row.prevHash,
        id: row.id,
        actorRole: row.actorRole,
        action: row.action,
        resource: row.resource,
        resourceId: row.resourceId,
        status: row.status,
        createdAt: row.createdAt,
      });
      if (row.entryHash !== computed) {
        return {
          valid: false,
          checkedCount: rows.indexOf(row),
          firstChainSeq: rows[0]!.chainSeq,
          lastChainSeq: row.chainSeq,
          headHash: row.entryHash,
          brokenAtSeq: row.chainSeq,
          reason: `entryHash mismatch (tampered row) at chainSeq=${row.chainSeq}`,
        };
      }
      expectedPrev = computed;
      expectedSeq += 1;
    }

    return {
      valid: true,
      checkedCount: rows.length,
      firstChainSeq: rows[0]!.chainSeq,
      lastChainSeq: rows[rows.length - 1]!.chainSeq,
      headHash: expectedPrev,
      brokenAtSeq: null,
    };
  }

  async listLogs(
    actor: RlsActorContext,
    params: { page: number; limit: number; resource?: string; actorUserId?: string },
  ) {
    const where: Prisma.AuditLogWhereInput = {
      ...(params.resource ? { resource: params.resource } : {}),
      ...(params.actorUserId ? { actorUserId: params.actorUserId } : {}),
    };

    return this.prisma.withRlsContext(actor, async (tx) => {
      const [items, total] = await Promise.all([
        tx.auditLog.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip: (params.page - 1) * params.limit,
          take: params.limit,
        }),
        tx.auditLog.count({ where }),
      ]);
      return { items, total, page: params.page, limit: params.limit };
    });
  }
}
