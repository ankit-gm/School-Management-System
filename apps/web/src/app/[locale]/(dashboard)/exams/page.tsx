'use client';

import { ACTIONS, RESOURCES } from '@sms/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { ApiError, apiFetch, hasPermission, type AuthMeResponse } from '@/lib/api-client';

interface ExamSubjectDto {
  id: string;
  classSectionId: string;
  maxMarks: number;
  passingMarks: number;
  subject: { name: string; code: string };
  classSection: { name: string; gradeLevel: { name: string } };
}

interface ExamDto {
  id: string;
  name: string;
  type: string;
  publishedAt: string | null;
  term: { name: string; academicYear: { name: string } };
  subjects: ExamSubjectDto[];
}

interface ExamResultDto {
  id: string;
  marksObtained: string;
  gradeLetter: string;
  teacherRemarks: string | null;
  student: { id: string; admissionNumber: string; firstName: string; lastName: string };
  examSubject: { subject: { name: string }; maxMarks: number };
}

interface ReportCardDto {
  id: string;
  studentId: string;
  totalMarks: string;
  maxTotalMarks: string;
  percentage: string;
  overallGrade: string;
  rank: number | null;
  publishedAt: string | null;
  student: { admissionNumber: string; firstName: string; lastName: string };
}

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000/api/v1';

