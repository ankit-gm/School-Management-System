import { expect, test } from '@playwright/test';
import { attachErrorCollectors, loginUi } from './helpers';

interface RoleUiCase {
  roleCode: string;
  email: string;
  mfa: boolean;
  expectedNav: string[];
  forbiddenNav: string[];
  forbiddenRoutes: string[];
}

const ROLE_UI_CASES: RoleUiCase[] = [
  {
    roleCode: 'SUPER_ADMIN',
    email: 'superadmin@school.local',
    mfa: true,
    expectedNav: ['Dashboard', 'Academics & Timetable', 'Notices & Messages', 'Staff', 'Students', 'Privacy & DPDP', 'Reports & Analytics', 'Roles & Permissions', 'Audit Logs'],
    forbiddenNav: ['Attendance', 'Exams & Grades', 'Fees & Payments', 'Admissions', 'Library'],
    forbiddenRoutes: ['/en/exams', '/en/fees', '/en/attendance', '/en/admissions'],
  },
  {
    roleCode: 'PRINCIPAL',
    email: 'principal@school.local',
    mfa: true,
    expectedNav: ['Dashboard', 'Academics & Timetable', 'Admissions', 'Staff', 'Students', 'Attendance', 'Exams & Grades', 'Fees & Payments', 'Library', 'Privacy & DPDP', 'Reports & Analytics', 'Roles & Permissions', 'Audit Logs'],
    forbiddenNav: [],
    forbiddenRoutes: [],
  },
  {
    roleCode: 'ACADEMIC_COORDINATOR',
    email: 'coordinator@school.local',
    mfa: false,
    expectedNav: ['Dashboard', 'Academics & Timetable', 'Admissions', 'Staff', 'Students', 'Attendance', 'Exams & Grades', 'Library', 'Reports & Analytics'],
    forbiddenNav: ['Fees & Payments', 'Roles & Permissions', 'Audit Logs', 'Privacy & DPDP'],
    forbiddenRoutes: ['/en/fees', '/en/roles', '/en/audit', '/en/privacy'],
  },
  {
    roleCode: 'TEACHER',
    email: 'teacher@school.local',
    mfa: false,
    expectedNav: ['Dashboard', 'Academics & Timetable', 'Notices & Messages', 'Staff', 'Students', 'Attendance', 'Exams & Grades', 'Library', 'Privacy & DPDP', 'Reports & Analytics'],
    forbiddenNav: ['Admissions', 'Fees & Payments', 'Roles & Permissions', 'Audit Logs'],
    forbiddenRoutes: ['/en/roles', '/en/audit', '/en/fees', '/en/admissions'],
  },
  {
    roleCode: 'ACCOUNTANT',
    email: 'accountant@school.local',
    mfa: true,
    expectedNav: ['Dashboard', 'Academics & Timetable', 'Admissions', 'Staff', 'Students', 'Fees & Payments', 'Library', 'Privacy & DPDP', 'Reports & Analytics'],
    forbiddenNav: ['Attendance', 'Exams & Grades', 'Roles & Permissions', 'Audit Logs'],
    forbiddenRoutes: ['/en/exams', '/en/attendance', '/en/roles', '/en/audit'],
  },
  {
    roleCode: 'ADMISSIONS',
    email: 'admissions@school.local',
    mfa: false,
    expectedNav: ['Dashboard', 'Academics & Timetable', 'Admissions', 'Students', 'Fees & Payments', 'Privacy & DPDP', 'Reports & Analytics'],
    forbiddenNav: ['Staff', 'Attendance', 'Exams & Grades', 'Library', 'Roles & Permissions', 'Audit Logs'],
    forbiddenRoutes: ['/en/staff', '/en/exams', '/en/roles', '/en/audit'],
  },
  {
    roleCode: 'LIBRARIAN',
    email: 'librarian@school.local',
    mfa: false,
    expectedNav: ['Dashboard', 'Academics & Timetable', 'Staff', 'Students', 'Library', 'Privacy & DPDP', 'Reports & Analytics'],
    forbiddenNav: ['Admissions', 'Attendance', 'Exams & Grades', 'Fees & Payments', 'Roles & Permissions', 'Audit Logs'],
    forbiddenRoutes: ['/en/fees', '/en/exams', '/en/roles', '/en/audit'],
  },
  {
    roleCode: 'PARENT',
    email: 'parent@school.local',
    mfa: false,
    expectedNav: ['Dashboard', 'Academics & Timetable', 'Students', 'Attendance', 'Exams & Grades', 'Fees & Payments', 'Library', 'Privacy & DPDP'],
    forbiddenNav: ['Admissions', 'Staff', 'Reports & Analytics', 'Roles & Permissions', 'Audit Logs'],
    forbiddenRoutes: ['/en/staff', '/en/admissions', '/en/reports', '/en/roles', '/en/audit'],
  },
  {
    roleCode: 'STUDENT',
    email: 'student@school.local',
    mfa: false,
    expectedNav: ['Dashboard', 'Academics & Timetable', 'Students', 'Attendance', 'Exams & Grades', 'Fees & Payments', 'Library', 'Privacy & DPDP'],
    forbiddenNav: ['Admissions', 'Staff', 'Reports & Analytics', 'Roles & Permissions', 'Audit Logs'],
    forbiddenRoutes: ['/en/staff', '/en/admissions', '/en/reports', '/en/roles', '/en/audit'],
  },
];

