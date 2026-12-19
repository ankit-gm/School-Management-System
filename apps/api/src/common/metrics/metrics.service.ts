import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';

const DURATION_BUCKETS_MS = [10, 25, 50, 100, 250, 500, 1000, 2500, 5000];
const MONITORED_QUEUES = [
  'notifications',
  'fees-reconciliation',
  'reports-export',
  'privacy-retention',
  'audit-export',
  'public-content-purge',
] as const;

export interface LiveGaugeSnapshot {
  dbActiveConnections: number;
  dbMaxConnections: number;
  openReconciliationExceptions: number;
  auditLastExportTimestampSeconds: number;
  auditExportFailures: number;
  queues: Record<string, { waiting: number; failed: number }>;
}

export function sanitizeMetricRoute(rawRoute: string, matched = true): string {
  const pathOnly = (rawRoute.split('?')[0] ?? '/').trim() || '/';
  if (
    !matched &&
    pathOnly !== '/health' &&
    pathOnly !== '/ready' &&
    pathOnly !== '/metrics' &&
    !pathOnly.startsWith('/api/v1/health/')
  ) {
    return '/_unmatched';
  }
  return pathOnly
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ':uuid')
    .replace(/[^/]*@[^/]*/g, ':redacted_email')
    .replace(/\+?\d{4,}/g, ':id')
    .slice(0, 120);
}

@Injectable()
export class MetricsService {
  private readonly httpRequests = new Map<string, number>();
  private http5xxTotal = 0;
  private httpDurationSumMs = 0;
  private httpDurationCount = 0;
  private readonly httpDurationBuckets = new Array<number>(DURATION_BUCKETS_MS.length + 1).fill(0);
  private failedLoginsTotal = 0;
  private webhookFailuresTotal = 0;
  private auditWriteFailuresTotal = 0;
  private publicPurgeFailuresTotal = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  recordHttpRequest(params: {
    method: string;
    route: string;
    matched?: boolean;
    statusCode: number;
    durationMs: number;
  }): void {
    const statusClass = `${Math.floor(params.statusCode / 100)}xx`;
    const safeRoute = sanitizeMetricRoute(params.route, params.matched ?? true);
    const key = `${params.method.toUpperCase()}|${safeRoute}|${statusClass}`;
    this.httpRequests.set(key, (this.httpRequests.get(key) ?? 0) + 1);

    if (params.statusCode >= 500) {
      this.http5xxTotal += 1;
    }

    const duration = Math.max(0, Number.isFinite(params.durationMs) ? params.durationMs : 0);
    this.httpDurationSumMs += duration;
    this.httpDurationCount += 1;
    for (let i = 0; i < DURATION_BUCKETS_MS.length; i++) {
      if (duration <= DURATION_BUCKETS_MS[i]!) {
        this.httpDurationBuckets[i] = (this.httpDurationBuckets[i] ?? 0) + 1;
      }
    }
    this.httpDurationBuckets[DURATION_BUCKETS_MS.length] =
      (this.httpDurationBuckets[DURATION_BUCKETS_MS.length] ?? 0) + 1;
  }

  incFailedLogin(): void {
    this.failedLoginsTotal += 1;
  }

  incWebhookFailure(): void {
    this.webhookFailuresTotal += 1;
  }

  incAuditWriteFailure(): void {
    this.auditWriteFailuresTotal += 1;
  }

  incPublicPurgeFailure(): void {
    this.publicPurgeFailuresTotal += 1;
  }

  getCountersSnapshot() {
    return {
      http5xxTotal: this.http5xxTotal,
      httpDurationCount: this.httpDurationCount,
      failedLoginsTotal: this.failedLoginsTotal,
      webhookFailuresTotal: this.webhookFailuresTotal,
      auditWriteFailuresTotal: this.auditWriteFailuresTotal,
      publicPurgeFailuresTotal: this.publicPurgeFailuresTotal,
    };
  }

  async collectLiveGauges(openReconciliationExceptions: number): Promise<LiveGaugeSnapshot> {
    let dbActiveConnections = 0;
    let dbMaxConnections = 100;
    try {
      const rows = await this.prisma.$queryRaw<
        { active_connections: number; max_connections: number }[]
      >`
        SELECT
          COUNT(*)::int AS active_connections,
          current_setting('max_connections')::int AS max_connections
        FROM pg_stat_activity
        WHERE datname = current_database()
      `;
      if (rows[0]) {
        dbActiveConnections = rows[0].active_connections;
        dbMaxConnections = rows[0].max_connections;
      }
    } catch {
      // Fall back gracefully if Postgres is temporarily unreachable during scrape
    }

    const queues: Record<string, { waiting: number; failed: number }> = {};
    const client = this.redis.getClient();
    for (const q of MONITORED_QUEUES) {
      try {
        const [waiting, prioritized, delayed, failed] = await Promise.all([
          client.llen(`bull:${q}:wait`),
          client.zcard(`bull:${q}:prioritized`),
          client.zcard(`bull:${q}:delayed`),
          client.zcard(`bull:${q}:failed`),
        ]);
        queues[q] = { waiting: waiting + prioritized + delayed, failed };
      } catch {
        queues[q] = { waiting: 0, failed: 0 };
      }
    }

    let auditLastExportTimestampSeconds = 0;
    let auditExportFailures = 0;
    try {
      const [rawTs, rawFailures] = await Promise.all([
        typeof client.get === 'function' ? client.get('metrics:audit_export:last_success_ts') : null,
        typeof client.get === 'function' ? client.get('metrics:audit_export:failures') : null,
      ]);
      auditLastExportTimestampSeconds = rawTs ? Number(rawTs) || 0 : 0;
      auditExportFailures = rawFailures ? Number(rawFailures) || 0 : 0;
    } catch {
      // Fall back gracefully if Redis read fails
    }

    return {
      dbActiveConnections,
      dbMaxConnections,
      openReconciliationExceptions,
      auditLastExportTimestampSeconds,
      auditExportFailures,
      queues,
    };
  }

