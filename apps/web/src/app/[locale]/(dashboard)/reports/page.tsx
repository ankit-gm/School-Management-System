'use client';

import { ACTIONS, RESOURCES, type ReportKey } from '@sms/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ApiError, apiFetch, hasPermission, type AuthMeResponse } from '@/lib/api-client';

interface ReportCatalogItem {
  key: ReportKey;
  title: string;
  description: string;
  smallGroupThreshold: number;
  columns: string[];
}

interface ReportRunResponse {
  reportKey: ReportKey;
  smallGroupThreshold: number;
  durationMs: number;
  columns: string[];
  rows: Array<Record<string, string | number | boolean | null>>;
  rowCount: number;
  truncated: boolean;
}

export default function ReportsPage() {
  const t = useTranslations('reports');
  const [selectedKey, setSelectedKey] = useState<ReportKey | ''>('');
  const [feedback, setFeedback] = useState<string | null>(null);

  const { data: me } = useQuery({
    queryKey: ['auth', 'me'],
    queryFn: () => apiFetch<AuthMeResponse>('/auth/me'),
  });

  const canExport = hasPermission(me?.permissions, RESOURCES.REPORTS_ANALYTICS, ACTIONS.EXPORT);

  const { data: catalog } = useQuery({
    queryKey: ['reports', 'catalog'],
    queryFn: () => apiFetch<ReportCatalogItem[]>('/reports/catalog'),
  });

  const activeKey = selectedKey || catalog?.[0]?.key || '';

  const runMutation = useMutation({
    mutationFn: (reportKey: string) =>
      apiFetch<ReportRunResponse>(`/reports/run?reportKey=${encodeURIComponent(reportKey)}&limit=200`),
    onError: (err) => setFeedback(err instanceof ApiError ? err.message : 'Report query failed'),
  });

  const exportJobMutation = useMutation({
    mutationFn: (reportKey: string) =>
      apiFetch('/reports/export-jobs', {
        method: 'POST',
        body: JSON.stringify({ reportKey, format: 'CSV', limit: 1000 }),
      }),
    onSuccess: () => setFeedback('Async CSV export job queued under your permissions.'),
    onError: (err) => setFeedback(err instanceof ApiError ? err.message : 'Failed to queue export'),
  });

  const apiBase = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001/api/v1';

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">{t('title')}</h1>
        <p className="text-sm text-slate-600">{t('subtitle')}</p>
        {feedback && (
          <p className="mt-2 rounded bg-blue-50 px-3 py-2 text-sm text-blue-800" role="status">
            {feedback}
          </p>
        )}
      </div>

      <Card className="p-4">
        <div className="flex flex-wrap items-center gap-3">
          <select
            aria-label={t('selectReport')}
            value={activeKey}
            onChange={(e) => setSelectedKey(e.target.value as ReportKey)}
            className="min-w-[280px] rounded border border-slate-300 px-3 py-2 text-sm"
          >
            {(catalog ?? []).map((item) => (
              <option key={item.key} value={item.key}>
                {item.title}
              </option>
            ))}
          </select>

          {activeKey && (
            <>
              <Button onClick={() => runMutation.mutate(activeKey)} disabled={runMutation.isPending}>
                {t('runReport')}
              </Button>
              {canExport && (
                <>
                  <a
                    href={`${apiBase}/reports/export?reportKey=${encodeURIComponent(activeKey)}&limit=1000`}
                    className="inline-flex items-center rounded border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100"
                  >
                    {t('downloadCsv')}
                  </a>
                  <Button
                    variant="outline"
                    onClick={() => exportJobMutation.mutate(activeKey)}
                    disabled={exportJobMutation.isPending}
                  >
                    {t('queueAsync')}
                  </Button>
                </>
              )}
            </>
          )}
        </div>
      </Card>

      {runMutation.data && (
        <Card className="p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold text-slate-800">
              {runMutation.data.reportKey} ({runMutation.data.rowCount} rows, {runMutation.data.durationMs}ms)
            </h2>
            <Badge>Small-group suppression &lt; {runMutation.data.smallGroupThreshold}</Badge>
          </div>
          <div className="overflow-x-auto">
            <table className="min-w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b bg-slate-50">
                  {runMutation.data.columns.map((col) => (
                    <th key={col} className="px-3 py-2 font-medium text-slate-700">
                      {col}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {runMutation.data.rows.map((row, idx) => (
                  <tr key={idx} className="border-b">
                    {runMutation.data.columns.map((col) => (
                      <td key={col} className="px-3 py-2 text-slate-800">
                        {row[col] === null ? 'Suppressed' : String(row[col])}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}
