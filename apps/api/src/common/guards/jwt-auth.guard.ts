import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { ERROR_CODES, type Action, type PermissionGrant, type Resource, type Scope } from '@sms/shared';
import type { Request } from 'express';
import type { AppEnv } from '../config/env.config';
import {
  ALLOW_MFA_PENDING_KEY,
  ALLOW_MFA_SETUP_KEY,
  IS_PUBLIC_KEY,
  type AuthenticatedUser,
} from '../decorators/auth.decorators';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';

export const ACCESS_COOKIE_NAME = 'sms_access';

interface JwtPayload {
  sub: string;
  email: string;
  sid: string;
  mfaVerified: boolean;
  purpose: 'access' | 'mfa_pending' | 'mfa_setup';
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwtService: JwtService,
    private readonly config: ConfigService<AppEnv, true>,
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const req = context.switchToHttp().getRequest<Request & { user?: AuthenticatedUser }>();
    const token = this.extractToken(req);
    if (!token) {
      throw new UnauthorizedException({
        code: ERROR_CODES.UNAUTHORIZED,
        message: 'Authentication required',
      });
    }

    let payload: JwtPayload;
    try {
      payload = await this.jwtService.verifyAsync<JwtPayload>(token, {
        secret: this.config.get('JWT_ACCESS_SECRET', { infer: true }),
        algorithms: ['HS256'],
        issuer: this.config.get('JWT_ISSUER', { infer: true }),
        audience: this.config.get('JWT_AUDIENCE', { infer: true }),
      });
    } catch {
      throw new UnauthorizedException({
        code: ERROR_CODES.UNAUTHORIZED,
        message: 'Invalid or expired authentication token',
      });
    }

    // Check Redis revocation flag for immediate logout / token reuse invalidation
    if (payload.sid) {
      const revoked = await this.redis.getClient().get(`revoked:session:${payload.sid}`);
      if (revoked) {
        throw new UnauthorizedException({
          code: ERROR_CODES.UNAUTHORIZED,
          message: 'Session has been revoked',
        });
      }
    }

    const allowMfaSetup = this.reflector.getAllAndOverride<boolean>(ALLOW_MFA_SETUP_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const allowMfaPending = this.reflector.getAllAndOverride<boolean>(ALLOW_MFA_PENDING_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (payload.purpose === 'mfa_setup' && !allowMfaSetup) {
      throw new ForbiddenException({
        code: ERROR_CODES.MFA_ENROLLMENT_REQUIRED,
        message: 'MFA enrollment must be completed before accessing this resource',
      });
    }

    if (payload.purpose === 'mfa_pending' && !allowMfaPending) {
      throw new ForbiddenException({
        code: ERROR_CODES.MFA_REQUIRED,
        message: 'MFA verification is required before accessing this resource',
      });
    }

    const userRecord = await this.prisma.user.findFirst({
      where: { id: payload.sub, deletedAt: null, status: 'ACTIVE' },
      include: {
        staffProfile: { select: { id: true } },
        student: { select: { id: true } },
        guardian: { select: { id: true } },
        userRoles: {
          include: {
            role: {
              include: {
                rolePermissions: {
                  include: { permission: true },
                },
              },
            },
          },
        },
      },
    });

    if (!userRecord) {
      throw new UnauthorizedException({
        code: ERROR_CODES.UNAUTHORIZED,
        message: 'Account unavailable or suspended',
      });
    }

    const activeRoles = userRecord.userRoles.map((ur) => ur.role).filter((r) => !r.deletedAt);
    const roleCodes = activeRoles.map((r) => r.code);
    const mfaRequiredForRole = activeRoles.some((r) => r.mfaRequired);

    if (payload.purpose === 'access' && mfaRequiredForRole && !payload.mfaVerified) {
      throw new ForbiddenException({
        code: ERROR_CODES.MFA_REQUIRED,
        message: 'MFA verification is mandatory for your role',
      });
    }

    const permissions: PermissionGrant[] = [];
    const seen = new Set<string>();
    for (const role of activeRoles) {
      for (const rp of role.rolePermissions) {
        const key = `${rp.permission.resource}:${rp.permission.action}:${rp.permission.scope}`;
        if (!seen.has(key)) {
          seen.add(key);
          permissions.push({
            resource: rp.permission.resource as Resource,
            action: rp.permission.action as Action,
            scope: rp.permission.scope as Scope,
          });
        }
      }
    }

    req.user = {
      userId: userRecord.id,
      email: userRecord.email,
      sessionId: payload.sid,
      roleCodes,
      permissions,
      mfaVerified: payload.mfaVerified,
      tokenPurpose: payload.purpose,
      staffProfileId: userRecord.staffProfile?.id,
      studentId: userRecord.student?.id,
      guardianId: userRecord.guardian?.id,
    };

    return true;
  }

  private extractToken(req: Request): string | null {
    const cookieToken = req.cookies?.[ACCESS_COOKIE_NAME] as string | undefined;
    if (cookieToken) {
      return cookieToken;
    }
    const authHeader = req.headers.authorization;
    if (authHeader?.startsWith('Bearer ')) {
      return authHeader.slice(7).trim();
    }
    return null;
  }
}