export default function ExamsPage() {
  const t = useTranslations('exams');
  const queryClient = useQueryClient();
  const [selectedExamId, setSelectedExamId] = useState<string>('');
  const [selectedSubjectId, setSelectedSubjectId] = useState<string>('');
  const [studentMarks, setStudentMarks] = useState<Record<string, string>>({});
  const [feedback, setFeedback] = useState<string | null>(null);

  const { data: me } = useQuery({
    queryKey: ['auth', 'me'],
    queryFn: () => apiFetch<AuthMeResponse>('/auth/me'),
  });

  const canReadGrades = hasPermission(me?.permissions, RESOURCES.GRADES, ACTIONS.READ);
  const canEnterMarks = hasPermission(me?.permissions, RESOURCES.GRADES, ACTIONS.CREATE);
  const canPublish = hasPermission(me?.permissions, RESOURCES.GRADES, ACTIONS.MANAGE);
  const canExportPdf = hasPermission(me?.permissions, RESOURCES.GRADES, ACTIONS.EXPORT);

  const { data: exams } = useQuery({
    queryKey: ['exams'],
    queryFn: () => apiFetch<ExamDto[]>('/exams'),
  });

  const activeExam = exams?.find((e) => e.id === selectedExamId) ?? exams?.[0];
  const activeSubject =
    activeExam?.subjects.find((s) => s.id === selectedSubjectId) ?? activeExam?.subjects[0];

  const { data: results } = useQuery({
    queryKey: ['exams', activeExam?.id, 'results'],
    queryFn: () => apiFetch<ExamResultDto[]>(`/exams/${activeExam!.id}/results`),
    enabled: Boolean(activeExam?.id && canReadGrades),
  });

  const { data: reportCards } = useQuery({
    queryKey: ['exams', activeExam?.id, 'report-cards'],
    queryFn: () => apiFetch<ReportCardDto[]>(`/exams/${activeExam!.id}/report-cards`),
    enabled: Boolean(activeExam?.id && canReadGrades),
  });

  const { data: students } = useQuery({
    queryKey: ['students', 'for-marks'],
    queryFn: () =>
      apiFetch<{
        items: Array<{
          id: string;
          firstName: string;
          lastName: string;
          enrollments: Array<{ classSectionId: string }>;
        }>;
      }>('/students?page=1&limit=100'),
    enabled: canEnterMarks,
  });

  const sectionStudents =
    students?.items.filter((s) =>
      s.enrollments.some((e) => e.classSectionId === activeSubject?.classSectionId),
    ) ?? [];

  const saveMarksMutation = useMutation({
    mutationFn: () =>
      apiFetch('/exams/results/bulk', {
        method: 'POST',
        body: JSON.stringify({
          examSubjectId: activeSubject!.id,
          entries: sectionStudents.map((s) => ({
            studentId: s.id,
            marksObtained: Number(studentMarks[s.id] ?? 0),
            isAbsent: false,
          })),
        }),
      }),
    onSuccess: () => {
      setFeedback('Marks saved successfully.');
      void queryClient.invalidateQueries({ queryKey: ['exams', activeExam?.id, 'results'] });
    },
    onError: (err) => setFeedback(err instanceof ApiError ? err.message : 'Unable to save marks'),
  });

  const publishMutation = useMutation({
    mutationFn: () => apiFetch(`/exams/${activeExam!.id}/publish`, { method: 'POST' }),
    onSuccess: () => {
      setFeedback('Exam published and report cards generated.');
      void queryClient.invalidateQueries({ queryKey: ['exams'] });
      void queryClient.invalidateQueries({ queryKey: ['exams', activeExam?.id, 'report-cards'] });
    },
    onError: (err) => setFeedback(err instanceof ApiError ? err.message : 'Unable to publish exam'),
  });

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold text-slate-900">{t('title')}</h1>

      {exams && (
        <div className="flex flex-wrap gap-2">
          {exams.map((exam) => (
            <Button
              key={exam.id}
              size="sm"
              variant={exam.id === activeExam?.id ? 'primary' : 'outline'}
              onClick={() => {
                setSelectedExamId(exam.id);
                setSelectedSubjectId('');
                setFeedback(null);
              }}
            >
              {exam.name} ({exam.publishedAt ? t('published') : 'Draft'})
            </Button>
          ))}
        </div>
      )}

      {feedback && (
        <p role="status" className="text-sm font-medium text-blue-800">
          {feedback}
        </p>
      )}

      {activeExam && (
        <Card className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <h2 className="text-lg font-semibold text-slate-900">{activeExam.name}</h2>
                <Badge tone={activeExam.publishedAt ? 'success' : 'warning'}>
                  {activeExam.publishedAt ? t('published') : t('draft')}
                </Badge>
              </div>
              <p className="text-xs text-slate-600">
                {activeExam.term.academicYear.name} • {activeExam.term.name}
              </p>
            </div>
            {canPublish && !activeExam.publishedAt && (
              <Button disabled={publishMutation.isPending} onClick={() => publishMutation.mutate()}>
                {t('publish')}
              </Button>
            )}
          </div>

          {canEnterMarks && activeSubject && (
            <div className="space-y-3 border-t border-slate-200 pt-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <select
                  aria-label="Select exam subject paper"
                  className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm"
                  value={activeSubject.id}
                  onChange={(e) => setSelectedSubjectId(e.target.value)}
                >
                  {activeExam.subjects.map((sub) => (
                    <option key={sub.id} value={sub.id}>
                      {sub.classSection.gradeLevel.name}-{sub.classSection.name} • {sub.subject.name} (Max {sub.maxMarks})
                    </option>
                  ))}
                </select>
                <Button
                  size="sm"
                  disabled={sectionStudents.length === 0 || saveMarksMutation.isPending}
                  onClick={() => saveMarksMutation.mutate()}
                >
                  {t('enterMarks')}
                </Button>
              </div>

              {sectionStudents.map((s) => (
                <div key={s.id} className="flex items-center justify-between gap-4">
                  <span className="text-sm text-slate-800">
                    {s.firstName} {s.lastName}
                  </span>
                  <Input
                    type="number"
                    min={0}
                    max={activeSubject.maxMarks}
                    className="max-w-28"
                    placeholder="Marks"
                    value={studentMarks[s.id] ?? ''}
                    onChange={(e) =>
                      setStudentMarks((prev) => ({ ...prev, [s.id]: e.target.value }))
                    }
                  />
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {canReadGrades && results && results.length > 0 && (
        <Card className="overflow-x-auto p-0">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-600">
              <tr>
                <th className="px-4 py-3">Student</th>
                <th className="px-4 py-3">Subject</th>
                <th className="px-4 py-3">Marks</th>
                <th className="px-4 py-3">Grade</th>
                <th className="px-4 py-3">Remarks</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {results.map((r) => (
                <tr key={r.id}>
                  <td className="px-4 py-2.5">
                    {r.student.firstName} {r.student.lastName}
                  </td>
                  <td className="px-4 py-2.5">{r.examSubject.subject.name}</td>
                  <td className="px-4 py-2.5 font-mono">
                    {r.marksObtained}/{r.examSubject.maxMarks}
                  </td>
                  <td className="px-4 py-2.5">
                    <Badge>{r.gradeLetter}</Badge>
                  </td>
                  <td className="px-4 py-2.5 text-slate-600">{r.teacherRemarks ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {canReadGrades && reportCards && reportCards.length > 0 && (
        <Card className="space-y-3">
          <h2 className="text-base font-semibold text-slate-900">Report Cards</h2>
          <div className="divide-y divide-slate-200">
            {reportCards.map((rc) => (
              <div key={rc.id} className="flex flex-wrap items-center justify-between gap-4 py-2.5">
                <div className="text-sm">
                  <span className="font-medium text-slate-900">
                    {rc.student.firstName} {rc.student.lastName}
                  </span>{' '}
                  — {rc.totalMarks}/{rc.maxTotalMarks} ({rc.percentage}%, Grade {rc.overallGrade})
                </div>
                {canExportPdf && (
                  <a
                    href={`${API_BASE}/exams/${activeExam!.id}/report-cards/${rc.studentId}/pdf`}
                    target="_blank"
                    rel="noreferrer"
                    className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50"
                  >
                    {t('downloadPdf')}
                  </a>
                )}
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
