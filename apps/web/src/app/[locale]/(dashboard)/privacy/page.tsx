'use client';

import { ACTIONS, RESOURCES } from '@sms/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { ApiError, apiFetch, hasPermission, type AuthMeResponse } from '@/lib/api-client';

interface DsarDto {
  id: string;
  type: 'EXPORT' | 'ERASURE';
  status: string;
  reason: string;
  createdAt: string;
  retentionExceptions?: Record<string, unknown> | null;
}

interface ConsentDto {
  id: string;
  purpose: string;
  status: string;
  verifiedMethod: string;
  grantedAt: string;
  student: { id: string; firstName: string; lastName: string; admissionNumber: string };
}

export default function PrivacyPage() {
  const t = useTranslations('privacy');
  const queryClient = useQueryClient();

  const [dsarType, setDsarType] = useState<'EXPORT' | 'ERASURE'>('EXPORT');
  const [reason, setReason] = useState('');
  const [verifyPassword, setVerifyPassword] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);

  const { data: me } = useQuery({
    queryKey: ['auth', 'me'],
    queryFn: () => apiFetch<AuthMeResponse>('/auth/me'),
  });

  const canCreate = hasPermission(me?.permissions, RESOURCES.PRIVACY_DSAR, ACTIONS.CREATE);
  const canManage = hasPermission(me?.permissions, RESOURCES.PRIVACY_DSAR, ACTIONS.MANAGE);

  const { data: requests } = useQuery({
    queryKey: ['privacy', 'dsar'],
    queryFn: () => apiFetch<DsarDto[]>('/privacy/dsar'),
  });

  const { data: consents } = useQuery({
    queryKey: ['privacy', 'consents'],
    queryFn: () => apiFetch<ConsentDto[]>('/privacy/consents'),
  });

  const createDsarMutation = useMutation({
    mutationFn: (e: FormEvent) => {
      e.preventDefault();
      return apiFetch('/privacy/dsar', {
        method: 'POST',
        body: JSON.stringify({ type: dsarType, reason }),
      });
    },
    onSuccess: () => {
      setFeedback('DSAR request created. Verify your identity to proceed.');
      setReason('');
      void queryClient.invalidateQueries({ queryKey: ['privacy', 'dsar'] });
    },
    onError: (err) => setFeedback(err instanceof ApiError ? err.message : 'Request failed'),
  });

  const verifyMutation = useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/privacy/dsar/${id}/verify-identity`, {
        method: 'POST',
        body: JSON.stringify({ password: verifyPassword }),
      }),
    onSuccess: () => {
      setFeedback('Identity re-verified.');
      setVerifyPassword('');
      void queryClient.invalidateQueries({ queryKey: ['privacy', 'dsar'] });
    },
    onError: (err) => setFeedback(err instanceof ApiError ? err.message : 'Verification failed'),
  });

  const executeMutation = useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/privacy/dsar/${id}/execute`, {
        method: 'POST',
        body: JSON.stringify({ decision: 'COMPLETE' }),
      }),
    onSuccess: () => {
      setFeedback('DSAR executed with audit log.');
      void queryClient.invalidateQueries({ queryKey: ['privacy', 'dsar'] });
    },
    onError: (err) => setFeedback(err instanceof ApiError ? err.message : 'Execution failed'),
  });

  const withdrawMutation = useMutation({
    mutationFn: (consent: ConsentDto) =>
      apiFetch('/privacy/consents/withdraw', {
        method: 'POST',
        body: JSON.stringify({
          studentId: consent.student.id,
          purpose: consent.purpose,
          reason: 'Withdrawn via Privacy self-service portal',
        }),
      }),
    onSuccess: () => {
      setFeedback('Parental consent withdrawn.');
      void queryClient.invalidateQueries({ queryKey: ['privacy', 'consents'] });
    },
    onError: (err) => setFeedback(err instanceof ApiError ? err.message : 'Withdrawal failed'),
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">{t('title')}</h1>
        {feedback && (
          <p className="mt-2 rounded bg-blue-50 px-3 py-2 text-sm text-blue-800" role="status">
            {feedback}
          </p>
        )}
      </div>

      {canCreate && (
        <Card className="p-4">
          <h2 className="mb-3 text-lg font-semibold text-slate-800">{t('submitDsar')}</h2>
          <form onSubmit={(e) => createDsarMutation.mutate(e)} className="flex flex-wrap gap-3">
            <select
              aria-label="DSAR Request Type"
              value={dsarType}
              onChange={(e) => setDsarType(e.target.value as 'EXPORT' | 'ERASURE')}
              className="rounded border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="EXPORT">EXPORT (Data Portability)</option>
              <option value="ERASURE">ERASURE (Anonymization)</option>
            </select>
            <Input
              aria-label="Reason"
              placeholder="Reason for privacy request"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              required
              minLength={5}
              className="min-w-[260px] flex-1"
            />
            <Button type="submit" disabled={createDsarMutation.isPending}>
              {t('submitDsar')}
            </Button>
          </form>
        </Card>
      )}

      <Card className="p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold text-slate-800">{t('dsarTitle')}</h2>
          <Input
            type="password"
            aria-label="Confirm password for DSAR identity verification"
            placeholder="Password to verify pending DSAR"
            value={verifyPassword}
            onChange={(e) => setVerifyPassword(e.target.value)}
            className="w-64"
          />
        </div>
        <div className="space-y-2">
          {(requests ?? []).map((r) => (
            <div
              key={r.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded border p-3 text-sm"
            >
              <div>
                <span className="font-semibold">{r.type}</span> — {r.reason}
              </div>
              <div className="flex items-center gap-2">
                <Badge>{r.status}</Badge>
                {r.status === 'PENDING' && verifyPassword && (
                  <Button size="sm" variant="outline" onClick={() => verifyMutation.mutate(r.id)}>
                    {t('verifyIdentity')}
                  </Button>
                )}
                {canManage && r.status === 'IDENTITY_VERIFIED' && (
                  <Button size="sm" onClick={() => executeMutation.mutate(r.id)}>
                    Execute
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
      </Card>

      <Card className="p-4">
        <h2 className="mb-3 text-lg font-semibold text-slate-800">{t('consentsTitle')}</h2>
        <div className="space-y-2">
          {(consents ?? []).map((c) => (
            <div
              key={c.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded border p-3 text-sm"
            >
              <div>
                <span className="font-medium">
                  {c.student.firstName} {c.student.lastName}
                </span>{' '}
                — {c.purpose} ({c.verifiedMethod})
              </div>
              <div className="flex items-center gap-2">
                <Badge>{c.status}</Badge>
                {canCreate && c.status === 'GRANTED' && (
                  <Button size="sm" variant="outline" onClick={() => withdrawMutation.mutate(c)}>
                    {t('withdrawConsent')}
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}
