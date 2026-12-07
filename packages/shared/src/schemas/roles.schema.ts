import { z } from 'zod';
import { ACTIONS, RESOURCES, SCOPES } from '../permissions/constants';

const resourceValues = Object.values(RESOURCES) as [string, ...string[]];
const actionValues = Object.values(ACTIONS) as [string, ...string[]];
const scopeValues = Object.values(SCOPES) as [string, ...string[]];

export const permissionGrantSchema = z.object({
  resource: z.enum(resourceValues),
  action: z.enum(actionValues),
  scope: z.enum(scopeValues),
});

export const updateRolePermissionsSchema = z.object({
  grants: z.array(permissionGrantSchema).max(200),
});

export type UpdateRolePermissionsInput = z.infer<typeof updateRolePermissionsSchema>;

export const assignUserRolesSchema = z.object({
  roleIds: z.array(z.string().uuid()).min(1).max(5),
});

export type AssignUserRolesInput = z.infer<typeof assignUserRolesSchema>;
