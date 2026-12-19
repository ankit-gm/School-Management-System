import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  WEB_ORIGIN: z.string().url().default('http://localhost:3000'),
  SITE_ORIGIN: z.string().url().default('http://localhost:3001'),
  API_SURFACE_MODE: z.enum(['all', 'portal', 'public']).default('all'),
  DATABASE_URL: z.string().min(1),
  PUBLIC_DATABASE_URL: z.string().min(1).optional(),
  DIRECT_MIGRATION_URL: z.string().min(1).optional(),
  REDIS_URL: z.string().min(1).default('redis://localhost:6379'),

  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
  JWT_ISSUER: z.string().min(1).default('sms-api'),
  JWT_AUDIENCE: z.string().min(1).default('sms-web'),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(30).default(7),
  COOKIE_SECURE: z
    .string()
    .optional()
    .transform((v) => v === 'true'),
  COOKIE_DOMAIN: z.string().optional(),
  CSRF_SECRET: z.string().min(32),

  ENCRYPTION_ACTIVE_KID: z.string().min(1).default('k1'),
  ENCRYPTION_KEYS_JSON: z.string().min(2),
  BLIND_INDEX_HMAC_SECRET: z.string().min(16),

  S3_ENDPOINT: z.string().url().default('http://localhost:9000'),
  S3_REGION: z.string().default('us-east-1'),
  S3_ACCESS_KEY: z.string().default('minioadmin'),
  S3_SECRET_KEY: z.string().default('minioadmin'),
  S3_BUCKET_DOCUMENTS: z.string().default('sms-documents'),
  S3_FORCE_PATH_STYLE: z
    .string()
    .optional()
    .transform((v) => v !== 'false'),

  RAZORPAY_MODE: z.enum(['test', 'live']).default('test'),
  RAZORPAY_KEY_ID: z.string().default('rzp_test_placeholder'),
  RAZORPAY_KEY_SECRET: z.string().default('test_razorpay_secret_change_me'),
  RAZORPAY_WEBHOOK_SECRET: z.string().default('test_razorpay_webhook_secret_change_me'),
  MAKER_CHECKER_THRESHOLD_INR: z.coerce.number().min(0).default(1000),

  SMTP_HOST: z.string().min(1).default('localhost'),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(1025),
  SMTP_FROM: z.string().email().default('no-reply@school.local'),
  MAIL_PROVIDER: z.enum(['sandbox', 'smtp_tls', 'http_api']).default('sandbox'),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  SMTP_TLS: z
    .string()
    .optional()
    .transform((v) => v === 'true'),
  SMTP_TLS_REJECT_UNAUTHORIZED: z
    .string()
    .optional()
    .transform((v) => v !== 'false'),
  MAIL_API_URL: z.string().url().optional(),
  MAIL_API_KEY: z.string().optional(),

  SMS_PROVIDER: z.enum(['sandbox', 'trai_dlt_http']).default('sandbox'),
  SMS_API_URL: z.string().url().optional(),
  SMS_API_KEY: z.string().optional(),
  SMS_DLT_ENTITY_ID: z.string().optional(),
  SMS_DLT_SENDER_ID: z.string().optional(),
  SMS_DLT_TEMPLATE_OTP: z.string().default('1107000000000000001'),
  SMS_DLT_TEMPLATE_NOTICE: z.string().default('1107000000000000002'),
  SMS_DLT_TEMPLATE_INVITE: z.string().default('1107000000000000003'),

  COMM_WEBHOOK_SECRET: z.string().min(16).default('dev-comm-webhook-secret-change-me'),
  COMM_WEBHOOK_SECRETS_JSON: z.string().optional(),
  COMM_WEBHOOK_TOLERANCE_SECONDS: z.coerce.number().int().min(30).max(900).default(300),
  COMM_PROVIDER_TIMEOUT_MS: z.coerce.number().int().min(500).max(30000).default(5000),

  CAPTCHA_SECRET: z.string().min(16).default('dev-captcha-hmac-secret-change-me'),
  CAPTCHA_PROVIDER: z.enum(['builtin_hmac', 'turnstile', 'hcaptcha']).default('builtin_hmac'),
  CLAMAV_HOST: z.string().optional(),
  CLAMAV_PORT: z.coerce.number().int().min(1).max(65535).default(3310),
  MESSAGE_RETENTION_DAYS: z.coerce.number().int().min(1).default(180),
  REJECTED_APPLICATION_RETENTION_DAYS: z.coerce.number().int().min(1).default(90),
  ERASURE_GRACE_PERIOD_DAYS: z.coerce.number().int().min(1).max(90).default(14),
  ERASURE_LEDGER_PATH: z.string().min(1).optional(),
  ERASURE_LEDGER_HMAC_SECRET: z.string().min(16).optional(),
  AUDIT_ARCHIVE_DIR: z.string().min(1).optional(),
  AUDIT_EXPORT_CRON: z.string().min(5).default('15 2 * * *'),
  AUDIT_WORM_S3_URI: z.string().regex(/^s3:\/\/[a-z0-9.-]{3,63}(\/.*)?$/).optional(),
  AUDIT_WORM_LOCK_MODE: z.enum(['GOVERNANCE', 'COMPLIANCE']).default('GOVERNANCE'),
  AUDIT_WORM_RETENTION_DAYS: z.coerce.number().int().min(1).default(2555),

  SITE_REVALIDATE_URL: z.string().url().optional(),
  SITE_REVALIDATION_SECRET: z.string().min(16).optional(),
  CONTACT_INBOX_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(180),
  CAREER_INBOX_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(365),
  PUBLIC_INBOX_NOTIFY_EMAIL: z.string().email().default('office@school.local'),
  PUBLIC_CAREERS_NOTIFY_EMAIL: z.string().email().default('careers@school.local'),

  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
});

export type AppEnv = z.infer<typeof envSchema>;

export function validateEnv(config: Record<string, unknown>): AppEnv {
  const parsed = envSchema.safeParse(config);
  if (!parsed.success) {
    const formatted = parsed.error.issues
      .map((i) => `${i.path.join('.')}: ${i.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${formatted}`);
  }
  return parsed.data;
}
