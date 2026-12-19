import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ROLE_CODES } from '@sms/shared';
import type { Job } from 'bullmq';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import type { AuthenticatedUser } from '../../common/decorators/auth.decorators';
import { ContentPiiScannerService } from './content-pii-scanner.service';
import {
  assertCanPublishStatus,
  assertCanRejectReview,
  assertCanSubmitForReview,
  assertEntityConsentBeforePublish,
  assertIdentifiableMinorConsentGate,
  assertMakerCheckerSeparation,
  assertMfaVerifiedForCms,
  assertPrincipalEmergencyAuthority,
  resolvePublishScheduleWindow,
} from './content-policy';
import { ContentRepository } from './content.repository';
import { ContentSchedulerProcessor } from './content-scheduler.processor';
import { ContentController } from './content.controller';
import { ContentService } from './content.service';

describe('Content Module Policies, Service, Controller, Scheduler & Repository', () => {
  const makeActor = (userId: string, roleCode: string, mfaVerified = true): AuthenticatedUser => ({
    userId,
    email: `${roleCode.toLowerCase()}@school.local`,
    sessionId: 'sess-1',
    roleCodes: [roleCode],
    permissions: [],
    mfaVerified,
    tokenPurpose: 'access',
  });

  const makeHarness = () => {
    const baseRecord = {
      id: 'item-1',
      slug: 'sample-slug',
      titleEn: 'Campus Event',
      titleHi: 'परिसर कार्यक्रम',
      excerptEn: 'Summary',
      excerptHi: 'सारांश',
      bodyEn: '<p>Body</p>',
      bodyHi: '<p>विवरण</p>',
      descriptionEn: '<p>Desc</p>',
      descriptionHi: '<p>विवरण</p>',
      containsIdentifiableMinor: false,
      staffConsentGranted: true,
      consentRecorded: true,
      logoMediaId: 'm-1',
      coverMediaId: null,
      mediaAssetId: 'm-1',
      photoMediaId: null,
      status: 'IN_REVIEW' as const,
      version: 2,
      authorId: 'editor-1',
      lastEditedById: 'editor-1',
      submittedById: 'editor-1',
      publishedById: null,
      deletedAt: null,
    };

    const makeDelegate = (rowOverrides: Record<string, unknown> = {}) => {
      const merged = { ...baseRecord, ...rowOverrides };
      return {
        findMany: vi.fn().mockResolvedValue([merged]),
        findFirst: vi.fn().mockResolvedValue(merged),
        count: vi.fn().mockResolvedValue(1),
        create: vi.fn().mockImplementation(async ({ data }) => ({ ...merged, ...data, id: 'created-1', version: 1 })),
        update: vi.fn().mockImplementation(async ({ data }) => ({ ...merged, ...data })),
      };
    };

    const tx = {
      publicSiteSetting: makeDelegate(),
      publicPage: makeDelegate(),
      publicNewsPost: makeDelegate(),
      publicEvent: makeDelegate(),
      publicNotice: makeDelegate({ id: 'notice-1' }),
      publicGalleryAlbum: makeDelegate(),
      publicGalleryItem: makeDelegate(),
      publicDownload: makeDelegate(),
      publicStaffDirectory: makeDelegate(),
      publicTestimonial: makeDelegate(),
      publicJobPosting: makeDelegate(),
      publicNewsStudentTag: {
        findMany: vi.fn().mockResolvedValue([]),
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        createMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      publicGalleryStudentTag: {
        findMany: vi.fn().mockResolvedValue([]),
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        createMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      publicContentVersion: {
        findUnique: vi.fn().mockResolvedValue({
          entityType: 'PAGE',
          entityId: 'item-1',
          versionNumber: 1,
          snapshotJson: { ...baseRecord, titleEn: 'Original v1' },
        }),
      },
      publicMediaAsset: {
        findMany: vi.fn().mockResolvedValue([]),
        findFirst: vi.fn().mockResolvedValue({
          id: 'm-1',
          publicKey: 'media-123456',
          assetKind: 'IMAGE',
          originalObjectKey: 'private/public-media-originals/m-1.png',
          mimeType: 'image/png',
          scanStatus: 'CLEAN',
        }),
        count: vi.fn().mockResolvedValue(0),
        create: vi.fn().mockImplementation(async ({ data }) => data),
        update: vi.fn().mockImplementation(async ({ data }) => ({ id: 'm-1', ...data })),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    const repo = {
      withActorTx: vi.fn().mockImplementation((_actor, fn) => fn(tx)),
      appendVersionTx: vi.fn().mockResolvedValue(undefined),
      getPiiScanReferenceData: vi.fn().mockResolvedValue({ students: [], classPatterns: [] }),
      verifyStudentsMediaConsent: vi.fn().mockResolvedValue({ allConsented: true, missingCount: 0 }),
      getConsentedStudentIdSet: vi.fn().mockResolvedValue(new Set<string>(['s-1'])),
      listVersions: vi.fn().mockResolvedValue({ items: [], page: 1, limit: 25, total: 0 }),
      runScheduledTransitions: vi.fn().mockResolvedValue({ publishedCount: 1, unpublishedCount: 0, affectedTypes: ['NOTICE'] }),
    };
    const malwareScanner = {
      scanBuffer: vi.fn().mockResolvedValue({ clean: true, engine: 'stub', signature: null }),
    };
    const storage = {
      getPresignedUploadUrl: vi.fn().mockResolvedValue('https://minio.local/upload'),
      putObjectBuffer: vi.fn().mockResolvedValue(undefined),
      getObjectBuffer: vi.fn().mockResolvedValue(Buffer.alloc(0)),
    };
    const purgeService = {
      requestPurge: vi.fn().mockResolvedValue({ cacheInvalidated: true, jobQueued: true }),
    };
    const audit = { log: vi.fn().mockResolvedValue(undefined) };

    const service = new ContentService(
      repo as never,
      new ContentPiiScannerService(),
      malwareScanner as never,
      storage as never,
      purgeService as never,
      audit as never,
    );

    return { service, repo, tx, malwareScanner, storage, purgeService, audit, baseRecord };
  };

  it('validates pure content-policy Maker-Checker, Consent, and Schedule rules thoroughly', () => {
    const captureErrorCode = (fn: () => unknown, Ctor: new (...args: never[]) => { getResponse: () => unknown }) => {
      try {
        fn();
        throw new Error('Expected function to throw');
      } catch (err) {
        expect(err).toBeInstanceOf(Ctor);
        return (err as { getResponse: () => { code: string; message: string } }).getResponse();
      }
    };

    expect(captureErrorCode(() => assertMfaVerifiedForCms({ mfaVerified: false }), ForbiddenException).code).toBe('MFA_REQUIRED');
    expect(() => assertMfaVerifiedForCms({ mfaVerified: true })).not.toThrow();

    expect(
      captureErrorCode(
        () =>
          assertMakerCheckerSeparation(
            { userId: 'u1' },
            { authorId: 'u1', lastEditedById: 'u2', submittedById: 'u2' },
          ),
        ForbiddenException,
      ).code,
    ).toBe('FORBIDDEN');
    expect(
      captureErrorCode(
        () =>
          assertMakerCheckerSeparation(
            { userId: 'u2' },
            { authorId: 'u1', lastEditedById: 'u2', submittedById: 'u3' },
          ),
        ForbiddenException,
      ).message,
    ).toContain('Maker-checker violation');
    expect(
      captureErrorCode(
        () =>
          assertMakerCheckerSeparation(
            { userId: 'u3' },
            { authorId: 'u1', lastEditedById: 'u2', submittedById: 'u3' },
          ),
        ForbiddenException,
      ).code,
    ).toBe('FORBIDDEN');
    expect(() =>
      assertMakerCheckerSeparation(
        { userId: 'principal' },
        { authorId: 'u1', lastEditedById: 'u2', submittedById: null },
      ),
    ).not.toThrow();

    expect(
      captureErrorCode(() => assertPrincipalEmergencyAuthority([ROLE_CODES.SUPER_ADMIN]), ForbiddenException).code,
    ).toBe('FORBIDDEN');
    expect(() => assertPrincipalEmergencyAuthority([ROLE_CODES.PRINCIPAL])).not.toThrow();

    expect(() => assertCanSubmitForReview('DRAFT')).not.toThrow();
    expect(captureErrorCode(() => assertCanSubmitForReview('PUBLISHED'), BadRequestException).code).toBe(
      'VALIDATION_ERROR',
    );

    expect(() => assertCanRejectReview('IN_REVIEW')).not.toThrow();
    expect(captureErrorCode(() => assertCanRejectReview('DRAFT'), BadRequestException).code).toBe(
      'VALIDATION_ERROR',
    );

    expect(() => assertCanPublishStatus('IN_REVIEW')).not.toThrow();
    expect(captureErrorCode(() => assertCanPublishStatus('DRAFT'), BadRequestException).code).toBe(
      'VALIDATION_ERROR',
    );

    const now = new Date('2026-12-19T10:00:00.000Z');
    const imm = resolvePublishScheduleWindow(undefined, undefined, now);
    expect(imm.isScheduled).toBe(false);
    expect(imm.targetStatus).toBe('PUBLISHED');
    expect(imm.unpublishAt).toBeNull();

    // Exact +5_000ms boundary is immediate PUBLISHED; +5_001ms is APPROVED_SCHEDULED
    const exactBoundary = resolvePublishScheduleWindow('2026-12-19T10:00:05.000Z', undefined, now);
    expect(exactBoundary.isScheduled).toBe(false);
    expect(exactBoundary.targetStatus).toBe('PUBLISHED');

    const sched = resolvePublishScheduleWindow('2026-12-19T10:00:05.001Z', '2026-12-20T10:00:00.000Z', now);
    expect(sched.isScheduled).toBe(true);
    expect(sched.targetStatus).toBe('APPROVED_SCHEDULED');

    expect(
      captureErrorCode(
        () => resolvePublishScheduleWindow('2026-12-20T10:00:00.000Z', '2026-12-20T10:00:00.000Z', now),
        BadRequestException,
      ).code,
    ).toBe('VALIDATION_ERROR');

    expect(
      captureErrorCode(
        () => assertIdentifiableMinorConsentGate({ containsIdentifiableMinor: true, taggedStudentIds: [] }),
        UnprocessableEntityException,
      ).code,
    ).toBe('VALIDATION_ERROR');
    expect(
      captureErrorCode(
        () =>
          assertIdentifiableMinorConsentGate({
            containsIdentifiableMinor: true,
            taggedStudentIds: ['s1'],
            consentCheck: { allConsented: false, missingCount: 1 },
          }),
        UnprocessableEntityException,
      ).code,
    ).toBe('VALIDATION_ERROR');
    expect(() =>
      assertIdentifiableMinorConsentGate({
        containsIdentifiableMinor: false,
        taggedStudentIds: [],
        consentCheck: { allConsented: false, missingCount: 1 },
      }),
    ).not.toThrow();

    expect(
      captureErrorCode(
        () => assertEntityConsentBeforePublish({ entityType: 'STAFF_DIRECTORY', staffConsentGranted: false }),
        UnprocessableEntityException,
      ).code,
    ).toBe('VALIDATION_ERROR');
    expect(() =>
      assertEntityConsentBeforePublish({ entityType: 'STAFF_DIRECTORY', staffConsentGranted: true }),
    ).not.toThrow();
    expect(
      captureErrorCode(
        () => assertEntityConsentBeforePublish({ entityType: 'TESTIMONIAL', consentRecorded: false }),
        UnprocessableEntityException,
      ).code,
    ).toBe('VALIDATION_ERROR');
    expect(() =>
      assertEntityConsentBeforePublish({ entityType: 'TESTIMONIAL', consentRecorded: true }),
    ).not.toThrow();
  });

  it('covers presignMedia, finalizeMedia (clean & quarantined PNG/PDF), and CMS CRUD helpers', async () => {
    const { service, tx, malwareScanner, storage, audit } = makeHarness();
    const editor = makeActor('editor-1', ROLE_CODES.CONTENT_EDITOR, true);

    await expect(
      service.presignMedia(
        editor,
      {
          fileName: 'bad.pdf',
          assetKind: 'IMAGE',
          declaredMimeType: 'application/pdf',
          sizeBytes: 1024,
          altEn: 'Alt',
          altHi: 'ऑल्ट',
        },
        {},
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.presignMedia(
        editor,
        {
          fileName: 'bad.png',
          assetKind: 'PDF',
          declaredMimeType: 'image/png',
          sizeBytes: 1024,
          altEn: 'Alt',
          altHi: 'ऑल्ट',
        },
        {},
      ),
    ).rejects.toThrow(BadRequestException);

    const presigned = await service.presignMedia(
      editor,
      {
        fileName: 'campus.png',
        assetKind: 'IMAGE',
        declaredMimeType: 'image/png',
        sizeBytes: 1024,
        altEn: 'Campus photo',
        altHi: 'परिसर फोटो',
      },
      {},
    );
    expect(presigned.uploadUrl).toBe('https://minio.local/upload');

    const pngBuf = await sharp({
      create: { width: 12, height: 12, channels: 3, background: { r: 10, g: 50, b: 120 } },
    })
      .png()
      .toBuffer();

    const finalized = await service.finalizeMedia(
      editor,
      'm-1',
      { contentBase64: pngBuf.toString('base64') },
      {},
    );
    expect(finalized.scanStatus).toBe('CLEAN');
    expect(storage.putObjectBuffer).toHaveBeenCalled();

    // Malware quarantine path
    malwareScanner.scanBuffer.mockResolvedValueOnce({ clean: false, engine: 'clamav', signature: 'Eicar' });
    await expect(
      service.finalizeMedia(editor, 'm-1', { contentBase64: pngBuf.toString('base64') }, {}),
    ).rejects.toThrow(BadRequestException);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'PUBLIC_MEDIA_MALWARE_QUARANTINED', status: 'DENIED' }),
    );

    // Invalid magic bytes
    await expect(
      service.finalizeMedia(editor, 'm-1', { contentBase64: Buffer.from('not-a-png').toString('base64') }, {}),
    ).rejects.toThrow(BadRequestException);

    // Missing media asset
    tx.publicMediaAsset.findFirst.mockResolvedValueOnce(null);
    await expect(service.finalizeMedia(editor, 'missing', {}, {})).rejects.toThrow(NotFoundException);

    // List/CRUD coverage across CMS entity types
    await service.listMedia(editor, {});
    await service.listEntities(editor, 'PAGE', {});
    await service.upsertSiteSettings(
      editor,
      {
        schoolNameEn: 'School',
        schoolNameHi: 'विद्यालय',
        taglineEn: 'Learning First',
        taglineHi: 'शिक्षा प्रथम',
        boardAffiliationPlaceholder: '[BOARD PLACEHOLDER]',
        udiseCodePlaceholder: '[UDISE PLACEHOLDER]',
        addressEn: 'Address',
        addressHi: 'पता',
        officialPhone: '+91-11-2000',
        officialEmail: 'info@school.example',
        admissionsEmail: 'adm@school.example',
        grievanceOfficerName: 'Officer',
        grievanceOfficerEmail: 'grievance@school.example',
        grievanceOfficerPhone: '+91-11-2001',
        mapLinkUrl: 'https://maps.example.org/school',
      },
      {},
    );
    await service.saveNews(
      editor,
      {
        slug: 'news-1',
        category: 'ACADEMIC',
        titleEn: 'News',
        titleHi: 'समाचार',
        excerptEn: 'Ex',
        excerptHi: 'सार',
        bodyEn: '<p>Body</p>',
        bodyHi: '<p>विवरण</p>',
        containsIdentifiableMinor: true,
        taggedStudentIds: ['s-1'],
      },
      {},
    );
    await service.saveEvent(
      editor,
      {
        slug: 'evt-1',
        category: 'ACADEMIC',
        titleEn: 'Event',
        titleHi: 'कार्यक्रम',
        descriptionEn: '<p>Desc</p>',
        descriptionHi: '<p>विवरण</p>',
        locationEn: 'Hall',
        locationHi: 'हॉल',
        startsAt: '2026-12-25T09:00:00.000Z',
        endsAt: '2026-12-25T12:00:00.000Z',
        isAllDay: false,
      },
      {},
    );
    await service.saveGalleryAlbum(
      editor,
      {
        slug: 'album-1',
        titleEn: 'Album',
        titleHi: 'एलबम',
        descriptionEn: 'Desc',
        descriptionHi: 'विवरण',
        eventDate: '2026-12-01',
      },
      {},
    );
    await service.saveGalleryItem(
      editor,
      {
        albumId: 'alb-1',
        mediaAssetId: 'm-1',
        captionEn: 'Sports field',
        captionHi: 'खेल मैदान',
        subjectType: 'ANONYMOUS_GROUP',
        containsIdentifiableMinor: false,
        taggedStudentIds: [],
        sortOrder: 1,
      },
      {},
    );
    await service.saveDownload(
      editor,
      {
        slug: 'prospectus',
        category: 'PROSPECTUS',
        academicYearLabel: '2026-27',
        titleEn: 'Prospectus',
        titleHi: 'विवरणिका',
        mediaAssetId: 'm-1',
      },
      {},
    );
    await expect(
      service.saveStaffDirectory(
        editor,
        {
          slug: 'staff-1',
          displayNameEn: 'Principal',
          displayNameHi: 'प्रधानाचार्य',
          roleTitleEn: 'Principal',
          roleTitleHi: 'प्रधानाचार्य',
          departmentEn: 'Admin',
          departmentHi: 'प्रशासन',
          bioEn: 'Call mobile 9811122233',
          bioHi: 'परिचय',
          officialEmail: 'principal@school.example',
          staffConsentGranted: true,
          sortOrder: 1,
        },
        {},
      ),
    ).rejects.toThrow(BadRequestException);
    await service.saveStaffDirectory(
      editor,
      {
        slug: 'staff-1',
        displayNameEn: 'Principal',
        displayNameHi: 'प्रधानाचार्य',
        roleTitleEn: 'Principal',
        roleTitleHi: 'प्रधानाचार्य',
        departmentEn: 'Admin',
        departmentHi: 'प्रशासन',
        bioEn: 'Dedicated educator.',
        bioHi: 'समर्पित शिक्षक।',
        officialEmail: 'principal@school.example',
        staffConsentGranted: true,
        sortOrder: 1,
      },
      {},
    );
    await service.saveTestimonial(
      editor,
      {
        publicCode: 'TST-001',
        quoteEn: 'Great school',
        quoteHi: 'उत्तम विद्यालय',
        attributionName: 'Parent Group',
        attributionRoleEn: 'PTA',
        attributionRoleHi: 'अभिभावक संघ',
        consentRecorded: true,
        sortOrder: 1,
      },
      {},
    );
    await service.saveJobPosting(
      editor,
      {
        slug: 'tgt-math',
        titleEn: 'TGT Math',
        titleHi: 'टीजीटी गणित',
        departmentEn: 'Math',
        departmentHi: 'गणित',
        employmentType: 'FULL_TIME',
        summaryEn: 'Summary',
        summaryHi: 'सारांश',
        descriptionEn: '<p>Apply</p>',
        descriptionHi: '<p>आवेदन करें</p>',
        closingDate: '2027-01-31T00:00:00.000Z',
      },
      {},
    );
  });

  it('covers submit, reject, publish, unpublish, rollback, softDelete, PII review override, scheduler & repository', async () => {
    const { service, repo, tx, purgeService, baseRecord: draftRow } = makeHarness();
    const editor = makeActor('editor-1', ROLE_CODES.CONTENT_EDITOR, true);
    const principal = makeActor('principal-1', ROLE_CODES.PRINCIPAL, true);

    // Self-publish blocked
    await expect(
      service.publishEntity(editor, 'NEWS', 'item-1', { acknowledgePiiReview: false }, {}),
    ).rejects.toThrow(ForbiddenException);

    // Reject flow
    await service.rejectSubmission(principal, 'PAGE', 'item-1', { reason: 'Needs Hindi translation polish' }, {});

    // Submit flow from DRAFT
    tx.publicPage.findFirst.mockResolvedValueOnce({ ...draftRow, status: 'DRAFT' });
    await service.submitForReview(editor, 'PAGE', 'item-1', { acknowledgePiiReview: false }, {});

    // Future schedule + immediate publish + unpublish + rollback + delete
    const futureDate = new Date(Date.now() + 3_600_000).toISOString();
    const scheduled = await service.publishEntity(
      principal,
      'NEWS',
      'item-1',
      { acknowledgePiiReview: false, publishAt: futureDate },
      {},
    );
    expect(scheduled.status).toBe('APPROVED_SCHEDULED');
    expect(purgeService.requestPurge).not.toHaveBeenCalled();

    const published = await service.publishEntity(
      principal,
      'NEWS',
      'item-1',
      { acknowledgePiiReview: false },
      {},
    );
    expect(published.status).toBe('PUBLISHED');
    expect(purgeService.requestPurge).toHaveBeenCalledTimes(1);

    await service.unpublishEntity(principal, 'PAGE', 'item-1', 'Temporary pause', {});
    await service.rollbackEntity(
      principal,
      'PAGE',
      'item-1',
      { versionNumber: 1, changeNote: 'Revert', immediatePublish: true },
      {},
    );
    await service.softDeleteEntity(principal, 'PAGE', 'item-1', {});
    await service.listVersions(principal, 'PAGE', 'item-1', {});

    // Unique slug conflict -> ConflictException
    tx.publicPage.create.mockRejectedValueOnce({ code: 'P2002' });
    await expect(
      service.savePage(
        editor,
        {
          slug: 'dup',
          pageType: 'CUSTOM',
          titleEn: 'Dup',
          titleHi: 'दोहराव',
          bodyEn: '<p>A</p>',
          bodyHi: '<p>ब</p>',
        },
        {},
      ),
    ).rejects.toThrow(ConflictException);

    // PII scan block for editor vs override for Principal
    repo.getPiiScanReferenceData.mockResolvedValue({
      students: [{ firstName: 'Aarav', lastName: 'Sharma', admissionNumber: '' }],
      classPatterns: ['Class 5-A'],
    });
    tx.publicNotice.findFirst.mockResolvedValue({
      ...draftRow,
      id: 'notice-1',
      status: 'DRAFT',
      titleEn: 'Congrats Aarav Sharma of Class 5-A',
    });
    await expect(
      service.submitForReview(editor, 'NOTICE', 'notice-1', { acknowledgePiiReview: false }, {}),
    ).rejects.toThrow(UnprocessableEntityException);

    await service.emergencyPublishNotice(
      principal,
      'notice-1',
      { emergencyReason: 'Verified public award notice', acknowledgePiiReview: true },
      {},
    );

    // ContentSchedulerProcessor + ContentController + ContentRepository.getPiiScanReferenceData
    const scheduler = new ContentSchedulerProcessor(
      { upsertJobScheduler: vi.fn().mockResolvedValue(undefined) } as never,
      repo as never,
      purgeService as never,
      { log: vi.fn().mockResolvedValue(undefined) } as never,
    );
    const tick = await scheduler.process({ id: 'sched-1' } as Job);
    expect(tick).toEqual({ publishedCount: 1, unpublishedCount: 0 });

    const controller = new ContentController(service);
    const reqMock = { ip: '127.0.0.1', headers: { 'user-agent': 'vitest' }, requestId: 'req-1' } as never;
    await controller.listMedia(editor, { page: 1, limit: 10 });
    await controller.presignMedia(editor, {
      fileName: 'c.png',
      assetKind: 'IMAGE',
      declaredMimeType: 'image/png',
      sizeBytes: 100,
      altEn: 'A',
      altHi: 'अ',
    }, reqMock);
    await controller.finalizeMedia(editor, 'm-1', { contentBase64: '' } as never, reqMock).catch(() => undefined);
    await controller.upsertSiteSettings(editor, {
      schoolNameEn: 'S', schoolNameHi: 'स', taglineEn: 'T', taglineHi: 'ट',
      boardAffiliationPlaceholder: 'B', udiseCodePlaceholder: 'U',
      addressEn: 'A', addressHi: 'अ', officialPhone: '123', officialEmail: 'a@b.com', admissionsEmail: 'a@b.com',
      grievanceOfficerName: 'G', grievanceOfficerEmail: 'g@b.com', grievanceOfficerPhone: '123',
    } as never, reqMock);
    await controller.createPage(editor, { slug: 'p1', pageType: 'CUSTOM', titleEn: 'P', titleHi: 'प', bodyEn: '<p>a</p>', bodyHi: '<p>ब</p>' }, reqMock);
    await controller.updatePage(editor, 'item-1', { slug: 'p1', pageType: 'CUSTOM', titleEn: 'P', titleHi: 'प', bodyEn: '<p>a</p>', bodyHi: '<p>ब</p>' }, reqMock);
    await controller.createNews(editor, { slug: 'n1', category: 'ACADEMIC', titleEn: 'N', titleHi: 'न', excerptEn: 'e', excerptHi: 'अ', bodyEn: '<p>b</p>', bodyHi: '<p>ब</p>', containsIdentifiableMinor: false, taggedStudentIds: [] }, reqMock);
    await controller.updateNews(editor, 'item-1', { slug: 'n1', category: 'ACADEMIC', titleEn: 'N', titleHi: 'न', excerptEn: 'e', excerptHi: 'अ', bodyEn: '<p>b</p>', bodyHi: '<p>ब</p>', containsIdentifiableMinor: false, taggedStudentIds: [] }, reqMock);
    await controller.createEvent(editor, { slug: 'e1', category: 'ACADEMIC', titleEn: 'E', titleHi: 'ई', descriptionEn: '<p>d</p>', descriptionHi: '<p>द</p>', locationEn: 'L', locationHi: 'ल', startsAt: '2026-12-25T09:00:00Z', endsAt: '2026-12-25T10:00:00Z', isAllDay: false }, reqMock);
    await controller.updateEvent(editor, 'item-1', { slug: 'e1', category: 'ACADEMIC', titleEn: 'E', titleHi: 'ई', descriptionEn: '<p>d</p>', descriptionHi: '<p>द</p>', locationEn: 'L', locationHi: 'ल', startsAt: '2026-12-25T09:00:00Z', endsAt: '2026-12-25T10:00:00Z', isAllDay: false }, reqMock);
    await controller.createNotice(editor, { slug: 'no1', noticeNumber: 'N1', category: 'GENERAL', titleEn: 'No', titleHi: 'नो', bodyEn: '<p>b</p>', bodyHi: '<p>ब</p>' }, reqMock);
    await controller.updateNotice(editor, 'item-1', { slug: 'no1', noticeNumber: 'N1', category: 'GENERAL', titleEn: 'No', titleHi: 'नो', bodyEn: '<p>b</p>', bodyHi: '<p>ब</p>' }, reqMock);
    await controller.emergencyPublishNotice(principal, 'notice-1', { emergencyReason: 'Urgent update announcement', acknowledgePiiReview: true }, reqMock);
    await controller.createGalleryAlbum(editor, { slug: 'ga1', titleEn: 'GA', titleHi: 'ग', descriptionEn: 'd', descriptionHi: 'द', eventDate: '2026-12-01' }, reqMock);
    await controller.updateGalleryAlbum(editor, 'item-1', { slug: 'ga1', titleEn: 'GA', titleHi: 'ग', descriptionEn: 'd', descriptionHi: 'द', eventDate: '2026-12-01' }, reqMock);
    await controller.createGalleryItem(editor, { albumId: 'a1', mediaAssetId: 'm-1', captionEn: 'C', captionHi: 'स', subjectType: 'ANONYMOUS_GROUP', containsIdentifiableMinor: false, taggedStudentIds: [], sortOrder: 1 }, reqMock);
    await controller.updateGalleryItem(editor, 'item-1', { albumId: 'a1', mediaAssetId: 'm-1', captionEn: 'C', captionHi: 'स', subjectType: 'ANONYMOUS_GROUP', containsIdentifiableMinor: false, taggedStudentIds: [], sortOrder: 1 }, reqMock);
    await controller.createDownload(editor, { slug: 'd1', category: 'PROSPECTUS', academicYearLabel: '2026-27', titleEn: 'D', titleHi: 'ड', mediaAssetId: 'm-1' }, reqMock);
    await controller.updateDownload(editor, 'item-1', { slug: 'd1', category: 'PROSPECTUS', academicYearLabel: '2026-27', titleEn: 'D', titleHi: 'ड', mediaAssetId: 'm-1' }, reqMock);
    await controller.createStaffDirectory(editor, { slug: 'st1', displayNameEn: 'S', displayNameHi: 'स', roleTitleEn: 'R', roleTitleHi: 'र', departmentEn: 'D', departmentHi: 'द', bioEn: 'Bio', bioHi: 'बायो', officialEmail: 's@b.com', staffConsentGranted: true, sortOrder: 1 }, reqMock);
    await controller.updateStaffDirectory(editor, 'item-1', { slug: 'st1', displayNameEn: 'S', displayNameHi: 'स', roleTitleEn: 'R', roleTitleHi: 'र', departmentEn: 'D', departmentHi: 'द', bioEn: 'Bio', bioHi: 'बायो', officialEmail: 's@b.com', staffConsentGranted: true, sortOrder: 1 }, reqMock);
    await controller.createTestimonial(editor, { publicCode: 'T1', quoteEn: 'Q', quoteHi: 'क', attributionName: 'A', attributionRoleEn: 'R', attributionRoleHi: 'र', consentRecorded: true, sortOrder: 1 }, reqMock);
    await controller.updateTestimonial(editor, 'item-1', { publicCode: 'T1', quoteEn: 'Q', quoteHi: 'क', attributionName: 'A', attributionRoleEn: 'R', attributionRoleHi: 'र', consentRecorded: true, sortOrder: 1 }, reqMock);
    await controller.createJobPosting(editor, { slug: 'j1', titleEn: 'J', titleHi: 'ज', departmentEn: 'D', departmentHi: 'द', employmentType: 'FULL_TIME', summaryEn: 'S', summaryHi: 'स', descriptionEn: '<p>D</p>', descriptionHi: '<p>द</p>', closingDate: '2027-01-01T00:00:00Z' }, reqMock);
    await controller.updateJobPosting(editor, 'item-1', { slug: 'j1', titleEn: 'J', titleHi: 'ज', departmentEn: 'D', departmentHi: 'द', employmentType: 'FULL_TIME', summaryEn: 'S', summaryHi: 'स', descriptionEn: '<p>D</p>', descriptionHi: '<p>द</p>', closingDate: '2027-01-01T00:00:00Z' }, reqMock);
    await controller.listEntities(editor, 'PAGE', { page: 1, limit: 10 });
    await controller.getEntity(editor, 'PAGE', 'item-1');
    await controller.listVersions(editor, 'PAGE', 'item-1', { page: 1, limit: 10 });
    await controller.rejectSubmission(principal, 'PAGE', 'item-1', { reason: 'Clarify text cleanly' }, reqMock);
    await controller.unpublishEntity(principal, 'PAGE', 'item-1', { reason: 'Temporary pause' }, reqMock);

    // ContentRepository: verifyStudentsMediaConsent + runScheduledTransitions + appendVersionTx
    const makeSchedTable = () => ({
      findMany: vi
        .fn()
        .mockResolvedValueOnce([{ id: 'r1', version: 1 }])
        .mockResolvedValueOnce([{ id: 'r2', version: 2 }]),
      update: vi.fn().mockImplementation(async ({ where, data }) => ({ id: where.id, ...data })),
    });
    const repoTx = {
      $queryRaw: vi.fn().mockResolvedValue([
        { kind: 'STUDENT_NAME', label: 'Aarav Sharma' },
        { kind: 'CLASS_SECTION', label: 'Grade 5|GRADE_5|A' },
      ]),
      student: { findMany: vi.fn().mockResolvedValue([{ id: 's-1' }]) },
      parentalConsent: { findMany: vi.fn().mockResolvedValue([{ studentId: 's-1' }]) },
      publicContentVersion: { create: vi.fn().mockResolvedValue({ id: 'v-1' }), findMany: vi.fn().mockResolvedValue([]), count: vi.fn().mockResolvedValue(0) },
      publicPage: makeSchedTable(),
      publicNewsPost: makeSchedTable(),
      publicEvent: makeSchedTable(),
      publicNotice: makeSchedTable(),
      publicJobPosting: makeSchedTable(),
    };
    const realRepo = new ContentRepository({
      withRlsContext: vi.fn((_actor, fn) => fn(repoTx)),
    } as never);
    const piiRef = await realRepo.getPiiScanReferenceData();
    expect(piiRef.students[0]).toEqual({ firstName: 'Aarav', lastName: 'Sharma', admissionNumber: '' });
    expect(piiRef.classPatterns).toContain('Class 5-A');
    expect(await realRepo.verifyStudentsMediaConsent([])).toEqual({ allConsented: true, missingCount: 0 });
    expect(await realRepo.verifyStudentsMediaConsent(['s-1'])).toEqual({ allConsented: true, missingCount: 0 });
    const schedResult = await realRepo.runScheduledTransitions();
    expect(schedResult.publishedCount).toBe(5);
    expect(schedResult.unpublishedCount).toBe(5);

    // Enrich consentStatus for GALLERY_ITEM rows
    tx.publicGalleryItem.findMany = vi.fn().mockResolvedValue([
      { id: 'gi-1', containsIdentifiableMinor: false, studentTags: [] },
      { id: 'gi-2', containsIdentifiableMinor: true, studentTags: [] },
      { id: 'gi-3', containsIdentifiableMinor: true, studentTags: [{ studentId: 's-1' }] },
      { id: 'gi-4', containsIdentifiableMinor: true, studentTags: [{ studentId: 's-missing' }] },
    ]);
    tx.publicGalleryItem.count = vi.fn().mockResolvedValue(4);
    const galleryList = await service.listEntities(editor, 'GALLERY_ITEM');
    expect(galleryList.items.map((i) => i['consentStatus'])).toEqual([
      'ANONYMOUS_GROUP',
      'MISSING_TAGS',
      'CONSENTED',
      'WITHDRAWN_OR_MISSING',
    ]);
  });
});
