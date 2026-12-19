'use client';

import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import type { ContentEntityTypeValue } from '@sms/shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { ApiError, apiFetch } from '@/lib/api-client';
import {
  buildEntitySubmitPayload,
  buildInitialFormState,
  fromDateTimeLocalToIso,
  toDateTimeLocalValue,
} from './cms-entity-defaults';
import {
  CmsPreviewPanel,
  CmsVersionsPanel,
  PiiScanWarningBanner,
} from './cms-preview-and-versions';
import {
  CMS_ENTITY_ENDPOINT_MAP,
  consentBadgeTone,
  statusBadgeTone,
  type CmsEntityRecord,
  type MediaAssetDto,
  type PiiScanMatch,
} from './cms-types';

const SELECT_CLS =
  'w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-700 focus:outline-none';
const TEXTAREA_CLS =
  'w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-700 focus:outline-none font-mono';

function Field({
  id,
  label,
  value,
  onChange,
  type = 'text',
  placeholder,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (next: string) => void;
  type?: string;
  placeholder?: string;
}) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs font-medium text-slate-700">
        {label}
      </label>
      <Input
        id={id}
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
      />
    </div>
  );
}

function TextAreaField({
  id,
  label,
  value,
  onChange,
  rows = 5,
  lang,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (next: string) => void;
  rows?: number;
  lang?: 'en' | 'hi';
}) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs font-medium text-slate-700">
        {label}
      </label>
      <textarea
        id={id}
        rows={rows}
        lang={lang}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={TEXTAREA_CLS}
      />
    </div>
  );
}

function SelectField({
  id,
  label,
  value,
  options,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (next: string) => void;
}) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs font-medium text-slate-700">
        {label}
      </label>
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={SELECT_CLS}
      >
        {options.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>
    </div>
  );
}

