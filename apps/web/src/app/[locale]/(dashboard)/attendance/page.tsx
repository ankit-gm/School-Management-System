'use client';

import { ACTIONS, RESOURCES, type AttendanceStatus } from '@sms/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { apiFetch, hasPermission, type AuthMeResponse } from '@/lib/api-client';

interface ClassSectionOption {
  id: string;
  name: string;
  gradeLevel: { name: string };
}

interface StudentItem {
  id: string;
  firstName: string;
  lastName: string;
  admissionNumber: string;
  enrollments: { classSectionId: string }[];
}

interface AttendanceRecordRow {
  id: string;
  status: AttendanceStatus;
  remarks: string | null;
  session: {
    date: string;
    classSection: { name: string; gradeLevel: { name: string } };
  };
  student: { admissionNumber: string; firstName: string; lastName: string };
}

export default function AttendancePage() {
  const t = useTranslations('attendance');
  const queryClient = useQueryClient();
  const [selectedSectionId, setSelectedSectionId] = useState('');
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [statuses, setStatuses] = useState<Record<string, AttendanceStatus>>({});
  const [feedback, setFeedback] = useState<string | null>(null);

  const { data: me } = useQuery({
    queryKey: ['auth', 'me'],
    queryFn: () => apiFetch<AuthMeResponse>('/auth/me'),
  });

  const canMark = hasPermission(me?.permissions, RESOURCES.ATTENDANCE, ACTIONS.CREATE);

  const { data: sections } = useQuery({
    queryKey: ['class-sections'],
    queryFn: () => apiFetch<ClassSectionOption[]>('/students/class-sections'),
    enabled: canMark,
  });

  const { data: students } = useQuery({
    queryKey: ['students', 'for-attendance'],
    queryFn: () => apiFetch<{ items: StudentItem[] }>('/students?page=1&limit=100'),
    enabled: canMark,
  });

  const { data: records } = useQuery({
    queryKey: ['attendance', 'records'],
    queryFn: () => apiFetch<AttendanceRecordRow[]>('/attendance'),
  });

  const activeSectionId = selectedSectionId || sections?.[0]?.id || '';
  const sectionStudents =
    students?.items.filter((s) =>
      s.enrollments.some((e) => e.classSectionId === activeSectionId),
    ) ?? [];

  const markMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ markedCount: number; absentAlertsQueued: number }>('/attendance/bulk', {
        method: 'POST',
        body: JSON.stringify({
          classSectionId: activeSectionId,
          date,
          entries: sectionStudents.map((s) => ({
            studentId: s.id,
            status: statuses[s.id] ?? 'PRESENT',
          })),
        }),
      }),
    onSuccess: (res) => {
      setFeedback(`Saved ${res.markedCount} attendance records (${res.absentAlertsQueued} absent alerts queued).`);
      void queryClient.invalidateQueries({ queryKey: ['attendance', 'records'] });
    },
  });

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold text-slate-900">{t('title')}</h1>

      {canMark && (
        <Card className="space-y-4">
          <div className="flex flex-wrap items-end gap-4">
            <div className="space-y-1">
              <label htmlFor="class-select" className="block text-sm font-medium text-slate-800">
                {t('selectClass')}
              </label>
              <select
                id="class-select"
                className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
                value={activeSectionId}
                onChange={(e) => setSelectedSectionId(e.target.value)}
              >
                {sections?.map((sec) => (
                  <option key={sec.id} value={sec.id}>
                    {sec.gradeLevel.name} - {sec.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="att-date" className="block text-sm font-medium text-slate-800">
                {t('date')}
              </label>
              <Input
                id="att-date"
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            </div>

            <Button
              disabled={sectionStudents.length === 0 || markMutation.isPending}
              onClick={() => markMutation.mutate()}
            >
              {t('submit')}
            </Button>
          </div>

          {feedback && (
            <p role="status" className="text-sm font-medium text-emerald-800">
              {feedback}
            </p>
          )}

          <div className="divide-y divide-slate-200 border-t border-slate-200 pt-2">
            {sectionStudents.map((student) => (
              <div key={student.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <span className="text-sm font-medium text-slate-900">
                  {student.firstName} {student.lastName}{' '}
                  <span className="font-mono text-xs text-slate-500">({student.admissionNumber})</span>
                </span>
                <select
                  aria-label={`Attendance status for ${student.firstName} ${student.lastName}`}
                  className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-sm"
                  value={statuses[student.id] ?? 'PRESENT'}
                  onChange={(e) =>
                    setStatuses((prev) => ({
                      ...prev,
                      [student.id]: e.target.value as AttendanceStatus,
                    }))
                  }
                >
                  <option value="PRESENT">{t('present')}</option>
                  <option value="ABSENT">{t('absent')}</option>
                  <option value="LATE">{t('late')}</option>
                  <option value="EXCUSED">{t('excused')}</option>
                </select>
              </div>
            ))}
          </div>
        </Card>
      )}

      <Card className="overflow-x-auto p-0">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-600">
            <tr>
              <th className="px-4 py-3">Date</th>
              <th className="px-4 py-3">Student</th>
              <th className="px-4 py-3">Class</th>
              <th className="px-4 py-3">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {records?.map((rec) => (
              <tr key={rec.id}>
                <td className="px-4 py-3 font-mono text-xs">{rec.session.date.slice(0, 10)}</td>
                <td className="px-4 py-3">
                  {rec.student.firstName} {rec.student.lastName}
                </td>
                <td className="px-4 py-3">
                  {rec.session.classSection.gradeLevel.name} - {rec.session.classSection.name}
                </td>
                <td className="px-4 py-3">
                  <Badge tone={rec.status === 'ABSENT' ? 'danger' : 'success'}>{rec.status}</Badge>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
