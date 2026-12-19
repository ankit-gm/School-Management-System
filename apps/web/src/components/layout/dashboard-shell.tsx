'use client';

import { ACTIONS, RESOURCES } from '@sms/shared';
import { useQuery } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { apiFetch, hasPermission, type AuthMeResponse } from '@/lib/api-client';

const ROUTE_PERMISSION_GUARDS: Array<{
  prefix: string;
  check: (perms: AuthMeResponse['permissions'] | undefined) => boolean;
}> = [
  {
    prefix: '/academics',
    check: (p) =>
      hasPermission(p, RESOURCES.ACADEMIC_SETUP, ACTIONS.READ) ||
      hasPermission(p, RESOURCES.TIMETABLE, ACTIONS.READ),
  },
  { prefix: '/admissions', check: (p) => hasPermission(p, RESOURCES.ADMISSIONS, ACTIONS.READ) },
  { prefix: '/staff', check: (p) => hasPermission(p, RESOURCES.STAFF, ACTIONS.READ) },
  { prefix: '/students', check: (p) => hasPermission(p, RESOURCES.STUDENTS, ACTIONS.READ) },
  { prefix: '/attendance', check: (p) => hasPermission(p, RESOURCES.ATTENDANCE, ACTIONS.READ) },
  {
    prefix: '/exams',
    check: (p) =>
      hasPermission(p, RESOURCES.EXAMS, ACTIONS.READ) ||
      hasPermission(p, RESOURCES.GRADES, ACTIONS.READ),
  },
  { prefix: '/fees', check: (p) => hasPermission(p, RESOURCES.INVOICES_PAYMENTS, ACTIONS.READ) },
  {
    prefix: '/library',
    check: (p) =>
      hasPermission(p, RESOURCES.LIBRARY_CATALOG, ACTIONS.READ) ||
      hasPermission(p, RESOURCES.LIBRARY_CIRCULATION, ACTIONS.READ),
  },
  { prefix: '/privacy', check: (p) => hasPermission(p, RESOURCES.PRIVACY_DSAR, ACTIONS.READ) },
  { prefix: '/content', check: (p) => hasPermission(p, RESOURCES.CONTENT, ACTIONS.READ) },
  { prefix: '/inbox', check: (p) => hasPermission(p, RESOURCES.PUBLIC_INBOX, ACTIONS.READ) },
  { prefix: '/reports', check: (p) => hasPermission(p, RESOURCES.REPORTS_ANALYTICS, ACTIONS.READ) },
  { prefix: '/roles', check: (p) => hasPermission(p, RESOURCES.ROLES_PERMISSIONS, ACTIONS.READ) },
  { prefix: '/audit', check: (p) => hasPermission(p, RESOURCES.AUDIT_LOGS, ACTIONS.READ) },
];

