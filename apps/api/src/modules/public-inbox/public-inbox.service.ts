import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  containsCrLfOrNull,
  ERROR_CODES,
  RESOURCES,
  ROLE_CODES,
  type PaginationQuery,
  type PublicCareerApplyInput,
  type PublicContactSubmitInput,
  type UpdateCareerApplicationInput,
  type UpdateContactInboxInput,
} from '@sms/shared';
import { createHash, randomBytes, randomUUID } from 'crypto';
import type { AppEnv } from '../../common/config/env.config';
import { CryptoService } from '../../common/crypto/crypto.service';
import type { AuthenticatedUser } from '../../common/decorators/auth.decorators';
import { MailTransportService } from '../../common/mail/mail-transport.service';
import { RedisService } from '../../common/redis/redis.service';
import { CaptchaProviderService } from '../../common/security/captcha-provider.service';
import { MalwareScannerService } from '../../common/security/malware-scanner.service';
import {
  matchesUploadMagicBytes,
  stripUploadMetadata,
} from '../../common/security/metadata-stripper';
import { StorageService } from '../../common/storage/storage.service';
import { AuditService } from '../audit/audit.service';
import { PublicInboxRepository } from './public-inbox.repository';

const MAX_RESUME_BYTES = 5 * 1024 * 1024;

export interface InboxRequestMeta {
  ipAddress?: string;
  userAgent?: string;
  requestId?: string;
  breakGlassReason?: string;
}

@Injectable()
export class PublicInboxService {
  constructor(
    private readonly repo: PublicInboxRepository,
    private readonly captcha: CaptchaProviderService,
    private readonly malwareScanner: MalwareScannerService,
    private readonly storage: StorageService,
    private readonly mail: MailTransportService,
    private readonly redis: RedisService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
    private readonly config: ConfigService<AppEnv, true>,
  ) {}

  private assertNoCrLf(fields: Record<string, string | undefined>): void {
    for (const [key, val] of Object.entries(fields)) {
      if (val && containsCrLfOrNull(val)) {
        throw new BadRequestException({
          code: ERROR_CODES.VALIDATION_ERROR,
          message: `Invalid control characters in ${key}`,
        });
      }
    }
  }

