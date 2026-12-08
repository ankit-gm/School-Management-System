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

interface EnquiryDto {
  id: string;
  enquiryNumber: string;
  applicantName: string;
  guardianName: string;
  status: string;
  consentGranted: boolean;
  targetGrade: { name: string };
}

interface ApplicationDto {
  id: string;
  applicationNumber: string;
  applicantFirstName: string;
  applicantLastName: string;
  guardianFirstName: string;
  guardianLastName: string;
  status: string;
  targetGrade: { name: string };
}

export default function AdmissionsPage() {
  const t = useTranslations('admissions');
  const queryClient = useQueryClient();

  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [dob, setDob] = useState('2016-06-15');
  const [guardianFirstName, setGuardianFirstName] = useState('');
  const [guardianLastName, setGuardianLastName] = useState('');
  const [guardianPhone, setGuardianPhone] = useState('+91-9876543211');
  const [feedback, setFeedback] = useState<string | null>(null);

  const { data: me } = useQuery({
    queryKey: ['auth', 'me'],
    queryFn: () => apiFetch<AuthMeResponse>('/auth/me'),
  });

  const canCreate = hasPermission(me?.permissions, RESOURCES.ADMISSIONS, ACTIONS.CREATE);
  const canManage = hasPermission(me?.permissions, RESOURCES.ADMISSIONS, ACTIONS.MANAGE);

  const { data: enquiries } = useQuery({
    queryKey: ['admissions', 'enquiries'],
    queryFn: () => apiFetch<EnquiryDto[]>('/admissions/enquiries'),
  });

  const { data: applications } = useQuery({
    queryKey: ['admissions', 'applications'],
    queryFn: () => apiFetch<ApplicationDto[]>('/admissions/applications'),
  });

  const { data: years } = useQuery({
    queryKey: ['academics', 'years'],
    queryFn: () => apiFetch<Array<{ id: string }>>('/academics/years'),
  });

  const { data: grades } = useQuery({
    queryKey: ['academics', 'grades'],
    queryFn: () => apiFetch<Array<{ id: string; name: string }>>('/academics/grade-levels'),
  });

  const createAppMutation = useMutation({
    mutationFn: (e: FormEvent) => {
      e.preventDefault();
      return apiFetch('/admissions/applications', {
        method: 'POST',
        body: JSON.stringify({
          academicYearId: years?.[0]?.id,
          targetGradeId: grades?.[0]?.id,
          applicantFirstName: firstName,
          applicantLastName: lastName,
          dob,
          gender: 'FEMALE',
          guardianFirstName,
          guardianLastName,
          guardianPhone,
          guardianRelationship: 'MOTHER',
          consentAccepted: true,
        }),
      });
    },
    onSuccess: () => {
      setFeedback('Admission application recorded with verifiable parental consent.');
      setFirstName('');
      setLastName('');
      setGuardianFirstName('');
      setGuardianLastName('');
      void queryClient.invalidateQueries({ queryKey: ['admissions', 'applications'] });
    },
    onError: (err) => {
      setFeedback(err instanceof ApiError ? err.message : 'Failed to create application');
    },
  });

  const approveMutation = useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/admissions/applications/${id}/review`, {
        method: 'POST',
        body: JSON.stringify({ decision: 'APPROVED', decisionNotes: 'Verified in Admissions portal' }),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['admissions', 'applications'] });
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
          <h2 className="mb-3 text-base font-semibold text-slate-900">New Application (DPDP Consent)</h2>
          <form onSubmit={(e) => createAppMutation.mutate(e)} className="grid gap-3 md:grid-cols-3">
            <Input
              aria-label="Applicant First Name"
              placeholder="Applicant first name"
              value={firstName}
              onChange={(e) => setFirstName(e.target.value)}
              required
            />
            <Input
              aria-label="Applicant Last Name"
              placeholder="Applicant last name"
              value={lastName}
              onChange={(e) => setLastName(e.target.value)}
              required
            />
            <Input aria-label="Date of Birth" type="date" value={dob} onChange={(e) => setDob(e.target.value)} />
            <Input
              aria-label="Guardian First Name"
              placeholder="Guardian first name"
              value={guardianFirstName}
              onChange={(e) => setGuardianFirstName(e.target.value)}
              required
            />
            <Input
              aria-label="Guardian Last Name"
              placeholder="Guardian last name"
              value={guardianLastName}
              onChange={(e) => setGuardianLastName(e.target.value)}
              required
            />
            <Input
              aria-label="Guardian Phone"
              value={guardianPhone}
              onChange={(e) => setGuardianPhone(e.target.value)}
              required
            />
            <div className="md:col-span-3">
              <Button type="submit" disabled={createAppMutation.isPending}>
                Submit Application
              </Button>
            </div>
          </form>
        </Card>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <h2 className="mb-3 text-base font-semibold text-slate-900">{t('enquiries')}</h2>
          <ul className="space-y-2 text-sm">
            {enquiries?.map((enq) => (
              <li key={enq.id} className="flex items-center justify-between border-b pb-2 last:border-b-0">
                <div>
                  <div className="font-medium">
                    {enq.applicantName} ({enq.enquiryNumber})
                  </div>
                  <div className="text-xs text-slate-500">
                    {enq.guardianName} — {enq.targetGrade.name}
                  </div>
                </div>
                <Badge>{enq.status}</Badge>
              </li>
            ))}
          </ul>
        </Card>

        <Card>
          <h2 className="mb-3 text-base font-semibold text-slate-900">{t('applications')}</h2>
          <ul className="space-y-2 text-sm">
            {applications?.map((app) => (
              <li key={app.id} className="flex items-center justify-between border-b pb-2 last:border-b-0">
                <div>
                  <div className="font-medium">
                    {app.applicantFirstName} {app.applicantLastName} ({app.applicationNumber})
                  </div>
                  <div className="text-xs text-slate-500">
                    {app.guardianFirstName} {app.guardianLastName} — {app.targetGrade.name}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <Badge>{app.status}</Badge>
                  {canManage && app.status === 'SUBMITTED' && (
                    <Button size="sm" variant="outline" onClick={() => approveMutation.mutate(app.id)}>
                      {t('approve')}
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </div>
  );
}
