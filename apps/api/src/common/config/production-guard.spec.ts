import { execFileSync } from 'child_process';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import { assertProductionSecurityConfig } from './production-guard';

describe('ProductionSecurityGuard startup checks', () => {
  it('allows development/test defaults when NODE_ENV != production', () => {
    expect(() =>
      assertProductionSecurityConfig({
        NODE_ENV: 'test',
        CAPTCHA_PROVIDER: 'builtin_hmac',
        CLAMAV_HOST: undefined,
        SMTP_HOST: 'localhost',
        RAZORPAY_MODE: 'test',
        RAZORPAY_KEY_ID: 'rzp_test_1234',
      }),
    ).not.toThrow();
  });

  it('refuses production boot with builtin_hmac CAPTCHA, stub scanner, sandbox mail, or rzp_test keys', () => {
    expect(() =>
      assertProductionSecurityConfig({
        NODE_ENV: 'production',
        CAPTCHA_PROVIDER: 'builtin_hmac',
        CLAMAV_HOST: undefined,
        SMTP_HOST: 'mailpit',
        RAZORPAY_MODE: 'test',
        RAZORPAY_KEY_ID: 'rzp_test_1234',
      }),
    ).toThrow(/Refusing production startup/);
  });

  it('passes in production only when external Turnstile/ClamAV/SMTP/Razorpay live configs are set', () => {
    expect(() =>
      assertProductionSecurityConfig({
        NODE_ENV: 'production',
        CAPTCHA_PROVIDER: 'turnstile',
        CLAMAV_HOST: 'clamav.internal',
        SMTP_HOST: 'email-smtp.ap-south-1.amazonaws.com',
        RAZORPAY_MODE: 'live',
        RAZORPAY_KEY_ID: 'rzp_live_123456',
      }),
    ).not.toThrow();
  });

  it('refuses benchmark seed script when NODE_ENV=production or DB is not sms_bench', () => {
    const apiRoot = join(__dirname, '../../..');
    expect(() =>
      execFileSync('pnpm', ['exec', 'tsx', 'prisma/seed-benchmark.ts', '--dry-check'], {
        cwd: apiRoot,
        env: { ...process.env, NODE_ENV: 'production', DIRECT_MIGRATION_URL: 'postgresql://x/sms_bench' },
        stdio: 'pipe',
      }),
    ).toThrow(/NODE_ENV=production/);

    expect(() =>
      execFileSync('pnpm', ['exec', 'tsx', 'prisma/seed-benchmark.ts', '--dry-check'], {
        cwd: apiRoot,
        env: {
          ...process.env,
          NODE_ENV: 'development',
          ALLOW_NON_BENCH_SEED: '0',
          DIRECT_MIGRATION_URL: 'postgresql://sms_migrator:pw@localhost:5432/sms_db?schema=public',
        },
        stdio: 'pipe',
      }),
    ).toThrow(/sms_bench/);
  });
});
