import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ERROR_CODES,
  RESOURCES,
  ROLE_CODES,
  type AdmissionUploadInput,
  type ConvertApplicationInput,
  type CreateApplicationInput,
  type OtpRequestInput,
  type OtpVerifyInput,
  type PaginationQuery,
  type PublicEnquiryInput,
  type PublicStatusLookupInput,
  type ReviewApplicationInput,
  type SubmitApplicationGovIdInput,
} from '@sms/shared';
import { randomBytes, randomInt, randomUUID } from 'crypto';
import { CryptoService } from '../../common/crypto/crypto.service';
import type { AuthenticatedUser } from '../../common/decorators/auth.decorators';
import { MailTransportService } from '../../common/mail/mail-transport.service';
import { RedisService } from '../../common/redis/redis.service';
import { CaptchaProviderService } from '../../common/security/captcha-provider.service';
import { MalwareScannerService } from '../../common/security/malware-scanner.service';
import { stripUploadMetadata } from '../../common/security/metadata-stripper';
import { StorageService } from '../../common/storage/storage.service';
import { AuditService } from '../audit/audit.service';
import { AdmissionsRepository } from './admissions.repository';

export interface AdmissionsRequestMeta {
  ipAddress?: string;
  userAgent?: string;
  requestId?: string;
}

const MAX_ADMISSION_UPLOAD_BYTES = 2 * 1024 * 1024;
const MAX_FILES_PER_APPLICATION = 5;
const MAX_TOTAL_BYTES_PER_APPLICATION = 5 * 1024 * 1024;
const SANDBOX_SMS_OUTBOX_KEY = 'sandbox:sms:outbox';
const OTP_TTL_SECONDS = 300;
const OTP_TARGET_RATE_LIMIT = 3;
const STATUS_LOOKUP_REF_RATE_LIMIT = 5;
const STATUS_LOOKUP_UNIFORM_FLOOR_MS = 35;

const MIME_TO_EXT: Record<AdmissionUploadInput['declaredMimeType'], string> = {
  'application/pdf': '.pdf',
  'image/jpeg': '.jpg',
  'image/png': '.png',
};

@Injectable()
export class AdmissionsService {
  constructor(
    private readonly repo: AdmissionsRepository,
    private readonly crypto: CryptoService,
    private readonly redis: RedisService,
    private readonly storage: StorageService,
    private readonly mailTransport: MailTransportService,
    private readonly captchaProvider: CaptchaProviderService,
    private readonly malwareScanner: MalwareScannerService,
    private readonly audit: AuditService,
  ) {}

  async generateCaptchaChallenge() {
    const challenge = this.captchaProvider.createChallenge();
    const options = await this.repo.listPublicIntakeOptions();
    return {
      ...challenge,
      ...options,
    };
  }

