'use client';

import { useQuery } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { apiFetch, type AuthMeResponse } from '@/lib/api-client';

export default function DashboardPage() {
  const { data: me } = useQuery({
    queryKey: ['auth', 'me'],
    queryFn: () => apiFetch<AuthMeResponse>('/auth/me'),
  });

  if (!me) return null;

  return (
    <div className="space-y-6">
      <section className="space-y-2">
        <h1 className="text-2xl font-bold text-slate-900">
          Welcome, {me.firstName} {me.lastName}
        </h1>
        <p className="text-sm text-slate-600">
          Active session verified with RBAC + PostgreSQL Row-Level Security.
        </p>
      </section>

      <div className="grid gap-4 md:grid-cols-3">
        <Card className="space-y-2">
          <h2 className="text-sm font-semibold text-slate-700">Assigned Roles</h2>
          <div className="flex flex-wrap gap-2">
            {me.roleCodes.map((r) => (
              <Badge key={r}>{r}</Badge>
            ))}
          </div>
        </Card>

        <Card className="space-y-2">
          <h2 className="text-sm font-semibold text-slate-700">MFA Status</h2>
          <Badge tone={me.mfaEnabled ? 'success' : 'warning'}>
            {me.mfaEnabled ? 'TOTP MFA Enabled' : 'MFA Not Enabled'}
          </Badge>
        </Card>

        <Card className="space-y-2">
          <h2 className="text-sm font-semibold text-slate-700">Granted Permissions</h2>
          <p className="text-2xl font-bold text-slate-900">{me.permissions.length}</p>
        </Card>
      </div>
    </div>
  );
}
