import { expect, test } from '@playwright/test';
import { assertWcagAA, attachErrorCollectors, loginUi } from './helpers';

test.describe('Phase C: Portal Public Website CMS, Privacy/Consent Gates, Maker-Checker & Inbox UI', () => {
  test('CONTENT_EDITOR creates draft, verifies XSS-safe preview, sees PII-scan warning, submits for review, and checks Hindi + WCAG 2.1 AA; PRINCIPAL publishes and rolls back', async ({
    page,
  }) => {
    const traps = attachErrorCollectors(page);

    // 1. Content Editor logs in (MFA required)
    await loginUi(page, { email: 'contenteditor@school.local', mfa: true });
    const nav = page.getByRole('navigation', { name: 'Primary navigation' });
    await expect(nav.getByRole('link', { name: 'Website CMS' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Public Inbox' })).toHaveCount(0);
    await expect(nav.getByRole('link', { name: 'Students' })).toHaveCount(0);

    await page.goto('/en/content');
    await expect(page.locator('h1')).toContainText('Public Website Content Management (CMS)');
    await assertWcagAA(page, '/en/content');

    // Switch to News tab and create a new draft containing a seeded student PII name ("Kabir Rao")
    await page.getByRole('button', { name: 'News', exact: true }).click();
    await page.getByRole('button', { name: 'New Draft' }).first().click();

    const slug = `e2e-robotics-${Date.now()}`;
    await page.locator('#nw-slug').fill(slug);
    await page.locator('#nw-title-en').fill('Robotics Showcase featuring Kabir Rao');
    await page.locator('#nw-title-hi').fill('रोबोटिक्स प्रदर्शनी');
    await page.locator('#nw-ex-en').fill('Students built autonomous line followers.');
    await page.locator('#nw-ex-hi').fill('छात्रों ने रोबोट मॉडल बनाए।');
    await page
      .locator('#nw-body-en')
      .fill('<script>alert(1)</script><p>Robotics highlight for Kabir Rao in Class 5-A.</p>');
    await page.locator('#nw-body-hi').fill('<p>विज्ञान और रोबोटिक्स प्रदर्शनी।</p>');

    // Verify Preview strips <script> and shows safe prose
    await page.getByRole('button', { name: 'Preview' }).click();
    await expect(page.locator('h2', { hasText: 'Sanitized Content Preview' })).toBeVisible();
    await expect(page.locator('article')).toContainText('Robotics highlight');
    await expect(page.locator('article script')).toHaveCount(0);
    await page.getByRole('button', { name: 'Close' }).first().click();

    // Save draft and test PII-scan warning on Submit for Review
    await page.getByRole('button', { name: 'Save Draft' }).click();
    await expect(page.getByRole('status')).toContainText('Saved draft (v1)');

    await page.getByRole('button', { name: 'Submit for Review' }).click();
    await expect(page.locator('main')).toContainText('Potential Student PII Detected in Content');
    await expect(page.locator('main')).toContainText('STUDENT_NAME');

    // Remove student PII, re-save (v2), and submit cleanly for Principal review
    await page.locator('#nw-title-en').fill('Annual Campus Robotics Fair');
    await page.locator('#nw-body-en').fill('<p>Students demonstrated creative robotics projects.</p>');
    await page.getByRole('button', { name: 'Save Draft' }).click();
    await expect(page.getByRole('status')).toContainText('Saved draft (v2)');

    await page.getByRole('button', { name: 'Submit for Review' }).click();
    await expect(page.getByRole('status')).toContainText('Action "submit" succeeded (IN_REVIEW, v3)');

    // Content Editor cannot self-publish or see Publish button
    await expect(page.getByRole('button', { name: 'Publish / Schedule' })).toHaveCount(0);

    // Check Hindi locale rendering and WCAG 2.1 AA on /hi/content
    await page.goto('/hi/content');
    await expect(page.locator('h1')).toContainText('सार्वजनिक वेबसाइट सामग्री प्रबंधन (CMS)');
    await assertWcagAA(page, '/hi/content');

    // Log out Content Editor
    await page.getByRole('button', { name: 'लॉग आउट' }).click();
    await page.waitForURL(/\/hi\/login/);

    // 2. Principal logs in (different MFA user), publishes Editor's IN_REVIEW item, then tests Rollback & self-publish block
    await loginUi(page, { email: 'principal@school.local', mfa: true });
    await page.goto('/en/content');
    await page.getByRole('button', { name: 'News', exact: true }).click();
    await page.getByRole('button', { name: /Annual Campus Robotics Fair/ }).click();

    await page.getByRole('button', { name: 'Publish / Schedule' }).click();
    await expect(page.getByRole('status')).toContainText('Action "publish" succeeded (PUBLISHED, v4)');

    // Open Version History and rollback to v2
    await page.getByRole('button', { name: 'Version History' }).click();
    await expect(page.locator('h2', { hasText: 'Immutable Version History' })).toBeVisible();
    await page.getByRole('button', { name: 'Rollback' }).first().click();
    await expect(page.getByRole('heading', { name: /Editing NEWS \(v5\)/ })).toBeVisible();
    await page.getByRole('button', { name: 'Close' }).first().click();

    // Principal edits their own draft -> Maker-Checker blocks self-publishing
    await page.locator('#nw-title-en').fill('Principal Self-Edited Title');
    await page.getByRole('button', { name: 'Save Draft' }).click();
    await expect(page.getByRole('status')).toContainText('Saved draft (v6)');
    await expect(page.locator('main')).toContainText('Maker-checker: you authored/submitted the current draft');
    await page.getByRole('button', { name: 'Publish / Schedule' }).click();
    await expect(page.locator('main')).toContainText(/Maker-checker|MAKER_CHECKER_VIOLATION/i);

    const unexpectedErrors = traps.errors.filter(
      (msg) =>
        !msg.includes('status of 422 (Unprocessable Entity)') &&
        !msg.includes('status of 403 (Forbidden)'),
    );
    expect(unexpectedErrors, `Unexpected browser console/React errors:\n${unexpectedErrors.join('\n')}`).toEqual([]);
    traps.dispose();
  });

  test('Public Inbox enforces role isolation (ADMISSIONS careers-only, SUPER_ADMIN break-glass, STUDENT denied) + WCAG 2.1 AA', async ({
    page,
  }) => {
    const traps = attachErrorCollectors(page);

    // 1. ADMISSIONS sees Careers tab only (no Contact tab)
    await loginUi(page, { email: 'admissions@school.local' });
    await page.goto('/en/inbox');
    await expect(page.locator('h1')).toContainText('Public Website Inbox');
    await expect(page.getByRole('button', { name: 'Career Applications' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Contact Messages' })).toHaveCount(0);
    await assertWcagAA(page, '/en/inbox (ADMISSIONS)');
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.waitForURL(/\/en\/login/);

    // 2. SUPER_ADMIN requires break-glass justification before reading inbox data
    await loginUi(page, { email: 'superadmin@school.local', mfa: true });
    await page.goto('/en/inbox');
    await expect(page.getByRole('heading', { name: 'Super Admin Break-Glass Access Justification' })).toBeVisible();
    await assertWcagAA(page, '/en/inbox (SUPER_ADMIN break-glass gate)');

    await page
      .getByRole('textbox', { name: 'Super Admin Break-Glass Access Justification' })
      .fill('INC-2026-442 auditing contact inbox availability');
    await page.getByRole('button', { name: 'Authorize Break-Glass Read' }).click();
    await expect(page.getByRole('heading', { name: 'Contact Messages' })).toBeVisible();
    await assertWcagAA(page, '/en/inbox (SUPER_ADMIN unlocked)');
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.waitForURL(/\/en\/login/);

    // 3. STUDENT is blocked from both /en/content and /en/inbox
    await loginUi(page, { email: 'student@school.local' });
    await page.goto('/en/content');
    await expect(page.locator('main')).toContainText('Access Denied');
    await page.goto('/en/inbox');
    await expect(page.locator('main')).toContainText('Access Denied');

    traps.assertZeroErrors();
    traps.dispose();
  });
});
