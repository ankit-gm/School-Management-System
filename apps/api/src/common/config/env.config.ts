import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  WEB_ORIGIN: z.string().url().default('http://localhost:3000'),
  DATABASE_URL: z.string().min(1),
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
  CAPTCHA_SECRET: z.string().min(16).default('dev-captcha-hmac-secret-change-me'),
  CAPTCHA_PROVIDER: z.enum(['builtin_hmac', 'turnstile', 'hcaptcha']).default('builtin_hmac'),
  CLAMAV_HOST: z.string().optional(),
  CLAMAV_PORT: z.coerce.number().int().min(1).max(65535).default(3310),
  MESSAGE_RETENTION_DAYS: z.coerce.number().int().min(1).default(180),
  REJECTED_APPLICATION_RETENTION_DAYS: z.coerce.number().int().min(1).default(90),
  ERASURE_GRACE_PERIOD_DAYS: z.coerce.number().int().min(1).max(90).default(14),
  ERASURE_LEDGER_PATH: z.string().min(1).optional(),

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
