import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ERROR_CODES,
  RESOURCES,
  type AdmissionUploadInput,
  type ConvertApplicationInput,
  type CreateApplicationInput,
  type PublicEnquiryInput,
  type ReviewApplicationInput,
} from '@sms/shared';
import { createHmac, randomInt, randomUUID } from 'crypto';
import type { AppEnv } from '../../common/config/env.config';
import { CryptoService } from '../../common/crypto/crypto.service';
import type { AuthenticatedUser } from '../../common/decorators/auth.decorators';
import { RedisService } from '../../common/redis/redis.service';
import { StorageService } from '../../common/storage/storage.service';
import { AuditService } from '../audit/audit.service';
import { AdmissionsRepository } from './admissions.repository';

export interface AdmissionsRequestMeta {
  ipAddress?: string;
  userAgent?: string;
  requestId?: string;
}

const MAX_ADMISSION_UPLOAD_BYTES = 2 * 1024 * 1024;

@Injectable()
export class AdmissionsService {
  private readonly captchaSecret: string;

  constructor(
    private readonly repo: AdmissionsRepository,
    private readonly crypto: CryptoService,
    private readonly redis: RedisService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
    config: ConfigService<AppEnv, true>,
  ) {
    this.captchaSecret = config.get('CAPTCHA_SECRET', { infer: true });
  }

  async generateCaptchaChallenge() {
    const challengeId = randomUUID();
    const left = randomInt(2, 15);
    const right = randomInt(1, 15);
    const answer = String(left + right);
    const expiresAt = Date.now() + 5 * 60_000;
    const signature = this.signCaptcha(challengeId, answer, expiresAt);

    await this.redis
      .getClient()
      .set(`captcha:challenge:${challengeId}`, JSON.stringify({ answer, expiresAt }), 'EX', 300);

    return {
      challengeId,
      question: `What is ${left} + ${right}?`,
      expiresAt: new Date(expiresAt).toISOString(),
      signature,
    };
  }

