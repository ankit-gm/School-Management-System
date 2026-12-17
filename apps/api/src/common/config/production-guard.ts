import { Injectable, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { validateExternalHttpsUrl } from '../security/ssrf-url';
import type { AppEnv } from './env.config';

export function assertProductionSecurityConfig(env: {
  NODE_ENV: string;
  CAPTCHA_PROVIDER: string;
  CLAMAV_HOST?: string;
  SMTP_HOST: string;
  SMTP_PORT?: number;
  MAIL_PROVIDER?: string;
  SMTP_USER?: string;
  SMTP_PASS?: string;
  SMTP_TLS?: boolean;
  SMTP_TLS_REJECT_UNAUTHORIZED?: boolean;
  MAIL_API_URL?: string;
  MAIL_API_KEY?: string;
  SMS_PROVIDER?: string;
  SMS_API_URL?: string;
  SMS_API_KEY?: string;
  SMS_DLT_ENTITY_ID?: string;
  SMS_DLT_SENDER_ID?: string;
  COMM_WEBHOOK_SECRET?: string;
  COMM_WEBHOOK_SECRETS_JSON?: string;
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

  const mailProvider = env.MAIL_PROVIDER ?? 'sandbox';
  if (mailProvider === 'sandbox') {
    errors.push('MAIL_PROVIDER=sandbox is forbidden in production (configure smtp_tls or http_api)');
  } else if (mailProvider === 'smtp_tls') {
    const smtpLower = env.SMTP_HOST.toLowerCase();
    if (smtpLower === 'localhost' || smtpLower === '127.0.0.1' || smtpLower.includes('mailpit')) {
      errors.push(`SMTP_HOST=${env.SMTP_HOST} appears to be a sandbox relay and is forbidden in production`);
    }
    if (env.SMTP_PORT === 25) {
      errors.push('SMTP_PORT=25 is forbidden in production (use 587 STARTTLS or 465 SMTPS)');
    }
    if (!env.SMTP_TLS) {
      errors.push('SMTP_TLS=true is mandatory in production when MAIL_PROVIDER=smtp_tls');
    }
    if (env.SMTP_TLS_REJECT_UNAUTHORIZED === false) {
      errors.push('SMTP_TLS_REJECT_UNAUTHORIZED=false is forbidden in production');
    }
    if (!env.SMTP_USER?.trim() || !env.SMTP_PASS?.trim()) {
      errors.push('SMTP_USER and SMTP_PASS must be set in production when MAIL_PROVIDER=smtp_tls');
    }
  } else if (mailProvider === 'http_api') {
    if (!env.MAIL_API_KEY?.trim()) {
      errors.push('MAIL_API_KEY is mandatory when MAIL_PROVIDER=http_api');
    }
    if (!env.MAIL_API_URL) {
      errors.push('MAIL_API_URL is mandatory when MAIL_PROVIDER=http_api');
    } else {
      try {
        validateExternalHttpsUrl(env.MAIL_API_URL, 'MAIL_API_URL');
      } catch (err) {
        errors.push((err as Error).message);
      }
    }
  }

  const smsProvider = env.SMS_PROVIDER ?? 'sandbox';
  if (smsProvider === 'sandbox') {
    errors.push('SMS_PROVIDER=sandbox is forbidden in production (configure trai_dlt_http)');
  } else if (smsProvider === 'trai_dlt_http') {
    if (!env.SMS_API_KEY?.trim()) {
      errors.push('SMS_API_KEY is mandatory when SMS_PROVIDER=trai_dlt_http');
    }
    if (!env.SMS_API_URL) {
      errors.push('SMS_API_URL is mandatory when SMS_PROVIDER=trai_dlt_http');
    } else {
      try {
        validateExternalHttpsUrl(env.SMS_API_URL, 'SMS_API_URL');
      } catch (err) {
        errors.push((err as Error).message);
      }
    }
    if (!env.SMS_DLT_ENTITY_ID?.trim() || !env.SMS_DLT_SENDER_ID?.trim()) {
      errors.push('SMS_DLT_ENTITY_ID and SMS_DLT_SENDER_ID are mandatory in production');
    }
  }

  let hasStrongPerProviderSecret = false;
  if (env.COMM_WEBHOOK_SECRETS_JSON?.trim()) {
    try {
      const parsed = JSON.parse(env.COMM_WEBHOOK_SECRETS_JSON) as Record<string, unknown>;
      const entries = Object.entries(parsed);
      if (entries.length === 0) {
        errors.push('COMM_WEBHOOK_SECRETS_JSON must declare at least one provider secret');
      }
      for (const [provider, val] of entries) {
        const list = Array.isArray(val) ? val : [val];
        for (const item of list) {
          if (typeof item !== 'string' || item.length < 32 || item.includes('change-me')) {
            errors.push(`COMM_WEBHOOK_SECRETS_JSON[${provider}] contains a weak/placeholder secret`);
          } else {
            hasStrongPerProviderSecret = true;
          }
        }
      }
    } catch {
      errors.push('COMM_WEBHOOK_SECRETS_JSON is not valid JSON');
    }
  }

  if (
    !hasStrongPerProviderSecret &&
    (!env.COMM_WEBHOOK_SECRET ||
      env.COMM_WEBHOOK_SECRET.length < 32 ||
      env.COMM_WEBHOOK_SECRET.includes('change-me'))
  ) {
    errors.push('COMM_WEBHOOK_SECRET must be a 32+ char non-placeholder secret in production');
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
      SMTP_PORT: this.config.get('SMTP_PORT', { infer: true }),
      MAIL_PROVIDER: this.config.get('MAIL_PROVIDER', { infer: true }),
      SMTP_USER: this.config.get('SMTP_USER', { infer: true }),
      SMTP_PASS: this.config.get('SMTP_PASS', { infer: true }),
      SMTP_TLS: this.config.get('SMTP_TLS', { infer: true }),
      SMTP_TLS_REJECT_UNAUTHORIZED: this.config.get('SMTP_TLS_REJECT_UNAUTHORIZED', { infer: true }),
      MAIL_API_URL: this.config.get('MAIL_API_URL', { infer: true }),
      MAIL_API_KEY: this.config.get('MAIL_API_KEY', { infer: true }),
      SMS_PROVIDER: this.config.get('SMS_PROVIDER', { infer: true }),
      SMS_API_URL: this.config.get('SMS_API_URL', { infer: true }),
      SMS_API_KEY: this.config.get('SMS_API_KEY', { infer: true }),
      SMS_DLT_ENTITY_ID: this.config.get('SMS_DLT_ENTITY_ID', { infer: true }),
      SMS_DLT_SENDER_ID: this.config.get('SMS_DLT_SENDER_ID', { infer: true }),
      COMM_WEBHOOK_SECRET: this.config.get('COMM_WEBHOOK_SECRET', { infer: true }),
      COMM_WEBHOOK_SECRETS_JSON: this.config.get('COMM_WEBHOOK_SECRETS_JSON', { infer: true }),
      RAZORPAY_MODE: this.config.get('RAZORPAY_MODE', { infer: true }),
      RAZORPAY_KEY_ID: this.config.get('RAZORPAY_KEY_ID', { infer: true }),
    });
  }
}
