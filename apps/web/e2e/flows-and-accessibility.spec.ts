import { expect, test } from '@playwright/test';
import {
  API_BASE_URL,
  assertWcagAA,
  attachErrorCollectors,
  DEMO_PASSWORD,
  loginUi,
  readOtpFromMailpitOrSandbox,
  signRazorpayWebhookPayload,
} from './helpers';

function solveSimpleCaptcha(questionText: string): string {
  // Expected format like: "Security question: What is 4 + 7?"
  const addMatch = /(\d+)\s*\+\s*(\d+)/.exec(questionText);
  if (addMatch) return String(Number(addMatch[1]) + Number(addMatch[2]));
  const subMatch = /(\d+)\s*-\s*(\d+)/.exec(questionText);
  if (subMatch) return String(Number(subMatch[1]) - Number(subMatch[2]));
  const mulMatch = /(\d+)\s*[*x×]\s*(\d+)/.exec(questionText);
  if (mulMatch) return String(Number(mulMatch[1]) * Number(mulMatch[2]));
  throw new Error(`Unsupported CAPTCHA format: ${questionText}`);
}

test.describe('Core Business Flows, Hindi Locale Smoke Test & WCAG 2.1 AA Accessibility', () => {
  test('Public Admissions Enquiry flow with CAPTCHA + OTP via Mailpit/Sandbox + DPDP consent + Status Lookup', async ({
    page,
  }) => {
    const traps = attachErrorCollectors(page);

    await page.goto('/en/admissions-enquiry');
    await expect(page.locator('h1')).toContainText('Public Admission Enquiry');
    await assertWcagAA(page, '/en/admissions-enquiry');

    const guardianEmail = `guardian.e2e.${Date.now()}@school.local`;
    await page.locator('#guardian-email').fill(guardianEmail);
    await page.getByRole('button', { name: 'Send Verification OTP' }).click();
    await expect(page.getByRole('status')).toContainText('Verification OTP sent');

    const otp = await readOtpFromMailpitOrSandbox(guardianEmail);
    await page.locator('#otp-code').fill(otp);
    await page.getByRole('button', { name: 'Verify OTP' }).click();
    await expect(page.getByRole('status')).toContainText('Guardian email OTP verified');

    const captchaLabelText = await page.locator('label[for="captcha-answer"]').innerText();
    const captchaAnswer = solveSimpleCaptcha(captchaLabelText);

    await page.locator('#applicant-name').fill('Aarohi Sharma');
    await page.locator('#guardian-name').fill('Rakesh Sharma');
    await page.locator('#guardian-phone').fill('+91-9811122233');
    await page.locator('#captcha-answer').fill(captchaAnswer);
    await page.locator('input[type="checkbox"]').check();

    await page.getByRole('button', { name: 'Submit Admission Enquiry' }).click();
    await expect(page.getByRole('status')).toContainText('Enquiry submitted! Reference: ENQ-');

    // Solve refreshed CAPTCHA and check status lookup
    await expect(page.locator('#captcha-answer')).toHaveValue('');
    const secondQuestion = await page.locator('label[for="captcha-answer"]').innerText();
    await page.locator('#captcha-answer').fill(solveSimpleCaptcha(secondQuestion));
    await page.getByRole('button', { name: 'Check Status with Ref + Email' }).click();
    await expect(page.locator('main')).toContainText('Current status: NEW');

    traps.assertZeroErrors();
    traps.dispose();
  });

  test('Fee payment in test mode via Razorpay order + signed mock webhook settles invoice to PAID in UI', async ({
    page,
    request,
  }) => {
    const traps = attachErrorCollectors(page);
    await loginUi(page, { email: 'parent@school.local' });

    await page.goto('/en/fees');
    await expect(page.locator('h1')).toContainText('Fee Management');
    await expect(page.locator('main')).toContainText('INV-2026-0001');

    // Create test-mode Razorpay order via UI button
    await page.getByRole('button', { name: 'Pay Online (Razorpay Test)' }).first().click();
    const statusBanner = page.getByRole('status');
    await expect(statusBanner).toContainText('Created Razorpay test-mode order order_');
    const bannerText = await statusBanner.innerText();
    const orderMatch = /(order_[A-Za-z0-9_]+)/.exec(bannerText);
    expect(orderMatch?.[1]).toBeTruthy();
    const orderId = orderMatch![1]!;

    // Deliver signed mock Razorpay webhook payload (server-computed full amount ₹14,500 = 1450000 paise)
    const eventId = `evt_e2e_${Date.now()}`;
    const paymentId = `pay_e2e_${Date.now()}`;
    const rawPayload = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: paymentId,
            order_id: orderId,
            amount: 1450000,
            currency: 'INR',
            status: 'captured',
          },
        },
      },
    });
    const sig = signRazorpayWebhookPayload(rawPayload);

    const whRes = await request.post(`${API_BASE_URL}/fees/webhooks/razorpay`, {
      data: rawPayload,
      headers: {
        'Content-Type': 'application/json',
        'x-razorpay-signature': sig,
        'x-razorpay-event-id': eventId,
      },
    });
    expect(whRes.status()).toBe(200);

    await page.reload();
    await expect(page.locator('main')).toContainText('PAID');
    await expect(page.getByRole('link', { name: /Download Receipt/i })).toBeVisible();

    traps.assertZeroErrors();
    traps.dispose();
  });

  test('Exam publication gating: STUDENT cannot see Draft exam until PRINCIPAL publishes it', async ({
    browser,
  }) => {
    // 1. Verify STUDENT only sees Published exam initially
    const studentCtx = await browser.newContext();
    const studentPage = await studentCtx.newPage();
    const sTraps = attachErrorCollectors(studentPage);
    await loginUi(studentPage, { email: 'student@school.local' });
    await studentPage.goto('/en/exams');
    await expect(studentPage.locator('main')).toContainText('Mid-Term 2026');
    await expect(studentPage.locator('main')).not.toContainText('Final Exam 2026 (Draft)');
    sTraps.assertZeroErrors();
    sTraps.dispose();
    await studentCtx.close();

    // 2. PRINCIPAL opens Draft exam and publishes it
    const principalCtx = await browser.newContext();
    const principalPage = await principalCtx.newPage();
    const pTraps = attachErrorCollectors(principalPage);
    await loginUi(principalPage, { email: 'principal@school.local', mfa: true });
    await principalPage.goto('/en/exams');

    const draftBtn = principalPage.getByRole('button', { name: /Final Exam 2026 \(Draft\)/i });
    await expect(draftBtn).toBeVisible();
    await draftBtn.click();
    await principalPage.getByRole('button', { name: 'Publish Exam & Generate Report Cards' }).click();
    await expect(principalPage.getByRole('status')).toContainText('published');
    pTraps.assertZeroErrors();
    pTraps.dispose();
    await principalCtx.close();

    // 3. Re-login as STUDENT and confirm newly published exam & report card are now visible
    const studentCtx2 = await browser.newContext();
    const studentPage2 = await studentCtx2.newPage();
    const sTraps2 = attachErrorCollectors(studentPage2);
    await loginUi(studentPage2, { email: 'student@school.local' });
    await studentPage2.goto('/en/exams');
    await expect(studentPage2.locator('main')).toContainText('Final Exam 2026 (Draft)');
    await studentPage2.getByRole('button', { name: /Final Exam 2026 \(Draft\)/i }).click();
    await expect(studentPage2.locator('main')).toContainText('Published');
    sTraps2.assertZeroErrors();
    sTraps2.dispose();
    await studentCtx2.close();
  });

  test('Reports run/export & DSAR export + identity verification flows work end-to-end', async ({
    page,
    browser,
  }) => {
    const traps = attachErrorCollectors(page);
    await loginUi(page, { email: 'principal@school.local', mfa: true });

    // Report run + async queue + CSV download check
    await page.goto('/en/reports');
    await page.getByRole('button', { name: 'Run Report' }).click();
    await expect(page.locator('table')).toBeVisible();
    await page.getByRole('button', { name: 'Queue Async Export' }).click();
    await expect(page.getByRole('status')).toContainText('Async CSV export job queued');

    const csvHref = await page.getByRole('link', { name: 'Export CSV' }).getAttribute('href');
    expect(csvHref).toContain('/reports/export');
    const csvRes = await page.request.get(csvHref!);
    expect(csvRes.status()).toBe(200);
    expect(csvRes.headers()['content-type']).toContain('text/csv');

    traps.assertZeroErrors();
    traps.dispose();

    // DSAR create + verify-identity as PARENT
    const parentCtx = await browser.newContext();
    const parentPage = await parentCtx.newPage();
    const pTraps = attachErrorCollectors(parentPage);
    await loginUi(parentPage, { email: 'parent@school.local' });
    await parentPage.goto('/en/privacy');

    const dsarReason = `E2E DSAR export ${Date.now()}`;
    await parentPage.getByLabel('Reason').fill(dsarReason);
    await parentPage.getByRole('button', { name: 'Submit DSAR Request' }).click();
    await expect(parentPage.getByRole('status')).toContainText('DSAR request created');

    await parentPage.getByLabel('Confirm password for DSAR identity verification').fill(DEMO_PASSWORD);
    await parentPage.getByRole('button', { name: 'Verify Identity' }).first().click();
    await expect(parentPage.getByRole('status')).toContainText('Identity re-verified');
    await expect(parentPage.locator('main')).toContainText('IDENTITY_VERIFIED');

    pTraps.assertZeroErrors();
    pTraps.dispose();
    await parentCtx.close();
  });

  test('Hindi locale smoke test renders Devanagari across public and dashboard pages without errors', async ({
    page,
  }) => {
    const traps = attachErrorCollectors(page);

    await page.goto('/hi/login');
    await expect(page.locator('html')).toHaveAttribute('lang', 'hi');
    await expect(page.locator('h1')).toContainText('स्कूल पोर्टल में साइन इन करें');
    await assertWcagAA(page, '/hi/login');

    await page.goto('/hi/admissions-enquiry');
    await expect(page.locator('h1')).toContainText('सार्वजनिक प्रवेश पूछताछ');

    await loginUi(page, { email: 'principal@school.local', mfa: true, locale: 'hi' });
    await expect(page.locator('header')).toContainText('विद्यालय प्रबंधन प्रणाली');

    for (const [hiPath, expectedDevanagari] of [
      ['/hi/exams', 'परीक्षाएँ, अंक और रिपोर्ट कार्ड'],
      ['/hi/fees', 'शुल्क प्रबंधन और Razorpay'],
      ['/hi/privacy', 'गोपनीयता, अभिभावक सहमति और DPDP अधिकार'],
      ['/hi/reports', 'निश्चित-कैटलॉग रिपोर्ट और विश्लेषण'],
    ] as const) {
      await page.goto(hiPath);
      await expect(page.locator('main h1')).toContainText(expectedDevanagari);
    }

    traps.assertZeroErrors();
    traps.dispose();
  });

  test('Passes axe-core WCAG 2.1 AA accessibility checks on every main page', async ({ page }) => {
    const traps = attachErrorCollectors(page);

    await page.goto('/en/login');
    await assertWcagAA(page, '/en/login');

    await loginUi(page, { email: 'principal@school.local', mfa: true });

    const allDashboardPages = [
      '/en/dashboard',
      '/en/academics',
      '/en/admissions',
      '/en/communications',
      '/en/staff',
      '/en/students',
      '/en/attendance',
      '/en/exams',
      '/en/fees',
      '/en/library',
      '/en/privacy',
      '/en/reports',
      '/en/roles',
      '/en/audit',
    ];

    for (const route of allDashboardPages) {
      await page.goto(route);
      await expect(page.locator('main h1')).toBeVisible();
      await assertWcagAA(page, route);
    }

    traps.assertZeroErrors();
    traps.dispose();
  });
});