  async submitPublicEnquiry(input: PublicEnquiryInput, meta: AdmissionsRequestMeta) {
    const captchaOk = await this.verifyAndConsumeCaptcha(
      input.captchaChallengeId,
      input.captchaAnswer,
      input.captchaSignature,
    );
    if (!captchaOk) {
      await this.audit.log({
        action: 'ADMISSIONS_CAPTCHA_FAILED',
        resource: RESOURCES.ADMISSIONS,
        status: 'DENIED',
        ...meta,
      });
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Invalid or expired CAPTCHA challenge',
      });
    }

    const enquiryNumber = `ENQ-${new Date().getUTCFullYear()}-${randomInt(100000, 999999)}`;
    const res = await this.repo.createPublicEnquiry({
      input,
      enquiryNumber,
      ipAddress: meta.ipAddress,
    });

    if ('invalidGradeOrYear' in res) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Invalid academic year or target grade level',
      });
    }

    await this.audit.log({
      action: 'ADMISSIONS_PUBLIC_ENQUIRY_SUBMITTED',
      resource: RESOURCES.ADMISSIONS,
      status: 'SUCCESS',
      ...meta,
      metadata: { referenceNumber: res.referenceNumber, consentRecorded: true },
    });

    // Return zero internal IDs or PII echo to prevent enumeration/data leakage
    return {
      referenceNumber: res.referenceNumber,
      status: 'RECEIVED' as const,
      submittedAt: new Date().toISOString(),
    };
  }

  listEnquiries(actor: AuthenticatedUser) {
    return this.repo.listEnquiries({ userId: actor.userId, roleCodes: actor.roleCodes });
  }

  async updateEnquiryStatus(
    actor: AuthenticatedUser,
    id: string,
    status: 'NEW' | 'CONTACTED' | 'CONVERTED' | 'CLOSED',
    meta: AdmissionsRequestMeta,
  ) {
    const updated = await this.repo.updateEnquiryStatus(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      id,
      status,
    );
    if (!updated) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Enquiry not found' });
    }
    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'ADMISSIONS_ENQUIRY_UPDATED',
      resource: RESOURCES.ADMISSIONS,
      resourceId: id,
      status: 'SUCCESS',
      ...meta,
      metadata: { status },
    });
    return updated;
  }

  listApplications(actor: AuthenticatedUser) {
    return this.repo.listApplications({ userId: actor.userId, roleCodes: actor.roleCodes });
  }

  async createApplication(
    actor: AuthenticatedUser,
    input: CreateApplicationInput,
    meta: AdmissionsRequestMeta,
  ) {
    const dedupKey = this.crypto.blindIndex(
      `${input.academicYearId}|${input.applicantFirstName}|${input.applicantLastName}|${input.dob}|${input.guardianPhone}`,
    );
    const govIdEncrypted = input.govId ? this.crypto.encryptField(input.govId) : undefined;
    const govIdHmac = input.govId ? this.crypto.blindIndex(input.govId) : undefined;
    const applicationNumber = `APP-${new Date().getUTCFullYear()}-${randomInt(100000, 999999)}`;

    const res = await this.repo.createApplication(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      {
        input,
        applicationNumber,
        dedupKey,
        govIdEncrypted,
        govIdHmac,
        ipAddress: meta.ipAddress,
      },
    );

    if ('invalidReference' in res) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Invalid academic year or target grade level',
      });
    }
    if ('duplicate' in res) {
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT,
        message: 'Duplicate admission application or student identity already exists',
      });
    }

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'ADMISSIONS_APPLICATION_CREATED',
      resource: RESOURCES.ADMISSIONS,
      resourceId: res.application.id,
      status: 'SUCCESS',
      ...meta,
      metadata: { applicationNumber: res.application.applicationNumber },
    });

    return {
      ...res.application,
      govIdEncrypted: undefined,
      govIdHmac: undefined,
    };
  }

  async uploadApplicationDocument(
    actor: AuthenticatedUser,
    applicationId: string,
    input: AdmissionUploadInput,
    meta: AdmissionsRequestMeta,
  ) {
    const buffer = Buffer.from(input.contentBase64, 'base64');
    if (buffer.length === 0 || buffer.length > MAX_ADMISSION_UPLOAD_BYTES) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Uploaded document must be between 1 byte and 2 MB',
      });
    }

    if (!this.matchesMagicBytes(buffer, input.declaredMimeType)) {
      await this.audit.log({
        actorUserId: actor.userId,
        actorEmail: actor.email,
        actorRole: actor.roleCodes.join(','),
        action: 'ADMISSIONS_INVALID_UPLOAD_BLOCKED',
        resource: RESOURCES.ADMISSIONS,
        resourceId: applicationId,
        status: 'DENIED',
        ...meta,
        metadata: { declaredMimeType: input.declaredMimeType },
      });
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'File content magic bytes do not match declared MIME type',
      });
    }

    const safeFileName = input.fileName.replace(/[^a-zA-Z0-9._-]/g, '_');
    const objectKey = `admissions/${applicationId}/${randomUUID()}-${safeFileName}`;
    const sha256 = this.crypto.sha256(buffer.toString('binary'));

    const doc = await this.repo.addDocument(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      applicationId,
      {
        input: { ...input, fileName: safeFileName },
        sizeBytes: buffer.length,
        sha256,
        objectKey,
        ipAddress: meta.ipAddress,
      },
    );
    if (!doc) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Application not found' });
    }

    const uploadUrl = await this.storage.getPresignedUploadUrl(
      objectKey,
      input.declaredMimeType,
      buffer.length,
    );

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'ADMISSIONS_DOCUMENT_UPLOADED',
      resource: RESOURCES.ADMISSIONS,
      resourceId: doc.id,
      status: 'SUCCESS',
      ...meta,
      metadata: { applicationId, mimeType: input.declaredMimeType, sizeBytes: buffer.length },
    });

    return { document: doc, uploadUrl };
  }

  async reviewApplication(
    actor: AuthenticatedUser,
    id: string,
    input: ReviewApplicationInput,
    meta: AdmissionsRequestMeta,
  ) {
    const res = await this.repo.reviewApplication(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      id,
      input,
    );
    if (!res) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Application not found' });
    }
    if ('alreadyEnrolled' in res) {
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT,
        message: 'Application is already enrolled',
      });
    }

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'ADMISSIONS_APPLICATION_REVIEWED',
      resource: RESOURCES.ADMISSIONS,
      resourceId: id,
      status: 'SUCCESS',
      ...meta,
      metadata: { decision: input.decision },
    });

    return res.updated;
  }

  async convertApplication(
    actor: AuthenticatedUser,
    id: string,
    input: ConvertApplicationInput,
    meta: AdmissionsRequestMeta,
  ) {
    const res = await this.repo.convertApplicationToStudentTx(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      id,
      input,
    );
    if (!res) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Application not found' });
    }
    if ('notApproved' in res) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Only APPROVED applications can be converted to enrolled students',
      });
    }
    if ('invalidClassSection' in res) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Invalid class section or academic year mismatch',
      });
    }
    if ('alreadyConverted' in res || 'duplicateStudent' in res) {
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT,
        message:
          'alreadyConverted' in res
            ? 'Application has already been converted to a student'
            : 'Duplicate student government ID or admission number exists',
      });
    }

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'ADMISSIONS_APPLICATION_CONVERTED',
      resource: RESOURCES.ADMISSIONS,
      resourceId: id,
      status: 'SUCCESS',
      ...meta,
      metadata: {
        studentId: res.student.id,
        admissionNumber: res.student.admissionNumber,
        classSectionId: input.classSectionId,
      },
    });

    return {
      converted: true,
      studentId: res.student.id,
      admissionNumber: res.student.admissionNumber,
      guardianId: res.guardianId,
    };
  }

  private signCaptcha(challengeId: string, answer: string, expiresAt: number): string {
    return createHmac('sha256', this.captchaSecret)
      .update(`${challengeId}:${answer}:${expiresAt}`)
      .digest('hex');
  }

  private async verifyAndConsumeCaptcha(
    challengeId: string,
    answer: string,
    signature: string,
  ): Promise<boolean> {
    const key = `captcha:challenge:${challengeId}`;
    const raw = await this.redis.getClient().get(key);
    if (!raw) return false;
    // Consume immediately (single use)
    await this.redis.getClient().del(key);

    const parsed = JSON.parse(raw) as { answer: string; expiresAt: number };
    if (Date.now() > parsed.expiresAt) return false;
    const expectedSig = this.signCaptcha(challengeId, answer.trim(), parsed.expiresAt);
    return (
      this.crypto.constantTimeEquals(answer.trim(), parsed.answer) &&
      this.crypto.constantTimeEquals(signature, expectedSig)
    );
  }

  private matchesMagicBytes(
    buf: Buffer,
    declaredMime: 'application/pdf' | 'image/jpeg' | 'image/png',
  ): boolean {
    if (declaredMime === 'application/pdf') {
      return buf.subarray(0, 5).toString('ascii') === '%PDF-';
    }
    if (declaredMime === 'image/jpeg') {
      return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    }
    if (declaredMime === 'image/png') {
      const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      return buf.length >= 8 && buf.subarray(0, 8).equals(pngMagic);
    }
    return false;
  }
}
