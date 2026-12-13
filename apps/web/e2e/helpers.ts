import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';
import { createHmac } from 'node:crypto';
import * as net from 'node:net';

export const DEMO_PASSWORD = 'DemoPass!2026';
export const DEMO_TOTP_SECRET = 'JBSWY3DPEHPK3PXP';
export const API_BASE_URL = 'http://localhost:4100/api/v1';
export const WEBHOOK_SECRET = 'test_razorpay_webhook_secret_change_me';
export const E2E_REDIS_URL = process.env.E2E_REDIS_URL ?? 'redis://localhost:6379/2';
export const MAILPIT_BASE_URL = process.env.MAILPIT_URL ?? 'http://localhost:8025';

function base32ToBuffer(base32: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const cleaned = base32.replace(/=+$/, '').toUpperCase();
  let bits = '';
  for (const ch of cleaned) {
    const val = alphabet.indexOf(ch);
    if (val >= 0) bits += val.toString(2).padStart(5, '0');
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    bytes.push(Number.parseInt(bits.slice(i, i + 8), 2));
  }
  return Buffer.from(bytes);
}

/** RFC 6238 6-digit TOTP generator using Node crypto only */
export function generateTotp(secretBase32: string): string {
  const key = base32ToBuffer(secretBase32);
  const counter = Math.floor(Date.now() / 1000 / 30);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac('sha1', key).update(buf).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const code =
    (((hmac[offset]! & 0x7f) << 24) |
      ((hmac[offset + 1]! & 0xff) << 16) |
      ((hmac[offset + 2]! & 0xff) << 8) |
      (hmac[offset + 3]! & 0xff)) %
    1_000_000;
  return String(code).padStart(6, '0');
}

export function attachErrorCollectors(page: Page) {
  const errors: string[] = [];
  const onConsole = (msg: { type(): string; text(): string }) => {
    const text = msg.text();
    if (msg.type() === 'error') {
      errors.push(`console.error: ${text}`);
    } else if (
      msg.type() === 'warning' &&
      (/hydration|did not match|cannot update a component|each child in a list/i.test(text))
    ) {
      errors.push(`react-warning: ${text}`);
    }
  };
  const onPageError = (err: Error) => {
    errors.push(`pageerror: ${err.message}`);
  };
  page.on('console', onConsole);
  page.on('pageerror', onPageError);
  return {
    errors,
    assertZeroErrors() {
      expect(errors, `Unexpected browser console/React errors:\n${errors.join('\n')}`).toEqual([]);
    },
    dispose() {
      page.off('console', onConsole);
      page.off('pageerror', onPageError);
    },
  };
}

export async function loginUi(
  page: Page,
  creds: { email: string; password?: string; mfa?: boolean; locale?: 'en' | 'hi' },
) {
  const locale = creds.locale ?? 'en';
  await page.goto(`/${locale}/login`);
  await page.locator('#email').fill(creds.email);
  await page.locator('#password').fill(creds.password ?? DEMO_PASSWORD);
  await page.locator('button[type="submit"]').click();

  if (creds.mfa) {
    await expect(page.locator('#totp')).toBeVisible();
    await page.locator('#totp').fill(generateTotp(DEMO_TOTP_SECRET));
    await page.locator('button[type="submit"]').click();
  }

  await page.waitForURL(new RegExp(`/${locale}/dashboard`));
  await expect(page.locator('main h1')).toBeVisible();
}

export async function assertWcagAA(page: Page, label: string) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa'])
    .analyze();
  expect(
    results.violations,
    `WCAG 2.1 AA violations on ${label}: ${JSON.stringify(results.violations, null, 2)}`,
  ).toEqual([]);
}

export function signRazorpayWebhookPayload(rawJson: string): string {
  return createHmac('sha256', WEBHOOK_SECRET).update(rawJson).digest('hex');
}

function readRedisOutbox(redisUrl: string): Promise<string[]> {
  const parsed = new URL(redisUrl);
  const dbIndex = Number(parsed.pathname.replace('/', '') || '0');
  const host = parsed.hostname || 'localhost';
  const port = Number(parsed.port || '6379');

  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    const cmds = [
      ...(dbIndex > 0 ? [`SELECT ${dbIndex}`] : []),
      'LRANGE sandbox:mail:outbox 0 20',
      'QUIT',
    ];
    let payload = '';
    for (const cmd of cmds) {
      const parts = cmd.split(' ');
      payload += `*${parts.length}\r\n`;
      for (const p of parts) payload += `$${Buffer.byteLength(p)}\r\n${p}\r\n`;
    }
    let raw = '';
    socket.on('connect', () => socket.write(payload));
    socket.on('data', (chunk) => {
      raw += chunk.toString('utf8');
    });
    socket.on('error', reject);
    socket.on('close', () => {
      const matches = [...raw.matchAll(/\{[^\r\n]*"transport"[^\r\n]*\}/g)].map((m) => m[0]);
      resolve(matches);
    });
  });
}

export async function readOtpFromMailpitOrSandbox(recipientEmail: string): Promise<string> {
  // 1. Prefer real Mailpit HTTP API when running (e.g. CI service container)
  try {
    const res = await fetch(`${MAILPIT_BASE_URL}/api/v1/messages`);
    if (res.ok) {
      const data = (await res.json()) as {
        messages?: Array<{ ID: string; To?: Array<{ Address: string }>; Snippet?: string }>;
      };
      const match = data.messages?.find((m) =>
        m.To?.some((t) => t.Address.toLowerCase() === recipientEmail.toLowerCase()),
      );
      if (match) {
        const msgRes = await fetch(`${MAILPIT_BASE_URL}/api/v1/message/${match.ID}`);
        const msgBody = (await msgRes.json()) as { Text?: string };
        const otpMatch = /(\d{6})/.exec(msgBody.Text ?? match.Snippet ?? '');
        if (otpMatch?.[1]) return otpMatch[1];
      }
    }
  } catch {
    // Mailpit not running locally; fall through to Redis sandbox outbox
  }

  // 2. Fallback to isolated Redis DB 2 sandbox outbox written by MailTransportService
  const items = await readRedisOutbox(E2E_REDIS_URL);
  for (const item of items) {
    const parsed = JSON.parse(item) as { to: string; text: string };
    if (parsed.to.toLowerCase() === recipientEmail.toLowerCase()) {
      const otpMatch = /(\d{6})/.exec(parsed.text);
      if (otpMatch?.[1]) return otpMatch[1];
    }
  }
  throw new Error(`No OTP email found in Mailpit or Redis sandbox outbox for ${recipientEmail}`);
}