  async requestConsentOtp(input: OtpRequestInput, meta: AdmissionsRequestMeta) {
    const normalizedTarget = this.normalizeOtpTarget(input.channel, input.target);
    const client = this.redis.getClient();

    // Per-phone/email rate limit in addition to controller per-IP throttle
    const targetRateKey = `admissions:otp-target-rate:${input.channel}:${this.crypto.sha256(normalizedTarget)}`;
    const reqCount = await client.incr(targetRateKey);
    if (reqCount === 1) {
      await client.expire(targetRateKey, 600);
    }
    if (reqCount > OTP_TARGET_RATE_LIMIT) {
      await this.audit.log({
        action: 'ADMISSIONS_OTP_TARGET_RATE_LIMITED',
        resource: RESOURCES.ADMISSIONS,
        status: 'DENIED',
        ...meta,
        metadata: { channel: input.channel },
      });
      throw new HttpException(
        {
          code: ERROR_CODES.RATE_LIMITED,
          message: 'Too many OTP requests for this phone/email; please wait before retrying',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const code = String(randomInt(100_000, 1_000_000));
    const otpHash = this.crypto.sha256(code);
    const key = `admissions:otp:${input.channel}:${normalizedTarget}`;

    await client.set(key, JSON.stringify({ otpHash, attempts: 0 }), 'EX', OTP_TTL_SECONDS);

    if (input.channel === 'EMAIL') {
      await this.mailTransport.sendMail({
        to: normalizedTarget,
        subject: 'School Admissions Consent Verification OTP',
        text: `Your verification OTP is ${code}. Valid for 5 minutes.`,
      });
    } else {
      await client.rpush(
        SANDBOX_SMS_OUTBOX_KEY,
        JSON.stringify({
          to: normalizedTarget,
          channel: 'SMS',
          body: `Your admissions verification OTP is ${code}. Valid for 5 minutes.`,
          sentAt: new Date().toISOString(),
        }),
      );
      await client.ltrim(SANDBOX_SMS_OUTBOX_KEY, -100, -1);
    }

    await this.audit.log({
      action: 'ADMISSIONS_OTP_REQUESTED',
      resource: RESOURCES.ADMISSIONS,
      status: 'SUCCESS',
      ...meta,
      metadata: { channel: input.channel },
    });

    return {
      sent: true as const,
      channel: input.channel,
      expiresInSeconds: OTP_TTL_SECONDS,
    };
  }

  async verifyConsentOtp(input: OtpVerifyInput, meta: AdmissionsRequestMeta) {
    const normalizedTarget = this.normalizeOtpTarget(input.channel, input.target);
    const key = `admissions:otp:${input.channel}:${normalizedTarget}`;
    const raw = await this.redis.getClient().get(key);
    if (!raw) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'OTP expired or not found',
      });
    }

    const parsed = JSON.parse(raw) as { otpHash: string; attempts: number };
    if (parsed.attempts >= 5) {
      await this.redis.getClient().del(key);
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Maximum OTP verification attempts exceeded',
      });
    }

    const candidateHash = this.crypto.sha256(input.code.trim());
    if (!this.crypto.constantTimeEquals(candidateHash, parsed.otpHash)) {
      await this.redis
        .getClient()
        .set(key, JSON.stringify({ otpHash: parsed.otpHash, attempts: parsed.attempts + 1 }), 'KEEPTTL');
      await this.audit.log({
        action: 'ADMISSIONS_OTP_FAILED',
        resource: RESOURCES.ADMISSIONS,
        status: 'DENIED',
        ...meta,
        metadata: { channel: input.channel },
      });
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Invalid OTP code',
      });
    }

    await this.redis.getClient().del(key);
    const verificationToken = randomBytes(24).toString('hex');
    const verifiedAt = new Date().toISOString();
    const verifiedKey = `admissions:otp-verified:${this.crypto.sha256(verificationToken)}`;
    await this.redis
      .getClient()
      .set(
        verifiedKey,
        JSON.stringify({ channel: input.channel, target: normalizedTarget, verifiedAt }),
        'EX',
        1800,
      );

    await this.audit.log({
      action: 'ADMISSIONS_OTP_VERIFIED',
      resource: RESOURCES.ADMISSIONS,
      status: 'SUCCESS',
      ...meta,
      metadata: { channel: input.channel },
    });

    return {
      verified: true as const,
      verificationToken,
      expiresInSeconds: 1800,
    };
  }

  async submitPublicEnquiry(input: PublicEnquiryInput, meta: AdmissionsRequestMeta) {
    const captchaOk = await this.verifyAndConsumeCaptcha(
      input.captchaChallengeId,
      input.captchaAnswer,
      input.captchaSignature,
      meta.ipAddress,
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

    const verifiedKey = `admissions:otp-verified:${this.crypto.sha256(input.otpVerificationToken)}`;
    const verifiedRaw = await this.redis.getClient().get(verifiedKey);
    if (!verifiedRaw) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Verified parental contact OTP is required before submitting consent',
      });
    }

    const verified = JSON.parse(verifiedRaw) as {
      channel: 'PHONE' | 'EMAIL';
      target: string;
      verifiedAt: string;
    };
    const expectedTarget =
      verified.channel === 'EMAIL'
        ? this.normalizeOtpTarget('EMAIL', input.guardianEmail ?? '')
        : this.normalizeOtpTarget('PHONE', input.guardianPhone);
    if (!expectedTarget || !this.crypto.constantTimeEquals(verified.target, expectedTarget)) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'OTP verification token does not match guardian contact details',
      });
    }
    await this.redis.getClient().del(verifiedKey);

    const enquiryNumber = `ENQ-${new Date().getUTCFullYear()}-${randomBytes(6).toString('hex').toUpperCase()}`;
    const res = await this.repo.createPublicEnquiry({
      input,
      enquiryNumber,
      ipAddress: meta.ipAddress,
      consentVerifiedAt: new Date(verified.verifiedAt),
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
      metadata: {
        referenceNumber: res.referenceNumber,
        consentRecorded: true,
        consentVerifiedChannel: verified.channel,
      },
    });

    return {
      referenceNumber: res.referenceNumber,
      status: 'RECEIVED' as const,
      submittedAt: new Date().toISOString(),
    };
  }

  async lookupPublicStatus(input: PublicStatusLookupInput, meta: AdmissionsRequestMeta) {
    const startedAt = Date.now();
    const client = this.redis.getClient();
    const normalizedRef = input.referenceNumber.trim().toUpperCase();
    const refRateKey = `admissions:status-ref-rate:${normalizedRef}`;
    const refHits = await client.incr(refRateKey);
    if (refHits === 1) {
      await client.expire(refRateKey, 60);
    }
    if (refHits > STATUS_LOOKUP_REF_RATE_LIMIT) {
      await this.ensureMinimumDelay(startedAt, STATUS_LOOKUP_UNIFORM_FLOOR_MS);
      await this.audit.log({
        action: 'ADMISSIONS_STATUS_REF_RATE_LIMITED',
        resource: RESOURCES.ADMISSIONS,
        status: 'DENIED',
        ...meta,
        metadata: { referenceNumber: normalizedRef },
      });
      throw new HttpException(
        {
          code: ERROR_CODES.RATE_LIMITED,
          message: 'Too many status lookup attempts for this reference number; please retry later',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const captchaOk = await this.verifyAndConsumeCaptcha(
      input.captchaChallengeId,
      input.captchaAnswer,
      input.captchaSignature,
      meta.ipAddress,
    );
    if (!captchaOk) {
      await this.ensureMinimumDelay(startedAt, STATUS_LOOKUP_UNIFORM_FLOOR_MS);
      await this.audit.log({
        action: 'ADMISSIONS_STATUS_CAPTCHA_FAILED',
        resource: RESOURCES.ADMISSIONS,
        status: 'DENIED',
        ...meta,
      });
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Invalid or expired CAPTCHA challenge',
      });
    }

    const row = await this.repo.lookupPublicEnquiryStatus(
      normalizedRef,
      input.guardianContact,
    );

    // Constant-time floor hides DB hit vs miss timing side-channel
    await this.ensureMinimumDelay(startedAt, STATUS_LOOKUP_UNIFORM_FLOOR_MS);

    if (!row) {
      await this.audit.log({
        action: 'ADMISSIONS_PUBLIC_STATUS_MISS',
        resource: RESOURCES.ADMISSIONS,
        status: 'DENIED',
        ...meta,
      });
      return {
        found: false as const,
        message: 'No matching record was found for the provided reference and contact details.',
      };
    }

    await this.audit.log({
      action: 'ADMISSIONS_PUBLIC_STATUS_CHECKED',
      resource: RESOURCES.ADMISSIONS,
      status: 'SUCCESS',
      ...meta,
      metadata: { referenceNumber: row.enquiryNumber },
    });

    return {
      found: true as const,
      referenceNumber: row.enquiryNumber,
      status: row.status,
      updatedAt: row.updatedAt,
    };
  }

  private async ensureMinimumDelay(startedAt: number, floorMs: number): Promise<void> {
    const elapsed = Date.now() - startedAt;
    if (elapsed < floorMs) {
      await new Promise((resolve) => setTimeout(resolve, floorMs - elapsed));
    }
  }

  listEnquiries(actor: AuthenticatedUser, query?: Partial<PaginationQuery>) {
    return this.repo.listEnquiries({ userId: actor.userId, roleCodes: actor.roleCodes }, query);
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

  listApplications(actor: AuthenticatedUser, query?: Partial<PaginationQuery>) {
    return this.repo.listApplications({ userId: actor.userId, roleCodes: actor.roleCodes }, query);
  }

  async createApplication(
    actor: AuthenticatedUser,
    input: CreateApplicationInput,
    meta: AdmissionsRequestMeta,
  ) {
    const dedupKey = this.crypto.blindIndex(
      `${input.academicYearId}|${input.applicantFirstName.trim().toLowerCase()}|${input.applicantLastName.trim().toLowerCase()}|${input.dob}|${input.guardianPhone.trim()}`,
    );
    const applicationNumber = `APP-${new Date().getUTCFullYear()}-${randomBytes(6).toString('hex').toUpperCase()}`;

    const res = await this.repo.createApplication(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      {
        input,
        applicationNumber,
        dedupKey,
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
        message: 'Application could not be created due to an existing matching record',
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

  async submitApplicationGovId(
    actor: AuthenticatedUser,
    applicationId: string,
    input: SubmitApplicationGovIdInput,
    meta: AdmissionsRequestMeta,
  ) {
    const govIdEncrypted = this.crypto.encryptField(input.govId);
    const govIdHmac = this.crypto.blindIndex(input.govId);
    const res = await this.repo.attachGovIdPostShortlist(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      applicationId,
      govIdEncrypted,
      govIdHmac,
    );

    if (!res) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Application not found' });
    }
    if ('invalidStage' in res) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Government ID can only be collected after application is SHORTLISTED or APPROVED',
      });
    }
    if ('duplicate' in res) {
      await this.audit.log({
        actorUserId: actor.userId,
        actorEmail: actor.email,
        actorRole: actor.roleCodes.join(','),
        action: 'ADMISSIONS_GOV_ID_CONFLICT',
        resource: RESOURCES.ADMISSIONS,
        resourceId: applicationId,
        status: 'DENIED',
        ...meta,
      });
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT,
        message: 'Submitted identity could not be registered',
      });
    }

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'ADMISSIONS_GOV_ID_RECORDED',
      resource: RESOURCES.ADMISSIONS,
      resourceId: applicationId,
      status: 'SUCCESS',
      ...meta,
    });

    return res.updated;
  }

  async uploadApplicationDocument(
    actor: AuthenticatedUser,
    applicationId: string,
    input: AdmissionUploadInput,
    meta: AdmissionsRequestMeta,
  ) {
    const rawBuffer = Buffer.from(input.contentBase64, 'base64');
    if (rawBuffer.length === 0 || rawBuffer.length > MAX_ADMISSION_UPLOAD_BYTES) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Uploaded document must be between 1 byte and 2 MB',
      });
    }

    if (!this.matchesMagicBytes(rawBuffer, input.declaredMimeType)) {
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

    const scanResult = await this.malwareScanner.scanBuffer(rawBuffer, input.fileName);
    if (!scanResult.clean) {
      await this.audit.log({
        actorUserId: actor.userId,
        actorEmail: actor.email,
        actorRole: actor.roleCodes.join(','),
        action: 'ADMISSIONS_MALWARE_DETECTED',
        resource: RESOURCES.ADMISSIONS,
        resourceId: applicationId,
        status: 'DENIED',
        ...meta,
        metadata: { engine: scanResult.engine, signature: scanResult.signature },
      });
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Uploaded file failed security malware scan',
      });
    }

    let cleanBuffer: Buffer;
    try {
      cleanBuffer = await stripUploadMetadata(rawBuffer, input.declaredMimeType);
    } catch {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Uploaded image could not be safely decoded and re-encoded',
      });
    }
    const safeFileName = input.fileName.replace(/[^a-zA-Z0-9._-]/g, '_');
    const ext = MIME_TO_EXT[input.declaredMimeType];
    const objectKey = `admissions/${applicationId}/${randomUUID()}${ext}`;
    const sha256 = this.crypto.sha256(cleanBuffer.toString('binary'));

    const res = await this.repo.addDocument(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      applicationId,
      {
        input: { ...input, fileName: safeFileName },
        sizeBytes: cleanBuffer.length,
        sha256,
        objectKey,
        ipAddress: meta.ipAddress,
        maxFilesPerApplication: MAX_FILES_PER_APPLICATION,
        maxTotalBytesPerApplication: MAX_TOTAL_BYTES_PER_APPLICATION,
      },
    );
    if (!res) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Application not found' });
    }
    if ('capExceeded' in res) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: `Per-application upload cap exceeded (max ${MAX_FILES_PER_APPLICATION} files, 5 MB total)`,
      });
    }

    const uploadUrl = await this.storage.getPresignedUploadUrl(
      objectKey,
      input.declaredMimeType,
      cleanBuffer.length,
    );

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'ADMISSIONS_DOCUMENT_UPLOADED',
      resource: RESOURCES.ADMISSIONS,
      resourceId: res.doc.id,
      status: 'SUCCESS',
      ...meta,
      metadata: {
        applicationId,
        mimeType: input.declaredMimeType,
        sizeBytes: cleanBuffer.length,
        scanEngine: scanResult.engine,
        metadataStripped: cleanBuffer.length !== rawBuffer.length,
      },
    });

    return { document: res.doc, uploadUrl, metadataStripped: cleanBuffer.length !== rawBuffer.length };
  }

  async getDocumentDownloadUrl(
    actor: AuthenticatedUser,
    applicationId: string,
    docId: string,
    meta: AdmissionsRequestMeta,
  ) {
    const doc = await this.repo.findDocumentForDownload(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      applicationId,
      docId,
    );
    if (!doc) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Document not found' });
    }

    const downloadUrl = await this.storage.getPresignedDownloadUrl(doc.objectKey, {
      downloadFileName: doc.fileName,
      expiresInSeconds: 60,
    });

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'ADMISSIONS_DOCUMENT_DOWNLOAD_REQUESTED',
      resource: RESOURCES.ADMISSIONS,
      resourceId: docId,
      status: 'SUCCESS',
      ...meta,
      metadata: { applicationId },
    });

    return { downloadUrl, expiresInSeconds: 60 };
  }

  async reviewApplication(
    actor: AuthenticatedUser,
    id: string,
    input: ReviewApplicationInput,
    meta: AdmissionsRequestMeta,
  ) {
    if (input.decision === 'APPROVED' && !actor.roleCodes.includes(ROLE_CODES.PRINCIPAL)) {
      await this.audit.log({
        actorUserId: actor.userId,
        actorEmail: actor.email,
        actorRole: actor.roleCodes.join(','),
        action: 'ADMISSIONS_APPROVAL_DENIED',
        resource: RESOURCES.ADMISSIONS,
        resourceId: id,
        status: 'DENIED',
        ...meta,
        metadata: { attemptedDecision: input.decision },
      });
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'Only Principal is authorized to approve admission applications',
      });
    }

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
    if ('sectionFull' in res) {
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT,
        message: 'Selected class section has reached full capacity',
      });
    }
    if ('alreadyConverted' in res || 'duplicateStudent' in res) {
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT,
        message:
          'alreadyConverted' in res
            ? 'Application has already been converted to a student'
            : 'Duplicate student identity or admission number exists',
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

  private normalizeOtpTarget(channel: 'PHONE' | 'EMAIL', target: string): string {
    if (channel === 'EMAIL') {
      return target.trim().toLowerCase();
    }
    return target.trim().replace(/[\s\-()]/g, '');
  }

  private async verifyAndConsumeCaptcha(
    challengeId: string,
    answer: string,
    signature: string,
    remoteIp?: string,
  ): Promise<boolean> {
    const token =
      challengeId && signature && !challengeId.includes('.')
        ? `${challengeId}.${signature}`
        : signature || challengeId;
    const valid = await this.captchaProvider.verify({ token, answer, remoteIp });
    if (!valid) return false;

    const usedKey = `captcha:used:${this.crypto.sha256(token)}`;
    const claimed = await this.redis.getClient().set(usedKey, '1', 'EX', 600, 'NX');
    return claimed === 'OK';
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
