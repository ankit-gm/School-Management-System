'use client';

import { ACTIONS, RESOURCES, SCOPES, type PermissionGrant } from '@sms/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ApiError, apiFetch } from '@/lib/api-client';

interface RoleDto {
  id: string;
  code: string;
  name: string;
  description: string | null;
  mfaRequired: boolean;
  userCount: number;
  grants: PermissionGrant[];
}

const ALL_RESOURCES = Object.values(RESOURCES);
const CORE_ACTIONS = [ACTIONS.CREATE, ACTIONS.READ, ACTIONS.UPDATE, ACTIONS.DELETE, ACTIONS.EXPORT, ACTIONS.MANAGE];

export default function RolesMatrixPage() {
  const t = useTranslations('roles');
  const queryClient = useQueryClient();
  const [selectedRoleId, setSelectedRoleId] = useState<string>('');
  const [draftGrants, setDraftGrants] = useState<PermissionGrant[] | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const { data: roles } = useQuery({
    queryKey: ['roles'],
    queryFn: () => apiFetch<RoleDto[]>('/roles'),
  });

  const activeRole = roles?.find((r) => r.id === selectedRoleId) ?? roles?.[0];
  const currentGrants = draftGrants ?? activeRole?.grants ?? [];

  const saveMutation = useMutation({
    mutationFn: () =>
      apiFetch(`/roles/${activeRole!.id}/permissions`, {
        method: 'PUT',
        body: JSON.stringify({ grants: currentGrants }),
      }),
    onSuccess: () => {
      setStatusMessage('Role permissions updated and audit-logged.');
      setDraftGrants(null);
      void queryClient.invalidateQueries({ queryKey: ['roles'] });
    },
    onError: (err) => {
      setStatusMessage(err instanceof ApiError ? err.message : 'Failed to update role');
    },
  });

  function toggleGrant(resource: PermissionGrant['resource'], action: PermissionGrant['action']) {
    if (!activeRole) return;
    const base = [...currentGrants];
    const idx = base.findIndex((g) => g.resource === resource && g.action === action);
    if (idx >= 0) {
      base.splice(idx, 1);
    } else {
      base.push({ resource, action, scope: SCOPES.ALL });
    }
    setDraftGrants(base);
  }

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-bold text-slate-900">{t('title')}</h1>
        <p className="text-sm text-slate-600">{t('subtitle')}</p>
      </div>

      {roles && (
        <div className="flex flex-wrap gap-2">
          {roles.map((role) => (
            <Button
              key={role.id}
              size="sm"
              variant={role.id === activeRole?.id ? 'primary' : 'outline'}
              onClick={() => {
                setSelectedRoleId(role.id);
                setDraftGrants(null);
                setStatusMessage(null);
              }}
            >
              {role.name} ({role.userCount})
            </Button>
          ))}
        </div>
      )}

      {activeRole && (
        <Card className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <h2 className="text-lg font-semibold text-slate-900">{activeRole.name}</h2>
                {activeRole.mfaRequired && <Badge tone="warning">MFA Enforced</Badge>}
              </div>
              <p className="text-xs text-slate-600">{activeRole.description}</p>
            </div>
            <Button
              disabled={!draftGrants || saveMutation.isPending}
              onClick={() => saveMutation.mutate()}
            >
              {t('savePermissions')}
            </Button>
          </div>

          {statusMessage && (
            <p role="status" className="text-sm font-medium text-blue-800">
              {statusMessage}
            </p>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 uppercase text-slate-600">
                <tr>
                  <th className="px-3 py-2">Resource</th>
                  {CORE_ACTIONS.map((a) => (
                    <th key={a} className="px-3 py-2 text-center">
                      {a}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {ALL_RESOURCES.map((res) => (
                  <tr key={res}>
                    <td className="px-3 py-2 font-mono text-slate-800">{res}</td>
                    {CORE_ACTIONS.map((act) => {
                      const grant = currentGrants.find((g) => g.resource === res && g.action === act);
                      return (
                        <td key={act} className="px-3 py-2 text-center">
                          <input
                            type="checkbox"
                            aria-label={`${activeRole.name} ${res} ${act}`}
                            checked={Boolean(grant)}
                            onChange={() => toggleGrant(res, act)}
                          />
                          {grant && (
                            <span className="ml-1 text-[10px] text-slate-500">{grant.scope}</span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}