export function DashboardShell({ children }: { children: ReactNode }) {
  const t = useTranslations();
  const locale = useLocale();
  const pathname = usePathname();
  const router = useRouter();

  const { data: me, isLoading, isError } = useQuery({
    queryKey: ['auth', 'me'],
    queryFn: () => apiFetch<AuthMeResponse>('/auth/me'),
  });

  useEffect(() => {

    if (isError) {
      router.replace(`/${locale}/login`);
    }
  }, [isError, router, locale]);

  if (isError) {
    return null;
  }

  async function handleLogout() {
    await apiFetch('/auth/logout', { method: 'POST' });
    router.push(`/${locale}/login`);
  }

  const nextLocale = locale === 'en' ? 'hi' : 'en';
  const switchedPath = pathname.replace(`/${locale}`, `/${nextLocale}`);

  const navItems = [
    { href: `/${locale}/dashboard`, label: t('nav.dashboard'), visible: true },
    {
      href: `/${locale}/academics`,
      label: t('nav.academics'),
      visible:
        hasPermission(me?.permissions, RESOURCES.ACADEMIC_SETUP, ACTIONS.READ) ||
        hasPermission(me?.permissions, RESOURCES.TIMETABLE, ACTIONS.READ),
    },
    {
      href: `/${locale}/admissions`,
      label: t('nav.admissions'),
      visible: hasPermission(me?.permissions, RESOURCES.ADMISSIONS, ACTIONS.READ),
    },
    {
      href: `/${locale}/communications`,
      label: t('nav.communications'),
      visible: true,
    },
    {
      href: `/${locale}/staff`,
      label: t('nav.staff'),
      visible: hasPermission(me?.permissions, RESOURCES.STAFF, ACTIONS.READ),
    },
    {
      href: `/${locale}/students`,
      label: t('nav.students'),
      visible: hasPermission(me?.permissions, RESOURCES.STUDENTS, ACTIONS.READ),
    },
    {
      href: `/${locale}/attendance`,
      label: t('nav.attendance'),
      visible: hasPermission(me?.permissions, RESOURCES.ATTENDANCE, ACTIONS.READ),
    },
    {
      href: `/${locale}/exams`,
      label: t('nav.exams'),
      visible:
        hasPermission(me?.permissions, RESOURCES.EXAMS, ACTIONS.READ) ||
        hasPermission(me?.permissions, RESOURCES.GRADES, ACTIONS.READ),
    },
    {
      href: `/${locale}/fees`,
      label: t('nav.fees'),
      visible: hasPermission(me?.permissions, RESOURCES.INVOICES_PAYMENTS, ACTIONS.READ),
    },
    {
      href: `/${locale}/library`,
      label: t('nav.library'),
      visible:
        hasPermission(me?.permissions, RESOURCES.LIBRARY_CATALOG, ACTIONS.READ) ||
        hasPermission(me?.permissions, RESOURCES.LIBRARY_CIRCULATION, ACTIONS.READ),
    },
    {
      href: `/${locale}/privacy`,
      label: t('nav.privacy'),
      visible: hasPermission(me?.permissions, RESOURCES.PRIVACY_DSAR, ACTIONS.READ),
    },
    {
      href: `/${locale}/content`,
      label: t('nav.content'),
      visible: hasPermission(me?.permissions, RESOURCES.CONTENT, ACTIONS.READ),
    },
    {
      href: `/${locale}/inbox`,
      label: t('nav.inbox'),
      visible: hasPermission(me?.permissions, RESOURCES.PUBLIC_INBOX, ACTIONS.READ),
    },
    {
      href: `/${locale}/reports`,
      label: t('nav.reports'),
      visible: hasPermission(me?.permissions, RESOURCES.REPORTS_ANALYTICS, ACTIONS.READ),
    },
    {
      href: `/${locale}/roles`,
      label: t('nav.roles'),
      visible: hasPermission(me?.permissions, RESOURCES.ROLES_PERMISSIONS, ACTIONS.READ),
    },
    {
      href: `/${locale}/audit`,
      label: t('nav.audit'),
      visible: hasPermission(me?.permissions, RESOURCES.AUDIT_LOGS, ACTIONS.READ),
    },
  ].filter((item) => item.visible);

  return (
    <div className="min-h-screen bg-slate-50">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-blue-700 focus:px-4 focus:py-2 focus:text-white"
      >
        {t('app.skipToContent')}
      </a>

      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 py-3">
          <div className="flex items-center gap-4">
            <span className="text-base font-semibold text-slate-900">{t('app.title')}</span>
            {me?.roleCodes.map((rc) => (
              <Badge key={rc}>{rc}</Badge>
            ))}
          </div>

          <div className="flex items-center gap-3">
            {me && (
              <span className="text-sm text-slate-700">
                {me.firstName} {me.lastName}
              </span>
            )}
            <Link
              href={switchedPath}
              className="rounded-md border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              {locale === 'en' ? 'हिन्दी' : 'English'}
            </Link>
            <Button variant="outline" size="sm" onClick={handleLogout}>
              {t('app.logout')}
            </Button>
          </div>
        </div>

        <nav aria-label="Primary navigation" className="mx-auto flex max-w-7xl flex-wrap gap-1 px-4 pb-2">
          {navItems.map((item) => {
            const active = pathname === item.href;
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? 'page' : undefined}
                className={`rounded-md px-3 py-1.5 text-sm font-medium ${active
                    ? 'bg-blue-700 text-white'
                    : 'text-slate-700 hover:bg-slate-100'
                  }`}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>
      </header>

      <main id="main-content" className="mx-auto max-w-7xl p-4 sm:p-6">
        {isLoading ? (
          <p className="text-sm text-slate-600">Loading workspace...</p>
        ) : (() => {
          const subPath = pathname.replace(new RegExp(`^/${locale}`), '') || '/';
          const matchedGuard = ROUTE_PERMISSION_GUARDS.find(
            (g) => subPath === g.prefix || subPath.startsWith(`${g.prefix}/`),
          );
          if (me && matchedGuard && !matchedGuard.check(me.permissions)) {
            return (
              <Card role="alert" className="border-red-300 bg-red-50 space-y-2">
                <h1 className="text-lg font-semibold text-red-900">{t('app.accessDenied')}</h1>
                <p className="text-sm text-red-800">{t('app.accessDeniedHint')}</p>
              </Card>
            );
          }
          return children;
        })()}
      </main>
    </div>
  );
}
