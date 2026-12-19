import type { ContentEntityTypeValue } from '@sms/shared';
import type { CmsEntityRecord } from './cms-types';

export function toDateInputValue(iso?: unknown): string {
  if (typeof iso !== 'string' || !iso) return new Date().toISOString().slice(0, 10);
  return iso.slice(0, 10);
}

export function toDateTimeLocalValue(iso?: unknown): string {
  if (typeof iso !== 'string' || !iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fromDateTimeLocalToIso(localVal: string): string | undefined {
  if (!localVal.trim()) return undefined;
  const d = new Date(localVal);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

export function emptyToUndefined(val: unknown): string | undefined {
  const s = typeof val === 'string' ? val.trim() : '';
  return s ? s : undefined;
}

export function emptyToNull(val: unknown): string | null {
  const s = typeof val === 'string' ? val.trim() : '';
  return s ? s : null;
}

export function buildInitialFormState(
  entityType: ContentEntityTypeValue,
  record: CmsEntityRecord | null,
): Record<string, unknown> {
  if (record) {
    return {
      ...record,
      eventDate: entityType === 'GALLERY_ALBUM' ? toDateInputValue(record.eventDate) : record.eventDate,
      startsAt: entityType === 'EVENT' ? toDateTimeLocalValue(record.startsAt) : record.startsAt,
      endsAt: entityType === 'EVENT' ? toDateTimeLocalValue(record.endsAt) : record.endsAt,
      closingDate: entityType === 'JOB_POSTING' ? toDateTimeLocalValue(record.closingDate) : record.closingDate,
      taggedStudentIdsText: Array.isArray(record.taggedStudentIds)
        ? record.taggedStudentIds.join(', ')
        : '',
    };
  }

  const now = new Date();
  const inTwoHours = new Date(now.getTime() + 2 * 3600_000);
  const inTwoWeeks = new Date(now.getTime() + 14 * 24 * 3600_000);

  switch (entityType) {
    case 'SITE_SETTINGS':
      return {
        schoolNameEn: '',
        schoolNameHi: '',
        taglineEn: '',
        taglineHi: '',
        boardAffiliationPlaceholder: '',
        udiseCodePlaceholder: '',
        addressEn: '',
        addressHi: '',
        officialPhone: '',
        officialEmail: '',
        admissionsEmail: '',
        grievanceOfficerName: '',
        grievanceOfficerEmail: '',
        grievanceOfficerPhone: '',
        mapLinkUrl: '',
        logoMediaId: '',
      };
    case 'PAGE':
      return {
        slug: '',
        pageType: 'CUSTOM',
        titleEn: '',
        titleHi: '',
        summaryEn: '',
        summaryHi: '',
        bodyEn: '<p></p>',
        bodyHi: '<p></p>',
        seoTitleEn: '',
        seoTitleHi: '',
        seoDescEn: '',
        seoDescHi: '',
      };
    case 'NEWS':
      return {
        slug: '',
        category: 'CAMPUS',
        titleEn: '',
        titleHi: '',
        excerptEn: '',
        excerptHi: '',
        bodyEn: '<p></p>',
        bodyHi: '<p></p>',
        coverMediaId: '',
        containsIdentifiableMinor: false,
        taggedStudentIdsText: '',
      };
    case 'EVENT':
      return {
        slug: '',
        category: 'ACADEMIC',
        titleEn: '',
        titleHi: '',
        descriptionEn: '<p></p>',
        descriptionHi: '<p></p>',
        locationEn: '',
        locationHi: '',
        startsAt: toDateTimeLocalValue(now.toISOString()),
        endsAt: toDateTimeLocalValue(inTwoHours.toISOString()),
        isAllDay: false,
      };
    case 'NOTICE':
      return {
        slug: '',
        noticeNumber: '',
        category: 'GENERAL',
        titleEn: '',
        titleHi: '',
        bodyEn: '<p></p>',
        bodyHi: '<p></p>',
        attachmentDownloadId: '',
      };
    case 'GALLERY_ALBUM':
      return {
        slug: '',
        titleEn: '',
        titleHi: '',
        descriptionEn: '',
        descriptionHi: '',
        eventDate: toDateInputValue(now.toISOString()),
        coverMediaId: '',
      };
    case 'GALLERY_ITEM':
      return {
        albumId: '',
        mediaAssetId: '',
        captionEn: '',
        captionHi: '',
        subjectType: 'ANONYMOUS_GROUP',
        containsIdentifiableMinor: false,
        taggedStudentIdsText: '',
        sortOrder: 0,
      };
    case 'DOWNLOAD':
      return {
        slug: '',
        category: 'PROSPECTUS',
        titleEn: '',
        titleHi: '',
        descriptionEn: '',
        descriptionHi: '',
        academicYearLabel: '2026-27',
        mediaAssetId: '',
      };
    case 'STAFF_DIRECTORY':
      return {
        slug: '',
        staffProfileId: '',
        displayNameEn: '',
        displayNameHi: '',
        roleTitleEn: '',
        roleTitleHi: '',
        departmentEn: '',
        departmentHi: '',
        bioEn: '',
        bioHi: '',
        officialEmail: '',
        photoMediaId: '',
        staffConsentGranted: false,
        sortOrder: 0,
      };
    case 'TESTIMONIAL':
      return {
        publicCode: '',
        quoteEn: '',
        quoteHi: '',
        attributionName: '',
        attributionRoleEn: '',
        attributionRoleHi: '',
        consentRecorded: false,
        sortOrder: 0,
      };
    case 'JOB_POSTING':
      return {
        slug: '',
        titleEn: '',
        titleHi: '',
        departmentEn: '',
        departmentHi: '',
        employmentType: 'FULL_TIME',
        summaryEn: '',
        summaryHi: '',
        descriptionEn: '<p></p>',
        descriptionHi: '<p></p>',
        closingDate: toDateTimeLocalValue(inTwoWeeks.toISOString()),
      };
  }
}

export function buildEntitySubmitPayload(
  entityType: ContentEntityTypeValue,
  form: Record<string, unknown>,
): Record<string, unknown> {
  const str = (key: string) => String(form[key] ?? '');
  const parseTags = () =>
    String(form.taggedStudentIdsText ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

  switch (entityType) {
    case 'SITE_SETTINGS':
      return {
        schoolNameEn: str('schoolNameEn'),
        schoolNameHi: str('schoolNameHi'),
        taglineEn: str('taglineEn'),
        taglineHi: str('taglineHi'),
        boardAffiliationPlaceholder: str('boardAffiliationPlaceholder'),
        udiseCodePlaceholder: str('udiseCodePlaceholder'),
        addressEn: str('addressEn'),
        addressHi: str('addressHi'),
        officialPhone: str('officialPhone'),
        officialEmail: str('officialEmail'),
        admissionsEmail: str('admissionsEmail'),
        grievanceOfficerName: str('grievanceOfficerName'),
        grievanceOfficerEmail: str('grievanceOfficerEmail'),
        grievanceOfficerPhone: str('grievanceOfficerPhone'),
        mapLinkUrl: emptyToNull(form.mapLinkUrl),
        logoMediaId: emptyToNull(form.logoMediaId),
      };
    case 'PAGE':
      return {
        slug: str('slug'),
        pageType: str('pageType'),
        titleEn: str('titleEn'),
        titleHi: str('titleHi'),
        summaryEn: emptyToUndefined(form.summaryEn),
        summaryHi: emptyToUndefined(form.summaryHi),
        bodyEn: str('bodyEn'),
        bodyHi: str('bodyHi'),
        seoTitleEn: emptyToUndefined(form.seoTitleEn),
        seoTitleHi: emptyToUndefined(form.seoTitleHi),
        seoDescEn: emptyToUndefined(form.seoDescEn),
        seoDescHi: emptyToUndefined(form.seoDescHi),
      };
    case 'NEWS':
      return {
        slug: str('slug'),
        category: str('category'),
        titleEn: str('titleEn'),
        titleHi: str('titleHi'),
        excerptEn: str('excerptEn'),
        excerptHi: str('excerptHi'),
        bodyEn: str('bodyEn'),
        bodyHi: str('bodyHi'),
        coverMediaId: emptyToNull(form.coverMediaId),
        containsIdentifiableMinor: Boolean(form.containsIdentifiableMinor),
        taggedStudentIds: parseTags(),
      };
    case 'EVENT':
      return {
        slug: str('slug'),
        category: str('category'),
        titleEn: str('titleEn'),
        titleHi: str('titleHi'),
        descriptionEn: str('descriptionEn'),
        descriptionHi: str('descriptionHi'),
        locationEn: str('locationEn'),
        locationHi: str('locationHi'),
        startsAt: fromDateTimeLocalToIso(str('startsAt')) ?? new Date().toISOString(),
        endsAt: fromDateTimeLocalToIso(str('endsAt')) ?? new Date().toISOString(),
        isAllDay: Boolean(form.isAllDay),
      };
    case 'NOTICE':
      return {
        slug: str('slug'),
        noticeNumber: str('noticeNumber'),
        category: str('category'),
        titleEn: str('titleEn'),
        titleHi: str('titleHi'),
        bodyEn: str('bodyEn'),
        bodyHi: str('bodyHi'),
        attachmentDownloadId: emptyToNull(form.attachmentDownloadId),
      };
    case 'GALLERY_ALBUM':
      return {
        slug: str('slug'),
        titleEn: str('titleEn'),
        titleHi: str('titleHi'),
        descriptionEn: emptyToUndefined(form.descriptionEn),
        descriptionHi: emptyToUndefined(form.descriptionHi),
        eventDate: str('eventDate').slice(0, 10),
        coverMediaId: emptyToNull(form.coverMediaId),
      };
    case 'GALLERY_ITEM':
      return {
        albumId: str('albumId'),
        mediaAssetId: str('mediaAssetId'),
        captionEn: str('captionEn'),
        captionHi: str('captionHi'),
        subjectType: str('subjectType'),
        containsIdentifiableMinor: Boolean(form.containsIdentifiableMinor),
        taggedStudentIds: parseTags(),
        sortOrder: Number(form.sortOrder ?? 0),
      };
    case 'DOWNLOAD':
      return {
        slug: str('slug'),
        category: str('category'),
        titleEn: str('titleEn'),
        titleHi: str('titleHi'),
        descriptionEn: emptyToUndefined(form.descriptionEn),
        descriptionHi: emptyToUndefined(form.descriptionHi),
        academicYearLabel: str('academicYearLabel'),
        mediaAssetId: str('mediaAssetId'),
      };
    case 'STAFF_DIRECTORY':
      return {
        slug: str('slug'),
        staffProfileId: emptyToNull(form.staffProfileId),
        displayNameEn: str('displayNameEn'),
        displayNameHi: str('displayNameHi'),
        roleTitleEn: str('roleTitleEn'),
        roleTitleHi: str('roleTitleHi'),
        departmentEn: str('departmentEn'),
        departmentHi: str('departmentHi'),
        bioEn: str('bioEn'),
        bioHi: str('bioHi'),
        officialEmail: str('officialEmail'),
        photoMediaId: emptyToNull(form.photoMediaId),
        staffConsentGranted: Boolean(form.staffConsentGranted),
        sortOrder: Number(form.sortOrder ?? 0),
      };
    case 'TESTIMONIAL':
      return {
        publicCode: str('publicCode'),
        quoteEn: str('quoteEn'),
        quoteHi: str('quoteHi'),
        attributionName: str('attributionName'),
        attributionRoleEn: str('attributionRoleEn'),
        attributionRoleHi: str('attributionRoleHi'),
        consentRecorded: Boolean(form.consentRecorded),
        sortOrder: Number(form.sortOrder ?? 0),
      };
    case 'JOB_POSTING':
      return {
        slug: str('slug'),
        titleEn: str('titleEn'),
        titleHi: str('titleHi'),
        departmentEn: str('departmentEn'),
        departmentHi: str('departmentHi'),
        employmentType: str('employmentType'),
        summaryEn: str('summaryEn'),
        summaryHi: str('summaryHi'),
        descriptionEn: str('descriptionEn'),
        descriptionHi: str('descriptionHi'),
        closingDate: fromDateTimeLocalToIso(str('closingDate')) ?? new Date().toISOString(),
      };
  }
}
