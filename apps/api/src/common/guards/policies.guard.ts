import { CanActivate, ExecutionContext, ForbiddenException, Injectable, Optional } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ERROR_CODES, RESOURCES } from '@sms/shared';
import type { Request } from 'express';
import { AuditService } from '../../modules/audit/audit.service';
import { CaslAbilityFactory, resolveCaslAction } from '../../modules/roles/casl-ability.factory';
import {
  IS_PUBLIC_KEY,
  POLICIES_KEY,
  SKIP_POLICY_KEY,
  type AuthenticatedUser,
  type RequiredPolicy,
} from '../decorators/auth.decorators';

@Injectable()
export class PoliciesGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly caslAbilityFactory: CaslAbilityFactory,
    @Optional() private readonly audit?: AuditService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const skipPolicy = this.reflector.getAllAndOverride<boolean>(SKIP_POLICY_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (skipPolicy) return true;

    // Fail-closed: protected routes without @CheckPolicies(...) are denied by default
    const policies = this.reflector.getAllAndOverride<RequiredPolicy[]>(POLICIES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!policies || policies.length === 0) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'Access denied by default policy (missing @CheckPolicies declaration)',
      });
    }

    const req = context.switchToHttp().getRequest<
      Request & { user?: AuthenticatedUser; requestId?: string }
    >();
    const user = req.user;
    if (!user) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'Missing authenticated user context',
      });
    }

    const ability = this.caslAbilityFactory.createForUser(user);
    for (const policy of policies) {
      // Domain `ACTIONS.MANAGE` is a discrete permission action, never a wildcard over create/delete/approve.
      const expectedAction = resolveCaslAction(policy.action);
      const rulesForResourceAction = ability
        .rulesFor(policy.action, policy.resource)
        .filter((rule) => rule.action === expectedAction);
      if (rulesForResourceAction.length === 0) {
        if (
          this.audit &&
          (policy.resource === RESOURCES.ROLES_PERMISSIONS || policy.resource === RESOURCES.USERS)
        ) {
          await this.audit.log({
            actorUserId: user.userId,
            actorEmail: user.email,
            actorRole: user.roleCodes.join(','),
            action: 'PRIVILEGE_ESCALATION_BLOCKED',
            resource: policy.resource,
            status: 'DENIED',
            ipAddress: req.ip,
            userAgent: req.headers['user-agent'],
            requestId: req.requestId,
            metadata: { attemptedAction: policy.action, path: req.originalUrl },
          });
        }
        throw new ForbiddenException({
          code: ERROR_CODES.FORBIDDEN,
          message: `Insufficient permission for ${policy.resource}:${policy.action}`,
        });
      }
    }

    return true;
  }
}
