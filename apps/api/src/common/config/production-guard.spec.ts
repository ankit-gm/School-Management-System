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
});
