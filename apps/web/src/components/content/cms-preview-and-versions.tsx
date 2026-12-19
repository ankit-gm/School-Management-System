'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import type { ContentEntityTypeValue } from '@sms/shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { apiFetch } from '@/lib/api-client';
import { SafeRichTextPreview } from './safe-rich-text-preview';
import type { CmsEntityRecord, ContentVersionRecord, PiiScanMatch } from './cms-types';

export function PiiScanWarningBanner({
  matches,
  acknowledged,
  onToggleAcknowledge,
}: {
  matches: PiiScanMatch[];
  acknowledged: boolean;
  onToggleAcknowledge: (next: boolean) => void;
}) {
  const t = useTranslations('content');
  if (matches.length === 0) return null;

  return (
    <Card role="alert" className="border-amber-400 bg-amber-50 space-y-2">
      <h3 className="text-sm font-semibold text-amber-950">{t('piiWarningTitle')}</h3>
      <p className="text-xs text-amber-900">{t('piiWarningHint')}</p>
      <ul className="list-disc pl-5 text-xs text-amber-950">
        {matches.map((m, idx) => (
          <li key={`${m.category}-${idx}`}>
            <span className="font-semibold">{m.category}:</span> {m.maskedHint}
          </li>
        ))}
      </ul>
      <label className="flex items-center gap-2 pt-1 text-xs font-medium text-amber-950">
        <input
          type="checkbox"
          checked={acknowledged}
          onChange={(e) => onToggleAcknowledge(e.target.checked)}
          className="h-4 w-4 rounded border-amber-500"
        />
        {t('acknowledgePii')}
      </label>
    </Card>
  );
}

export function CmsPreviewPanel({
  entityType,
  record,
  onClose,
}: {
  entityType: ContentEntityTypeValue;
  record: Record<string, unknown>;
  onClose: () => void;
}) {
  const t = useTranslations('content');
  const [previewLocale, setPreviewLocale] = useState<'en' | 'hi'>('en');
  const [viewport, setViewport] = useState<'desktop' | 'mobile'>('desktop');

  const isHi = previewLocale === 'hi';
  const title =
    String(
      (isHi ? record.titleHi ?? record.captionHi ?? record.displayNameHi ?? record.schoolNameHi : record.titleEn ?? record.captionEn ?? record.displayNameEn ?? record.schoolNameEn) ??
        record.attributionName ??
        entityType,
    );
  const summary = String(
    (isHi
      ? record.summaryHi ?? record.excerptHi ?? record.taglineHi
      : record.summaryEn ?? record.excerptEn ?? record.taglineEn) ?? '',
  );
  const htmlBody = String(
    (isHi
      ? record.bodyHi ?? record.descriptionHi ?? record.bioHi ?? record.quoteHi
      : record.bodyEn ?? record.descriptionEn ?? record.bioEn ?? record.quoteEn) ?? '',
  );

  return (
    <Card className="border-blue-300 bg-white space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
        <h2 className="text-base font-semibold text-slate-900">{t('previewTitle')}</h2>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant={previewLocale === 'en' ? 'primary' : 'outline'}
            onClick={() => setPreviewLocale('en')}
          >
            English
          </Button>
          <Button
            size="sm"
            variant={previewLocale === 'hi' ? 'primary' : 'outline'}
            onClick={() => setPreviewLocale('hi')}
          >
            हिन्दी
          </Button>
          <Button
            size="sm"
            variant={viewport === 'desktop' ? 'secondary' : 'outline'}
            onClick={() => setViewport('desktop')}
          >
            {t('previewDesktop')}
          </Button>
          <Button
            size="sm"
            variant={viewport === 'mobile' ? 'secondary' : 'outline'}
            onClick={() => setViewport('mobile')}
          >
            {t('previewMobile')}
          </Button>
          <Button size="sm" variant="outline" onClick={onClose}>
            {t('close')}
          </Button>
        </div>
      </div>

      <div
        className={
          viewport === 'mobile'
            ? 'mx-auto max-w-sm rounded-2xl border-4 border-slate-800 bg-slate-50 p-4'
            : 'rounded-lg border border-slate-200 bg-slate-50 p-6'
        }
      >
        <article lang={previewLocale} className="space-y-2">
          <h3 className="text-xl font-bold text-slate-900">{title}</h3>
          {summary && <p className="text-sm font-medium text-slate-700">{summary}</p>}
          {htmlBody && <SafeRichTextPreview html={htmlBody} lang={previewLocale} />}
        </article>
      </div>
    </Card>
  );
}

