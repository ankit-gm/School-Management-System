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

interface StaffItemDto {
  id: string;
  employeeCode: string;
  firstName: string;
  lastName: string;
  email: string;
  department: string | null;
  designation: string;
  status: string;
  roles: string[];
}

interface StaffSensitiveDto {
  id: string;
  employeeCode: string;
  govId: string | null;
  bankAccount: string | null;
  monthlySalary: string | null;
}

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000/api/v1';

export default function StaffPage() {
  const t = useTranslations('staff');
  const queryClient = useQueryClient();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('TeacherPass!2026');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [employeeCode, setEmployeeCode] = useState('');
  const [designation, setDesignation] = useState('Teacher');
  const [department, setDepartment] = useState('General');
  const [roleCode, setRoleCode] = useState('TEACHER');
  const [sensitiveMap, setSensitiveMap] = useState<Record<string, StaffSensitiveDto>>({});
  const [feedback, setFeedback] = useState<string | null>(null);

  const { data: me } = useQuery({
    queryKey: ['auth', 'me'],
    queryFn: () => apiFetch<AuthMeResponse>('/auth/me'),
  });

  const canCreate = hasPermission(me?.permissions, RESOURCES.STAFF, ACTIONS.CREATE);
  const canExport = hasPermission(me?.permissions, RESOURCES.STAFF, ACTIONS.EXPORT);

  const { data: staffData } = useQuery({
    queryKey: ['staff', 'list'],
    queryFn: () => apiFetch<{ items: StaffItemDto[]; total: number }>('/staff'),
  });

  const createMutation = useMutation({
    mutationFn: (e: FormEvent) => {
      e.preventDefault();
      return apiFetch('/staff', {
        method: 'POST',
        body: JSON.stringify({
          email,
          password,
          firstName,
          lastName,
          employeeCode,
          designation,
          department,
          roleCode,
          joiningDate: new Date().toISOString().slice(0, 10),
        }),
      });
    },
    onSuccess: () => {
      setFeedback('Staff member onboarded.');
      setEmail('');
      setFirstName('');
      setLastName('');
      setEmployeeCode('');
      void queryClient.invalidateQueries({ queryKey: ['staff', 'list'] });
    },
    onError: (err) => {
      setFeedback(err instanceof ApiError ? err.message : 'Failed to create staff member');
    },
  });

  async function revealSensitive(staffId: string) {
    try {
      const data = await apiFetch<StaffSensitiveDto>(`/staff/${staffId}/sensitive`);
      setSensitiveMap((prev) => ({ ...prev, [staffId]: data }));
    } catch (err) {
      setFeedback(err instanceof ApiError ? err.message : 'Access denied to HR PII');
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold text-slate-900">{t('title')}</h1>
        {canExport && (
          <a
            href={`${API_BASE}/staff/export`}
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 hover:bg-slate-100"
          >
            {t('exportCsv')}
          </a>
        )}
      </div>

      {feedback && (
        <div role="status" className="rounded-md bg-blue-50 px-4 py-2 text-sm text-blue-900">
          {feedback}
        </div>
      )}

      {canCreate && (
        <Card>
          <h2 className="mb-3 text-base font-semibold text-slate-900">{t('addStaff')}</h2>
          <form onSubmit={(e) => createMutation.mutate(e)} className="grid gap-3 md:grid-cols-4">
            <Input
              aria-label="Employee Code"
              placeholder="EMP-1009"
              value={employeeCode}
              onChange={(e) => setEmployeeCode(e.target.value)}
              required
            />
            <Input
              aria-label="First Name"
              placeholder="First name"
              value={firstName}
              onChange={(e) => setFirstName(e.target.value)}
              required
            />
            <Input
              aria-label="Last Name"
              placeholder="Last name"
              value={lastName}
              onChange={(e) => setLastName(e.target.value)}
              required
            />
            <Input
              aria-label="Email"
              type="email"
              placeholder="staff@school.local"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
            <Input
              aria-label={t('department')}
              placeholder="Department"
              value={department}
              onChange={(e) => setDepartment(e.target.value)}
            />
            <Input
              aria-label={t('designation')}
              placeholder="Designation"
              value={designation}
              onChange={(e) => setDesignation(e.target.value)}
              required
            />
            <select
              aria-label="Role"
              value={roleCode}
              onChange={(e) => setRoleCode(e.target.value)}
              className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
            >
              {['TEACHER', 'ACADEMIC_COORDINATOR', 'ACCOUNTANT', 'ADMISSIONS', 'LIBRARIAN', 'PRINCIPAL'].map(
                (r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ),
              )}
            </select>
            <Input
              aria-label="Temporary Password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
            <div className="md:col-span-4">
              <Button type="submit" disabled={createMutation.isPending}>
                {t('addStaff')}
              </Button>
            </div>
          </form>
        </Card>
      )}

      <Card>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
              <tr>
                <th className="py-2 pr-4">{t('employeeCode')}</th>
                <th className="py-2 pr-4">{t('name')}</th>
                <th className="py-2 pr-4">{t('department')}</th>
                <th className="py-2 pr-4">{t('designation')}</th>
                <th className="py-2 pr-4">{t('status')}</th>
                <th className="py-2">HR / Payroll</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {staffData?.items.map((item) => {
                const sens = sensitiveMap[item.id];
                return (
                  <tr key={item.id}>
                    <td className="py-2 pr-4 font-mono text-xs">{item.employeeCode}</td>
                    <td className="py-2 pr-4">
                      {item.firstName} {item.lastName}
                      <div className="text-xs text-slate-500">{item.email}</div>
                    </td>
                    <td className="py-2 pr-4">{item.department ?? '—'}</td>
                    <td className="py-2 pr-4">{item.designation}</td>
                    <td className="py-2 pr-4">
                      <Badge>{item.status}</Badge>
                    </td>
                    <td className="py-2">
                      {sens ? (
                        <div className="text-xs text-slate-700">
                          <div>Govt ID: {sens.govId ?? '—'}</div>
                          <div>Bank: {sens.bankAccount ?? '—'}</div>
                          <div>Salary: {sens.monthlySalary ?? '—'}</div>
                        </div>
                      ) : (
                        <Button size="sm" variant="outline" onClick={() => revealSensitive(item.id)}>
                          {t('revealHrPii')}
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
