import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { Action, PermissionGrant, Resource } from '@sms/shared';
import type { Request } from 'express';

export const IS_PUBLIC_KEY = 'isPublic';
export const SKIP_POLICY_KEY = 'skipPolicyCheck';
export const POLICIES_KEY = 'policies';
export const ALLOW_MFA_SETUP_KEY = 'allowMfaSetup';
export const ALLOW_MFA_PENDING_KEY = 'allowMfaPending';
export const SKIP_CSRF_KEY = 'skipCsrf';

export interface RequiredPolicy {
  resource: Resource;
  action: Action;
}

export interface AuthenticatedUser {
  userId: string;
  email: string;
  sessionId: string;
  roleCodes: string[];
  permissions: PermissionGrant[];
  mfaVerified: boolean;
  tokenPurpose: 'access' | 'mfa_pending' | 'mfa_setup';
  staffProfileId?: string;
  studentId?: string;
  guardianId?: string;
  childStudentIds?: string[];
}

export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
export const SkipPolicyCheck = () => SetMetadata(SKIP_POLICY_KEY, true);
export const AllowMfaSetup = () => SetMetadata(ALLOW_MFA_SETUP_KEY, true);
export const AllowMfaPending = () => SetMetadata(ALLOW_MFA_PENDING_KEY, true);
export const SkipCsrf = () => SetMetadata(SKIP_CSRF_KEY, true);

export const CheckPolicies = (...policies: RequiredPolicy[]) =>
  SetMetadata(POLICIES_KEY, policies);

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthenticatedUser => {
    const req = ctx.switchToHttp().getRequest<Request & { user?: AuthenticatedUser }>();
    if (!req.user) {
      throw new Error('Authenticated user missing from request context');
    }
    return req.user;
  },
);
