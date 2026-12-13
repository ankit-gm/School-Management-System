import createMiddleware from 'next-intl/middleware';
import { NextRequest, NextResponse } from 'next/server';
import { routing } from './i18n/routing';

const intlMiddleware = createMiddleware(routing);

const PROTECTED_PREFIXES = [
  '/dashboard',
  '/academics',
  '/admissions',
  '/communications',
  '/staff',
  '/students',
  '/attendance',
  '/exams',
  '/fees',
  '/library',
  '/privacy',
  '/reports',
  '/roles',
  '/audit',
];

function isProtectedSubPath(subPath: string): boolean {
  return PROTECTED_PREFIXES.some(
    (prefix) => subPath === prefix || subPath.startsWith(`${prefix}/`),
  );
}

function buildCsp(nonce: string, isProd: boolean): string {
  const apiOrigin = (() => {
    try {
      return new URL(process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000/api/v1').origin;
    } catch {
      return 'http://localhost:4000';
    }
  })();

  return [
    "default-src 'self'",
    isProd
      ? `script-src 'self' 'nonce-${nonce}'`
      : "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self' ${apiOrigin}`,
    "object-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
}

function applySecurityHeaders(res: NextResponse, csp: string, isProd: boolean): NextResponse {
  res.headers.set('Content-Security-Policy', csp);
  res.headers.set('X-Frame-Options', 'DENY');
  res.headers.set('X-Content-Type-Options', 'nosniff');
  res.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (isProd) {
    res.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  return res;
}

/**
 * UX-ONLY edge routing guard + per-request CSP nonce issuer.
 * Checking presence of `sms_access` avoids client-side flicker before SSR on protected routes;
 * authoritative authentication and RBAC/ABAC authorization always occur in the NestJS API
 * (JwtAuthGuard + PoliciesGuard + CASL + PostgreSQL FORCE ROW LEVEL SECURITY).
 */
export default function middleware(request: NextRequest) {
  const isProd = process.env.NODE_ENV === 'production';
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const csp = buildCsp(nonce, isProd);

  const { pathname } = request.nextUrl;
  const match = /^\/(en|hi)(\/.*)?$/.exec(pathname);

  if (match) {
    const locale = match[1]!;
    const subPath = match[2] ?? '';
    const hasSessionCookie = Boolean(request.cookies.get('sms_access')?.value);

    // Redirect unauthenticated requests on protected or root-locale routes before Next.js renders
    if ((subPath === '' || subPath === '/' || isProtectedSubPath(subPath)) && !hasSessionCookie) {
      const loginUrl = new URL(`/${locale}/login`, request.url);
      if (isProtectedSubPath(subPath)) {
        loginUrl.searchParams.set('next', pathname);
      }
      return applySecurityHeaders(NextResponse.redirect(loginUrl), csp, isProd);
    }
  }

  const forwardedHeaders = new Headers(request.headers);
  forwardedHeaders.set('x-nonce', nonce);
  forwardedHeaders.set('Content-Security-Policy', csp);

  const requestWithNonce = new NextRequest(request, { headers: forwardedHeaders });
  const response = intlMiddleware(requestWithNonce);
  response.headers.set('x-nonce', nonce);
  return applySecurityHeaders(response, csp, isProd);
}

export const config = {
  matcher: ['/', '/(en|hi)/:path*'],
};
