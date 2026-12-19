'use client';

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { apiFetch, getApiBase } from '@/lib/api-client';
import type { MediaAssetDto } from './cms-types';

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? '');
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to read selected file'));
    reader.readAsDataURL(file);
  });
}

export function CmsMediaLibrary({
  assets,
  canCreate,
  onSelectAsset,
}: {
  assets: MediaAssetDto[];
  canCreate: boolean;
  onSelectAsset?: (asset: MediaAssetDto) => void;
}) {
  const t = useTranslations('content');
  const queryClient = useQueryClient();
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [altEn, setAltEn] = useState('');
  const [altHi, setAltHi] = useState('');
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadSuccess, setUploadSuccess] = useState<string | null>(null);

  const uploadMutation = useMutation({
    mutationFn: async () => {
      if (!selectedFile) throw new Error('Select a JPEG, PNG, WebP, or PDF file');
      const assetKind = selectedFile.type === 'application/pdf' ? 'PDF' : 'IMAGE';
      const contentBase64 = await readFileAsBase64(selectedFile);
      const presign = await apiFetch<{ asset: MediaAssetDto }>('/content/media/presign', {
        method: 'POST',
        body: JSON.stringify({
          assetKind,
          fileName: selectedFile.name,
          declaredMimeType: selectedFile.type,
          sizeBytes: selectedFile.size,
          altEn: altEn.trim() || selectedFile.name,
          altHi: altHi.trim() || altEn.trim() || selectedFile.name,
        }),
      });
      return apiFetch<MediaAssetDto>(`/content/media/${presign.asset.id}/finalize`, {
        method: 'POST',
        body: JSON.stringify({ contentBase64 }),
      });
    },
    onSuccess: (asset) => {
      setUploadError(null);
      setUploadSuccess(`Uploaded ${asset.publicKey} (${asset.scanStatus})`);
      setSelectedFile(null);
      setAltEn('');
      setAltHi('');
      void queryClient.invalidateQueries({ queryKey: ['content', 'media'] });
    },
    onError: (err) => {
      setUploadSuccess(null);
      setUploadError(err instanceof Error ? err.message : 'Media upload failed');
    },
  });

  const apiOrigin = getApiBase().replace(/\/api\/v1$/, '');

  return (
    <div className="space-y-4">
      {canCreate && (
        <Card className="space-y-3">
          <h2 className="text-base font-semibold text-slate-900">{t('actions.uploadMedia')}</h2>
          <p className="text-xs text-slate-600">
            JPEG, PNG, WebP (EXIF stripped, SVG blocked) or PDF (malware-scanned, sanitized). Original remains private.
          </p>
          <div className="grid gap-3 md:grid-cols-3">
            <div>
              <label htmlFor="cms-media-file" className="mb-1 block text-xs font-medium text-slate-700">
                File (JPEG/PNG/WebP/PDF)
              </label>
              <input
                id="cms-media-file"
                type="file"
                accept="image/jpeg,image/png,image/webp,application/pdf"
                onChange={(e) => setSelectedFile(e.target.files?.[0] ?? null)}
                className="w-full text-xs text-slate-700"
              />
            </div>
            <div>
              <label htmlFor="cms-media-alt-en" className="mb-1 block text-xs font-medium text-slate-700">
                Alt Text (English) *
              </label>
              <Input
                id="cms-media-alt-en"
                value={altEn}
                onChange={(e) => setAltEn(e.target.value)}
                placeholder="Accessible description in English"
              />
            </div>
            <div>
              <label htmlFor="cms-media-alt-hi" className="mb-1 block text-xs font-medium text-slate-700">
                Alt Text (Hindi) *
              </label>
              <Input
                id="cms-media-alt-hi"
                value={altHi}
                onChange={(e) => setAltHi(e.target.value)}
                placeholder="हिंदी में सुलभ विवरण"
              />
            </div>
          </div>
          {uploadError && (
            <p role="alert" className="text-xs text-red-700">
              {uploadError}
            </p>
          )}
          {uploadSuccess && (
            <p role="status" className="text-xs text-emerald-800">
              {uploadSuccess}
            </p>
          )}
          <div>
            <Button
              disabled={!selectedFile || !altEn.trim() || !altHi.trim() || uploadMutation.isPending}
              onClick={() => uploadMutation.mutate()}
            >
              {uploadMutation.isPending ? 'Scanning & Processing...' : t('actions.uploadMedia')}
            </Button>
          </div>
        </Card>
      )}

      <Card className="space-y-3">
        <h2 className="text-base font-semibold text-slate-900">{t('tabs.MEDIA')}</h2>
        {assets.length === 0 ? (
          <p className="text-sm text-slate-600">{t('noItems')}</p>
        ) : (
          <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
            {assets.map((asset) => (
              <div
                key={asset.id}
                className="flex flex-col justify-between rounded-md border border-slate-200 p-3 text-xs"
              >
                <div className="space-y-1.5">
                  {asset.assetKind === 'IMAGE' && asset.isPubliclyServable && (
                    <img
                      src={`${apiOrigin}/api/v1/public-content/media/${asset.publicKey}/320w.webp`}
                      alt={asset.altEn}
                      className="h-32 w-full rounded bg-slate-100 object-cover"
                    />
                  )}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge tone={asset.scanStatus === 'CLEAN' ? 'success' : asset.scanStatus === 'QUARANTINED' ? 'danger' : 'warning'}>
                      {asset.scanStatus}
                    </Badge>
                    <Badge>{asset.assetKind}</Badge>
                    {asset.containsIdentifiableMinor && (
                      <Badge tone="warning">Minor Flag</Badge>
                    )}
                  </div>
                  <p className="font-medium text-slate-900">{asset.altEn}</p>
                  <p lang="hi" className="text-slate-700">{asset.altHi}</p>
                  <p className="font-mono text-[11px] text-slate-500">
                    {asset.publicKey} ({Math.round(asset.sizeBytes / 1024)} KB)
                  </p>
                </div>
                {onSelectAsset && asset.isPubliclyServable && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="mt-2"
                    onClick={() => onSelectAsset(asset)}
                  >
                    Copy Asset ID
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
