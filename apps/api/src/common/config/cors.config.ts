import type { CorsOptions } from '@nestjs/common/interfaces/external/cors-options.interface';
import type { Request } from 'express';

const PUBLIC_READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const ADMISSIONS_PUBLIC_METHODS = new Set(['GET', 'POST', 'OPTIONS']);

export function isPublicCorsPath(
  path: string,
  method: string,
  requestedMethod?: string,
): boolean {
  const upperMethod = method.toUpperCase();
  if (path.startsWith('/api/v1/public-content')) {
    return PUBLIC_READ_METHODS.has(upperMethod);
  }
  if (path.startsWith('/api/v1/admissions/public')) {
    return ADMISSIONS_PUBLIC_METHODS.has(upperMethod);
  }
  if (
    path === '/api/v1/public-inbox/contact' ||
    path === '/api/v1/public-inbox/careers/apply'
  ) {
    if (upperMethod === 'POST') return true;
    if (upperMethod === 'OPTIONS') {
      return (requestedMethod ?? '').toUpperCase() === 'POST';
    }
    return false;
  }
  return false;
}

export function resolveCorsOptions(
  req: Pick<Request, 'path' | 'method' | 'headers'>,
  origins: { webOrigin: string; siteOrigin: string },
): CorsOptions {
  const requestOrigin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
  const requestedMethod =
    typeof req.headers['access-control-request-method'] === 'string'
      ? req.headers['access-control-request-method']
      : undefined;
  const webOrigin = new URL(origins.webOrigin).origin;
  const siteOrigin = new URL(origins.siteOrigin).origin;

  // Public content & public intake routes allow SITE_ORIGIN with credentials strictly false.
  // For legacy portal /admissions-enquiry fetches from WEB_ORIGIN only, allow WEB_ORIGIN credentials.
  if (isPublicCorsPath(req.path, req.method, requestedMethod)) {
    const allowedOrigin =
      requestOrigin === siteOrigin
        ? siteOrigin
        : requestOrigin === webOrigin
          ? webOrigin
          : false;
    const isPortalAdmissionsFetch =
      requestOrigin === webOrigin && req.path.startsWith('/api/v1/admissions/public');
    return {
      origin: allowedOrigin,
      credentials: isPortalAdmissionsFetch,
      methods: ['GET', 'POST', 'HEAD', 'OPTIONS'],
      allowedHeaders: isPortalAdmissionsFetch
        ? ['Content-Type', 'X-CSRF-Token', 'X-Request-Id']
        : ['Content-Type', 'X-Request-Id', 'If-None-Match'],
      exposedHeaders: ['ETag', 'Cache-Control', 'Retry-After', 'Content-Disposition'],
    };
  }

  // Authenticated portal routes ONLY allow WEB_ORIGIN with credentials: true; SITE_ORIGIN is rejected
  return {
    origin: requestOrigin === webOrigin ? webOrigin : false,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'X-CSRF-Token',
      'X-Request-Id',
      'Authorization',
      'X-Break-Glass-Reason',
    ],
    exposedHeaders: ['Retry-After', 'Content-Disposition'],
  };
}
