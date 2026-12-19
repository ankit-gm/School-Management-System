import {
  Body,
  CanActivate,
  Controller,
  ExecutionContext,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Injectable,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  ACTIONS,
  ERROR_CODES,
  paginationQuerySchema,
  publicCareerApplySchema,
  publicContactSubmitSchema,
  RESOURCES,
  ROLE_CODES,
  updateCareerApplicationSchema,
  updateContactInboxSchema,
  type PaginationQuery,
  type PublicCareerApplyInput,
  type PublicContactSubmitInput,
  type UpdateCareerApplicationInput,
  type UpdateContactInboxInput,
} from '@sms/shared';
import type { Request, Response } from 'express';
import {
  CheckPolicies,
  CurrentUser,
  Public,
  SkipCsrf,
  SkipPolicyCheck,
  type AuthenticatedUser,
} from '../../common/decorators/auth.decorators';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { PublicInboxService } from './public-inbox.service';

const INBOX_ALLOWED_ROLES_KEY = 'public_inbox_allowed_roles';
const AllowInboxRoles = (...roles: string[]) => SetMetadata(INBOX_ALLOWED_ROLES_KEY, roles);

@Injectable()
class PublicInboxRoleScopeGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const allowed = this.reflector.getAllAndOverride<string[]>(INBOX_ALLOWED_ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!allowed || allowed.length === 0) return true;
    const req = context.switchToHttp().getRequest<Request & { user?: AuthenticatedUser }>();
    const roles = req.user?.roleCodes ?? [];
    if (!roles.some((r) => allowed.includes(r))) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'Insufficient role scope for this public inbox resource',
      });
    }
    return true;
  }
}

@ApiTags('Public Inbox')
@Controller('public-inbox')
export class PublicInboxController {
  constructor(private readonly service: PublicInboxService) {}

  @Post('contact')
  @Public()
  @SkipPolicyCheck()
  @SkipCsrf()
  @HttpCode(HttpStatus.CREATED)
  @Throttle({ public: { ttl: 600_000, limit: process.env['NODE_ENV'] === 'test' ? 200 : 5 } })
  @ApiOperation({ summary: 'Submit public website contact enquiry (CAPTCHA + honeypot + rate limit)' })
  submitContact(
    @Body(new ZodValidationPipe(publicContactSubmitSchema)) body: PublicContactSubmitInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.service.submitContact(body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Post('careers/apply')
  @Public()
  @SkipPolicyCheck()
  @SkipCsrf()
  @HttpCode(HttpStatus.CREATED)
  @Throttle({ public: { ttl: 600_000, limit: process.env['NODE_ENV'] === 'test' ? 200 : 5 } })
  @ApiOperation({ summary: 'Submit public career application with malware-scanned PDF resume' })
  submitCareerApplication(
    @Body(new ZodValidationPipe(publicCareerApplySchema)) body: PublicCareerApplyInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.service.submitCareerApplication(body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  private extractInboxMeta(
    req: Request & { requestId?: string },
    breakGlassQuery?: string,
  ) {
    const headerVal = req.headers['x-break-glass-reason'];
    const headerStr = Array.isArray(headerVal) ? headerVal[0] : headerVal;
    const rawReason = headerStr ?? breakGlassQuery;
    return {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
      breakGlassReason: typeof rawReason === 'string' ? rawReason.trim() : undefined,
    };
  }

  @Get('contact')
  @UseGuards(PublicInboxRoleScopeGuard)
  @AllowInboxRoles(ROLE_CODES.SUPER_ADMIN, ROLE_CODES.PRINCIPAL)
  @CheckPolicies({ resource: RESOURCES.PUBLIC_INBOX, action: ACTIONS.READ })
  @ApiOperation({ summary: 'List contact inbox submissions (Principal full access; Super Admin break-glass only)' })
  listContactSubmissions(
    @CurrentUser() actor: AuthenticatedUser,
    @Query(new ZodValidationPipe(paginationQuerySchema)) query: PaginationQuery,
    @Req() req: Request & { requestId?: string },
    @Query('breakGlassReason') breakGlassReason?: string,
  ) {
    return this.service.listContactSubmissions(
      actor,
      query,
      this.extractInboxMeta(req, breakGlassReason),
    );
  }

  @Patch('contact/:id')
  @UseGuards(PublicInboxRoleScopeGuard)
  @AllowInboxRoles(ROLE_CODES.PRINCIPAL)
  @CheckPolicies({ resource: RESOURCES.PUBLIC_INBOX, action: ACTIONS.UPDATE })
  @ApiOperation({ summary: 'Update contact inbox submission status / internal notes' })
  updateContactSubmission(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(updateContactInboxSchema)) body: UpdateContactInboxInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.service.updateContactSubmission(actor, id, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Get('careers')
  @UseGuards(PublicInboxRoleScopeGuard)
  @AllowInboxRoles(ROLE_CODES.SUPER_ADMIN, ROLE_CODES.PRINCIPAL, ROLE_CODES.ADMISSIONS)
  @CheckPolicies({ resource: RESOURCES.PUBLIC_INBOX, action: ACTIONS.READ })
  @ApiOperation({ summary: 'List career applications (Principal/Admissions; Super Admin break-glass only)' })
  listCareerApplications(
    @CurrentUser() actor: AuthenticatedUser,
    @Query(new ZodValidationPipe(paginationQuerySchema)) query: PaginationQuery,
    @Req() req: Request & { requestId?: string },
    @Query('breakGlassReason') breakGlassReason?: string,
  ) {
    return this.service.listCareerApplications(
      actor,
      query,
      this.extractInboxMeta(req, breakGlassReason),
    );
  }

  @Patch('careers/:id')
  @UseGuards(PublicInboxRoleScopeGuard)
  @AllowInboxRoles(ROLE_CODES.PRINCIPAL, ROLE_CODES.ADMISSIONS)
  @CheckPolicies({ resource: RESOURCES.PUBLIC_INBOX, action: ACTIONS.UPDATE })
  @ApiOperation({ summary: 'Update career application status / review notes' })
  updateCareerApplication(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(updateCareerApplicationSchema)) body: UpdateCareerApplicationInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.service.updateCareerApplication(actor, id, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Get('careers/:id/resume')
  @UseGuards(PublicInboxRoleScopeGuard)
  @AllowInboxRoles(ROLE_CODES.SUPER_ADMIN, ROLE_CODES.PRINCIPAL, ROLE_CODES.ADMISSIONS)
  @CheckPolicies({ resource: RESOURCES.PUBLIC_INBOX, action: ACTIONS.READ })
  @ApiOperation({ summary: 'Get expiring attachment-only presigned URL for applicant resume PDF' })
  downloadResume(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request & { requestId?: string },
    @Res({ passthrough: true }) res: Response,
    @Query('breakGlassReason') breakGlassReason?: string,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return this.service.getCareerResumeDownloadUrl(
      actor,
      id,
      this.extractInboxMeta(req, breakGlassReason),
    );
  }
}