test.describe('All-Role UI Login (with MFA TOTP), Navigation Scoping, Forbidden Route Blocking & Cross-Scope Isolation', () => {
  for (const roleCase of ROLE_UI_CASES) {
    test(`${roleCase.roleCode}: logs in, sees only permitted nav links, and is blocked from forbidden URLs`, async ({
      page,
    }) => {
      const traps = attachErrorCollectors(page);

      await loginUi(page, { email: roleCase.email, mfa: roleCase.mfa });
      await expect(page.locator('header')).toContainText(roleCase.roleCode);

      const nav = page.getByRole('navigation', { name: 'Primary navigation' });
      for (const linkText of roleCase.expectedNav) {
        await expect(nav.getByRole('link', { name: linkText })).toBeVisible();
      }
      for (const hiddenText of roleCase.forbiddenNav) {
        await expect(nav.getByRole('link', { name: hiddenText })).toHaveCount(0);
      }

      for (const route of roleCase.forbiddenRoutes) {
        await page.goto(route);
        await expect(page.locator('main').getByRole('alert')).toContainText('Access Denied');
      }

      traps.assertZeroErrors();
      traps.dispose();
    });
  }

  test('PARENT only sees linked child (Kabir Rao) and cannot reach Diya Menon across Students/Exams/Fees UI', async ({
    page,
  }) => {
    const traps = attachErrorCollectors(page);
    await loginUi(page, { email: 'parent@school.local' });

    await page.goto('/en/students');
    await expect(page.locator('table')).toContainText('Kabir Rao');
    await expect(page.locator('table')).not.toContainText('Diya Menon');
    await expect(page.locator('table')).not.toContainText('ADM-2026-002');

    await page.goto('/en/fees');
    await expect(page.locator('main')).toContainText('INV-2026-0001');
    await expect(page.locator('main')).not.toContainText('Diya Menon');

    await page.goto('/en/exams');
    await expect(page.locator('main')).toContainText('Kabir Rao');
    await expect(page.locator('main')).not.toContainText('Diya Menon');

    traps.assertZeroErrors();
    traps.dispose();
  });

  test('TEACHER only sees assigned class section 5-A (Kabir Rao) and not 6-A (Diya Menon)', async ({
    page,
  }) => {
    const traps = attachErrorCollectors(page);
    await loginUi(page, { email: 'teacher@school.local' });

    await page.goto('/en/students');
    await expect(page.locator('table')).toContainText('Kabir Rao');
    await expect(page.locator('table')).not.toContainText('Diya Menon');
    await expect(page.locator('table')).not.toContainText('ADM-2026-002');

    await page.goto('/en/attendance');
    await expect(page.locator('main')).toContainText('Kabir Rao');
    await expect(page.locator('main')).not.toContainText('Diya Menon');

    traps.assertZeroErrors();
    traps.dispose();
  });
});