export function CmsVersionsPanel({
  entityType,
  entityId,
  canPublish,
  onRolledBack,
  onClose,
}: {
  entityType: ContentEntityTypeValue;
  entityId: string;
  canPublish: boolean;
  onRolledBack: (updated: CmsEntityRecord) => void;
  onClose: () => void;
}) {
  const t = useTranslations('content');
  const queryClient = useQueryClient();
  const [changeNote, setChangeNote] = useState('Restore previous verified version');
  const [immediatePublish, setImmediatePublish] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const versionsQuery = useQuery({
    queryKey: ['content', 'versions', entityType, entityId],
    queryFn: () =>
      apiFetch<{ items: ContentVersionRecord[] }>(
        `/content/entities/${entityType}/${entityId}/versions?limit=25`,
      ),
  });

  const rollbackMutation = useMutation({
    mutationFn: (versionNumber: number) =>
      apiFetch<CmsEntityRecord>(`/content/entities/${entityType}/${entityId}/rollback`, {
        method: 'POST',
        body: JSON.stringify({
          versionNumber,
          changeNote,
          immediatePublish,
        }),
      }),
    onSuccess: (updated) => {
      setErrorMsg(null);
      void queryClient.invalidateQueries({ queryKey: ['content', entityType] });
      void queryClient.invalidateQueries({ queryKey: ['content', 'versions', entityType, entityId] });
      onRolledBack(updated);
    },
    onError: (err) => {
      setErrorMsg(err instanceof Error ? err.message : 'Rollback failed');
    },
  });

  return (
    <Card className="border-slate-300 bg-white space-y-3">
      <div className="flex items-center justify-between border-b border-slate-200 pb-2">
        <h2 className="text-base font-semibold text-slate-900">{t('versionsTitle')}</h2>
        <Button size="sm" variant="outline" onClick={onClose}>
          {t('close')}
        </Button>
      </div>

      {canPublish && (
        <div className="grid gap-2 md:grid-cols-2">
          <div>
            <label htmlFor="cms-rollback-note" className="mb-1 block text-xs font-medium text-slate-700">
              {t('changeNote')}
            </label>
            <Input
              id="cms-rollback-note"
              value={changeNote}
              onChange={(e) => setChangeNote(e.target.value)}
            />
          </div>
          <label className="flex items-center gap-2 pt-5 text-xs text-slate-700">
            <input
              type="checkbox"
              checked={immediatePublish}
              onChange={(e) => setImmediatePublish(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300"
            />
            {t('rollbackImmediate')}
          </label>
        </div>
      )}

      {errorMsg && (
        <p role="alert" className="text-xs text-red-700">
          {errorMsg}
        </p>
      )}

      {versionsQuery.isLoading ? (
        <p className="text-xs text-slate-600">Loading history...</p>
      ) : (
        <div className="space-y-2 max-h-72 overflow-y-auto">
          {(versionsQuery.data?.items ?? []).map((v) => (
            <div
              key={v.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-200 p-2.5 text-xs"
            >
              <div className="space-y-0.5">
                <div className="flex items-center gap-2">
                  <Badge>v{v.versionNumber}</Badge>
                  <span className="font-semibold text-slate-900">{v.action}</span>
                  <span className="text-slate-500">
                    {new Date(v.createdAt).toLocaleString()}
                  </span>
                </div>
                {v.changeNote && <p className="text-slate-700">{v.changeNote}</p>}
              </div>
              {canPublish && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={rollbackMutation.isPending || changeNote.trim().length < 5}
                  onClick={() => rollbackMutation.mutate(v.versionNumber)}
                >
                  {t('actions.rollback')}
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
