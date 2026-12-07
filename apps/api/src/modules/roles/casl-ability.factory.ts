import { AbilityBuilder, createMongoAbility, type ForcedSubject, type MongoAbility } from '@casl/ability';
import { Injectable } from '@nestjs/common';
import { SCOPES, type Action, type PermissionGrant, type Resource } from '@sms/shared';
import type { AuthenticatedUser } from '../../common/decorators/auth.decorators';

export type AppSubjects = Resource | ForcedSubject<Resource> | { [key: string]: unknown };
export type AppAbility = MongoAbility<[Action, AppSubjects]>;

@Injectable()
export class CaslAbilityFactory {
  /**
   * Builds a strictly data-driven CASL ability from persisted DB RolePermissions.
   * Never uses wildcard `manage all` — even SUPER_ADMIN permissions are explicitly enumerated.
   */
  createForUser(user: AuthenticatedUser): AppAbility {
    const { can, build } = new AbilityBuilder<AppAbility>(createMongoAbility);

    for (const grant of user.permissions) {
      this.applyGrant(can, grant, user);
    }

    return build();
  }

  private applyGrant(
    can: AbilityBuilder<AppAbility>['can'],
    grant: PermissionGrant,
    user: AuthenticatedUser,
  ): void {
    switch (grant.scope) {
      case SCOPES.ALL:
        can(grant.action, grant.resource);
        break;
      case SCOPES.OWN:
        can(grant.action, grant.resource, { ownerUserId: user.userId });
        break;
      case SCOPES.OWN_CLASSES:
        // Enforced via explicit classSectionId / staffProfileId conditions in repository + service
        can(grant.action, grant.resource, { teacherScopeUserId: user.userId });
        break;
      case SCOPES.OWN_CHILDREN:
        // Enforced via explicit guardianUserIds conditions in repository + service
        can(grant.action, grant.resource, { guardianScopeUserId: user.userId });
        break;
    }
  }
}
