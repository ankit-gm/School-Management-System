import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { ERROR_CODES } from '@sms/shared';
import { createHmac } from 'crypto';
import type { Request } from 'express';
import type { AppEnv } from '../config/env.config';
import { CryptoService } from '../crypto/crypto.service';
import { SKIP_CSRF_KEY } from '../decorators/auth.decorators';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
export const CSRF_COOKIE_NAME = 'sms_csrf';
export const CSRF_HEADER_NAME = 'x-csrf-token';

@Injectable()
export class CsrfGuard implements CanActivate {
  private readonly webOrigin: string;
  private readonly csrfSecret: string;

  constructor(
    private readonly reflector: Reflector,
    private readonly config: ConfigService<AppEnv, true>,
    private readonly crypto: CryptoService,
  ) {
    this.webOrigin = new URL(this.config.get('WEB_ORIGIN', { infer: true })).origin;
    this.csrfSecret = this.config.get('CSRF_SECRET', { infer: true });
  }

  generateSignedToken(): string {
    const nonce = this.crypto.randomToken(24);
    const sig = createHmac('sha256', this.csrfSecret).update(nonce).digest('base64url');
    return `${nonce}.${sig}`;
  }

  verifySignedToken(token: string): boolean {
    const parts = token.split('.');
    if (parts.length !== 2) return false;
    const [nonce, sig] = parts;
    if (!nonce || !sig) return false;
    const expected = createHmac('sha256', this.csrfSecret).update(nonce).digest('base64url');
    return this.crypto.constantTimeEquals(sig, expected);
  }

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    if (SAFE_METHODS.has(req.method.toUpperCase())) {
      return true;
    }

    const skipCsrf = this.reflector.getAllAndOverride<boolean>(SKIP_CSRF_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (skipCsrf) {
      return true;
    }

    // 1. Strict Origin / Referer check when present
    const originHeader = req.headers.origin;
    const refererHeader = req.headers.referer;
    if (originHeader) {
      if (originHeader !== this.webOrigin) {
        throw new ForbiddenException({
          code: ERROR_CODES.CSRF_INVALID,
          message: 'Origin header does not match allowed web origin',
        });
      }
    } else if (refererHeader) {
      try {
        if (new URL(refererHeader).origin !== this.webOrigin) {
          throw new ForbiddenException({
            code: ERROR_CODES.CSRF_INVALID,
            message: 'Referer origin does not match allowed web origin',
          });
        }
      } catch {
        throw new ForbiddenException({
          code: ERROR_CODES.CSRF_INVALID,
          message: 'Malformed Referer header',
        });
      }
    }

    // 2. Double-submit signed CSRF cookie + X-CSRF-Token header check
    const cookieToken = req.cookies?.[CSRF_COOKIE_NAME] as string | undefined;
    const headerToken = req.headers[CSRF_HEADER_NAME] as string | undefined;

    if (
      !cookieToken ||
      !headerToken ||
      !this.crypto.constantTimeEquals(cookieToken, headerToken) ||
      !this.verifySignedToken(cookieToken)
    ) {
      throw new ForbiddenException({
        code: ERROR_CODES.CSRF_INVALID,
        message: 'Missing or invalid CSRF token',
      });
    }

    return true;
  }
}