  private async verifyCaptcha(
    challengeId: string,
    answer: string,
    signature: string,
    ipAddress?: string,
  ): Promise<void> {
    const token = `${challengeId}.${signature}`;
    const ok = await this.captcha.verify({
      token,
      answer,
      remoteIp: ipAddress,
    });
    if (!ok) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Invalid or expired CAPTCHA challenge',
      });
    }
    const replayKey = `public-inbox:captcha-used:${this.crypto.sha256(token)}`;
    const setRes = await this.redis.getClient().set(replayKey, '1', 'EX', 600, 'NX');
    if (setRes !== 'OK') {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'CAPTCHA challenge has already been consumed',
      });
    }
  }

  async submitContact(input: PublicContactSubmitInput, meta: InboxRequestMeta) {
    this.assertNoCrLf({
      senderName: input.senderName,
      senderEmail: input.senderEmail,
      senderPhone: input.senderPhone,
      subject: input.subject,
    });

    if (input.websiteUrl && input.websiteUrl.trim().length > 0) {
      // Honeypot tripped: return uniform acknowledgment without persisting or notifying
      await this.audit.log({
        action: 'PUBLIC_INBOX_HONEYPOT_DROPPED',
        resource: RESOURCES.PUBLIC_INBOX,
        status: 'DENIED',
        ...meta,
        metadata: { form: 'contact' },
      });
      return {
        ticketNumber: `CNT-${new Date().getUTCFullYear()}-RECEIVED`,
        status: 'RECEIVED' as const,
      };
    }

    await this.verifyCaptcha(
      input.captchaChallengeId,
      input.captchaAnswer,
      input.captchaSignature,
      meta.ipAddress,
    );

    const retentionDays = this.config.get('CONTACT_INBOX_RETENTION_DAYS', { infer: true });
    const retentionExpiresAt = new Date(Date.now() + retentionDays * 86_400_000);
    const ticketNumber = `CNT-${new Date().getUTCFullYear()}-${randomBytes(4).toString('hex').toUpperCase()}`;
    const ipHash = meta.ipAddress ? this.crypto.blindIndex(meta.ipAddress) : null;

    await this.repo.createContactSubmission({
      ticketNumber,
      senderName: input.senderName,
      senderEmail: input.senderEmail,
      senderPhone: input.senderPhone,
      subject: input.subject,
      message: input.message,
      locale: input.locale,
      ipHash,
      retentionExpiresAt,
    });

    const portalOrigin = new URL(this.config.get('WEB_ORIGIN', { infer: true })).origin;
    const notifyEmail = this.config.get('PUBLIC_INBOX_NOTIFY_EMAIL', { infer: true });
    await this.mail.sendMail({
      to: notifyEmail,
      subject: `New Public Contact Enquiry [${ticketNumber}]`,
      text: `A new public contact enquiry (${ticketNumber}) was submitted via the school website. Review details securely in the SMS portal: ${portalOrigin}/en/inbox`,
    });

    await this.audit.log({
      action: 'PUBLIC_INBOX_CONTACT_SUBMITTED',
      resource: RESOURCES.PUBLIC_INBOX,
      status: 'SUCCESS',
      ...meta,
      metadata: { ticketNumber, locale: input.locale },
    });

    return {
      ticketNumber,
      status: 'RECEIVED' as const,
    };
  }

  async submitCareerApplication(input: PublicCareerApplyInput, meta: InboxRequestMeta) {
    this.assertNoCrLf({
      applicantName: input.applicantName,
      applicantEmail: input.applicantEmail,
      applicantPhone: input.applicantPhone,
      resumeFileName: input.resumeFileName,
    });

    if (input.websiteUrl && input.websiteUrl.trim().length > 0) {
      await this.audit.log({
        action: 'PUBLIC_INBOX_HONEYPOT_DROPPED',
        resource: RESOURCES.PUBLIC_INBOX,
        status: 'DENIED',
        ...meta,
        metadata: { form: 'careers' },
      });
      return {
        applicationCode: `APP-${new Date().getUTCFullYear()}-RECEIVED`,
        status: 'RECEIVED' as const,
      };
    }

    await this.verifyCaptcha(
      input.captchaChallengeId,
      input.captchaAnswer,
      input.captchaSignature,
      meta.ipAddress,
    );

    const rawResume = Buffer.from(input.resumeBase64, 'base64');
    if (rawResume.length === 0 || rawResume.length > MAX_RESUME_BYTES) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Resume PDF must be between 1 byte and 5 MB',
      });
    }

    if (!matchesUploadMagicBytes(rawResume, 'application/pdf')) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Resume content magic bytes do not match PDF format',
      });
    }

    const scanResult = await this.malwareScanner.scanBuffer(rawResume, input.resumeFileName);
    if (!scanResult.clean) {
      await this.audit.log({
        action: 'PUBLIC_INBOX_RESUME_MALWARE_DETECTED',
        resource: RESOURCES.PUBLIC_INBOX,
        status: 'DENIED',
        ...meta,
        metadata: { engine: scanResult.engine, signature: scanResult.signature },
      });
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Uploaded resume failed security malware scan',
      });
    }

    const scrubbedResume = await stripUploadMetadata(rawResume, 'application/pdf');
    const resumeSha256 = createHash('sha256').update(scrubbedResume).digest('hex');
    const resumeObjectKey = `public-inbox-resumes/${randomUUID()}.pdf`;

    const retentionDays = this.config.get('CAREER_INBOX_RETENTION_DAYS', { infer: true });
    const retentionExpiresAt = new Date(Date.now() + retentionDays * 86_400_000);
    const applicationCode = `CAR-${new Date().getUTCFullYear()}-${randomBytes(4).toString('hex').toUpperCase()}`;
    const ipHash = meta.ipAddress ? this.crypto.blindIndex(meta.ipAddress) : null;

    await this.storage.putObjectBuffer(resumeObjectKey, scrubbedResume, 'application/pdf');

    const res = await this.repo.createCareerApplication({
      jobPostingSlug: input.jobPostingSlug,
      applicationCode,
      applicantName: input.applicantName,
      applicantEmail: input.applicantEmail,
      applicantPhone: input.applicantPhone,
      coverNote: input.coverNote,
      resumeObjectKey,
      resumeFileName: input.resumeFileName.replace(/[^\w.-]/g, '_').slice(0, 120),
      resumeMimeType: 'application/pdf',
      resumeSizeBytes: scrubbedResume.length,
      resumeSha256,
      ipHash,
      retentionExpiresAt,
    });

    if ('jobNotFoundOrClosed' in res) {
      await this.storage.deleteObject(resumeObjectKey).catch(() => undefined);
      throw new NotFoundException({
        code: ERROR_CODES.NOT_FOUND,
        message: 'Job posting not found or closed',
      });
    }

    const portalOrigin = new URL(this.config.get('WEB_ORIGIN', { infer: true })).origin;
    const notifyEmail = this.config.get('PUBLIC_CAREERS_NOTIFY_EMAIL', { infer: true });
    await this.mail.sendMail({
      to: notifyEmail,
      subject: `New Career Application [${applicationCode}]`,
      text: `A new career application (${applicationCode}) was submitted via the school website. Review details securely in the SMS portal: ${portalOrigin}/en/inbox?tab=careers`,
    });

    await this.audit.log({
      action: 'PUBLIC_INBOX_CAREER_SUBMITTED',
      resource: RESOURCES.PUBLIC_INBOX,
      status: 'SUCCESS',
      ...meta,
      metadata: { applicationCode, jobPostingSlug: input.jobPostingSlug },
    });

    return {
      applicationCode,
      status: 'RECEIVED' as const,
    };
  }

  private async assertReadScopeAndBreakGlass(
    actor: AuthenticatedUser,
    section: 'contact' | 'careers' | 'career_resume',
    meta: InboxRequestMeta,
    resourceId?: string,
  ): Promise<void> {
    const isPrincipal = actor.roleCodes.includes(ROLE_CODES.PRINCIPAL);
    const isAdmissions = actor.roleCodes.includes(ROLE_CODES.ADMISSIONS);
    const isSuperAdmin = actor.roleCodes.includes(ROLE_CODES.SUPER_ADMIN);

    const hasNamedInboxRole = section === 'contact' ? isPrincipal : isPrincipal || isAdmissions;
    if (hasNamedInboxRole) {
      return;
    }

    if (!isSuperAdmin) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message:
          section === 'contact'
            ? 'Contact inbox triage is restricted to Principal (with Super Admin break-glass only)'
            : 'Careers inbox is restricted to Principal and Admissions (with Super Admin break-glass only)',
      });
    }

    const reason = (meta.breakGlassReason ?? '').trim();
    if (reason.length < 12 || reason.length > 300) {
      await this.audit.log({
        actorUserId: actor.userId,
        actorEmail: actor.email,
        actorRole: actor.roleCodes.join(','),
        action: 'PUBLIC_INBOX_BREAK_GLASS_DENIED',
        resource: RESOURCES.PUBLIC_INBOX,
        resourceId,
        status: 'DENIED',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        requestId: meta.requestId,
        metadata: { section, reasonLength: reason.length },
      });
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message:
          'Break-glass justification (X-Break-Glass-Reason header, 12-300 chars) is required for Super Admin inbox access',
      });
    }

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'PUBLIC_INBOX_SUPER_ADMIN_BREAK_GLASS',
      resource: RESOURCES.PUBLIC_INBOX,
      resourceId,
      status: 'SUCCESS',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
      metadata: { section, justification: reason },
    });
  }

  private assertCanTriageContactInbox(actor: AuthenticatedUser): void {
    if (!actor.roleCodes.includes(ROLE_CODES.PRINCIPAL)) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'Contact inbox updates are restricted to Principal',
      });
    }
  }

  async listContactSubmissions(
    actor: AuthenticatedUser,
    query: Partial<PaginationQuery> | undefined,
    meta: InboxRequestMeta,
  ) {
    await this.assertReadScopeAndBreakGlass(actor, 'contact', meta);
    return this.repo.listContactSubmissions(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      query,
    );
  }

  async updateContactSubmission(
    actor: AuthenticatedUser,
    id: string,
    input: UpdateContactInboxInput,
    meta: InboxRequestMeta,
  ) {
    this.assertCanTriageContactInbox(actor);
    const updated = await this.repo.updateContactSubmission(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      id,
      input,
    );
    if (!updated) {
      throw new NotFoundException({
        code: ERROR_CODES.NOT_FOUND,
        message: 'Contact submission not found',
      });
    }
    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'PUBLIC_INBOX_CONTACT_UPDATED',
      resource: RESOURCES.PUBLIC_INBOX,
      resourceId: id,
      status: 'SUCCESS',
      ...meta,
      metadata: { status: input.status },
    });
    return updated;
  }

  async listCareerApplications(
    actor: AuthenticatedUser,
    query: Partial<PaginationQuery> | undefined,
    meta: InboxRequestMeta,
  ) {
    await this.assertReadScopeAndBreakGlass(actor, 'careers', meta);
    return this.repo.listCareerApplications(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      query,
    );
  }

  async updateCareerApplication(
    actor: AuthenticatedUser,
    id: string,
    input: UpdateCareerApplicationInput,
    meta: InboxRequestMeta,
  ) {
    const canTriageCareers =
      actor.roleCodes.includes(ROLE_CODES.PRINCIPAL) ||
      actor.roleCodes.includes(ROLE_CODES.ADMISSIONS);
    if (!canTriageCareers) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'Career application updates are restricted to Principal and Admissions',
      });
    }
    const updated = await this.repo.updateCareerApplication(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      id,
      input,
    );
    if (!updated) {
      throw new NotFoundException({
        code: ERROR_CODES.NOT_FOUND,
        message: 'Career application not found',
      });
    }
    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'PUBLIC_INBOX_CAREER_UPDATED',
      resource: RESOURCES.PUBLIC_INBOX,
      resourceId: id,
      status: 'SUCCESS',
      ...meta,
      metadata: { status: input.status },
    });
    return updated;
  }

  async getCareerResumeDownloadUrl(
    actor: AuthenticatedUser,
    id: string,
    meta: InboxRequestMeta,
  ) {
    await this.assertReadScopeAndBreakGlass(actor, 'career_resume', meta, id);
    const app = await this.repo.findCareerResumeMeta(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      id,
    );
    if (!app) {
      throw new NotFoundException({
        code: ERROR_CODES.NOT_FOUND,
        message: 'Career application not found',
      });
    }

    const downloadUrl = await this.storage.getPresignedDownloadUrl(app.resumeObjectKey, {
      downloadFileName: app.resumeFileName,
      expiresInSeconds: 60,
    });

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'PUBLIC_INBOX_RESUME_DOWNLOADED',
      resource: RESOURCES.PUBLIC_INBOX,
      resourceId: id,
      status: 'SUCCESS',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
      metadata: { applicationCode: app.applicationCode, expiresInSeconds: 60 },
    });

    return {
      downloadUrl,
      expiresInSeconds: 60,
      contentDisposition: 'attachment' as const,
    };
  }
}
