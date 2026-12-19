'use client';

import type { PermissionGrant } from '@sms/shared';

export function getApiBase(): string {
  if (process.env.NEXT_PUBLIC_API_URL) {
    return process.env.NEXT_PUBLIC_API_URL;
  }
  if (typeof window !== 'undefined' && window.location.port === '3100') {
    return 'http://localhost:4100/api/v1';
  }
  return 'http://localhost:4000/api/v1';
}

const API_BASE = getApiBase();

function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  const match = document.cookie
    .split('; ')
    .find((row) => row.startsWith(`${name}=`));
  return match ? decodeURIComponent(match.split('=')[1] ?? '') : null;
}

async function ensureCsrfToken(): Promise<string> {
  const existing = readCookie('sms_csrf');
  if (existing) return existing;
  const res = await fetch(`${API_BASE}/auth/csrf`, { credentials: 'include' });
  const data = (await res.json()) as { csrfToken: string };
  return data.csrfToken;
}

export class ApiError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly retryAfterSeconds?: number,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit = {},
  retryOnUnauthorized = true,
): Promise<T> {
  const method = (options.method ?? 'GET').toUpperCase();
  const headers = new Headers(options.headers);
  if (!headers.has('Content-Type') && options.body && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }

  if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    const csrf = await ensureCsrfToken();
    headers.set('X-CSRF-Token', csrf);
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
    credentials: 'include',
  });

  if (res.status === 401 && retryOnUnauthorized && !path.startsWith('/auth/')) {
    const csrf = await ensureCsrfToken();
    const refreshRes = await fetch(`${API_BASE}/auth/refresh`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'X-CSRF-Token': csrf },
    });
    if (refreshRes.ok) {
      return apiFetch<T>(path, options, false);
    }
  }

  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as {
      code?: string;
      message?: string;
      details?: Record<string, unknown>;
    };
    const rawRetry = res.headers?.get?.('retry-after');
    const parsedRetry = rawRetry ? Number.parseInt(rawRetry, 10) : NaN;
    const retryAfterSeconds =
      Number.isFinite(parsedRetry) && parsedRetry > 0 ? parsedRetry : undefined;
    throw new ApiError(
      res.status,
      body.code ?? 'UNKNOWN_ERROR',
      body.message ?? res.statusText,
      retryAfterSeconds,
      body.details,
    );
  }

  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export interface AuthMeResponse {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  locale: string;
  mfaEnabled: boolean;
  mfaVerified: boolean;
  tokenPurpose: string;
  roleCodes: string[];
  permissions: PermissionGrant[];
}

export function hasPermission(
  permissions: PermissionGrant[] | undefined,
  resource: string,
  action: string,
): boolean {
  if (!permissions) return false;
  return permissions.some((p) => p.resource === resource && p.action === action);
}
