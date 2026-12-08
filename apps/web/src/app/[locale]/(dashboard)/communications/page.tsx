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

interface AnnouncementDto {
  id: string;
  title: string;
  body: string;
  status: string;
  isBroadcast: boolean;
  publishedAt: string | null;
}

interface NotificationDto {
  id: string;
  title: string;
  body: string;
  channel: string;
  deliveryStatus: string;
  readAt: string | null;
}

export default function CommunicationsPage() {
  const t = useTranslations('communications');
  const queryClient = useQueryClient();

  const [title, setTitle] = useState('');
  const [bodyTemplate, setBodyTemplate] = useState('');
  const [targetClassSectionId, setTargetClassSectionId] = useState('');
  const [isBroadcast, setIsBroadcast] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const { data: me } = useQuery({
    queryKey: ['auth', 'me'],
    queryFn: () => apiFetch<AuthMeResponse>('/auth/me'),
  });

  const canReadAnnouncements = hasPermission(me?.permissions, RESOURCES.ANNOUNCEMENTS, ACTIONS.READ);
  const canCreate = hasPermission(me?.permissions, RESOURCES.ANNOUNCEMENTS, ACTIONS.CREATE);
  const canApprove = hasPermission(me?.permissions, RESOURCES.ANNOUNCEMENTS, ACTIONS.APPROVE);

  const { data: announcements } = useQuery({
    queryKey: ['communications', 'announcements'],
    queryFn: () => apiFetch<AnnouncementDto[]>('/communications/announcements'),
    enabled: canReadAnnouncements,
  });

  const { data: notifications } = useQuery({
    queryKey: ['communications', 'notifications'],
    queryFn: () => apiFetch<NotificationDto[]>('/communications/notifications'),
  });

  const { data: classSections } = useQuery({
    queryKey: ['students', 'class-sections'],
    queryFn: () => apiFetch<Array<{ id: string; gradeLevel: { name: string }; name: string }>>('/students/class-sections'),
    enabled: canCreate,
  });

  const createMutation = useMutation({
    mutationFn: (e: FormEvent) => {
      e.preventDefault();
      return apiFetch('/communications/announcements', {
        method: 'POST',
        body: JSON.stringify({
          title,
          bodyTemplate,
          audienceRoles: ['PARENT'],
          ...(isBroadcast ? { isBroadcast: true } : { targetClassSectionId: targetClassSectionId || classSections?.[0]?.id }),
          channels: ['IN_APP', 'EMAIL'],
        }),
      });
    },
    onSuccess: () => {
      setFeedback('Notice submitted.');
      setTitle('');
      setBodyTemplate('');
      void queryClient.invalidateQueries({ queryKey: ['communications', 'announcements'] });
      void queryClient.invalidateQueries({ queryKey: ['communications', 'notifications'] });
    },
    onError: (err) => {
      setFeedback(err instanceof ApiError ? err.message : 'Failed to submit notice');
    },
  });

  const approveMutation = useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/communications/announcements/${id}/approve`, {
        method: 'POST',
        body: JSON.stringify({ decision: 'APPROVE' }),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['communications', 'announcements'] });
      void queryClient.invalidateQueries({ queryKey: ['communications', 'notifications'] });
    },
    onError: (err) => {
      setFeedback(err instanceof ApiError ? err.message : 'Approval blocked');
    },
  });

  const markReadMutation = useMutation({
    mutationFn: (id: string) => apiFetch(`/communications/notifications/${id}/read`, { method: 'PATCH' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['communications', 'notifications'] });
    },
  });

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold text-slate-900">{t('title')}</h1>

      {feedback && (
        <div role="status" className="rounded-md bg-blue-50 px-4 py-2 text-sm text-blue-900">
          {feedback}
        </div>
      )}

      {canCreate && (
        <Card>
          <h2 className="mb-3 text-base font-semibold text-slate-900">{t('createMessage')}</h2>
          <form onSubmit={(e) => createMutation.mutate(e)} className="space-y-3">
            <Input
              aria-label="Notice Title"
              placeholder="Notice title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
            />
            <textarea
              aria-label="Message body"
              placeholder="Plain text / {{variable}} template (HTML tags automatically escaped)"
              value={bodyTemplate}
              onChange={(e) => setBodyTemplate(e.target.value)}
              rows={3}
              className="w-full rounded-md border border-slate-300 p-2 text-sm"
              required
            />
            <div className="flex flex-wrap items-center gap-4">
              {!isBroadcast && (
                <select
                  aria-label="Target Class Section"
                  value={targetClassSectionId || classSections?.[0]?.id || ''}
                  onChange={(e) => setTargetClassSectionId(e.target.value)}
                  className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
                >
                  {classSections?.map((cs) => (
                    <option key={cs.id} value={cs.id}>
                      {cs.gradeLevel.name} - {cs.name}
                    </option>
                  ))}
                </select>
              )}
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={isBroadcast}
                  onChange={(e) => setIsBroadcast(e.target.checked)}
                />
                School-wide broadcast (requires Maker-Checker approval)
              </label>
            </div>
            <Button type="submit" disabled={createMutation.isPending}>
              {t('createMessage')}
            </Button>
          </form>
        </Card>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        {canReadAnnouncements && (
          <Card>
            <h2 className="mb-3 text-base font-semibold text-slate-900">Announcements</h2>
            <ul className="space-y-3 text-sm">
              {announcements?.map((a) => (
                <li key={a.id} className="border-b pb-3 last:border-b-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">{a.title}</span>
                    <Badge>{a.status}</Badge>
                  </div>
                  <p className="mt-1 text-xs text-slate-600">{a.body}</p>
                  {canApprove && a.status === 'PENDING_APPROVAL' && (
                    <div className="mt-2">
                      <Button size="sm" variant="outline" onClick={() => approveMutation.mutate(a.id)}>
                        {t('approveBroadcast')}
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </Card>
        )}

        <Card>
          <h2 className="mb-3 text-base font-semibold text-slate-900">{t('notifications')}</h2>
          <ul className="space-y-3 text-sm">
            {notifications?.map((n) => (
              <li key={n.id} className="border-b pb-3 last:border-b-0">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium">{n.title}</span>
                  <div className="flex items-center gap-2">
                    <Badge>{n.channel}</Badge>
                    {!n.readAt && (
                      <Button size="sm" variant="outline" onClick={() => markReadMutation.mutate(n.id)}>
                        {t('markRead')}
                      </Button>
                    )}
                  </div>
                </div>
                <p className="mt-1 text-xs text-slate-600">{n.body}</p>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </div>
  );
}
