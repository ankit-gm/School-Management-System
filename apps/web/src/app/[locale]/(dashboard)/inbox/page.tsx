'use client';

import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ROLE_CODES } from '@sms/shared';
import { useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { apiFetch, type AuthMeResponse } from '@/lib/api-client';

interface ContactSubmissionDto {
  id: string;
  ticketNumber: string;
  senderName: string;
  senderEmail: string;
  senderPhone: string | null;
  subject: string;
  message: string;
  locale: string;
  status: 'NEW' | 'IN_PROGRESS' | 'RESOLVED' | 'SPAM';
  internalNotes: string | null;
  createdAt: string;
}

interface CareerApplicationDto {
  id: string;
  applicationCode: string;
  jobPostingId: string;
  applicantName: string;
  applicantEmail: string;
  applicantPhone: string;
  coverNote: string;
  resumeFileName: string;
  status: 'NEW' | 'SHORTLISTED' | 'REJECTED' | 'HIRED';
  internalNotes: string | null;
  createdAt: string;
}

export default function PublicInboxPage() {
  const t = useTranslations('inbox');
  const queryClient = useQueryClient();

  const meQuery = useQuery({
    queryKey: ['auth', 'me'],
    queryFn: () => apiFetch<AuthMeResponse>('/auth/me'),
  });

  const roleCodes = meQuery.data?.roleCodes ?? [];
  const isPrincipal = roleCodes.includes(ROLE_CODES.PRINCIPAL);
  const isAdmissions = roleCodes.includes(ROLE_CODES.ADMISSIONS);
  const isSuperAdminOnly =
    roleCodes.includes(ROLE_CODES.SUPER_ADMIN) && !isPrincipal && !isAdmissions;

  const canReadContact = isPrincipal || roleCodes.includes(ROLE_CODES.SUPER_ADMIN);
  const canReadCareers = isPrincipal || isAdmissions || roleCodes.includes(ROLE_CODES.SUPER_ADMIN);
  const canUpdateContact = isPrincipal;
  const canUpdateCareers = isPrincipal || isAdmissions;

  const [tab, setTab] = useState<'contact' | 'careers'>('contact');
  const [breakGlassInput, setBreakGlassInput] = useState('');
  const [activeBreakGlassReason, setActiveBreakGlassReason] = useState<string | null>(null);
  const [draftNotes, setDraftNotes] = useState<Record<string, string>>({});
  const [draftStatus, setDraftStatus] = useState<Record<string, string>>({});
  const [resumeBanner, setResumeBanner] = useState<{ url: string; expiresInSeconds: number } | null>(
    null,
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (isAdmissions && !isPrincipal && !roleCodes.includes(ROLE_CODES.SUPER_ADMIN)) {
      setTab('careers');
    }
  }, [isAdmissions, isPrincipal, roleCodes]);

  const breakGlassSatisfied = !isSuperAdminOnly || activeBreakGlassReason !== null;
  const breakGlassHeaders =
    isSuperAdminOnly && activeBreakGlassReason
      ? { 'X-Break-Glass-Reason': activeBreakGlassReason }
      : undefined;

  const contactQuery = useQuery({
    queryKey: ['public-inbox', 'contact', activeBreakGlassReason],
    enabled: canReadContact && breakGlassSatisfied && tab === 'contact',
    queryFn: () =>
      apiFetch<{ items: ContactSubmissionDto[] }>('/public-inbox/contact?limit=25', {
        headers: breakGlassHeaders,
      }),
  });

  const careersQuery = useQuery({
    queryKey: ['public-inbox', 'careers', activeBreakGlassReason],
    enabled: canReadCareers && breakGlassSatisfied && tab === 'careers',
    queryFn: () =>
      apiFetch<{ items: CareerApplicationDto[] }>('/public-inbox/careers?limit=25', {
        headers: breakGlassHeaders,
      }),
  });

  const updateContactMutation = useMutation({
    mutationFn: ({ id, status, internalNotes }: { id: string; status: string; internalNotes?: string }) =>
      apiFetch(`/public-inbox/contact/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status, internalNotes: internalNotes?.trim() || undefined }),
      }),
    onSuccess: () => {
      setErrorMsg(null);
      void queryClient.invalidateQueries({ queryKey: ['public-inbox', 'contact'] });
    },
    onError: (err) => setErrorMsg(err instanceof Error ? err.message : 'Update failed'),
  });

  const updateCareerMutation = useMutation({
    mutationFn: ({ id, status, internalNotes }: { id: string; status: string; internalNotes?: string }) =>
      apiFetch(`/public-inbox/careers/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status, internalNotes: internalNotes?.trim() || undefined }),
      }),
    onSuccess: () => {
      setErrorMsg(null);
      void queryClient.invalidateQueries({ queryKey: ['public-inbox', 'careers'] });
    },
    onError: (err) => setErrorMsg(err instanceof Error ? err.message : 'Update failed'),
  });

  const fetchResumeMutation = useMutation({
    mutationFn: (id: string) =>
      apiFetch<{ downloadUrl: string; expiresInSeconds: number; contentDisposition: string }>(
        `/public-inbox/careers/${id}/resume`,
        { headers: breakGlassHeaders },
      ),
    onSuccess: (res) => {
      setErrorMsg(null);
      setResumeBanner({ url: res.downloadUrl, expiresInSeconds: res.expiresInSeconds });
    },
    onError: (err) => setErrorMsg(err instanceof Error ? err.message : 'Resume fetch failed'),
  });

  const contactItems = contactQuery.data?.items ?? [];
  const careerItems = careersQuery.data?.items ?? [];

  return (
    <div className="space-y-6">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold text-slate-900">{t('title')}</h1>
          <p className="text-sm text-slate-700">{t('subtitle')}</p>
        </div>

        <div role="group" aria-label="Inbox sections" className="flex flex-wrap gap-2">
          {canReadContact && (
            <Button
              size="sm"
              variant={tab === 'contact' ? 'primary' : 'outline'}
              aria-pressed={tab === 'contact'}
              onClick={() => setTab('contact')}
            >
              {t('contactTab')}
            </Button>
          )}
          {canReadCareers && (
            <Button
              size="sm"
              variant={tab === 'careers' ? 'primary' : 'outline'}
              aria-pressed={tab === 'careers'}
              onClick={() => setTab('careers')}
            >
              {t('careersTab')}
            </Button>
          )}
        </div>

        {isSuperAdminOnly && !activeBreakGlassReason && (
          <Card role="region" aria-label={t('breakGlassTitle')} className="border-amber-300 bg-amber-50 space-y-3">
            <h2 className="text-base font-semibold text-amber-950">{t('breakGlassTitle')}</h2>
            <p className="text-xs text-amber-900">{t('breakGlassHint')}</p>
            <div className="flex flex-wrap gap-2">
              <Input
                aria-label={t('breakGlassTitle')}
                value={breakGlassInput}
                onChange={(e) => setBreakGlassInput(e.target.value)}
                placeholder={t('breakGlassPlaceholder')}
                className="max-w-lg"
              />
              <Button
                disabled={breakGlassInput.trim().length < 12 || breakGlassInput.trim().length > 300}
                onClick={() => setActiveBreakGlassReason(breakGlassInput.trim())}
              >
                {t('unlockInbox')}
              </Button>
            </div>
          </Card>
        )}

        {errorMsg && (
          <p role="alert" className="text-sm font-medium text-red-700">
            {errorMsg}
          </p>
        )}

        {resumeBanner && (
          <Card role="status" className="border-emerald-300 bg-emerald-50 flex flex-wrap items-center justify-between gap-2 py-3">
            <span className="text-xs font-medium text-emerald-950">
              {t('resumeReady')} ({resumeBanner.expiresInSeconds}s)
            </span>
            <a
              href={resumeBanner.url}
              target="_blank"
              rel="noopener noreferrer"
              className="rounded bg-emerald-700 px-3 py-1 text-xs font-medium text-white hover:bg-emerald-800"
            >
              Open Attachment URL
            </a>
          </Card>
        )}

        {breakGlassSatisfied && tab === 'contact' && canReadContact && (
          <Card className="space-y-3">
            <h2 className="text-base font-semibold text-slate-900">{t('contactTab')}</h2>
            {contactQuery.isLoading ? (
              <p className="text-xs text-slate-600">Loading messages...</p>
            ) : contactItems.length === 0 ? (
              <p className="text-xs text-slate-600">{t('noMessages')}</p>
            ) : (
              <div className="space-y-3">
                {contactItems.map((item) => {
                  const statusVal = draftStatus[item.id] ?? item.status;
                  const noteVal = draftNotes[item.id] ?? item.internalNotes ?? '';
                  return (
                    <div key={item.id} className="rounded-md border border-slate-200 p-4 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs font-semibold text-slate-900">
                            {item.ticketNumber}
                          </span>
                          <Badge>{item.status}</Badge>
                          <span className="text-sm font-semibold text-slate-900">{item.subject}</span>
                        </div>
                        <span className="text-xs text-slate-500">
                          {new Date(item.createdAt).toLocaleString()}
                        </span>
                      </div>
                      <p className="text-xs text-slate-700">
                        {item.senderName} &lt;{item.senderEmail}&gt;
                        {item.senderPhone ? ` · ${item.senderPhone}` : ''}
                      </p>
                      <p className="text-sm text-slate-800">{item.message}</p>
                      {canUpdateContact && (
                        <div className="flex flex-wrap items-center gap-2 pt-2">
                          <select
                            aria-label={`${t('status')} ${item.ticketNumber}`}
                            value={statusVal}
                            onChange={(e) =>
                              setDraftStatus((prev) => ({ ...prev, [item.id]: e.target.value }))
                            }
                            className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                          >
                            {['NEW', 'IN_PROGRESS', 'RESOLVED', 'SPAM'].map((s) => (
                              <option key={s} value={s}>
                                {s}
                              </option>
                            ))}
                          </select>
                          <Input
                            aria-label={`${t('notes')} ${item.ticketNumber}`}
                            value={noteVal}
                            onChange={(e) =>
                              setDraftNotes((prev) => ({ ...prev, [item.id]: e.target.value }))
                            }
                            placeholder={t('notes')}
                            className="max-w-xs"
                          />
                          <Button
                            size="sm"
                            disabled={updateContactMutation.isPending}
                            onClick={() =>
                              updateContactMutation.mutate({
                                id: item.id,
                                status: statusVal,
                                internalNotes: noteVal,
                              })
                            }
                          >
                            {t('update')}
                          </Button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        )}

        {breakGlassSatisfied && tab === 'careers' && canReadCareers && (
          <Card className="space-y-3">
            <h2 className="text-base font-semibold text-slate-900">{t('careersTab')}</h2>
            {careersQuery.isLoading ? (
              <p className="text-xs text-slate-600">Loading applications...</p>
            ) : careerItems.length === 0 ? (
              <p className="text-xs text-slate-600">{t('noMessages')}</p>
            ) : (
              <div className="space-y-3">
                {careerItems.map((item) => {
                  const statusVal = draftStatus[item.id] ?? item.status;
                  const noteVal = draftNotes[item.id] ?? item.internalNotes ?? '';
                  return (
                    <div key={item.id} className="rounded-md border border-slate-200 p-4 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs font-semibold text-slate-900">
                            {item.applicationCode}
                          </span>
                          <Badge>{item.status}</Badge>
                          <span className="text-sm font-semibold text-slate-900">
                            {item.applicantName}
                          </span>
                        </div>
                        <span className="text-xs text-slate-500">
                          {new Date(item.createdAt).toLocaleString()}
                        </span>
                      </div>
                      <p className="text-xs text-slate-700">
                        {item.applicantEmail} · {item.applicantPhone} · {item.resumeFileName}
                      </p>
                      <p className="text-sm text-slate-800">{item.coverNote}</p>
                      <div className="flex flex-wrap items-center gap-2 pt-2">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={fetchResumeMutation.isPending}
                          onClick={() => fetchResumeMutation.mutate(item.id)}
                        >
                          {t('downloadResume')}
                        </Button>
                        {canUpdateCareers && (
                          <>
                            <select
                              aria-label={`${t('status')} ${item.applicationCode}`}
                              value={statusVal}
                              onChange={(e) =>
                                setDraftStatus((prev) => ({ ...prev, [item.id]: e.target.value }))
                              }
                              className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                            >
                              {['NEW', 'SHORTLISTED', 'REJECTED', 'HIRED'].map((s) => (
                                <option key={s} value={s}>
                                  {s}
                                </option>
                              ))}
                            </select>
                            <Input
                              aria-label={`${t('notes')} ${item.applicationCode}`}
                              value={noteVal}
                              onChange={(e) =>
                                setDraftNotes((prev) => ({ ...prev, [item.id]: e.target.value }))
                              }
                              placeholder={t('notes')}
                              className="max-w-xs"
                            />
                            <Button
                              size="sm"
                              disabled={updateCareerMutation.isPending}
                              onClick={() =>
                                updateCareerMutation.mutate({
                                  id: item.id,
                                  status: statusVal,
                                  internalNotes: noteVal,
                                })
                              }
                            >
                              {t('update')}
                            </Button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        )}
      </div>
  );
}
