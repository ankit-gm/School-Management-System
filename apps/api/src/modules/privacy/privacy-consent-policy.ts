import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { ERROR_CODES } from '@sms/shared';

export interface PublicContentUnpublishSummary {
  unpublishedGalleryCount: number;
  unpublishedNewsCount: number;
  disabledMediaCount: number;
  affectedPaths: string[];
}

export const DEFAULT_CONSENT_PURGE_PATHS: readonly string[] = [
  '/en',
  '/hi',
  '/en/gallery',
  '/hi/gallery',
  '/en/news',
  '/hi/news',
];

export function createConsentWithdrawalError(res: {
  forbidden?: boolean;
  notFound?: boolean;
}): ForbiddenException | NotFoundException {
  if (res.forbidden) {
    return new ForbiddenException({
      code: ERROR_CODES.FORBIDDEN,
      message: 'You may only withdraw consent for linked children',
    });
  }
  return new NotFoundException({
    code: ERROR_CODES.NOT_FOUND,
    message: 'Student or linked guardian not found',
  });
}

export function shouldTriggerConsentContentPurge(
  summary?: PublicContentUnpublishSummary | null,
): boolean {
  if (!summary) return false;
  return (
    summary.unpublishedGalleryCount > 0 ||
    summary.unpublishedNewsCount > 0 ||
    summary.disabledMediaCount > 0
  );
}

export function resolveConsentPurgePaths(
  summary: PublicContentUnpublishSummary,
): string[] {
  return summary.affectedPaths.length > 0
    ? [...summary.affectedPaths]
    : [...DEFAULT_CONSENT_PURGE_PATHS];
}
