import { expect, test } from '@playwright/test';
import { attachErrorCollectors, DEMO_PASSWORD } from './helpers';

test.describe('Security Headers, Cookie Flags, Pre-Render Auth Middleware & Keyboard Navigation', () => {
  test('Next.js middleware redirects unauthenticated protected routes before rendering & sets production security headers', async ({
    request,
    page,
  }) => {
    const traps = attachErrorCollectors(page);

    for (const target of [
      '/en/dashboard',
      '/hi/students',
      '/en/exams',
      '/en/fees',
      '/en/roles',
      '/en/privacy',
      '/en/reports',
    ]) {
      const res = await request.get(target, { maxRedirects: 0 });
      expect(res.status(), `Expected 307 redirect for unauthenticated ${target}`).toBe(307);

      const expectedLocale = target.startsWith('/hi') ? 'hi' : 'en';
      const location = res.headers()['location'] ?? '';
      expect(location).toContain(`/${expectedLocale}/login`);

      const headers = res.headers();
      expect(headers['x-frame-options']).toBe('DENY');
      expect(headers['x-content-type-options']).toBe('nosniff');
      expect(headers['content-security-policy']).toContain("default-src 'self'");
      expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
      expect(headers['strict-transport-security']).toContain('max-age=31536000');
    }

    // Rendered public login page also serves hardened production security headers (no unsafe-eval, nonce script-src)
    const loginRes = await request.get('/en/login');
    expect(loginRes.status()).toBe(200);
    const loginCsp = loginRes.headers()['content-security-policy'] ?? '';
    expect(loginCsp).toContain("default-src 'self'");
    expect(loginCsp).toContain("object-src 'none'");
    expect(loginCsp).not.toContain("'unsafe-eval'");
    expect(loginCsp).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]+'/);
    expect(loginRes.headers()['strict-transport-security']).toContain('max-age=31536000');
    expect(loginRes.headers()['x-content-type-options']).toBe('nosniff');
    expect(loginRes.headers()['x-frame-options']).toBe('DENY');

    // Browser visit to protected route redirects cleanly to login with zero console errors or React warnings
    await page.goto('/en/dashboard');
    await page.waitForURL(/\/en\/login/);
    await expect(page.locator('h1')).toContainText('Sign in to School Portal');
    traps.assertZeroErrors();
    traps.dispose();
  });

  test('verifies HttpOnly, SameSite, and Path cookie flags on authenticated sessions', async ({
    page,
    context,
  }) => {
    const traps = attachErrorCollectors(page);

    await page.goto('/en/login');
    await page.locator('#email').fill('teacher@school.local');
    await page.locator('#password').fill(DEMO_PASSWORD);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL(/\/en\/dashboard/);

    const cookies = await context.cookies();
    const accessCookie = cookies.find((c) => c.name === 'sms_access');
    const refreshCookie = cookies.find((c) => c.name === 'sms_refresh');
    const csrfCookie = cookies.find((c) => c.name === 'sms_csrf');

    expect(accessCookie).toBeDefined();
    expect(accessCookie?.httpOnly).toBe(true);
    expect(accessCookie?.sameSite).toBe('Lax');
    expect(accessCookie?.path).toBe('/');

    expect(refreshCookie).toBeDefined();
    expect(refreshCookie?.httpOnly).toBe(true);
    expect(refreshCookie?.sameSite).toBe('Strict');
    expect(refreshCookie?.path).toBe('/api/v1/auth');

    expect(csrfCookie).toBeDefined();
    expect(csrfCookie?.httpOnly).toBe(false);
    expect(csrfCookie?.sameSite).toBe('Lax');
    expect(csrfCookie?.path).toBe('/');

    traps.assertZeroErrors();
    traps.dispose();
  });

  test('supports full keyboard-only login and keyboard-only DSAR data entry without mouse clicks', async ({
    page,
  }) => {
    const traps = attachErrorCollectors(page);

    // 1. Keyboard-only login as PARENT
    await page.goto('/en/login');
    await page.locator('#email').focus();
    await page.keyboard.type('parent@school.local');
    await page.keyboard.press('Tab');
    await page.keyboard.type(DEMO_PASSWORD);
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');

    await page.waitForURL(/\/en\/dashboard/);
    await expect(page.locator('main h1')).toContainText('Ananya Rao');

    // 2. Keyboard-only navigation & submission in Privacy / DSAR data-entry flow
    await page.goto('/en/privacy');
    const dsarSelect = page.getByLabel('DSAR Request Type');
    await dsarSelect.focus();
    await page.keyboard.press('Tab');
    await page.keyboard.type('Keyboard-only verification export request');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');

    await expect(page.getByRole('status')).toContainText('DSAR request created');
    await expect(page.locator('main')).toContainText('Keyboard-only verification export request');

    traps.assertZeroErrors();
    traps.dispose();
  });

  test('renders a graceful localized busy banner when login receives HTTP 429 Too Many Requests', async ({
    page,
  }) => {
    const traps = attachErrorCollectors(page);
    await page.route('**/api/v1/auth/login', async (route) => {
      await route.fulfill({
        status: 429,
        headers: {
          'Content-Type': 'application/json',
          'Retry-After': '45',
          'Access-Control-Allow-Origin': 'http://localhost:3100',
          'Access-Control-Allow-Credentials': 'true',
          'Access-Control-Expose-Headers': 'Retry-After',
        },
        body: JSON.stringify({ code: 'THROTTLED', message: 'ThrottlerException: Too Many Requests' }),
      });
    });

    await page.goto('/en/login');
    await page.locator('#email').fill('teacher@school.local');
    await page.locator('#password').fill(DEMO_PASSWORD);
    await page.locator('button[type="submit"]').click();

    await expect(page.locator('main [role="alert"]')).toContainText(
      'Too many sign-in attempts or server is busy. Please wait 45 seconds and try again.',
    );

    // Note: intentionally no pageerror/React warning (browser logs failed HTTP 429 resource notice only as request error — detach route cleanly)
    await page.unroute('**/api/v1/auth/login');
    traps.dispose();
  });
});
