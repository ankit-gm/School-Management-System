import { Writable } from 'node:stream';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { buildPinoHttpConfig } from './pino-config';

describe('Structured Logging PII & Secret Redaction', () => {
  it('redacts credentials, OTPs, phone numbers, emails, gov IDs, bank accounts, salaries, medical notes, and cookies from structured JSON logs', () => {
    const lines: string[] = [];
    const captureStream = new Writable({
      write(chunk, _encoding, callback) {
        lines.push(chunk.toString('utf8'));
        callback();
      },
    });

    const config = buildPinoHttpConfig('info');
    const logger = pino(
      {
        level: config.level,
        redact: config.redact,
        serializers: config.serializers,
      },
      captureStream,
    );

    const sensitiveFixtures = {
      password: 'SecretUserPass!99',
      otp: '849201',
      totpSecret: 'JBSWY3DPEHPK3PXP',
      refreshToken: 'rt_live_secret_xyz',
      phone: '+919876543210',
      guardianPhone: '+919811223344',
      email: 'parent.private@example.com',
      guardianEmail: 'guardian.private@example.com',
      govId: 'AADHAAR-9988-7766',
      bankAccount: 'HDFC00091827364',
      monthlySalary: '95000',
      medicalNotes: 'Severe peanut allergy; EpiPen in clinic',
      address: '42 MG Road Bengaluru',
    };

    logger.info(
      {
        req: {
          id: 'req-redact-1',
          method: 'POST',
          url: '/api/v1/admissions/public/enquiry',
          remoteAddress: '127.0.0.1',
          headers: {
            authorization: 'Bearer top_secret_jwt',
            cookie: 'sms_access=top_secret_cookie',
          },
          body: sensitiveFixtures,
        },
        res: {
          statusCode: 201,
          headers: {
            'set-cookie': 'sms_access=issued_secret_cookie; HttpOnly',
          },
          body: { leakedShouldNotAppear: 'secret-value' },
        },
        payload: {
          ...sensitiveFixtures,
        },
      },
      'request completed',
    );

    expect(lines).toHaveLength(1);
    const serialized = lines[0]!;
    const parsed = JSON.parse(serialized) as Record<string, unknown>;

    // Ensure every secret / PII literal never appears in serialized output
    for (const secretVal of Object.values(sensitiveFixtures)) {
      expect(serialized).not.toContain(secretVal);
    }
    expect(serialized).not.toContain('top_secret_jwt');
    expect(serialized).not.toContain('top_secret_cookie');
    expect(serialized).not.toContain('issued_secret_cookie');
    expect(serialized).not.toContain('leakedShouldNotAppear');

    // Request / response serializers preserve operational fields while redacting cookies/secrets
    expect(parsed['req']).toEqual({
      id: 'req-redact-1',
      method: 'POST',
      url: '/api/v1/admissions/public/enquiry',
      remoteAddress: '127.0.0.1',
    });
    expect(parsed['res']).toEqual({
      statusCode: 201,
      headers: {
        'set-cookie': '[REDACTED]',
      },
    });
    expect(parsed['payload']).toBe('[REDACTED]');
  });
});
