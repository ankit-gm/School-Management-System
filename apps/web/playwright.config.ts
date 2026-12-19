import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

const E2E_DIRECT_DB_URL =
  process.env.E2E_DIRECT_DATABASE_URL ??
  'postgresql://sms_migrator:dev_migrator_pass_change_me@localhost:5432/sms_e2e?schema=public';
const E2E_APP_DB_URL =
  process.env.E2E_DATABASE_URL ??
  'postgresql://sms_app:dev_app_pass_change_me@localhost:5432/sms_e2e?schema=public';
const E2E_PUBLIC_DB_URL =
  process.env.E2E_PUBLIC_DATABASE_URL ??
  'postgresql://sms_public:dev_public_pass_local_only@localhost:5432/sms_e2e?schema=public';
const E2E_REDIS_URL = process.env.E2E_REDIS_URL ?? 'redis://localhost:6379/2';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: {
    timeout: 10_000,
  },
  reporter: [
    ['list'],
    ['html', { open: 'never', outputFolder: 'playwright-report' }],
  ],
  use: {
    baseURL: 'http://localhost:3100',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: {
          args: ['--no-proxy-server'],
        },
      },
    },
  ],
  webServer: [
    {
      command: 'node dist/src/main.js',
      cwd: path.join(REPO_ROOT, 'apps', 'api'),
      url: 'http://localhost:4100/api/v1/health/live',
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        NODE_ENV: 'test',
        PORT: '4100',
        WEB_ORIGIN: 'http://localhost:3100',
        DATABASE_URL: E2E_APP_DB_URL,
        PUBLIC_DATABASE_URL: E2E_PUBLIC_DB_URL,
        DIRECT_MIGRATION_URL: E2E_DIRECT_DB_URL,
        REDIS_URL: E2E_REDIS_URL,
        JWT_ACCESS_SECRET:
          process.env.JWT_ACCESS_SECRET ?? 'ci_access_secret_min_32_characters_long_test',
        CSRF_SECRET:
          process.env.CSRF_SECRET ?? 'ci_csrf_secret_min_32_characters_long_test',
        ENCRYPTION_ACTIVE_KID: 'k1',
        ENCRYPTION_KEYS_JSON:
          process.env.ENCRYPTION_KEYS_JSON ??
          '{"k1":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="}',
        BLIND_INDEX_HMAC_SECRET:
          process.env.BLIND_INDEX_HMAC_SECRET ?? 'ci_hmac_secret_for_tests',
        RAZORPAY_MODE: 'test',
        RAZORPAY_KEY_ID: 'rzp_test_placeholder',
        RAZORPAY_KEY_SECRET: 'test_razorpay_secret_change_me',
        RAZORPAY_WEBHOOK_SECRET: 'test_razorpay_webhook_secret_change_me',
        MAILPIT_SMTP_ENABLED: 'true',
        MAIL_PROVIDER: 'sandbox',
        SMTP_HOST: 'localhost',
        SMTP_PORT: '1025',
        SMTP_TLS: 'false',
        SMTP_FROM: 'no-reply@school.local',
        PUBLIC_INBOX_NOTIFY_EMAIL: 'office@school.local',
        PUBLIC_CAREERS_NOTIFY_EMAIL: 'careers@school.local',
      },
    },
    {
      command: 'pnpm exec next start -p 3100 -H localhost',
      cwd: path.join(REPO_ROOT, 'apps', 'web'),
      url: 'http://localhost:3100/en/login',
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        NODE_ENV: 'production',
        PORT: '3100',
        HOSTNAME: 'localhost',
        NEXT_PUBLIC_API_URL: 'http://localhost:4100/api/v1',
      },
    },
  ],
});
