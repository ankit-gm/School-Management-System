import { describe, expect, it, vi } from 'vitest';
import { MetricsService, sanitizeMetricRoute } from './metrics.service';

describe('MetricsService Prometheus exposition', () => {
  it('tracks HTTP 5xx rates, latency buckets, auth login failures, webhook failures, audit failures, DB saturation, and BullMQ queues', async () => {
    const mockPrisma = {
      $queryRaw: vi.fn().mockResolvedValue([{ active_connections: 14, max_connections: 100 }]),
    };
    const mockRedisClient = {
      llen: vi.fn().mockResolvedValue(7),
      zcard: vi.fn().mockResolvedValue(2),
      get: vi.fn(async (key: string) => {
        if (key === 'metrics:audit_export:last_success_ts') return '1797500000';
        if (key === 'metrics:audit_export:failures') return '1';
        return null;
      }),
    };
    const mockRedis = { getClient: () => mockRedisClient };

    const service = new MetricsService(mockPrisma as never, mockRedis as never);
    service.recordHttpRequest({
      method: 'POST',
      route: '/api/v1/auth/login',
      statusCode: 200,
      durationMs: 42.5,
    });
    service.recordHttpRequest({
      method: 'GET',
      route: '/api/v1/reports/run',
      statusCode: 500,
      durationMs: 310.2,
    });
    service.incFailedLogin();
    service.incFailedLogin();
    service.incWebhookFailure();
    service.incAuditWriteFailure();

    const text = await service.renderPrometheus(3);

    expect(text).toContain('sms_http_requests_total{method="POST",route="/api/v1/auth/login",status_class="2xx"} 1');
    expect(text).toContain('sms_http_requests_total{method="GET",route="/api/v1/reports/run",status_class="5xx"} 1');
    expect(text).toContain('sms_http_5xx_responses_total 1');
    expect(text).toContain('sms_http_request_duration_ms_count 2');
    expect(text).toContain('sms_auth_login_failures_total 2');
    expect(text).toContain('sms_razorpay_webhook_failures_total 1');
    expect(text).toContain('sms_audit_write_failures_total 1');
    expect(text).toContain('sms_reconciliation_exceptions_open 3');
    expect(text).toContain('sms_db_pool_active_connections 14');
    expect(text).toContain('sms_db_max_connections 100');
    expect(text).toContain('sms_audit_last_export_timestamp_seconds 1797500000');
    expect(text).toContain('sms_audit_export_failures_total 1');
    expect(text).toContain('sms_bullmq_queue_waiting{queue="notifications"} 11');
    expect(text).toContain('sms_bullmq_queue_failed{queue="fees-reconciliation"} 2');
    expect(text).toContain('sms_bullmq_queue_waiting{queue="audit-export"} 11');
  });

  it('guarantees zero UUIDs, emails, phone numbers, query strings, or student/user IDs appear in Prometheus metric labels', async () => {
    const mockPrisma = {
      $queryRaw: vi.fn().mockResolvedValue([{ active_connections: 2, max_connections: 100 }]),
    };
    const mockRedisClient = {
      llen: vi.fn().mockResolvedValue(0),
      zcard: vi.fn().mockResolvedValue(0),
    };
    const service = new MetricsService(mockPrisma as never, { getClient: () => mockRedisClient } as never);

    const leakedUuid = '123e4567-e89b-12d3-a456-426614174000';
    const leakedEmail = 'student.kabir@school.local';
    const leakedPhone = '+919876543210';

    // Unmatched 404 probe containing PII and IDs collapses to /_unmatched
    service.recordHttpRequest({
      method: 'GET',
      route: `/api/v1/students/${leakedUuid}/${leakedEmail}/${leakedPhone}?token=secret`,
      matched: false,
      statusCode: 404,
      durationMs: 3,
    });

    // Matched route with accidental raw ID/email still gets normalized
    service.recordHttpRequest({
      method: 'POST',
      route: `/api/v1/fees/${leakedUuid}/pay?phone=${leakedPhone}`,
      matched: true,
      statusCode: 200,
      durationMs: 12,
    });

    expect(sanitizeMetricRoute('/api/v1/health/ready', false)).toBe('/api/v1/health/ready');
    expect(sanitizeMetricRoute('/unknown/123456', false)).toBe('/_unmatched');

    const text = await service.renderPrometheus(0);
    expect(text).not.toContain(leakedUuid);
    expect(text).not.toContain(leakedEmail);
    expect(text).not.toContain('9876543210');
    expect(text).not.toContain('token=');
    expect(text).not.toContain('@');
    expect(text).toContain('route="/_unmatched"');
    expect(text).toContain('route="/api/v1/fees/:uuid/pay"');

    // Verify zero label line contains raw UUIDs or email-like strings
    const labelLines = text.split('\n').filter((line) => line.includes('{'));
    for (const line of labelLines) {
      expect(line).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
      expect(line).not.toMatch(/@/);
    }
  });
});
