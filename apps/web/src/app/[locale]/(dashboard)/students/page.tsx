'use client';

import { ACTIONS, RESOURCES } from '@sms/shared';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { ApiError, apiFetch, hasPermission, type AuthMeResponse } from '@/lib/api-client';

interface StudentRow {
  id: string;
  admissionNumber: string;
  firstName: string;
  lastName: string;
  bloodGroup?: string;
  healthAlert?: string | null;
  status: string;
  enrollments: { className: string; rollNumber?: number }[];
}

interface SensitivePayload {
  id: string;
  admissionNumber: string;
  govId: string | null;
  medicalNotes: string | null;
}

export default function StudentsPage() {
  const t = useTranslations('students');
  const [search, setSearch] = useState('');
  const [sensitiveData, setSensitiveData] = useState<SensitivePayload | null>(null);
  const [sensitiveError, setSensitiveError] = useState<string | null>(null);

  const { data: me } = useQuery({
    queryKey: ['auth', 'me'],
    queryFn: () => apiFetch<AuthMeResponse>('/auth/me'),
  });

  const { data, isLoading } = useQuery({
    queryKey: ['students', search],
    queryFn: () =>
      apiFetch<{ items: StudentRow[]; total: number }>(
        `/students?page=1&limit=50${search ? `&search=${encodeURIComponent(search)}` : ''}`,
      ),
  });

  const canViewSensitive = hasPermission(me?.permissions, RESOURCES.STUDENTS_SENSITIVE, ACTIONS.READ);

  async function revealSensitive(studentId: string) {
    setSensitiveError(null);
    try {
      const payload = await apiFetch<SensitivePayload>(`/students/${studentId}/sensitive`);
      setSensitiveData(payload);
    } catch (err) {
      setSensitiveError(err instanceof ApiError ? err.message : 'Access denied');
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-bold text-slate-900">{t('title')}</h1>
        <div className="w-full max-w-xs">
          <Input
            aria-label="Search students"
            placeholder="Search by name or admission #"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>

      {sensitiveError && (
        <div role="alert" className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900">
          {sensitiveError}
        </div>
      )}

      {sensitiveData && (
        <Card className="border-amber-300 bg-amber-50/40 space-y-2">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">
              {t('sensitivePii')} — {sensitiveData.admissionNumber}
            </h2>
            <Button size="sm" variant="outline" onClick={() => setSensitiveData(null)}>
              Close
            </Button>
          </div>
          <p className="text-sm text-slate-800">
            <strong>Government ID:</strong> {sensitiveData.govId ?? 'Not recorded'}
          </p>
          <p className="text-sm text-slate-800">
            <strong>Medical Notes:</strong> {sensitiveData.medicalNotes ?? 'None'}
          </p>
        </Card>
      )}

      <Card className="overflow-x-auto p-0">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-600">
            <tr>
              <th className="px-4 py-3">{t('admissionNumber')}</th>
              <th className="px-4 py-3">{t('name')}</th>
              <th className="px-4 py-3">{t('classSection')}</th>
              <th className="px-4 py-3">{t('healthAlert')}</th>
              <th className="px-4 py-3">{t('status')}</th>
              {canViewSensitive && <th className="px-4 py-3">Actions</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {isLoading ? (
              <tr>
                <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                  Loading students...
                </td>
              </tr>
            ) : (
              data?.items.map((student) => (
                <tr key={student.id}>
                  <td className="px-4 py-3 font-mono text-xs">{student.admissionNumber}</td>
                  <td className="px-4 py-3 font-medium text-slate-900">
                    {student.firstName} {student.lastName}
                  </td>
                  <td className="px-4 py-3 text-slate-700">
                    {student.enrollments[0]?.className ?? 'Unassigned'}
                  </td>
                  <td className="px-4 py-3">
                    {student.healthAlert ? (
                      <Badge tone="warning">{student.healthAlert}</Badge>
                    ) : (
                      <span className="text-xs text-slate-400">None</span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <Badge tone="success">{student.status}</Badge>
                  </td>
                  {canViewSensitive && (
                    <td className="px-4 py-3">
                      <Button size="sm" variant="outline" onClick={() => revealSensitive(student.id)}>
                        {t('viewSensitive')}
                      </Button>
                    </td>
                  )}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
