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

interface AcademicYearDto {
  id: string;
  name: string;
  isCurrent: boolean;
  terms: Array<{ id: string; name: string }>;
}

interface ClassSectionDto {
  id: string;
  name: string;
  roomNumber: string | null;
  academicYear: { id: string; name: string };
  gradeLevel: { id: string; code: string; name: string };
  classTeacher: { id: string; employeeCode: string; displayName: string } | null;
}

interface SubjectDto {
  id: string;
  code: string;
  name: string;
}

interface TimetableSlotDto {
  id: string;
  dayOfWeek: string;
  periodNumber: number;
  startTime: string;
  endTime: string;
  roomNumber: string | null;
  classSection: { id: string; name: string; gradeLevel: { name: string } };
  subject: { id: string; code: string; name: string };
  teacher: { id: string; employeeCode: string; displayName: string } | null;
}

export default function AcademicsPage() {
  const t = useTranslations('academics');
  const queryClient = useQueryClient();

  const [classSectionId, setClassSectionId] = useState('');
  const [subjectId, setSubjectId] = useState('');
  const [teacherId, setTeacherId] = useState('');
  const [dayOfWeek, setDayOfWeek] = useState('WEDNESDAY');
  const [periodNumber, setPeriodNumber] = useState('3');
  const [startTime, setStartTime] = useState('10:15');
  const [endTime, setEndTime] = useState('11:00');
  const [feedback, setFeedback] = useState<string | null>(null);

  const { data: me } = useQuery({
    queryKey: ['auth', 'me'],
    queryFn: () => apiFetch<AuthMeResponse>('/auth/me'),
  });

  const canReadSetup = hasPermission(me?.permissions, RESOURCES.ACADEMIC_SETUP, ACTIONS.READ);
  const canReadTimetable = hasPermission(me?.permissions, RESOURCES.TIMETABLE, ACTIONS.READ);
  const canCreateTimetable = hasPermission(me?.permissions, RESOURCES.TIMETABLE, ACTIONS.CREATE);
  const canReadStaff = hasPermission(me?.permissions, RESOURCES.STAFF, ACTIONS.READ);

  const { data: years } = useQuery({
    queryKey: ['academics', 'years'],
    queryFn: () => apiFetch<AcademicYearDto[]>('/academics/years'),
    enabled: canReadSetup,
  });

  const { data: sections } = useQuery({
    queryKey: ['academics', 'class-sections'],
    queryFn: () => apiFetch<ClassSectionDto[]>('/academics/class-sections'),
    enabled: canReadSetup,
  });

  const { data: subjects } = useQuery({
    queryKey: ['academics', 'subjects'],
    queryFn: () => apiFetch<SubjectDto[]>('/academics/subjects'),
    enabled: canReadSetup,
  });

  const { data: slots } = useQuery({
    queryKey: ['academics', 'timetable'],
    queryFn: () => apiFetch<TimetableSlotDto[]>('/academics/timetable'),
    enabled: canReadTimetable,
  });

  const { data: staffDir } = useQuery({
    queryKey: ['staff', 'for-timetable'],
    queryFn: () =>
      apiFetch<{ items: Array<{ id: string; employeeCode: string; firstName: string; lastName: string }> }>(
        '/staff?limit=50',
      ),
    enabled: canCreateTimetable && canReadStaff,
  });

  const createSlotMutation = useMutation({
    mutationFn: (e: FormEvent) => {
      e.preventDefault();
      return apiFetch('/academics/timetable', {
        method: 'POST',
        body: JSON.stringify({
          classSectionId: classSectionId || sections?.[0]?.id,
          subjectId: subjectId || subjects?.[0]?.id,
          teacherId: teacherId || staffDir?.items[0]?.id,
          dayOfWeek,
          periodNumber: Number(periodNumber),
          startTime,
          endTime,
        }),
      });
    },
    onSuccess: () => {
      setFeedback('Timetable slot scheduled.');
      void queryClient.invalidateQueries({ queryKey: ['academics', 'timetable'] });
    },
    onError: (err) => {
      setFeedback(err instanceof ApiError ? err.message : 'Failed to schedule slot');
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

      {canReadSetup && (
        <div className="grid gap-4 md:grid-cols-2">
          <Card>
            <h2 className="mb-3 text-base font-semibold text-slate-900">{t('yearsTerms')}</h2>
            <ul className="space-y-2 text-sm text-slate-700">
              {years?.map((y) => (
                <li key={y.id} className="flex items-center justify-between border-b pb-2 last:border-b-0">
                  <span>
                    {y.name} ({y.terms.map((term) => term.name).join(', ') || 'No terms'})
                  </span>
                  {y.isCurrent && <Badge>Current</Badge>}
                </li>
              ))}
            </ul>
          </Card>

          <Card>
            <h2 className="mb-3 text-base font-semibold text-slate-900">{t('subjectsSections')}</h2>
            <ul className="space-y-2 text-sm text-slate-700">
              {sections?.map((sec) => (
                <li key={sec.id} className="flex items-center justify-between border-b pb-2 last:border-b-0">
                  <span>
                    {sec.gradeLevel.name} - {sec.name}
                    {sec.roomNumber ? ` (${t('room')} ${sec.roomNumber})` : ''}
                  </span>
                  <span className="text-xs text-slate-500">
                    {sec.classTeacher?.displayName ?? 'Unassigned'}
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      )}

      {canCreateTimetable && (
        <Card>
          <h2 className="mb-3 text-base font-semibold text-slate-900">{t('addSlot')}</h2>
          <form onSubmit={(e) => createSlotMutation.mutate(e)} className="grid gap-3 md:grid-cols-4">
            <label className="text-xs font-medium text-slate-700">
              Class Section
              <select
                aria-label="Class Section"
                value={classSectionId || sections?.[0]?.id || ''}
                onChange={(e) => setClassSectionId(e.target.value)}
                className="mt-1 block w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm"
              >
                {sections?.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.gradeLevel.name} - {s.name}
                  </option>
                ))}
              </select>
            </label>

            <label className="text-xs font-medium text-slate-700">
              {t('subject')}
              <select
                aria-label={t('subject')}
                value={subjectId || subjects?.[0]?.id || ''}
                onChange={(e) => setSubjectId(e.target.value)}
                className="mt-1 block w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm"
              >
                {subjects?.map((sub) => (
                  <option key={sub.id} value={sub.id}>
                    {sub.name} ({sub.code})
                  </option>
                ))}
              </select>
            </label>

            <label className="text-xs font-medium text-slate-700">
              {t('teacher')}
              <select
                aria-label={t('teacher')}
                value={teacherId || staffDir?.items[0]?.id || ''}
                onChange={(e) => setTeacherId(e.target.value)}
                className="mt-1 block w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm"
              >
                {staffDir?.items.map((st) => (
                  <option key={st.id} value={st.id}>
                    {st.firstName} {st.lastName} ({st.employeeCode})
                  </option>
                ))}
              </select>
            </label>

            <label className="text-xs font-medium text-slate-700">
              {t('day')}
              <select
                aria-label={t('day')}
                value={dayOfWeek}
                onChange={(e) => setDayOfWeek(e.target.value)}
                className="mt-1 block w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm"
              >
                {['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'].map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </label>

            <label className="text-xs font-medium text-slate-700">
              {t('period')}
              <Input
                type="number"
                min={1}
                max={12}
                value={periodNumber}
                onChange={(e) => setPeriodNumber(e.target.value)}
              />
            </label>

            <label className="text-xs font-medium text-slate-700">
              Start (HH:MM)
              <Input value={startTime} onChange={(e) => setStartTime(e.target.value)} />
            </label>

            <label className="text-xs font-medium text-slate-700">
              End (HH:MM)
              <Input value={endTime} onChange={(e) => setEndTime(e.target.value)} />
            </label>

            <div className="flex items-end">
              <Button type="submit" disabled={createSlotMutation.isPending}>
                {t('addSlot')}
              </Button>
            </div>
          </form>
        </Card>
      )}

      {canReadTimetable && (
        <Card>
          <h2 className="mb-3 text-base font-semibold text-slate-900">{t('timetable')}</h2>
          {!slots || slots.length === 0 ? (
            <p className="text-sm text-slate-600">{t('noSlots')}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
                  <tr>
                    <th className="py-2 pr-4">{t('day')}</th>
                    <th className="py-2 pr-4">{t('period')}</th>
                    <th className="py-2 pr-4">{t('time')}</th>
                    <th className="py-2 pr-4">Class</th>
                    <th className="py-2 pr-4">{t('subject')}</th>
                    <th className="py-2 pr-4">{t('teacher')}</th>
                    <th className="py-2">{t('room')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {slots.map((slot) => (
                    <tr key={slot.id}>
                      <td className="py-2 pr-4 font-medium">{slot.dayOfWeek}</td>
                      <td className="py-2 pr-4">{slot.periodNumber}</td>
                      <td className="py-2 pr-4">
                        {slot.startTime} - {slot.endTime}
                      </td>
                      <td className="py-2 pr-4">
                        {slot.classSection.gradeLevel.name} - {slot.classSection.name}
                      </td>
                      <td className="py-2 pr-4">{slot.subject.name}</td>
                      <td className="py-2 pr-4">{slot.teacher?.displayName ?? '—'}</td>
                      <td className="py-2">{slot.roomNumber ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
