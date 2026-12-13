import { Body, Controller, Get, Param, ParseUUIDPipe, Put, Query, Req } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ACTIONS,
  assignUserRolesSchema,
  paginationQuerySchema,
  RESOURCES,
  updateRolePermissionsSchema,
  type AssignUserRolesInput,
  type PaginationQuery,
  type UpdateRolePermissionsInput,
} from '@sms/shared';
import type { Request } from 'express';
import { CheckPolicies, CurrentUser, type AuthenticatedUser } from '../../common/decorators/auth.decorators';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { RolesService } from './roles.service';

@ApiTags('Roles & Permissions')
@Controller('roles')
export class RolesController {
  constructor(private readonly rolesService: RolesService) {}

  @Get()
  @CheckPolicies({ resource: RESOURCES.ROLES_PERMISSIONS, action: ACTIONS.READ })
  @ApiOperation({ summary: 'List all roles and their assigned permissions' })
  listRoles() {
    return this.rolesService.listRoles();
  }

  @Get('permissions/catalog')
  @CheckPolicies({ resource: RESOURCES.ROLES_PERMISSIONS, action: ACTIONS.READ })
  @ApiOperation({ summary: 'List available permission tuples' })
  listCatalog() {
    return this.rolesService.listPermissionsCatalog();
  }

  @Put(':id/permissions')
  @CheckPolicies({ resource: RESOURCES.ROLES_PERMISSIONS, action: ACTIONS.MANAGE })
  @ApiOperation({ summary: 'Replace permissions assigned to a role (Super Admin)' })
  updatePermissions(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(updateRolePermissionsSchema)) body: UpdateRolePermissionsInput,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.rolesService.updateRolePermissions(id, body, actor, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Get('users')
  @CheckPolicies({ resource: RESOURCES.USERS, action: ACTIONS.READ })
  @ApiOperation({ summary: 'List users and their assigned roles' })
  listUsers(@Query(new ZodValidationPipe(paginationQuerySchema)) query?: PaginationQuery) {
    return this.rolesService.listUsers(query);
  }

  @Put('users/:userId')
  @CheckPolicies({ resource: RESOURCES.USERS, action: ACTIONS.MANAGE })
  @ApiOperation({ summary: 'Assign roles to a user' })
  assignUserRoles(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body(new ZodValidationPipe(assignUserRolesSchema)) body: AssignUserRolesInput,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.rolesService.assignUserRoles(userId, body, actor, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }
}
