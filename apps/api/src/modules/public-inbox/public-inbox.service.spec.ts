import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ROLE_CODES } from '@sms/shared';
import { describe, expect, it, vi } from 'vitest';
import type { AppEnv } from '../../common/config/env.config';
import type { AuthenticatedUser } from '../../common/decorators/auth.decorators';
import { PublicInboxService } from './public-inbox.service';

describe('PublicInboxService (Notifications, Break-Glass, Anti-Abuse)', () => {
  const makeActor = (role: string): AuthenticatedUser => ({
    userId: `${role.toLowerCase()}-1`,
    email: `${role.toLowerCase()}@school.local`,
    sessionId: 'sess-1',
    roleCodes: [role],
    permissions: [],
    mfaVerified: true,
    tokenPurpose: 'access',
  });

  const makeHarness = () => {
    const config = {
      get: (key: string) => {
        if (key === 'WEB_ORIGIN') return 'https://app.school.example';
        if (key === 'CONTACT_INBOX_RETENTION_DAYS') return 180;
        if (key === 'CAREER_INBOX_RETENTION_DAYS') return 365;
        if (key === 'PUBLIC_INBOX_NOTIFY_EMAIL') return 'office@school.local';
        if (key === 'PUBLIC_CAREERS_NOTIFY_EMAIL') return 'careers@school.local';
        return undefined;
      },
    } as unknown as ConfigService<AppEnv, true>;

    const repo = {
      createContactSubmission: vi.fn().mockResolvedValue({ ticketNumber: 'CNT-1' }),
      createCareerApplication: vi.fn().mockResolvedValue({ ok: true, applicationCode: 'CAR-1' }),
      listContactSubmissions: vi.fn().mockResolvedValue({ items: [], page: 1, limit: 25, total: 0 }),
      updateContactSubmission: vi.fn().mockResolvedValue({ id: 'c1', status: 'IN_PROGRESS' }),
      listCareerApplications: vi.fn().mockResolvedValue({ items: [], page: 1, limit: 25, total: 0 }),
      updateCareerApplication: vi.fn().mockResolvedValue({ id: 'a1', status: 'SHORTLISTED' }),
      findCareerResumeMeta: vi.fn().mockResolvedValue({
        id: 'app-1',
        applicationCode: 'CAR-2026-ABCD',
        resumeObjectKey: 'public-inbox-resumes/r1.pdf',
        resumeFileName: 'candidate_cv.pdf',
      }),
    };

    const crypto = {
      blindIndex: vi.fn().mockReturnValue('ip-hash-1'),
      sha256: vi.fn().mockReturnValue('sha-cap-1'),
    };
    const captcha = { verify: vi.fn().mockResolvedValue(true) };
    const malwareScanner = {
      scanBuffer: vi.fn().mockResolvedValue({ clean: true, engine: 'stub', signature: null }),
    };
    const storage = {
      putObjectBuffer: vi.fn().mockResolvedValue(undefined),
      deleteObject: vi.fn().mockResolvedValue(undefined),
      getPresignedDownloadUrl: vi.fn().mockResolvedValue('https://minio.local/presigned-attachment'),
    };
    const mail = { sendMail: vi.fn().mockResolvedValue({ mode: 'sandbox-buffer' }) };
    const redis = {
      getClient: () => ({
        incr: vi.fn().mockResolvedValue(1),
        expire: vi.fn().mockResolvedValue(1),
        set: vi.fn().mockResolvedValue('OK'),
      }),
    };
    const audit = { log: vi.fn().mockResolvedValue(undefined) };

    const service = new PublicInboxService(
      repo as never,
      captcha as never,
      malwareScanner as never,
      storage as never,
      mail as never,
      redis as never,
      crypto as never,
      audit as never,
      config,
    );

    return { service, repo, captcha, malwareScanner, storage, mail, audit };
  };

  it('sends contact & career notification emails containing NO message body, phone, email, or resume (portal link only)', async () => {
    const { service, mail } = makeHarness();

    await service.submitContact(
      {
        senderName: 'Rohan Mehta',
        senderEmail: 'rohan.secret@example.com',
        senderPhone: '+91-9811122233',
        subject: 'Confidential Fee Query',
        message: 'Sensitive message body details about my child',
        locale: 'en',
        captchaChallengeId: 'ch-1',
        captchaAnswer: '42',
        captchaSignature: 'sig-1',
        websiteUrl: '',
      },
      { ipAddress: '127.0.0.1' },
    );

    expect(mail.sendMail).toHaveBeenCalledTimes(1);
    const contactMail = mail.sendMail.mock.calls[0]![0] as { to: string; subject: string; text: string };
    expect(contactMail.to).toBe('office@school.local');
    expect(contactMail.text).toContain('https://app.school.example/en/inbox');
    for (const sensitive of [
      'Rohan Mehta',
      'rohan.secret@example.com',
      '9811122233',
      'Confidential Fee Query',
      'Sensitive message body details',
    ]) {
      expect(contactMail.subject).not.toContain(sensitive);
      expect(contactMail.text).not.toContain(sensitive);
    }

    const validPdfBase64 = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF').toString('base64');
    await service.submitCareerApplication(
      {
        jobPostingSlug: 'tgt-math-2026',
        applicantName: 'Neha SecretApplicant',
        applicantEmail: 'neha.cv@example.com',
        applicantPhone: '+91-9899988877',
        coverNote: 'My private salary history and medical situation',
        resumeFileName: 'neha_private_resume_2026.pdf',
        resumeMimeType: 'application/pdf',
        resumeBase64: validPdfBase64,
        consentAccepted: true,
        captchaChallengeId: 'ch-2',
        captchaAnswer: '42',
        captchaSignature: 'sig-2',
        websiteUrl: '',
      },
      { ipAddress: '127.0.0.1' },
    );

    expect(mail.sendMail).toHaveBeenCalledTimes(2);
    const careerMail = mail.sendMail.mock.calls[1]![0] as { to: string; subject: string; text: string };
    expect(careerMail.to).toBe('careers@school.local');
    expect(careerMail.text).toContain('https://app.school.example/en/inbox?tab=careers');
    for (const sensitive of [
      'Neha SecretApplicant',
      'neha.cv@example.com',
      '9899988877',
      'My private salary history',
      'neha_private_resume_2026.pdf',
    ]) {
      expect(careerMail.subject).not.toContain(sensitive);
      expect(careerMail.text).not.toContain(sensitive);
    }
  });

  it('enforces Inbox RBAC, Super Admin break-glass with justification & audit, and 60s attachment-only resumes', async () => {
    const { service, repo, storage, audit } = makeHarness();
    const principal = makeActor(ROLE_CODES.PRINCIPAL);
    const admissions = makeActor(ROLE_CODES.ADMISSIONS);
    const superAdmin = makeActor(ROLE_CODES.SUPER_ADMIN);
    const teacher = makeActor(ROLE_CODES.TEACHER);

    // Non-inbox roles denied
    await expect(service.listContactSubmissions(admissions, {}, {})).rejects.toThrow(ForbiddenException);
    await expect(service.listCareerApplications(teacher, {}, {})).rejects.toThrow(ForbiddenException);

    // Super Admin denied without valid 12+ char break-glass justification (audited)
    await expect(service.listContactSubmissions(superAdmin, {}, {})).rejects.toThrow(ForbiddenException);
    await expect(
      service.listCareerApplications(superAdmin, {}, { breakGlassReason: 'short' }),
    ).rejects.toThrow(ForbiddenException);
    await expect(service.getCareerResumeDownloadUrl(superAdmin, 'app-1', {})).rejects.toThrow(
      ForbiddenException,
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'PUBLIC_INBOX_BREAK_GLASS_DENIED', status: 'DENIED' }),
    );

    // Super Admin succeeds with valid break-glass justification and logs break-glass audit
    await service.listContactSubmissions(
      superAdmin,
      {},
      { breakGlassReason: 'Incident #42 grievance escalation verification' },
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'PUBLIC_INBOX_SUPER_ADMIN_BREAK_GLASS',
        status: 'SUCCESS',
      }),
    );

    // Principal & Admissions access careers without break-glass; resume returns short-lived 60s attachment link
    await service.listContactSubmissions(principal, {}, {});
    await service.listCareerApplications(admissions, {}, {});
    const dl = await service.getCareerResumeDownloadUrl(admissions, 'app-1', {});
    expect(dl).toEqual({
      downloadUrl: 'https://minio.local/presigned-attachment',
      expiresInSeconds: 60,
      contentDisposition: 'attachment',
    });
    expect(storage.getPresignedDownloadUrl).toHaveBeenCalledWith('public-inbox-resumes/r1.pdf', {
      downloadFileName: 'candidate_cv.pdf',
      expiresInSeconds: 60,
    });

    repo.findCareerResumeMeta.mockResolvedValueOnce(null);
    await expect(service.getCareerResumeDownloadUrl(principal, 'missing', {})).rejects.toThrow(
      NotFoundException,
    );
  });

  it('drops honeypot spam and rejects CRLF header injection and bad PDF magic bytes', async () => {
    const { service, repo, captcha } = makeHarness();

    const spam = await service.submitContact(
      {
        senderName: 'Bot',
        senderEmail: 'bot@example.com',
        subject: 'Buy now',
        message: 'Spam link here',
        locale: 'en',
        captchaChallengeId: 'ch-1',
        captchaAnswer: '1',
        captchaSignature: 'sig-1',
        websiteUrl: 'https://spam.example',
      },
      {},
    );
    expect(spam.status).toBe('RECEIVED');
    expect(repo.createContactSubmission).not.toHaveBeenCalled();

    await expect(
      service.submitContact(
        {
          senderName: 'Bad\r\nBcc: evil@example.com',
          senderEmail: 'x@example.com',
          subject: 'Hi',
          message: 'Message text',
          locale: 'en',
          captchaChallengeId: 'ch-1',
          captchaAnswer: '1',
          captchaSignature: 'sig-1',
        },
        {},
      ),
    ).rejects.toThrow(BadRequestException);

    captcha.verify.mockResolvedValueOnce(false);
    await expect(
      service.submitCareerApplication(
        {
          jobPostingSlug: 'tgt-math',
          applicantName: 'Alice',
          applicantEmail: 'alice@example.com',
          applicantPhone: '9800000000',
          coverNote: 'Covering letter text',
          resumeFileName: 'fake.pdf',
          resumeMimeType: 'application/pdf',
          resumeBase64: Buffer.from('not-a-pdf').toString('base64'),
          consentAccepted: true,
          captchaChallengeId: 'ch-1',
          captchaAnswer: 'wrong',
          captchaSignature: 'sig-1',
        },
        {},
      ),
    ).rejects.toThrow(BadRequestException);
  });
});
