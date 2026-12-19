import { describe, expect, it } from 'vitest';
import { resolveCorsOptions } from './cors.config';

describe('Route-Scoped CORS Configuration', () => {
  const origins = {
    webOrigin: 'https://app.school.example',
    siteOrigin: 'https://www.school.example',
  };

  it('allows SITE_ORIGIN without credentials on public-content GET and public intake POST routes', () => {
    const pubGet = resolveCorsOptions(
      { path: '/api/v1/public-content/news', method: 'GET', headers: { origin: origins.siteOrigin } },
      origins,
    );
    expect(pubGet.origin).toBe(origins.siteOrigin);
    expect(pubGet.credentials).toBe(false);

    const admissionsPost = resolveCorsOptions(
      { path: '/api/v1/admissions/public/enquiry', method: 'POST', headers: { origin: origins.siteOrigin } },
      origins,
    );
    expect(admissionsPost.origin).toBe(origins.siteOrigin);
    expect(admissionsPost.credentials).toBe(false);

    const contactPost = resolveCorsOptions(
      { path: '/api/v1/public-inbox/contact', method: 'POST', headers: { origin: origins.siteOrigin } },
      origins,
    );
    expect(contactPost.origin).toBe(origins.siteOrigin);
    expect(contactPost.credentials).toBe(false);
  });

  it('rejects SITE_ORIGIN on all authenticated portal, CMS, and inbox management routes', () => {
    const protectedPaths = [
      { path: '/api/v1/auth/me', method: 'GET' },
      { path: '/api/v1/students', method: 'GET' },
      { path: '/api/v1/content/pages', method: 'POST' },
      { path: '/api/v1/public-inbox/contact', method: 'GET' },
      { path: '/api/v1/public-content/news', method: 'POST' },
    ];

    for (const req of protectedPaths) {
      const res = resolveCorsOptions(
        { ...req, headers: { origin: origins.siteOrigin } },
        origins,
      );
      expect(res.origin, `SITE_ORIGIN should be rejected for ${req.method} ${req.path}`).toBe(false);
    }
  });

  it('allows WEB_ORIGIN with credentials: true on authenticated portal routes and rejects unknown origins', () => {
    const okPortal = resolveCorsOptions(
      { path: '/api/v1/students', method: 'GET', headers: { origin: origins.webOrigin } },
      origins,
    );
    expect(okPortal.origin).toBe(origins.webOrigin);
    expect(okPortal.credentials).toBe(true);

    const evil = resolveCorsOptions(
      { path: '/api/v1/public-content/news', method: 'GET', headers: { origin: 'https://evil.example' } },
      origins,
    );
    expect(evil.origin).toBe(false);
  });

  it('routes OPTIONS preflight on /public-inbox/contact GET to portal credentials=true while POST stays public credentials=false', () => {
    const portalPreflight = resolveCorsOptions(
      {
        path: '/api/v1/public-inbox/contact',
        method: 'OPTIONS',
        headers: { origin: origins.webOrigin, 'access-control-request-method': 'GET' },
      },
      origins,
    );
    expect(portalPreflight.origin).toBe(origins.webOrigin);
    expect(portalPreflight.credentials).toBe(true);
    expect(portalPreflight.allowedHeaders).toContain('X-Break-Glass-Reason');

    const siteGetPreflight = resolveCorsOptions(
      {
        path: '/api/v1/public-inbox/contact',
        method: 'OPTIONS',
        headers: { origin: origins.siteOrigin, 'access-control-request-method': 'GET' },
      },
      origins,
    );
    expect(siteGetPreflight.origin).toBe(false);

    const sitePostPreflight = resolveCorsOptions(
      {
        path: '/api/v1/public-inbox/contact',
        method: 'OPTIONS',
        headers: { origin: origins.siteOrigin, 'access-control-request-method': 'POST' },
      },
      origins,
    );
    expect(sitePostPreflight.origin).toBe(origins.siteOrigin);
    expect(sitePostPreflight.credentials).toBe(false);
  });
});
