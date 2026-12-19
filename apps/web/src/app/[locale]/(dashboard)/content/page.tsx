'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ACTIONS, RESOURCES, ROLE_CODES, type ContentEntityTypeValue } from '@sms/shared';
import { useLocale, useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { CmsEntityEditor } from '@/components/content/cms-entity-editor';
import { CmsMediaLibrary } from '@/components/content/cms-media-library';
import {
  ALL_CMS_TABS,
  consentBadgeTone,
  getEntityDisplayTitle,
  statusBadgeTone,
  type CmsEntityRecord,
  type CmsTab,
  type MediaAssetDto,
} from '@/components/content/cms-types';
import { apiFetch, hasPermission, type AuthMeResponse } from '@/lib/api-client';

export default function ContentManagementPage() {
  const t = useTranslations('content');
  const locale = useLocale();
  const [activeTab, setActiveTab] = useState<CmsTab>('PAGE');
  const [selectedRecord, setSelectedRecord] = useState<CmsEntityRecord | null>(null);

  const meQuery = useQuery({
    queryKey: ['auth', 'me'],
    queryFn: () => apiFetch<AuthMeResponse>('/auth/me'),
  });

  const mediaQuery = useQuery({
    queryKey: ['content', 'media'],
    queryFn: () => apiFetch<{ items: MediaAssetDto[] }>('/content/media?limit=50'),
  });

  const albumsQuery = useQuery({
    queryKey: ['content', 'GALLERY_ALBUM', 'ref'],
    queryFn: () => apiFetch<{ items: CmsEntityRecord[] }>('/content/entities/GALLERY_ALBUM?limit=50'),
  });

  const downloadsQuery = useQuery({
    queryKey: ['content', 'DOWNLOAD', 'ref'],
    queryFn: () => apiFetch<{ items: CmsEntityRecord[] }>('/content/entities/DOWNLOAD?limit=50'),
  });

  const entitiesQuery = useQuery({
    queryKey: ['content', activeTab],
    enabled: activeTab !== 'MEDIA',
    queryFn: () =>
      apiFetch<{ items: CmsEntityRecord[]; total: number }>(
        `/content/entities/${activeTab}?limit=50`,
      ),
  });

  const me = meQuery.data;
  const canEdit =
    hasPermission(me?.permissions, RESOURCES.CONTENT, ACTIONS.CREATE) ||
    hasPermission(me?.permissions, RESOURCES.CONTENT, ACTIONS.UPDATE);
  const canPublish = hasPermission(me?.permissions, RESOURCES.CONTENT, ACTIONS.PUBLISH);
  const canDelete = hasPermission(me?.permissions, RESOURCES.CONTENT, ACTIONS.DELETE);
  const isPrincipal = Boolean(me?.roleCodes.includes(ROLE_CODES.PRINCIPAL));

  const items = entitiesQuery.data?.items ?? [];

  function handleTabChange(tab: CmsTab) {
    setActiveTab(tab);
    setSelectedRecord(null);
  }

  return (
    <div className="space-y-6">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold text-slate-900">{t('title')}</h1>
          <p className="text-sm text-slate-700">{t('subtitle')}</p>
        </div>

        <Card className="border-blue-200 bg-blue-50 space-y-1 py-4">
          <p className="text-xs font-semibold text-blue-950">{t('mfaHint')}</p>
          <p className="text-xs text-blue-900">{t('makerCheckerBanner')}</p>
        </Card>

        <div role="group" aria-label="Content sections" className="flex flex-wrap gap-1.5">
          {ALL_CMS_TABS.map((tab) => (
            <Button
              key={tab}
              size="sm"
              variant={activeTab === tab ? 'primary' : 'outline'}
              aria-pressed={activeTab === tab}
              onClick={() => handleTabChange(tab)}
            >
              {t(`tabs.${tab}`)}
            </Button>
          ))}
        </div>

        {activeTab === 'MEDIA' ? (
          <CmsMediaLibrary
            assets={mediaQuery.data?.items ?? []}
            canCreate={hasPermission(me?.permissions, RESOURCES.CONTENT, ACTIONS.CREATE)}
          />
        ) : (
          <div className="grid gap-6 lg:grid-cols-12">
            <Card className="lg:col-span-4 space-y-3 h-fit">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-semibold text-slate-900">
                  {t(`tabs.${activeTab}`)} ({items.length})
                </h2>
                {activeTab !== 'SITE_SETTINGS' && canEdit && (
                  <Button size="sm" variant="outline" onClick={() => setSelectedRecord(null)}>
                    {t('actions.newDraft')}
                  </Button>
                )}
              </div>

              {entitiesQuery.isLoading ? (
                <p className="text-xs text-slate-600">Loading items...</p>
              ) : items.length === 0 ? (
                <p className="text-xs text-slate-600">{t('noItems')}</p>
              ) : (
                <ul className="space-y-2">
                  {items.map((item) => {
                    const isSelected = selectedRecord?.id === item.id;
                    return (
                      <li key={item.id}>
                        <button
                          type="button"
                          onClick={() => setSelectedRecord(item)}
                          className={`w-full rounded-md border p-3 text-left transition-colors ${
                            isSelected
                              ? 'border-blue-700 bg-blue-50'
                              : 'border-slate-200 bg-white hover:bg-slate-50'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-1.5">
                            <span className="text-sm font-semibold text-slate-900">
                              {getEntityDisplayTitle(item, locale)}
                            </span>
                            <Badge tone={statusBadgeTone(item.status)}>
                              {t(`status.${item.status}`)}
                            </Badge>
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600">
                            <span>v{item.version}</span>
                            {item.slug && <span className="font-mono">{item.slug}</span>}
                            {item.consentStatus && (
                              <Badge tone={consentBadgeTone(item.consentStatus)}>
                                {t(`consent.${item.consentStatus}`)}
                              </Badge>
                            )}
                          </div>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </Card>

            <div className="lg:col-span-8">
              <CmsEntityEditor
                entityType={activeTab as ContentEntityTypeValue}
                selectedRecord={
                  activeTab === 'SITE_SETTINGS' && !selectedRecord && items[0]
                    ? items[0]
                    : selectedRecord
                }
                mediaAssets={mediaQuery.data?.items ?? []}
                albums={albumsQuery.data?.items ?? []}
                downloads={downloadsQuery.data?.items ?? []}
                currentUserId={me?.id ?? ''}
                canEdit={canEdit}
                canPublish={canPublish}
                canDelete={canDelete}
                isPrincipal={isPrincipal}
                onRecordChanged={(rec) => setSelectedRecord(rec)}
              />
            </div>
          </div>
        )}
      </div>
  );
}
