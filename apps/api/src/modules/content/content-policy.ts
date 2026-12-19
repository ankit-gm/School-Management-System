import {
  BadRequestException,
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { ContentEntityType, ContentStatus } from '@prisma/client';
import { ERROR_CODES, ROLE_CODES } from '@sms/shared';
import type { AuthenticatedUser } from '../../common/decorators/auth.decorators';

export interface MakerCheckerRecord {
  status: ContentStatus;
  authorId: string;
  lastEditedById: string;
  submittedById: string | null;
}

export function assertMfaVerifiedForCms(actor: Pick<AuthenticatedUser, 'mfaVerified'>): void {
  if (!actor.mfaVerified) {
    throw new ForbiddenException({
      code: ERROR_CODES.MFA_REQUIRED,
      message: 'Public website content mutations require an MFA-verified session',
    });
  }
}

export function assertMakerCheckerSeparation(
  actor: Pick<AuthenticatedUser, 'userId'>,
  record: Pick<MakerCheckerRecord, 'authorId' | 'lastEditedById' | 'submittedById'>,
): void {
  if (
    record.authorId === actor.userId ||
    record.lastEditedById === actor.userId ||
    (record.submittedById !== null && record.submittedById === actor.userId)
  ) {
    throw new ForbiddenException({
      code: ERROR_CODES.FORBIDDEN,
      message: 'Maker-checker violation: publisher must differ from author, last editor, and submitter',
    });
  }
}

export function assertPrincipalEmergencyAuthority(roleCodes: readonly string[]): void {
  if (!roleCodes.includes(ROLE_CODES.PRINCIPAL)) {
    throw new ForbiddenException({
      code: ERROR_CODES.FORBIDDEN,
      message: 'Emergency public notice publication is restricted strictly to Principal',
    });
  }
}

export function assertCanSubmitForReview(status: ContentStatus): void {
  if (status !== 'DRAFT') {
    throw new BadRequestException({
      code: ERROR_CODES.VALIDATION_ERROR,
      message: `Only DRAFT items can be submitted (current: ${status})`,
    });
  }
}

export function assertCanRejectReview(status: ContentStatus): void {
  if (status !== 'IN_REVIEW') {
    throw new BadRequestException({
      code: ERROR_CODES.VALIDATION_ERROR,
      message: 'Only IN_REVIEW items can be rejected',
    });
  }
}

export function assertCanPublishStatus(status: ContentStatus): void {
  if (status !== 'IN_REVIEW') {
    throw new BadRequestException({
      code: ERROR_CODES.VALIDATION_ERROR,
      message: `Content must be submitted (IN_REVIEW) before publishing (current: ${status})`,
    });
  }
}

export function resolvePublishScheduleWindow(
  publishAtInput: string | undefined,
  unpublishAtInput: string | undefined,
  now: Date = new Date(),
): {
  publishAt: Date;
  unpublishAt: Date | null;
  isScheduled: boolean;
  targetStatus: ContentStatus;
} {
  const publishAt = publishAtInput ? new Date(publishAtInput) : now;
  const unpublishAt = unpublishAtInput ? new Date(unpublishAtInput) : null;
  if (unpublishAt && unpublishAt <= publishAt) {
    throw new BadRequestException({
      code: ERROR_CODES.VALIDATION_ERROR,
      message: 'unpublishAt must be strictly after publishAt',
    });
  }
  const isScheduled = publishAt.getTime() > now.getTime() + 5_000;
  return {
    publishAt,
    unpublishAt,
    isScheduled,
    targetStatus: isScheduled ? 'APPROVED_SCHEDULED' : 'PUBLISHED',
  };
}

export function assertIdentifiableMinorConsentGate(params: {
  containsIdentifiableMinor: boolean;
  taggedStudentIds: readonly string[];
  consentCheck?: { allConsented: boolean; missingCount: number };
}): void {
  if (params.containsIdentifiableMinor && params.taggedStudentIds.length === 0) {
    throw new UnprocessableEntityException({
      code: ERROR_CODES.VALIDATION_ERROR,
      message: 'Identifiable student items must tag at least one student with verified media consent',
    });
  }
  if (params.taggedStudentIds.length > 0 && params.consentCheck && !params.consentCheck.allConsented) {
    throw new UnprocessableEntityException({
      code: ERROR_CODES.VALIDATION_ERROR,
      message: `${params.consentCheck.missingCount} tagged student(s) lack active MEDIA_COMMUNICATION parental consent`,
    });
  }
}

export function assertEntityConsentBeforePublish(params: {
  entityType: ContentEntityType;
  staffConsentGranted?: unknown;
  consentRecorded?: unknown;
}): void {
  if (params.entityType === 'STAFF_DIRECTORY' && !params.staffConsentGranted) {
    throw new UnprocessableEntityException({
      code: ERROR_CODES.VALIDATION_ERROR,
      message: 'Staff directory entry cannot be published without staffConsentGranted',
    });
  }
  if (params.entityType === 'TESTIMONIAL' && !params.consentRecorded) {
    throw new UnprocessableEntityException({
      code: ERROR_CODES.VALIDATION_ERROR,
      message: 'Testimonial cannot be published without consentRecorded',
    });
  }
}
