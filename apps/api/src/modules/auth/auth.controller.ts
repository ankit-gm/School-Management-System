import { Body, Controller, Get, HttpCode, HttpStatus, Post, Req, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  acceptInviteSchema,
  loginSchema,
  mfaVerifySchema,
  type AcceptInviteInput,
  type LoginInput,
  type MfaVerifyInput,
} from '@sms/shared';
import type { Request, Response } from 'express';
import type { AppEnv } from '../../common/config/env.config';
import {
  AllowMfaPending,
  AllowMfaSetup,
  CurrentUser,
  Public,
  SkipPolicyCheck,
  type AuthenticatedUser,
} from '../../common/decorators/auth.decorators';
import { CSRF_COOKIE_NAME, CsrfGuard } from '../../common/guards/csrf.guard';
import { ACCESS_COOKIE_NAME } from '../../common/guards/jwt-auth.guard';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { AuthService, type IssuedAuthCookies, type RequestMeta } from './auth.service';

export const REFRESH_COOKIE_NAME = 'sms_refresh';

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  private readonly secureCookies: boolean;

  constructor(
    private readonly authService: AuthService,
    private readonly csrfGuard: CsrfGuard,
    config: ConfigService<AppEnv, true>,
  ) {
    this.secureCookies = config.get('COOKIE_SECURE', { infer: true });
  }

  @Get('csrf')
  @Public()
  @SkipPolicyCheck()
  @ApiOperation({ summary: 'Issue double-submit CSRF cookie and token' })
  getCsrfToken(@Res({ passthrough: true }) res: Response) {
    const csrfToken = this.csrfGuard.generateSignedToken();
    res.cookie(CSRF_COOKIE_NAME, csrfToken, {
      httpOnly: false,
      secure: this.secureCookies,
      sameSite: 'lax',
      path: '/',
      maxAge: 24 * 60 * 60 * 1000,
    });
    return { csrfToken };
  }

  @Post('login')
  @Public()
  @SkipPolicyCheck()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: process.env['NODE_ENV'] === 'test' ? 200 : 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Authenticate with email/password and receive httpOnly cookies' })
  async login(
    @Body(new ZodValidationPipe(loginSchema)) body: LoginInput,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.authService.login(body, this.extractMeta(req));
    this.applyCookies(res, result.cookies);
    return { status: result.status };
  }

  @Post('mfa/setup')
  @AllowMfaSetup()
  @SkipPolicyCheck()
  @ApiOperation({ summary: 'Generate TOTP MFA secret & QR code for enrollment' })
  setupMfa(@CurrentUser() user: AuthenticatedUser) {
    return this.authService.setupMfa(user);
  }

  @Post('mfa/enable')
  @AllowMfaSetup()
  @SkipPolicyCheck()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verify first TOTP code, enable MFA, and receive backup codes' })
  async enableMfa(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(mfaVerifySchema)) body: MfaVerifyInput,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.authService.enableMfa(user, body.token, this.extractMeta(req));
    this.applyCookies(res, result.cookies);
    return { status: 'AUTHENTICATED', backupCodes: result.backupCodes };
  }

  @Post('mfa/verify')
  @AllowMfaPending()
  @SkipPolicyCheck()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: process.env['NODE_ENV'] === 'test' ? 200 : 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Verify TOTP code or backup code to complete MFA login' })
  async verifyMfa(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(mfaVerifySchema)) body: MfaVerifyInput,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.authService.verifyMfa(user, body.token, this.extractMeta(req));
    this.applyCookies(res, result.cookies);
    return { status: 'AUTHENTICATED' };
  }

  @Post('accept-invite')
  @Public()
  @SkipPolicyCheck()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: process.env['NODE_ENV'] === 'test' ? 200 : 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Accept expiring staff invite link and set password' })
  acceptInvite(
    @Body(new ZodValidationPipe(acceptInviteSchema)) body: AcceptInviteInput,
    @Req() req: Request,
  ) {
    return this.authService.acceptInvite(body, this.extractMeta(req));
  }

  @Post('refresh')
  @Public()
  @SkipPolicyCheck()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Rotate refresh token and issue new access cookie' })
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const refreshToken = req.cookies?.[REFRESH_COOKIE_NAME] as string | undefined;
    const cookies = await this.authService.refresh(refreshToken, this.extractMeta(req));
    this.applyCookies(res, cookies);
    return { status: 'REFRESHED' };
  }

  @Post('logout')
  @AllowMfaSetup()
  @AllowMfaPending()
  @SkipPolicyCheck()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Revoke active session and clear auth cookies' })
  async logout(
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.authService.logout(user, this.extractMeta(req));
    res.clearCookie(ACCESS_COOKIE_NAME, { path: '/' });
    res.clearCookie(REFRESH_COOKIE_NAME, { path: '/api/v1/auth' });
    return { status: 'LOGGED_OUT' };
  }

  @Get('me')
  @AllowMfaSetup()
  @SkipPolicyCheck()
  @ApiOperation({ summary: 'Get authenticated user profile, roles, and permissions' })
  me(@CurrentUser() user: AuthenticatedUser) {
    return this.authService.getMe(user);
  }

  private applyCookies(res: Response, cookies: IssuedAuthCookies): void {
    res.cookie(ACCESS_COOKIE_NAME, cookies.accessToken, {
      httpOnly: true,
      secure: this.secureCookies,
      sameSite: 'lax',
      path: '/',
      maxAge: cookies.accessMaxAgeMs,
    });
    if (cookies.refreshToken && cookies.refreshMaxAgeMs) {
      res.cookie(REFRESH_COOKIE_NAME, cookies.refreshToken, {
        httpOnly: true,
        secure: this.secureCookies,
        sameSite: 'strict',
        path: '/api/v1/auth',
        maxAge: cookies.refreshMaxAgeMs,
      });
    }
  }

  private extractMeta(req: Request & { requestId?: string }): RequestMeta {
    return {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    };
  }
}
