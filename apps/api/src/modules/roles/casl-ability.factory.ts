import {
  AbilityBuilder,
  createMongoAbility,
  type ForcedSubject,
  type MongoAbility,
} from '@casl/ability';
import { Injectable } from '@nestjs/common';
import { ACTIONS, SCOPES, type Action, type PermissionGrant, type Resource } from '@sms/shared';
import type { AuthenticatedUser } from '../../common/decorators/auth.decorators';

export const INTERNAL_MANAGE_ACTION = 'sms_manage' as Action;
const WILDCARD_SUBJECT = 'all';

export function resolveCaslAction(action: Action): Action {
  return action === ACTIONS.MANAGE ? INTERNAL_MANAGE_ACTION : action;
}

export type AppSubjects = Resource | ForcedSubject<Resource> | { [key: string]: unknown };
export type AppAbility = MongoAbility<[Action, AppSubjects]>;

@Injectable()
export class CaslAbilityFactory {
  /**
   * Builds a strictly data-driven CASL ability from persisted DB RolePermissions.
   * Rejects `all` wildcards and neutralizes CASL's built-in `'manage'` all-actions alias
   * so `ACTIONS.MANAGE` only ever matches explicit `'manage'` grants.
   */
  createForUser(user: AuthenticatedUser): AppAbility {
    const { can, build } = new AbilityBuilder<AppAbility>(createMongoAbility);

    for (const grant of user.permissions) {
      if ((grant.action as string) === WILDCARD_SUBJECT || (grant.resource as string) === WILDCARD_SUBJECT) {
        continue;
      }
      this.applyGrant(can, grant, user);
    }

    const ability = build();

    const baseCan = ability.can.bind(ability);
    const baseCannot = ability.cannot.bind(ability);
    const baseRulesFor = ability.rulesFor.bind(ability);

    ability.can = ((action: Action, sub: AppSubjects, field?: string) => {
      if ((sub as string) === WILDCARD_SUBJECT) return false;
      return baseCan(resolveCaslAction(action), sub, field);
    }) as AppAbility['can'];

    ability.cannot = ((action: Action, sub: AppSubjects, field?: string) =>
      baseCannot(resolveCaslAction(action), sub, field)) as AppAbility['cannot'];

    ability.rulesFor = ((
      action: Action,
      sub: Parameters<AppAbility['rulesFor']>[1],
      field?: string,
    ) => baseRulesFor(resolveCaslAction(action), sub, field)) as AppAbility['rulesFor'];

    return ability;
  }

  private applyGrant(
    can: AbilityBuilder<AppAbility>['can'],
    grant: PermissionGrant,
    user: AuthenticatedUser,
  ): void {
    const mappedAction: Action =
      grant.action === ACTIONS.MANAGE ? INTERNAL_MANAGE_ACTION : grant.action;

    switch (grant.scope) {
      case SCOPES.ALL:
        can(mappedAction, grant.resource);
        break;
      case SCOPES.OWN:
        can(mappedAction, grant.resource, { ownerUserId: user.userId });
        break;
      case SCOPES.OWN_CLASSES:
        // Enforced via explicit classSectionId / staffProfileId conditions in repository + service
        can(mappedAction, grant.resource, { teacherScopeUserId: user.userId });
        break;
      case SCOPES.OWN_CHILDREN:
        // Enforced via explicit guardianUserIds conditions in repository + service
        can(mappedAction, grant.resource, { guardianScopeUserId: user.userId });
        break;
    }
  }
}
