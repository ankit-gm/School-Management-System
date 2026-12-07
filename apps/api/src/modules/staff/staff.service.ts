import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ACTIONS,
  ERROR_CODES,
  RESOURCES,
  ROLE_CODES,
  SCOPES,
  type CreateStaffInput,
  type ListStaffQuery,
  type Scope,
  type UpdateStaffInput,
} from '@sms/shared';
import * as argon2 from 'argon2';
import { CryptoService } from '../../common/crypto/crypto.service';
import type { AuthenticatedUser } from '../../common/decorators/auth.decorators';
import { AuditService } from '../audit/audit.service';
import { StaffRepository } from './staff.repository';

export interface StaffRequestMeta {
  ipAddress?: string;
  userAgent?: string;
  requestId?: string;
}

@Injectable()
export class StaffService {
  constructor(
    private readonly staffRepo: StaffRepository,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
  ) {}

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
        message: 'Staff HR/bank PII access denied for this role',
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
      metadata: { employeeCode: staff.employeeCode },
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

    const passwordHash = await argon2.hash(input.password, { type: argon2.argon2id });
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
        passwordHash,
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

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'STAFF_CREATED',
      resource: RESOURCES.STAFF,
      resourceId: res.staff.id,
      status: 'SUCCESS',
      ...meta,
      metadata: { employeeCode: res.staff.employeeCode, roleCode: input.roleCode },
    });

    return this.toSafeStaffDto(res.staff);
  }

  async updateStaff(
    actor: AuthenticatedUser,
    id: string,
    input: UpdateStaffInput,
    meta: StaffRequestMeta,
  ) {
    const updated = await this.staffRepo.updateStaff(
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
    if (!updated) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Staff member not found' });
    }

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'STAFF_UPDATED',
      resource: RESOURCES.STAFF,
      resourceId: id,
      status: 'SUCCESS',
      ...meta,
      metadata: {
        updatedFields: Object.keys(input).filter((k) => !['govId', 'bankAccount', 'monthlySalary'].includes(k)),
      },
    });

    return this.toSafeStaffDto(updated);
  }

  async deleteStaff(actor: AuthenticatedUser, id: string, meta: StaffRequestMeta) {
    const deleted = await this.staffRepo.softDeleteStaff(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      id,
    );
    if (!deleted) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Staff member not found' });
    }
    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'STAFF_DELETED',
      resource: RESOURCES.STAFF,
      resourceId: id,
      status: 'SUCCESS',
      ...meta,
    });
    return { deleted: true, id };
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

    const escapeCell = (val: string | null | undefined) => {
      const s = val ?? '';
      const neutralized = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
      return `"${neutralized.replace(/"/g, '""')}"`;
    };

    const header = [
      'employeeCode',
      'firstName',
      'lastName',
      'email',
      'department',
      'designation',
      'status',
      'joiningDate',
    ].join(',');

    const lines = result.items.map((item) =>
      [
        escapeCell(item.employeeCode),
        escapeCell(item.user.firstName),
        escapeCell(item.user.lastName),
        escapeCell(item.user.email),
        escapeCell(item.department),
        escapeCell(item.designation),
        escapeCell(item.status),
        escapeCell(item.joiningDate.toISOString().slice(0, 10)),
      ].join(','),
    );

    return [header, ...lines].join('\n');
  }

  private resolveStaffScope(actor: AuthenticatedUser, action: 'read'): Scope {
    const matching = actor.permissions.filter(
      (p) => p.resource === RESOURCES.STAFF && (p.action === action || p.action === ACTIONS.MANAGE),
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
    homeroomSections?: Array<{ id: string; name: string; gradeLevel: { name: string } }>;
    classSubjectAssignments?: Array<{
      id: string;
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
