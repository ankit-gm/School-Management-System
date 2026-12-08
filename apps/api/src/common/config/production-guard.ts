import { Injectable, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppEnv } from './env.config';

export function assertProductionSecurityConfig(env: {
  NODE_ENV: string;
  CAPTCHA_PROVIDER: string;
  CLAMAV_HOST?: string;
  SMTP_HOST: string;
  RAZORPAY_MODE: string;
  RAZORPAY_KEY_ID: string;
}): void {
  if (env.NODE_ENV !== 'production') {
    return;
  }

  const errors: string[] = [];
  if (env.CAPTCHA_PROVIDER === 'builtin_hmac') {
    errors.push('CAPTCHA_PROVIDER=builtin_hmac is forbidden in production (configure turnstile or hcaptcha)');
  }
  if (!env.CLAMAV_HOST || !env.CLAMAV_HOST.trim()) {
    errors.push('CLAMAV_HOST must be configured in production (local stub malware scanner is forbidden)');
  }
  const smtpLower = env.SMTP_HOST.toLowerCase();
  if (smtpLower === 'localhost' || smtpLower === '127.0.0.1' || smtpLower.includes('mailpit')) {
    errors.push(`SMTP_HOST=${env.SMTP_HOST} appears to be a sandbox relay and is forbidden in production`);
  }
  if (env.RAZORPAY_MODE === 'test' || env.RAZORPAY_KEY_ID.startsWith('rzp_test_')) {
    errors.push('Razorpay test mode / rzp_test_ keys are forbidden in production');
  }

  if (errors.length > 0) {
    throw new Error(`Refusing production startup due to unsafe configuration:\n- ${errors.join('\n- ')}`);
  }
}

@Injectable()
export class ProductionSecurityGuard implements OnModuleInit {
  constructor(private readonly config: ConfigService<AppEnv, true>) {}

  onModuleInit(): void {
    assertProductionSecurityConfig({
      NODE_ENV: this.config.get('NODE_ENV', { infer: true }),
      CAPTCHA_PROVIDER: this.config.get('CAPTCHA_PROVIDER', { infer: true }),
      CLAMAV_HOST: this.config.get('CLAMAV_HOST', { infer: true }),
      SMTP_HOST: this.config.get('SMTP_HOST', { infer: true }),
      RAZORPAY_MODE: this.config.get('RAZORPAY_MODE', { infer: true }),
      RAZORPAY_KEY_ID: this.config.get('RAZORPAY_KEY_ID', { infer: true }),
    });
  }
}
