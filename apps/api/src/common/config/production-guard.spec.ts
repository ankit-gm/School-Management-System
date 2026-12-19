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

  it('refuses production boot with builtin_hmac CAPTCHA, stub scanner, sandbox mail/SMS, unauthenticated SMTP, or rzp_test keys', () => {
    expect(() =>
      assertProductionSecurityConfig({
        NODE_ENV: 'production',
        CAPTCHA_PROVIDER: 'builtin_hmac',
        CLAMAV_HOST: undefined,
        SMTP_HOST: 'mailpit',
        MAIL_PROVIDER: 'sandbox',
        SMS_PROVIDER: 'sandbox',
        COMM_WEBHOOK_SECRET: 'dev-comm-webhook-secret-change-me',
        RAZORPAY_MODE: 'test',
        RAZORPAY_KEY_ID: 'rzp_test_1234',
      }),
    ).toThrow(/Refusing production startup/);

    // Missing SMTP auth / TLS / port 25 / unverified TLS cert or SSRF/HTTP API URL rejected
    expect(() =>
      assertProductionSecurityConfig({
        NODE_ENV: 'production',
        CAPTCHA_PROVIDER: 'turnstile',
        CLAMAV_HOST: 'clamav.internal',
        SMTP_HOST: 'email-smtp.ap-south-1.amazonaws.com',
        SMTP_PORT: 25,
        MAIL_PROVIDER: 'smtp_tls',
        SMTP_TLS: false,
        SMTP_TLS_REJECT_UNAUTHORIZED: false,
        SMS_PROVIDER: 'trai_dlt_http',
        SMS_API_URL: 'http://insecure.sms.example/send',
        COMM_WEBHOOK_SECRET: 'prod-comm-webhook-hmac-secret-at-least-32-chars',
        RAZORPAY_MODE: 'live',
        RAZORPAY_KEY_ID: 'rzp_live_123456',
      }),
    ).toThrow(/SMTP_PORT=25/);

    expect(() =>
      assertProductionSecurityConfig({
        NODE_ENV: 'production',
        CAPTCHA_PROVIDER: 'turnstile',
        CLAMAV_HOST: 'clamav.internal',
        SMTP_HOST: 'email-smtp.ap-south-1.amazonaws.com',
        SMTP_PORT: 587,
        MAIL_PROVIDER: 'smtp_tls',
        SMTP_TLS: true,
        SMTP_TLS_REJECT_UNAUTHORIZED: false,
        SMTP_USER: 'AKIAEXAMPLE',
        SMTP_PASS: 'mock-smtp-secret-value-not-real',
        SMS_PROVIDER: 'trai_dlt_http',
        SMS_API_URL: 'https://169.254.169.254/latest/meta-data',
        SMS_API_KEY: 'mock-dlt-api-key-not-real',
        SMS_DLT_ENTITY_ID: '1101000000000000001',
        SMS_DLT_SENDER_ID: 'SCHSMS',
        COMM_WEBHOOK_SECRET: 'prod-comm-webhook-hmac-secret-at-least-32-chars',
        RAZORPAY_MODE: 'live',
        RAZORPAY_KEY_ID: 'rzp_live_123456',
      }),
    ).toThrow(/SMTP_TLS_REJECT_UNAUTHORIZED=false/);
  });

  it('passes in production only when external Turnstile/ClamAV/TLS Mail/TRAI DLT SMS/Razorpay live configs are set', () => {
    expect(() =>
      assertProductionSecurityConfig({
        NODE_ENV: 'production',
        CAPTCHA_PROVIDER: 'turnstile',
        CLAMAV_HOST: 'clamav.internal',
        SMTP_HOST: 'email-smtp.ap-south-1.amazonaws.com',
        MAIL_PROVIDER: 'smtp_tls',
        SMTP_TLS: true,
        SMTP_USER: 'AKIAEXAMPLE',
        SMTP_PASS: 'mock-smtp-secret-value-not-real',
        SMS_PROVIDER: 'trai_dlt_http',
        SMS_API_URL: 'https://dlt-gateway.example.org/v1/send',
        SMS_API_KEY: 'mock-dlt-api-key-not-real',
        SMS_DLT_ENTITY_ID: '1101000000000000001',
        SMS_DLT_SENDER_ID: 'SCHSMS',
        COMM_WEBHOOK_SECRET: 'prod-comm-webhook-hmac-secret-at-least-32-chars',
        RAZORPAY_MODE: 'live',
        RAZORPAY_KEY_ID: 'rzp_live_123456',
        WEB_ORIGIN: 'https://app.school.example',
        SITE_ORIGIN: 'https://www.school.example',
        SITE_REVALIDATE_URL: 'https://www.school.example/api/revalidate',
        SITE_REVALIDATION_SECRET: 'r'.repeat(40),
        JWT_ACCESS_SECRET: 'j'.repeat(40),
        CSRF_SECRET: 'c'.repeat(40),
      }),
    ).not.toThrow();

    // SITE_ORIGIN cannot share origin with WEB_ORIGIN
    expect(() =>
      assertProductionSecurityConfig({
        NODE_ENV: 'production',
        CAPTCHA_PROVIDER: 'turnstile',
        CLAMAV_HOST: 'clamav.internal',
        SMTP_HOST: 'email-smtp.ap-south-1.amazonaws.com',
        MAIL_PROVIDER: 'smtp_tls',
        SMTP_TLS: true,
        SMTP_USER: 'AKIAEXAMPLE',
        SMTP_PASS: 'mock-smtp-secret-value-not-real',
        SMS_PROVIDER: 'trai_dlt_http',
        SMS_API_URL: 'https://dlt-gateway.example.org/v1/send',
        SMS_API_KEY: 'mock-dlt-api-key-not-real',
        SMS_DLT_ENTITY_ID: '1101000000000000001',
        SMS_DLT_SENDER_ID: 'SCHSMS',
        COMM_WEBHOOK_SECRET: 'prod-comm-webhook-hmac-secret-at-least-32-chars',
        RAZORPAY_MODE: 'live',
        RAZORPAY_KEY_ID: 'rzp_live_123456',
        WEB_ORIGIN: 'https://school.example',
        SITE_ORIGIN: 'https://school.example',
      }),
    ).toThrow(/distinct origins/);

    // SITE_REVALIDATE_URL requires HTTPS non-private URL and dedicated 32+ char secret distinct from JWT/CSRF
    expect(() =>
      assertProductionSecurityConfig({
        NODE_ENV: 'production',
        CAPTCHA_PROVIDER: 'turnstile',
        CLAMAV_HOST: 'clamav.internal',
        SMTP_HOST: 'email-smtp.ap-south-1.amazonaws.com',
        MAIL_PROVIDER: 'smtp_tls',
        SMTP_TLS: true,
        SMTP_USER: 'AKIAEXAMPLE',
        SMTP_PASS: 'mock-smtp-secret-value-not-real',
        SMS_PROVIDER: 'trai_dlt_http',
        SMS_API_URL: 'https://dlt-gateway.example.org/v1/send',
        SMS_API_KEY: 'mock-dlt-api-key-not-real',
        SMS_DLT_ENTITY_ID: '1101000000000000001',
        SMS_DLT_SENDER_ID: 'SCHSMS',
        COMM_WEBHOOK_SECRET: 'prod-comm-webhook-hmac-secret-at-least-32-chars',
        RAZORPAY_MODE: 'live',
        RAZORPAY_KEY_ID: 'rzp_live_123456',
        SITE_REVALIDATE_URL: 'http://www.school.example/api/revalidate',
        SITE_REVALIDATION_SECRET: 's'.repeat(40),
        JWT_ACCESS_SECRET: 's'.repeat(40),
      }),
    ).toThrow(/SITE_REVALIDATION_SECRET must be distinct/);

    // PUBLIC_DATABASE_URL must be configured with a distinct role (not sms_app or sms_migrator)
    expect(() =>
      assertProductionSecurityConfig({
        NODE_ENV: 'production',
        CAPTCHA_PROVIDER: 'turnstile',
        CLAMAV_HOST: 'clamav.internal',
        SMTP_HOST: 'email-smtp.ap-south-1.amazonaws.com',
        MAIL_PROVIDER: 'smtp_tls',
        SMTP_TLS: true,
        SMTP_USER: 'AKIAEXAMPLE',
        SMTP_PASS: 'mock-smtp-secret-value-not-real',
        SMS_PROVIDER: 'trai_dlt_http',
        SMS_API_URL: 'https://dlt-gateway.example.org/v1/send',
        SMS_API_KEY: 'mock-dlt-api-key-not-real',
        SMS_DLT_ENTITY_ID: '1101000000000000001',
        SMS_DLT_SENDER_ID: 'SCHSMS',
        COMM_WEBHOOK_SECRET: 'prod-comm-webhook-hmac-secret-at-least-32-chars',
        RAZORPAY_MODE: 'live',
        RAZORPAY_KEY_ID: 'rzp_live_123456',
        DATABASE_URL: 'postgresql://sms_app:pw@db.internal:5432/sms',
        PUBLIC_DATABASE_URL: 'postgresql://sms_app:pw@db.internal:5432/sms',
      }),
    ).toThrow(/dedicated least-privilege DB role/);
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
