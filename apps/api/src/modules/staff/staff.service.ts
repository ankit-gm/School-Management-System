import { InjectQueue } from '@nestjs/bullmq';
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ACTIONS,
  ERROR_CODES,
  RESOURCES,
  ROLE_CODES,
  SCOPES,
  toCsvString,
  type CreateStaffInput,
  type ListStaffQuery,
  type Scope,
  type UpdateStaffInput,
} from '@sms/shared';
import * as argon2 from 'argon2';
import type { Queue } from 'bullmq';
import type { AppEnv } from '../../common/config/env.config';
import { CryptoService } from '../../common/crypto/crypto.service';
import type { AuthenticatedUser } from '../../common/decorators/auth.decorators';
import { MailTransportService } from '../../common/mail/mail-transport.service';
import { RedisService } from '../../common/redis/redis.service';
import { AuditService } from '../audit/audit.service';
import { ARGON2ID_HASH_OPTIONS } from '../auth/auth.service';
import { StaffRepository } from './staff.repository';

export interface StaffRequestMeta {
  ipAddress?: string;
  userAgent?: string;
  requestId?: string;
}

@Injectable()
export class StaffService {
  private readonly webOrigin: string;
  private readonly refreshTtlSeconds: number;

  constructor(
    private readonly staffRepo: StaffRepository,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
    private readonly redis: RedisService,
    private readonly mail: MailTransportService,
    @InjectQueue('notifications') private readonly notificationsQueue: Queue,
    config: ConfigService<AppEnv, true>,
  ) {
    this.webOrigin = config.get('WEB_ORIGIN', { infer: true });
    this.refreshTtlSeconds = config.get('REFRESH_TOKEN_TTL_DAYS', { infer: true }) * 86_400;
  }

  async listStaff(actor: AuthenticatedUser, query: ListStaffQuery) {
    const scope = this.resolveStaffScope(actor, ACTIONS.READ);
    const result = await this.staffRepo.listStaff(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      { ...query, ownOnly: scope === SCOPES.OWN },
    );
    return {
      ...result,
      items: result.items.map((s) => this.toSafeStaffDto(s)),
    };
  }