export function CmsEntityEditor({
  entityType,
  selectedRecord,
  mediaAssets,
  albums,
  downloads,
  currentUserId,
  canEdit,
  canPublish,
  canDelete,
  isPrincipal,
  onRecordChanged,
}: {
  entityType: ContentEntityTypeValue;
  selectedRecord: CmsEntityRecord | null;
  mediaAssets: MediaAssetDto[];
  albums: CmsEntityRecord[];
  downloads: CmsEntityRecord[];
  currentUserId: string;
  canEdit: boolean;
  canPublish: boolean;
  canDelete: boolean;
  isPrincipal: boolean;
  onRecordChanged: (record: CmsEntityRecord | null) => void;
}) {
  const t = useTranslations('content');
  const queryClient = useQueryClient();

  const [form, setForm] = useState<Record<string, unknown>>(() =>
    buildInitialFormState(entityType, selectedRecord),
  );
  const [publishAtLocal, setPublishAtLocal] = useState(() =>
    toDateTimeLocalValue(selectedRecord?.publishAt),
  );
  const [unpublishAtLocal, setUnpublishAtLocal] = useState(() =>
    toDateTimeLocalValue(selectedRecord?.unpublishAt),
  );
  const [changeNote, setChangeNote] = useState('');
  const [actionReason, setActionReason] = useState('');
  const [acknowledgePiiReview, setAcknowledgePiiReview] = useState(false);
  const [piiMatches, setPiiMatches] = useState<PiiScanMatch[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [showPreview, setShowPreview] = useState(false);
  const [showVersions, setShowVersions] = useState(false);
  const skipNextStatusClearIdRef = useRef<string | null>(null);

  useEffect(() => {
    setForm(buildInitialFormState(entityType, selectedRecord));
    setPublishAtLocal(toDateTimeLocalValue(selectedRecord?.publishAt));
    setUnpublishAtLocal(toDateTimeLocalValue(selectedRecord?.unpublishAt));
    if (selectedRecord?.id && skipNextStatusClearIdRef.current === selectedRecord.id) {
      skipNextStatusClearIdRef.current = null;
      return;
    }
    setPiiMatches([]);
    setAcknowledgePiiReview(false);
    setErrorMsg(null);
    setStatusMsg(null);
  }, [entityType, selectedRecord]);

  const setVal = (key: string, val: unknown) => {
    setForm((prev) => ({ ...prev, [key]: val }));
  };

  const str = (key: string) => String(form[key] ?? '');

  const handleApiError = (err: unknown, fallback: string) => {
    setStatusMsg(null);
    if (err instanceof ApiError) {
      const detailsMatches = err.details?.matches;
      if (Array.isArray(detailsMatches)) {
        setPiiMatches(
          detailsMatches
            .filter(
              (m): m is PiiScanMatch =>
                typeof m === 'object' && m !== null && 'category' in m && 'maskedHint' in m,
            ),
        );
      }
      setErrorMsg(`${err.code}: ${err.message}`);
      return;
    }
    setErrorMsg(err instanceof Error ? err.message : fallback);
  };

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['content', entityType] });
    if (selectedRecord?.id) {
      void queryClient.invalidateQueries({
        queryKey: ['content', 'versions', entityType, selectedRecord.id],
      });
    }
  };

  const saveMutation = useMutation({
    mutationFn: async () => {
      const basePath = CMS_ENTITY_ENDPOINT_MAP[entityType];
      const payload = buildEntitySubmitPayload(entityType, form);
      if (entityType === 'SITE_SETTINGS') {
        return apiFetch<CmsEntityRecord>(basePath, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
      }
      if (selectedRecord?.id) {
        return apiFetch<CmsEntityRecord>(`${basePath}/${selectedRecord.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
      }
      return apiFetch<CmsEntityRecord>(basePath, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },
    onSuccess: (saved) => {
      skipNextStatusClearIdRef.current = saved.id;
      setErrorMsg(null);
      setPiiMatches([]);
      setStatusMsg(`Saved draft (v${saved.version})`);
      invalidate();
      onRecordChanged(saved);
    },
    onError: (err) => handleApiError(err, 'Save failed'),
  });

  const workflowMutation = useMutation({
    mutationFn: async (
      action: 'submit' | 'publish' | 'reject' | 'unpublish' | 'emergency-publish',
    ) => {
      if (!selectedRecord?.id) {
        throw new Error('Save draft first before running workflow actions');
      }
      const base = `/content/entities/${entityType}/${selectedRecord.id}`;
      if (action === 'submit') {
        return apiFetch<CmsEntityRecord>(`${base}/submit`, {
          method: 'POST',
          body: JSON.stringify({
            changeNote: changeNote.trim().length >= 3 ? changeNote.trim() : undefined,
            acknowledgePiiReview,
          }),
        });
      }
      if (action === 'publish') {
        return apiFetch<CmsEntityRecord>(`${base}/publish`, {
          method: 'POST',
          body: JSON.stringify({
            publishAt: fromDateTimeLocalToIso(publishAtLocal),
            unpublishAt: fromDateTimeLocalToIso(unpublishAtLocal),
            changeNote: changeNote.trim().length >= 3 ? changeNote.trim() : undefined,
            acknowledgePiiReview,
          }),
        });
      }
      if (action === 'reject') {
        return apiFetch<CmsEntityRecord>(`${base}/reject`, {
          method: 'POST',
          body: JSON.stringify({
            reason: actionReason.trim() || 'Returned to draft for revision',
          }),
        });
      }
      if (action === 'unpublish') {
        return apiFetch<CmsEntityRecord>(`${base}/unpublish`, {
          method: 'POST',
          body: JSON.stringify({
            reason: actionReason.trim() || 'Unpublished by staff',
          }),
        });
      }
      return apiFetch<CmsEntityRecord>(`/content/notices/${selectedRecord.id}/emergency-publish`, {
        method: 'POST',
        body: JSON.stringify({
          emergencyReason:
            actionReason.trim().length >= 10
              ? actionReason.trim()
              : 'Emergency school notice published by Principal',
          unpublishAt: fromDateTimeLocalToIso(unpublishAtLocal),
          acknowledgePiiReview,
        }),
      });
    },
    onSuccess: (updated, action) => {
      skipNextStatusClearIdRef.current = updated.id;
      setErrorMsg(null);
      setPiiMatches([]);
      setAcknowledgePiiReview(false);
      setStatusMsg(`Action "${action}" succeeded (${updated.status}, v${updated.version})`);
      invalidate();
      onRecordChanged(updated);
    },
    onError: (err) => handleApiError(err, 'Workflow action failed'),
  });

  const deleteMutation = useMutation({
    mutationFn: async () => {
      if (!selectedRecord?.id) throw new Error('No item selected');
      return apiFetch<{ deleted: boolean }>(`/content/entities/${entityType}/${selectedRecord.id}`, {
        method: 'DELETE',
      });
    },
    onSuccess: () => {
      setErrorMsg(null);
      setStatusMsg('Soft-deleted content item');
      invalidate();
      onRecordChanged(null);
    },
    onError: (err) => handleApiError(err, 'Delete failed'),
  });

  const isSameMaker =
    selectedRecord !== null &&
    (selectedRecord.authorId === currentUserId ||
      selectedRecord.lastEditedById === currentUserId ||
      selectedRecord.submittedById === currentUserId);

  const imageAssets = mediaAssets.filter((m) => m.assetKind === 'IMAGE' && m.isPubliclyServable);
  const pdfAssets = mediaAssets.filter((m) => m.assetKind === 'PDF' && m.isPubliclyServable);

  return (
    <div className="space-y-4">
      <Card className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-slate-900">
              {selectedRecord ? `Editing ${entityType} (v${selectedRecord.version})` : `New ${entityType} Draft`}
            </h2>
            {selectedRecord && (
              <Badge tone={statusBadgeTone(selectedRecord.status)}>
                {t(`status.${selectedRecord.status}`)}
              </Badge>
            )}
            {selectedRecord?.consentStatus && (
              <Badge tone={consentBadgeTone(selectedRecord.consentStatus)}>
                {t(`consent.${selectedRecord.consentStatus}`)}
              </Badge>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => setShowPreview((p) => !p)}>
              {t('actions.preview')}
            </Button>
            {selectedRecord && (
              <Button size="sm" variant="outline" onClick={() => setShowVersions((p) => !p)}>
                {t('actions.versions')}
              </Button>
            )}
            {entityType !== 'SITE_SETTINGS' && canEdit && (
              <Button size="sm" variant="secondary" onClick={() => onRecordChanged(null)}>
                {t('actions.newDraft')}
              </Button>
            )}
          </div>
        </div>

        {/* Entity-specific bilingual fields */}
        {entityType === 'SITE_SETTINGS' && (
          <div className="grid gap-3 md:grid-cols-2">
            <Field id="ss-name-en" label="School Name (EN)" value={str('schoolNameEn')} onChange={(v) => setVal('schoolNameEn', v)} />
            <Field id="ss-name-hi" label="School Name (HI)" value={str('schoolNameHi')} onChange={(v) => setVal('schoolNameHi', v)} />
            <Field id="ss-tag-en" label="Tagline (EN)" value={str('taglineEn')} onChange={(v) => setVal('taglineEn', v)} />
            <Field id="ss-tag-hi" label="Tagline (HI)" value={str('taglineHi')} onChange={(v) => setVal('taglineHi', v)} />
            <Field id="ss-board" label="Board Affiliation Placeholder" value={str('boardAffiliationPlaceholder')} onChange={(v) => setVal('boardAffiliationPlaceholder', v)} />
            <Field id="ss-udise" label="UDISE Code Placeholder" value={str('udiseCodePlaceholder')} onChange={(v) => setVal('udiseCodePlaceholder', v)} />
            <Field id="ss-addr-en" label="Address (EN)" value={str('addressEn')} onChange={(v) => setVal('addressEn', v)} />
            <Field id="ss-addr-hi" label="Address (HI)" value={str('addressHi')} onChange={(v) => setVal('addressHi', v)} />
            <Field id="ss-phone" label="Official Phone" value={str('officialPhone')} onChange={(v) => setVal('officialPhone', v)} />
            <Field id="ss-email" label="Official Email" value={str('officialEmail')} onChange={(v) => setVal('officialEmail', v)} />
            <Field id="ss-adm-email" label="Admissions Email" value={str('admissionsEmail')} onChange={(v) => setVal('admissionsEmail', v)} />
            <Field id="ss-go-name" label="Grievance Officer Name" value={str('grievanceOfficerName')} onChange={(v) => setVal('grievanceOfficerName', v)} />
            <Field id="ss-go-email" label="Grievance Officer Email" value={str('grievanceOfficerEmail')} onChange={(v) => setVal('grievanceOfficerEmail', v)} />
            <Field id="ss-go-phone" label="Grievance Officer Phone" value={str('grievanceOfficerPhone')} onChange={(v) => setVal('grievanceOfficerPhone', v)} />
            <Field id="ss-map" label="Map Link URL (https://)" value={str('mapLinkUrl')} onChange={(v) => setVal('mapLinkUrl', v)} />
            <SelectField
              id="ss-logo"
              label="Logo Media Asset"
              value={str('logoMediaId')}
              onChange={(v) => setVal('logoMediaId', v)}
              options={[
                { value: '', label: 'None' },
                ...imageAssets.map((a) => ({ value: a.id, label: `${a.publicKey} — ${a.altEn}` })),
              ]}
            />
          </div>
        )}

        {entityType === 'PAGE' && (
          <div className="space-y-3">
            <div className="grid gap-3 md:grid-cols-2">
              <Field id="pg-slug" label="Slug (lowercase-kebab)" value={str('slug')} onChange={(v) => setVal('slug', v)} />
              <SelectField
                id="pg-type"
                label="Page Type"
                value={str('pageType')}
                onChange={(v) => setVal('pageType', v)}
                options={['ABOUT', 'ACADEMICS', 'ADMISSIONS_INFO', 'FACILITIES', 'PRIVACY', 'TERMS', 'ACCESSIBILITY', 'CUSTOM'].map((v) => ({ value: v, label: v }))}
              />
              <Field id="pg-title-en" label="Title (EN)" value={str('titleEn')} onChange={(v) => setVal('titleEn', v)} />
              <Field id="pg-title-hi" label="Title (HI)" value={str('titleHi')} onChange={(v) => setVal('titleHi', v)} />
              <Field id="pg-sum-en" label="Summary (EN)" value={str('summaryEn')} onChange={(v) => setVal('summaryEn', v)} />
              <Field id="pg-sum-hi" label="Summary (HI)" value={str('summaryHi')} onChange={(v) => setVal('summaryHi', v)} />
            </div>
            <div className="grid gap-3 md:grid-cols-2">
              <TextAreaField id="pg-body-en" label="Body HTML (EN)" lang="en" value={str('bodyEn')} onChange={(v) => setVal('bodyEn', v)} />
              <TextAreaField id="pg-body-hi" label="Body HTML (HI)" lang="hi" value={str('bodyHi')} onChange={(v) => setVal('bodyHi', v)} />
            </div>
          </div>
        )}

        {entityType === 'NEWS' && (
          <div className="space-y-3">
            <div className="grid gap-3 md:grid-cols-3">
              <Field id="nw-slug" label="Slug" value={str('slug')} onChange={(v) => setVal('slug', v)} />
              <SelectField
                id="nw-cat"
                label="Category"
                value={str('category')}
                onChange={(v) => setVal('category', v)}
                options={['ACHIEVEMENT', 'CAMPUS', 'ACADEMIC', 'SPORTS', 'COMMUNITY'].map((v) => ({ value: v, label: v }))}
              />
              <SelectField
                id="nw-cover"
                label="Cover Image"
                value={str('coverMediaId')}
                onChange={(v) => setVal('coverMediaId', v)}
                options={[{ value: '', label: 'None' }, ...imageAssets.map((a) => ({ value: a.id, label: `${a.publicKey} — ${a.altEn}` }))]}
              />
            </div>
            <div className="grid gap-3 md:grid-cols-2">
              <Field id="nw-title-en" label="Title (EN)" value={str('titleEn')} onChange={(v) => setVal('titleEn', v)} />
              <Field id="nw-title-hi" label="Title (HI)" value={str('titleHi')} onChange={(v) => setVal('titleHi', v)} />
              <Field id="nw-ex-en" label="Excerpt (EN)" value={str('excerptEn')} onChange={(v) => setVal('excerptEn', v)} />
              <Field id="nw-ex-hi" label="Excerpt (HI)" value={str('excerptHi')} onChange={(v) => setVal('excerptHi', v)} />
              <TextAreaField id="nw-body-en" label="Body HTML (EN)" lang="en" value={str('bodyEn')} onChange={(v) => setVal('bodyEn', v)} />
              <TextAreaField id="nw-body-hi" label="Body HTML (HI)" lang="hi" value={str('bodyHi')} onChange={(v) => setVal('bodyHi', v)} />
            </div>
            <div className="grid gap-3 md:grid-cols-2 rounded border border-slate-200 bg-slate-50 p-3">
              <label className="flex items-center gap-2 text-xs font-medium text-slate-800">
                <input
                  type="checkbox"
                  checked={Boolean(form.containsIdentifiableMinor)}
                  onChange={(e) => setVal('containsIdentifiableMinor', e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300"
                />
                {t('identifiableMinorLabel')}
              </label>
              <Field
                id="nw-tags"
                label={t('taggedStudentsLabel')}
                value={str('taggedStudentIdsText')}
                onChange={(v) => setVal('taggedStudentIdsText', v)}
              />
            </div>
          </div>
        )}

        {entityType === 'EVENT' && (
          <div className="space-y-3">
            <div className="grid gap-3 md:grid-cols-2">
              <Field id="ev-slug" label="Slug" value={str('slug')} onChange={(v) => setVal('slug', v)} />
              <SelectField
                id="ev-cat"
                label="Category"
                value={str('category')}
                onChange={(v) => setVal('category', v)}
                options={['ACADEMIC', 'CULTURAL', 'SPORTS', 'HOLIDAY', 'ADMISSIONS'].map((v) => ({ value: v, label: v }))}
              />
              <Field id="ev-title-en" label="Title (EN)" value={str('titleEn')} onChange={(v) => setVal('titleEn', v)} />
              <Field id="ev-title-hi" label="Title (HI)" value={str('titleHi')} onChange={(v) => setVal('titleHi', v)} />
              <Field id="ev-loc-en" label="Location (EN)" value={str('locationEn')} onChange={(v) => setVal('locationEn', v)} />
              <Field id="ev-loc-hi" label="Location (HI)" value={str('locationHi')} onChange={(v) => setVal('locationHi', v)} />
              <Field id="ev-start" label="Starts At" type="datetime-local" value={str('startsAt')} onChange={(v) => setVal('startsAt', v)} />
              <Field id="ev-end" label="Ends At" type="datetime-local" value={str('endsAt')} onChange={(v) => setVal('endsAt', v)} />
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-800">
              <input
                type="checkbox"
                checked={Boolean(form.isAllDay)}
                onChange={(e) => setVal('isAllDay', e.target.checked)}
                className="h-4 w-4 rounded border-slate-300"
              />
              All-day event
            </label>
            <div className="grid gap-3 md:grid-cols-2">
              <TextAreaField id="ev-desc-en" label="Description HTML (EN)" lang="en" value={str('descriptionEn')} onChange={(v) => setVal('descriptionEn', v)} />
              <TextAreaField id="ev-desc-hi" label="Description HTML (HI)" lang="hi" value={str('descriptionHi')} onChange={(v) => setVal('descriptionHi', v)} />
            </div>
          </div>
        )}

        {entityType === 'NOTICE' && (
          <div className="space-y-3">
            <div className="grid gap-3 md:grid-cols-3">
              <Field id="nt-slug" label="Slug" value={str('slug')} onChange={(v) => setVal('slug', v)} />
              <Field id="nt-num" label="Notice Number" value={str('noticeNumber')} onChange={(v) => setVal('noticeNumber', v)} />
              <SelectField
                id="nt-cat"
                label="Category"
                value={str('category')}
                onChange={(v) => setVal('category', v)}
                options={['GENERAL', 'ADMISSIONS', 'EXAM', 'HOLIDAY', 'TENDER', 'SAFETY'].map((v) => ({ value: v, label: v }))}
              />
            </div>
            <div className="grid gap-3 md:grid-cols-3">
              <Field id="nt-title-en" label="Title (EN)" value={str('titleEn')} onChange={(v) => setVal('titleEn', v)} />
              <Field id="nt-title-hi" label="Title (HI)" value={str('titleHi')} onChange={(v) => setVal('titleHi', v)} />
              <SelectField
                id="nt-att"
                label="Attachment Download"
                value={str('attachmentDownloadId')}
                onChange={(v) => setVal('attachmentDownloadId', v)}
                options={[{ value: '', label: 'None' }, ...downloads.map((d) => ({ value: d.id, label: String(d.titleEn ?? d.slug ?? d.id) }))]}
              />
            </div>
            <div className="grid gap-3 md:grid-cols-2">
              <TextAreaField id="nt-body-en" label="Body HTML (EN)" lang="en" value={str('bodyEn')} onChange={(v) => setVal('bodyEn', v)} />
              <TextAreaField id="nt-body-hi" label="Body HTML (HI)" lang="hi" value={str('bodyHi')} onChange={(v) => setVal('bodyHi', v)} />
            </div>
          </div>
        )}

        {entityType === 'GALLERY_ALBUM' && (
          <div className="grid gap-3 md:grid-cols-2">
            <Field id="ga-slug" label="Slug" value={str('slug')} onChange={(v) => setVal('slug', v)} />
            <Field id="ga-date" label="Event Date" type="date" value={str('eventDate')} onChange={(v) => setVal('eventDate', v)} />
            <Field id="ga-title-en" label="Title (EN)" value={str('titleEn')} onChange={(v) => setVal('titleEn', v)} />
            <Field id="ga-title-hi" label="Title (HI)" value={str('titleHi')} onChange={(v) => setVal('titleHi', v)} />
            <Field id="ga-desc-en" label="Description (EN)" value={str('descriptionEn')} onChange={(v) => setVal('descriptionEn', v)} />
            <Field id="ga-desc-hi" label="Description (HI)" value={str('descriptionHi')} onChange={(v) => setVal('descriptionHi', v)} />
            <SelectField
              id="ga-cover"
              label="Cover Image"
              value={str('coverMediaId')}
              onChange={(v) => setVal('coverMediaId', v)}
              options={[{ value: '', label: 'None' }, ...imageAssets.map((a) => ({ value: a.id, label: `${a.publicKey} — ${a.altEn}` }))]}
            />
          </div>
        )}

        {entityType === 'GALLERY_ITEM' && (
          <div className="space-y-3">
            <div className="grid gap-3 md:grid-cols-2">
              <SelectField
                id="gi-album"
                label="Gallery Album *"
                value={str('albumId')}
                onChange={(v) => setVal('albumId', v)}
                options={[{ value: '', label: 'Select album...' }, ...albums.map((a) => ({ value: a.id, label: String(a.titleEn ?? a.slug ?? a.id) }))]}
              />
              <SelectField
                id="gi-media"
                label="Media Asset (Image) *"
                value={str('mediaAssetId')}
                onChange={(v) => setVal('mediaAssetId', v)}
                options={[{ value: '', label: 'Select clean image...' }, ...imageAssets.map((a) => ({ value: a.id, label: `${a.publicKey} — ${a.altEn}` }))]}
              />
              <Field id="gi-cap-en" label="Caption (EN)" value={str('captionEn')} onChange={(v) => setVal('captionEn', v)} />
              <Field id="gi-cap-hi" label="Caption (HI)" value={str('captionHi')} onChange={(v) => setVal('captionHi', v)} />
              <SelectField
                id="gi-subj"
                label="Subject Type"
                value={str('subjectType')}
                onChange={(v) => setVal('subjectType', v)}
                options={['ANONYMOUS_GROUP', 'CAMPUS_EVENT', 'IDENTIFIABLE_STUDENT', 'CONSENTED_STAFF'].map((v) => ({ value: v, label: v }))}
              />
              <Field id="gi-order" label="Sort Order" type="number" value={str('sortOrder')} onChange={(v) => setVal('sortOrder', Number(v))} />
            </div>
            <div className="grid gap-3 md:grid-cols-2 rounded border border-slate-200 bg-slate-50 p-3">
              <label className="flex items-center gap-2 text-xs font-medium text-slate-800">
                <input
                  type="checkbox"
                  checked={Boolean(form.containsIdentifiableMinor)}
                  onChange={(e) => setVal('containsIdentifiableMinor', e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300"
                />
                {t('identifiableMinorLabel')}
              </label>
              <Field
                id="gi-tags"
                label={t('taggedStudentsLabel')}
                value={str('taggedStudentIdsText')}
                onChange={(v) => setVal('taggedStudentIdsText', v)}
              />
            </div>
          </div>
        )}

        {entityType === 'DOWNLOAD' && (
          <div className="grid gap-3 md:grid-cols-2">
            <Field id="dl-slug" label="Slug" value={str('slug')} onChange={(v) => setVal('slug', v)} />
            <SelectField
              id="dl-cat"
              label="Category"
              value={str('category')}
              onChange={(v) => setVal('category', v)}
              options={['PROSPECTUS', 'CALENDAR', 'FEE_SCHEDULE', 'DISCLOSURE', 'FORM', 'SYLLABUS'].map((v) => ({ value: v, label: v }))}
            />
            <Field id="dl-title-en" label="Title (EN)" value={str('titleEn')} onChange={(v) => setVal('titleEn', v)} />
            <Field id="dl-title-hi" label="Title (HI)" value={str('titleHi')} onChange={(v) => setVal('titleHi', v)} />
            <Field id="dl-desc-en" label="Description (EN)" value={str('descriptionEn')} onChange={(v) => setVal('descriptionEn', v)} />
            <Field id="dl-desc-hi" label="Description (HI)" value={str('descriptionHi')} onChange={(v) => setVal('descriptionHi', v)} />
            <Field id="dl-year" label="Academic Year Label" value={str('academicYearLabel')} onChange={(v) => setVal('academicYearLabel', v)} />
            <SelectField
              id="dl-pdf"
              label="PDF Media Asset *"
              value={str('mediaAssetId')}
              onChange={(v) => setVal('mediaAssetId', v)}
              options={[{ value: '', label: 'Select clean PDF...' }, ...pdfAssets.map((a) => ({ value: a.id, label: `${a.publicKey} — ${a.altEn}` }))]}
            />
          </div>
        )}

        {entityType === 'STAFF_DIRECTORY' && (
          <div className="space-y-3">
            <div className="grid gap-3 md:grid-cols-2">
              <Field id="sd-slug" label="Slug" value={str('slug')} onChange={(v) => setVal('slug', v)} />
              <Field id="sd-email" label="Official Role Email" value={str('officialEmail')} onChange={(v) => setVal('officialEmail', v)} />
              <Field id="sd-name-en" label="Display Name (EN)" value={str('displayNameEn')} onChange={(v) => setVal('displayNameEn', v)} />
              <Field id="sd-name-hi" label="Display Name (HI)" value={str('displayNameHi')} onChange={(v) => setVal('displayNameHi', v)} />
              <Field id="sd-role-en" label="Role Title (EN)" value={str('roleTitleEn')} onChange={(v) => setVal('roleTitleEn', v)} />
              <Field id="sd-role-hi" label="Role Title (HI)" value={str('roleTitleHi')} onChange={(v) => setVal('roleTitleHi', v)} />
              <Field id="sd-dept-en" label="Department (EN)" value={str('departmentEn')} onChange={(v) => setVal('departmentEn', v)} />
              <Field id="sd-dept-hi" label="Department (HI)" value={str('departmentHi')} onChange={(v) => setVal('departmentHi', v)} />
              <Field id="sd-bio-en" label="Short Bio (EN)" value={str('bioEn')} onChange={(v) => setVal('bioEn', v)} />
              <Field id="sd-bio-hi" label="Short Bio (HI)" value={str('bioHi')} onChange={(v) => setVal('bioHi', v)} />
              <SelectField
                id="sd-photo"
                label="Staff Photo"
                value={str('photoMediaId')}
                onChange={(v) => setVal('photoMediaId', v)}
                options={[{ value: '', label: 'None' }, ...imageAssets.map((a) => ({ value: a.id, label: `${a.publicKey} — ${a.altEn}` }))]}
              />
              <Field id="sd-order" label="Sort Order" type="number" value={str('sortOrder')} onChange={(v) => setVal('sortOrder', Number(v))} />
            </div>
            <label className="flex items-center gap-2 text-xs font-medium text-slate-800">
              <input
                type="checkbox"
                checked={Boolean(form.staffConsentGranted)}
                onChange={(e) => setVal('staffConsentGranted', e.target.checked)}
                className="h-4 w-4 rounded border-slate-300"
              />
              {t('staffConsentLabel')}
            </label>
          </div>
        )}

        {entityType === 'TESTIMONIAL' && (
          <div className="space-y-3">
            <div className="grid gap-3 md:grid-cols-2">
              <Field id="tm-code" label="Public Code (slug)" value={str('publicCode')} onChange={(v) => setVal('publicCode', v)} />
              <Field id="tm-name" label="Attribution Name" value={str('attributionName')} onChange={(v) => setVal('attributionName', v)} />
              <Field id="tm-role-en" label="Role (EN)" value={str('attributionRoleEn')} onChange={(v) => setVal('attributionRoleEn', v)} />
              <Field id="tm-role-hi" label="Role (HI)" value={str('attributionRoleHi')} onChange={(v) => setVal('attributionRoleHi', v)} />
              <TextAreaField id="tm-quote-en" label="Quote (EN)" rows={3} value={str('quoteEn')} onChange={(v) => setVal('quoteEn', v)} />
              <TextAreaField id="tm-quote-hi" label="Quote (HI)" rows={3} lang="hi" value={str('quoteHi')} onChange={(v) => setVal('quoteHi', v)} />
            </div>
            <label className="flex items-center gap-2 text-xs font-medium text-slate-800">
              <input
                type="checkbox"
                checked={Boolean(form.consentRecorded)}
                onChange={(e) => setVal('consentRecorded', e.target.checked)}
                className="h-4 w-4 rounded border-slate-300"
              />
              {t('testimonialConsentLabel')}
            </label>
          </div>
        )}

        {entityType === 'JOB_POSTING' && (
          <div className="space-y-3">
            <div className="grid gap-3 md:grid-cols-3">
              <Field id="jb-slug" label="Slug" value={str('slug')} onChange={(v) => setVal('slug', v)} />
              <SelectField
                id="jb-emp"
                label="Employment Type"
                value={str('employmentType')}
                onChange={(v) => setVal('employmentType', v)}
                options={['FULL_TIME', 'PART_TIME', 'CONTRACT'].map((v) => ({ value: v, label: v }))}
              />
              <Field id="jb-close" label="Closing Date" type="datetime-local" value={str('closingDate')} onChange={(v) => setVal('closingDate', v)} />
            </div>
            <div className="grid gap-3 md:grid-cols-2">
              <Field id="jb-title-en" label="Title (EN)" value={str('titleEn')} onChange={(v) => setVal('titleEn', v)} />
              <Field id="jb-title-hi" label="Title (HI)" value={str('titleHi')} onChange={(v) => setVal('titleHi', v)} />
              <Field id="jb-dept-en" label="Department (EN)" value={str('departmentEn')} onChange={(v) => setVal('departmentEn', v)} />
              <Field id="jb-dept-hi" label="Department (HI)" value={str('departmentHi')} onChange={(v) => setVal('departmentHi', v)} />
              <Field id="jb-sum-en" label="Summary (EN)" value={str('summaryEn')} onChange={(v) => setVal('summaryEn', v)} />
              <Field id="jb-sum-hi" label="Summary (HI)" value={str('summaryHi')} onChange={(v) => setVal('summaryHi', v)} />
              <TextAreaField id="jb-desc-en" label="Description HTML (EN)" lang="en" value={str('descriptionEn')} onChange={(v) => setVal('descriptionEn', v)} />
              <TextAreaField id="jb-desc-hi" label="Description HTML (HI)" lang="hi" value={str('descriptionHi')} onChange={(v) => setVal('descriptionHi', v)} />
            </div>
          </div>
        )}

        {/* Scheduling & Governance Inputs */}
        {selectedRecord && (
          <div className="grid gap-3 rounded-md border border-slate-200 bg-slate-50 p-3 md:grid-cols-2">
            <Field
              id="cms-sched-pub"
              label={t('schedulePublishAt')}
              type="datetime-local"
              value={publishAtLocal}
              onChange={setPublishAtLocal}
            />
            <Field
              id="cms-sched-unpub"
              label={t('scheduleUnpublishAt')}
              type="datetime-local"
              value={unpublishAtLocal}
              onChange={setUnpublishAtLocal}
            />
            <Field
              id="cms-change-note"
              label={t('changeNote')}
              value={changeNote}
              onChange={setChangeNote}
              placeholder="Optional governance audit note"
            />
            <Field
              id="cms-action-reason"
              label={t('actionReason')}
              value={actionReason}
              onChange={setActionReason}
              placeholder="Required for reject / unpublish / emergency notice"
            />
          </div>
        )}

        {isSameMaker && canPublish && entityType !== 'NOTICE' && (
          <p className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950">
            {t('selfPublishHint')}
          </p>
        )}

        <PiiScanWarningBanner
          matches={piiMatches}
          acknowledged={acknowledgePiiReview}
          onToggleAcknowledge={setAcknowledgePiiReview}
        />

        {errorMsg && (
          <p role="alert" className="text-xs font-medium text-red-700">
            {errorMsg}
          </p>
        )}
        {statusMsg && (
          <p role="status" className="text-xs font-medium text-emerald-800">
            {statusMsg}
          </p>
        )}

        <div className="flex flex-wrap gap-2 pt-1">
          {canEdit && (
            <Button disabled={saveMutation.isPending} onClick={() => saveMutation.mutate()}>
              {t('actions.saveDraft')}
            </Button>
          )}
          {selectedRecord && canEdit && (
            <Button
              variant="secondary"
              disabled={workflowMutation.isPending}
              onClick={() => workflowMutation.mutate('submit')}
            >
              {t('actions.submitReview')}
            </Button>
          )}
          {selectedRecord && canPublish && (
            <>
              <Button
                variant="primary"
                disabled={workflowMutation.isPending}
                onClick={() => workflowMutation.mutate('publish')}
              >
                {t('actions.publish')}
              </Button>
              <Button
                variant="outline"
                disabled={workflowMutation.isPending}
                onClick={() => workflowMutation.mutate('reject')}
              >
                {t('actions.reject')}
              </Button>
              <Button
                variant="outline"
                disabled={workflowMutation.isPending}
                onClick={() => workflowMutation.mutate('unpublish')}
              >
                {t('actions.unpublish')}
              </Button>
            </>
          )}
          {selectedRecord && entityType === 'NOTICE' && isPrincipal && (
            <Button
              variant="danger"
              disabled={workflowMutation.isPending}
              onClick={() => workflowMutation.mutate('emergency-publish')}
            >
              {t('actions.emergencyPublish')}
            </Button>
          )}
          {selectedRecord && canDelete && (
            <Button
              variant="danger"
              disabled={deleteMutation.isPending}
              onClick={() => deleteMutation.mutate()}
            >
              {t('actions.delete')}
            </Button>
          )}
        </div>
      </Card>

      {showPreview && (
        <CmsPreviewPanel
          entityType={entityType}
          record={form}
          onClose={() => setShowPreview(false)}
        />
      )}

      {showVersions && selectedRecord && (
        <CmsVersionsPanel
          entityType={entityType}
          entityId={selectedRecord.id}
          canPublish={canPublish}
          onRolledBack={(updated) => onRecordChanged(updated)}
          onClose={() => setShowVersions(false)}
        />
      )}
    </div>
  );
}
