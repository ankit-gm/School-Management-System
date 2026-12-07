'use client';

import { useQuery } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { apiFetch } from '@/lib/api-client';

interface AuditRow {
  id: string;
  actorEmail: string | null;
  actorRole: string | null;
  action: string;
  resource: string;
  resourceId: string | null;
  status: 'SUCCESS' | 'DENIED' | 'ERROR';
  createdAt: string;
}

export default function AuditLogsPage() {
  const { data } = useQuery({
    queryKey: ['audit-logs'],
    queryFn: () => apiFetch<{ items: AuditRow[]; total: number }>('/audit-logs?page=1&limit=50'),
  });

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold text-slate-900">Immutable Audit Logs</h1>

      <Card className="overflow-x-auto p-0">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-200 bg-slate-50 uppercase text-slate-600">
            <tr>
              <th className="px-4 py-3">Timestamp</th>
              <th className="px-4 py-3">Actor</th>
              <th className="px-4 py-3">Role</th>
              <th className="px-4 py-3">Action</th>
              <th className="px-4 py-3">Resource</th>
              <th className="px-4 py-3">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {data?.items.map((log) => (
              <tr key={log.id}>
                <td className="px-4 py-2.5 font-mono">{new Date(log.createdAt).toLocaleString()}</td>
                <td className="px-4 py-2.5">{log.actorEmail ?? 'anonymous'}</td>
                <td className="px-4 py-2.5">{log.actorRole ?? '—'}</td>
                <td className="px-4 py-2.5 font-mono">{log.action}</td>
                <td className="px-4 py-2.5 font-mono">{log.resource}</td>
                <td className="px-4 py-2.5">
                  <Badge tone={log.status === 'SUCCESS' ? 'success' : 'danger'}>{log.status}</Badge>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