  async renderPrometheus(openReconciliationExceptions: number): Promise<string> {
    const gauges = await this.collectLiveGauges(openReconciliationExceptions);
    const lines: string[] = [
      '# HELP sms_http_requests_total Total HTTP requests processed by route and status class.',
      '# TYPE sms_http_requests_total counter',
    ];

    for (const [key, count] of this.httpRequests.entries()) {
      const [method, route, statusClass] = key.split('|');
      lines.push(
        `sms_http_requests_total{method="${escapeLabel(method ?? '')}",route="${escapeLabel(route ?? '')}",status_class="${escapeLabel(statusClass ?? '')}"} ${count}`,
      );
    }

    lines.push(
      '# HELP sms_http_5xx_responses_total Total HTTP 5xx server error responses.',
      '# TYPE sms_http_5xx_responses_total counter',
      `sms_http_5xx_responses_total ${this.http5xxTotal}`,
      '# HELP sms_http_request_duration_ms HTTP request latency histogram in milliseconds.',
      '# TYPE sms_http_request_duration_ms histogram',
    );

    for (let i = 0; i < DURATION_BUCKETS_MS.length; i++) {
      lines.push(
        `sms_http_request_duration_ms_bucket{le="${DURATION_BUCKETS_MS[i]}"} ${this.httpDurationBuckets[i] ?? 0}`,
      );
    }
    lines.push(
      `sms_http_request_duration_ms_bucket{le="+Inf"} ${this.httpDurationBuckets[DURATION_BUCKETS_MS.length] ?? 0}`,
      `sms_http_request_duration_ms_sum ${this.httpDurationSumMs.toFixed(2)}`,
      `sms_http_request_duration_ms_count ${this.httpDurationCount}`,
      '# HELP sms_auth_login_failures_total Total failed authentication or MFA attempts audited.',
      '# TYPE sms_auth_login_failures_total counter',
      `sms_auth_login_failures_total ${this.failedLoginsTotal}`,
      '# HELP sms_razorpay_webhook_failures_total Total Razorpay webhook verification or processing failures.',
      '# TYPE sms_razorpay_webhook_failures_total counter',
      `sms_razorpay_webhook_failures_total ${this.webhookFailuresTotal}`,
      '# HELP sms_audit_write_failures_total Total failed audit_logs persistence attempts (triggers fail-closed failure).',
      '# TYPE sms_audit_write_failures_total counter',
      `sms_audit_write_failures_total ${this.auditWriteFailuresTotal}`,
      '# HELP sms_public_purge_failures_total Total failed CDN/ISR takedown or revalidation purge jobs.',
      '# TYPE sms_public_purge_failures_total counter',
      `sms_public_purge_failures_total ${this.publicPurgeFailuresTotal}`,
      '# HELP sms_reconciliation_exceptions_open Current count of OPEN payment reconciliation exceptions.',
      '# TYPE sms_reconciliation_exceptions_open gauge',
      `sms_reconciliation_exceptions_open ${gauges.openReconciliationExceptions}`,
      '# HELP sms_db_pool_active_connections Active PostgreSQL connections to the application database.',
      '# TYPE sms_db_pool_active_connections gauge',
      `sms_db_pool_active_connections ${gauges.dbActiveConnections}`,
      '# HELP sms_db_max_connections Configured PostgreSQL max_connections ceiling.',
      '# TYPE sms_db_max_connections gauge',
      `sms_db_max_connections ${gauges.dbMaxConnections}`,
      '# HELP sms_audit_last_export_timestamp_seconds Unix epoch seconds of the most recent verified audit-chain export.',
      '# TYPE sms_audit_last_export_timestamp_seconds gauge',
      `sms_audit_last_export_timestamp_seconds ${gauges.auditLastExportTimestampSeconds}`,
      '# HELP sms_audit_export_failures_total Total failed scheduled audit-chain export runs.',
      '# TYPE sms_audit_export_failures_total counter',
      `sms_audit_export_failures_total ${gauges.auditExportFailures}`,
      '# HELP sms_bullmq_queue_waiting Queued/delayed jobs waiting in BullMQ.',
      '# TYPE sms_bullmq_queue_waiting gauge',
      '# HELP sms_bullmq_queue_failed Failed jobs retained in BullMQ.',
      '# TYPE sms_bullmq_queue_failed gauge',
    );

    for (const [qName, stats] of Object.entries(gauges.queues)) {
      lines.push(`sms_bullmq_queue_waiting{queue="${escapeLabel(qName)}"} ${stats.waiting}`);
      lines.push(`sms_bullmq_queue_failed{queue="${escapeLabel(qName)}"} ${stats.failed}`);
    }

    return `${lines.join('\n')}\n`;
  }
}

function escapeLabel(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '');
}