  async getStaff(actor: AuthenticatedUser, id: string) {
    const scope = this.resolveStaffScope(actor, ACTIONS.READ);
    const rlsActor = { userId: actor.userId, roleCodes: actor.roleCodes };
    if (scope === SCOPES.OWN) {
      const own = await this.staffRepo.findByUserId(rlsActor, actor.userId);
      if (!own || own.id !== id) {
        throw new ForbiddenException({
          code: ERROR_CODES.FORBIDDEN,
          message: 'You may only view your own staff profile',
        });
      }
    }

    const staff = await this.staffRepo.findById(rlsActor, id);
    if (!staff) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Staff member not found' });
    }
    return this.toSafeStaffDto(staff);
  }

  async getStaffSensitive(actor: AuthenticatedUser, id: string, meta: StaffRequestMeta) {
    const scope = this.resolveStaffScope(actor, ACTIONS.READ);
    const canReadHrPii =
      actor.roleCodes.includes(ROLE_CODES.SUPER_ADMIN) ||
      actor.roleCodes.includes(ROLE_CODES.PRINCIPAL) ||
      actor.roleCodes.includes(ROLE_CODES.ACCOUNTANT);

    const rlsActor = { userId: actor.userId, roleCodes: actor.roleCodes };
    if (!canReadHrPii) {
      if (scope === SCOPES.OWN) {
        const own = await this.staffRepo.findByUserId(rlsActor, actor.userId);
        if (own && own.id === id) {
          return this.decryptAndAuditSensitive(actor, id, meta);
        }
      }

      await this.audit.log({
        actorUserId: actor.userId,
        actorEmail: actor.email,
        actorRole: actor.roleCodes.join(','),
        action: 'STAFF_SENSITIVE_ACCESS_DENIED',
        resource: RESOURCES.STAFF,
        resourceId: id,
        status: 'DENIED',
        ...meta,
      });
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'Staff HR/bank/salary PII access denied for this role',
      });
    }

    return this.decryptAndAuditSensitive(actor, id, meta);
  }

  private async decryptAndAuditSensitive(
    actor: AuthenticatedUser,
    id: string,
    meta: StaffRequestMeta,
  ) {
    const staff = await this.staffRepo.findById(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      id,
    );
    if (!staff) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Staff member not found' });
    }

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'STAFF_SENSITIVE_ACCESS',
      resource: RESOURCES.STAFF,
      resourceId: id,
      status: 'SUCCESS',
      ...meta,
      metadata: { employeeCode: staff.employeeCode, salaryAccessed: true },
    });

    return {
      id: staff.id,
      employeeCode: staff.employeeCode,
      govId: staff.govIdEncrypted ? this.crypto.decryptField(staff.govIdEncrypted) : null,
      bankAccount: staff.bankAccountEncrypted
        ? this.crypto.decryptField(staff.bankAccountEncrypted)
        : null,
      monthlySalary: staff.salaryEncrypted ? this.crypto.decryptField(staff.salaryEncrypted) : null,
    };
  }

  async createStaff(actor: AuthenticatedUser, input: CreateStaffInput, meta: StaffRequestMeta) {
    if (
      input.roleCode === ROLE_CODES.SUPER_ADMIN &&
      !actor.roleCodes.includes(ROLE_CODES.SUPER_ADMIN)
    ) {
      await this.audit.log({
        actorUserId: actor.userId,
        actorEmail: actor.email,
        actorRole: actor.roleCodes.join(','),
        action: 'STAFF_PRIVILEGE_ESCALATION_DENIED',
        resource: RESOURCES.STAFF,
        status: 'DENIED',
        ...meta,
        metadata: { attemptedRoleCode: input.roleCode },
      });
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'Only SUPER_ADMIN may provision a SUPER_ADMIN staff account',
      });
    }

    // Never accept a default/admin-chosen password: issue unguessable sentinel + expiring 24h invite token
    const sentinelPasswordHash = await argon2.hash(
      this.crypto.randomToken(48),
      ARGON2ID_HASH_OPTIONS,
    );
    const rawInviteToken = this.crypto.randomToken(32);
    const inviteTokenHash = this.crypto.sha256(rawInviteToken);
    const inviteExpiresAt = new Date(Date.now() + 24 * 60 * 60_000);

    const res = await this.staffRepo.createStaff(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      {
        email: input.email,
        firstName: input.firstName,
        lastName: input.lastName,
        phone: input.phone,
        roleCode: input.roleCode,
        employeeCode: input.employeeCode,
        department: input.department,
        designation: input.designation,
        joiningDate: input.joiningDate,
        qualification: input.qualification,
        sentinelPasswordHash,
        inviteTokenHash,
        inviteExpiresAt,
        govIdEncrypted: input.govId ? this.crypto.encryptField(input.govId) : undefined,
        bankAccountEncrypted: input.bankAccount
          ? this.crypto.encryptField(input.bankAccount)
          : undefined,
        salaryEncrypted:
          input.monthlySalary !== undefined
            ? this.crypto.encryptField(String(input.monthlySalary))
            : undefined,
      },
    );

    if ('conflict' in res) {
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT,
        message:
          res.conflict === 'EMAIL_EXISTS'
            ? 'Email already exists'
            : 'Employee code already exists',
      });
    }
    if ('missingRole' in res) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Role not found' });
    }

    const inviteUrl = `${this.webOrigin}/en/accept-invite?token=${rawInviteToken}`;
    await this.mail.sendMail({
      to: res.staff.user.email,
      subject: 'Your School Management System Account Invitation',
      text: `Hello ${res.staff.user.firstName}, activate your account within 24 hours at: ${inviteUrl}${
        res.mfaRequired ? ' (Mandatory MFA setup required upon first sign-in.)' : ''
      }`,
    });

    await this.notificationsQueue
      .add('staff-invite-dispatched', {
        staffId: res.staff.id,
        mfaEnrollmentRequired: res.mfaRequired,
      })
      .catch(() => undefined);

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'STAFF_CREATED',
      resource: RESOURCES.STAFF,
      resourceId: res.staff.id,
      status: 'SUCCESS',
      ...meta,
      metadata: {
        employeeCode: res.staff.employeeCode,
        roleCode: input.roleCode,
        inviteExpiresAt: inviteExpiresAt.toISOString(),
        mfaEnrollmentRequired: res.mfaRequired,
      },
    });

    return {
      ...this.toSafeStaffDto(res.staff),
      inviteSent: true,
      inviteExpiresAt,
      mfaEnrollmentRequired: res.mfaRequired,
    };
  }

  async updateStaff(
    actor: AuthenticatedUser,
    id: string,
    input: UpdateStaffInput,
    meta: StaffRequestMeta,
  ) {
    const res = await this.staffRepo.updateStaff(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      id,
      {
        ...input,
        govIdEncrypted: input.govId ? this.crypto.encryptField(input.govId) : undefined,
        bankAccountEncrypted: input.bankAccount
          ? this.crypto.encryptField(input.bankAccount)
          : undefined,
        salaryEncrypted:
          input.monthlySalary !== undefined
            ? this.crypto.encryptField(String(input.monthlySalary))
            : undefined,
      },
    );
    if (!res) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Staff member not found' });
    }

    if (res.revokedSessionIds.length > 0) {
      await this.revokeSessionsInRedis(res.revokedSessionIds);
    }

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: input.status === 'RESIGNED' ? 'STAFF_OFFBOARDED' : 'STAFF_UPDATED',
      resource: RESOURCES.STAFF,
      resourceId: id,
      status: 'SUCCESS',
      ...meta,
      metadata: {
        updatedFields: Object.keys(input).filter(
          (k) => !['govId', 'bankAccount', 'monthlySalary'].includes(k),
        ),
        revokedSessions: res.revokedSessionIds.length,
        flaggedAssignments: res.flaggedAssignments,
      },
    });

    return {
      ...this.toSafeStaffDto(res.staff),
      flaggedAssignments: res.flaggedAssignments,
    };
  }

  async offboardStaff(
    actor: AuthenticatedUser,
    id: string,
    reason: string,
    meta: StaffRequestMeta,
  ) {
    const res = await this.staffRepo.offboardStaff(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      id,
      false,
    );
    if (!res) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Staff member not found' });
    }

    await this.revokeSessionsInRedis(res.revokedSessionIds);
    await this.notificationsQueue
      .add('staff-offboarded-reassignment-alert', {
        staffId: id,
        homeroomCount: res.flaggedAssignments.homeroomSectionIds.length,
        subjectAssignmentCount: res.flaggedAssignments.subjectAssignmentIds.length,
      })
      .catch(() => undefined);

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'STAFF_OFFBOARDED',
      resource: RESOURCES.STAFF,
      resourceId: id,
      status: 'SUCCESS',
      ...meta,
      metadata: {
        reason,
        revokedSessions: res.revokedSessionIds.length,
        flaggedAssignments: res.flaggedAssignments,
      },
    });

    return {
      ...this.toSafeStaffDto(res.staff),
      flaggedAssignments: res.flaggedAssignments,
      revokedSessions: res.revokedSessionIds.length,
    };
  }

  async deleteStaff(actor: AuthenticatedUser, id: string, meta: StaffRequestMeta) {
    const deleted = await this.staffRepo.offboardStaff(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      id,
      true,
    );
    if (!deleted) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Staff member not found' });
    }
    await this.revokeSessionsInRedis(deleted.revokedSessionIds);
    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'STAFF_DELETED',
      resource: RESOURCES.STAFF,
      resourceId: id,
      status: 'SUCCESS',
      ...meta,
      metadata: {
        revokedSessions: deleted.revokedSessionIds.length,
        flaggedAssignments: deleted.flaggedAssignments,
      },
    });
    return { deleted: true, id, flaggedAssignments: deleted.flaggedAssignments };
  }

  async exportStaffCsv(actor: AuthenticatedUser, meta: StaffRequestMeta): Promise<string> {
    const result = await this.staffRepo.listStaff(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      { page: 1, limit: 1000, ownOnly: false },
    );

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'STAFF_DIRECTORY_EXPORTED',
      resource: RESOURCES.STAFF,
      status: 'SUCCESS',
      ...meta,
      metadata: { count: result.items.length },
    });

    return toCsvString(
      ['employeeCode', 'firstName', 'lastName', 'email', 'department', 'designation', 'status', 'joiningDate'],
      result.items.map((item) => [
        item.employeeCode,
        item.user.firstName,
        item.user.lastName,
        item.user.email,
        item.department,
        item.designation,
        item.status,
        item.joiningDate.toISOString().slice(0, 10),
      ]),
    );
  }

  private async revokeSessionsInRedis(sessionIds: string[]): Promise<void> {
    if (sessionIds.length === 0) return;
    const client = this.redis.getClient();
    await Promise.all(
      sessionIds.map((sid) =>
        client.set(`revoked:session:${sid}`, '1', 'EX', this.refreshTtlSeconds),
      ),
    );
  }

  private resolveStaffScope(actor: AuthenticatedUser, action: 'read'): Scope {
    const matching = actor.permissions.filter(
      (p) => p.resource === RESOURCES.STAFF && p.action === action,
    );
    if (matching.length === 0) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'Missing staff:read permission',
      });
    }
    return matching.some((p) => p.scope === SCOPES.ALL) ? SCOPES.ALL : SCOPES.OWN;
  }

  private toSafeStaffDto(staff: {
    id: string;
    employeeCode: string;
    userId: string;
    department: string | null;
    designation: string;
    joiningDate: Date;
    qualification: string | null;
    status: string;
    user: {
      email: string;
      firstName: string;
      lastName: string;
      phone: string | null;
      status: string;
      userRoles: { role: { code: string; name: string } }[];
    };
    homeroomSections?: Array<{
      id: string;
      name: string;
      reassignmentRequired?: boolean;
      gradeLevel: { name: string };
    }>;
    classSubjectAssignments?: Array<{
      id: string;
      reassignmentRequired?: boolean;
      subject: { code: string; name: string };
      classSection: { name: string; gradeLevel: { name: string } };
    }>;
  }) {
    return {
      id: staff.id,
      employeeCode: staff.employeeCode,
      userId: staff.userId,
      firstName: staff.user.firstName,
      lastName: staff.user.lastName,
      email: staff.user.email,
      phone: staff.user.phone,
      department: staff.department,
      designation: staff.designation,
      joiningDate: staff.joiningDate,
      qualification: staff.qualification,
      status: staff.status,
      userStatus: staff.user.status,
      roles: staff.user.userRoles.map((ur) => ur.role.code),
      homeroomSections: staff.homeroomSections ?? [],
      subjectAssignments: staff.classSubjectAssignments ?? [],
    };
  }
}
