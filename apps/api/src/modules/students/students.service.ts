import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  ACTIONS,
  ERROR_CODES,
  RESOURCES,
  ROLE_CODES,
  SCOPES,
  type CreateStudentInput,
  type PresignDocumentUploadInput,
  type RecordParentalConsentInput,
  type Scope,
  type UpdateStudentInput,
} from '@sms/shared';
import { randomUUID } from 'crypto';
import { CryptoService } from '../../common/crypto/crypto.service';
import type { AuthenticatedUser } from '../../common/decorators/auth.decorators';
import { StorageService } from '../../common/storage/storage.service';
import { AuditService } from '../audit/audit.service';
import { StudentsRepository } from './students.repository';

@Injectable()
export class StudentsService {
  constructor(
    private readonly studentsRepo: StudentsRepository,
    private readonly crypto: CryptoService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
  ) {}

  async listStudents(
    actor: AuthenticatedUser,
    query: { page: number; limit: number; search?: string },
  ) {
    const scope = this.resolveScope(actor, RESOURCES.STUDENTS, ACTIONS.READ);
    const scopeWhere = this.buildScopeWhere(actor, scope);
    const result = await this.studentsRepo.listStudents(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      { ...query, scopeWhere },
    );

    const canSeeHealthAlert = this.canReadHealthAlert(actor);
    return {
      ...result,
      items: result.items.map((s) => ({
        id: s.id,
        admissionNumber: s.admissionNumber,
        firstName: s.firstName,
        lastName: s.lastName,
        dob: s.dob,
        gender: s.gender,
        bloodGroup: s.bloodGroup,
        healthAlert: canSeeHealthAlert ? s.healthAlert : undefined,
        status: s.status,
        enrollments: s.enrollments.map((e) => ({
          id: e.id,
          rollNumber: e.rollNumber,
          classSectionId: e.classSectionId,
          className: `${e.classSection.gradeLevel.name} - ${e.classSection.name}`,
        })),
      })),
    };
  }

  async getStudent(actor: AuthenticatedUser, id: string) {
    const scope = this.resolveScope(actor, RESOURCES.STUDENTS, ACTIONS.READ);
    const scopeWhere = this.buildScopeWhere(actor, scope);
    const student = await this.studentsRepo.findById(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      id,
      scopeWhere,
    );
    if (!student) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Student not found' });
    }

    const canSeeHealthAlert = this.canReadHealthAlert(actor);
    return {
      id: student.id,
      admissionNumber: student.admissionNumber,
      firstName: student.firstName,
      lastName: student.lastName,
      dob: student.dob,
      gender: student.gender,
      bloodGroup: student.bloodGroup,
      healthAlert: canSeeHealthAlert ? student.healthAlert : undefined,
      address: student.address,
      status: student.status,
      enrollments: student.enrollments.map((e) => ({
        id: e.id,
        rollNumber: e.rollNumber,
        status: e.status,
        classSectionId: e.classSectionId,
        className: `${e.classSection.gradeLevel.name} - ${e.classSection.name}`,
        academicYear: e.classSection.academicYear.name,
      })),
      guardians: student.guardians.map((sg) => ({
        id: sg.guardian.id,
        firstName: sg.guardian.firstName,
        lastName: sg.guardian.lastName,
        phone: sg.guardian.phone,
        email: sg.guardian.email,
        relationship: sg.relationship,
        isPrimary: sg.isPrimary,
      })),
      parentalConsents: student.parentalConsents,
      documents: student.documents,
    };
  }

  async getStudentSensitive(
    actor: AuthenticatedUser,
    id: string,
    meta: { ipAddress?: string; userAgent?: string; requestId?: string; justification?: string },
  ) {
    const scope = this.resolveScope(actor, RESOURCES.STUDENTS_SENSITIVE, ACTIONS.READ);
    const isSuperAdminBreakGlass = actor.roleCodes.includes(ROLE_CODES.SUPER_ADMIN);
    if (isSuperAdminBreakGlass && (meta.justification?.trim().length ?? 0) < 10) {
      await this.audit.log({
        actorUserId: actor.userId,
        actorEmail: actor.email,
        actorRole: actor.roleCodes.join(','),
        action: 'SUPER_ADMIN_BREAK_GLASS_REJECTED',
        resource: RESOURCES.STUDENTS_SENSITIVE,
        resourceId: id,
        status: 'DENIED',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        requestId: meta.requestId,
      });
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Break-glass Super Admin sensitive student access requires a justification (min 10 chars)',
      });
    }

    const scopeWhere = this.buildScopeWhere(actor, scope);
    const student = await this.studentsRepo.findById(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      id,
      scopeWhere,
    );
    if (!student) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Student not found' });
    }

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: isSuperAdminBreakGlass ? 'SUPER_ADMIN_SENSITIVE_DATA_ACCESS' : 'SENSITIVE_DATA_ACCESS',
      resource: RESOURCES.STUDENTS_SENSITIVE,
      resourceId: id,
      status: 'SUCCESS',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
      ...(isSuperAdminBreakGlass ? { metadata: { justification: meta.justification?.trim() } } : {}),
    });

    return {
      id: student.id,
      admissionNumber: student.admissionNumber,
      govId: student.govIdEncrypted ? this.crypto.decryptField(student.govIdEncrypted) : null,
      medicalNotes: student.medicalNotesEncrypted
        ? this.crypto.decryptField(student.medicalNotesEncrypted)
        : null,
      documents: student.documents,
    };
  }

  async createStudent(
    actor: AuthenticatedUser,
    input: CreateStudentInput,
    meta: { ipAddress?: string; userAgent?: string; requestId?: string },
  ) {
    const created = await this.studentsRepo.createStudentWithEnrollment(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      {
        admissionNumber: input.admissionNumber,
        firstName: input.firstName,
        lastName: input.lastName,
        dob: new Date(input.dob),
        gender: input.gender,
        bloodGroup: input.bloodGroup,
        healthAlert: input.healthAlert,
        govIdEncrypted: input.govId ? this.crypto.encryptField(input.govId) : undefined,
        govIdHmac: input.govId ? this.crypto.blindIndex(input.govId) : undefined,
        medicalNotesEncrypted: input.medicalNotes
          ? this.crypto.encryptField(input.medicalNotes)
          : undefined,
        address: input.address,
        classSectionId: input.classSectionId,
        rollNumber: input.rollNumber,
        guardian: input.guardian
          ? {
              firstName: input.guardian.firstName,
              lastName: input.guardian.lastName,
              phone: input.guardian.phone,
              email: input.guardian.email,
              relationship: input.guardian.relationship,
              consentVersion: input.guardian.parentalConsent?.consentVersion,
              verifiedMethod: input.guardian.parentalConsent?.verifiedMethod,
              ipAddress: meta.ipAddress,
            }
          : undefined,
      },
    );

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'STUDENT_CREATED',
      resource: RESOURCES.STUDENTS,
      resourceId: created.id,
      status: 'SUCCESS',
      ...meta,
    });

    return {
      id: created.id,
      admissionNumber: created.admissionNumber,
      firstName: created.firstName,
      lastName: created.lastName,
      status: created.status,
    };
  }

  async updateStudent(
    actor: AuthenticatedUser,
    id: string,
    input: UpdateStudentInput,
    meta: { ipAddress?: string; userAgent?: string; requestId?: string },
  ) {
    const scope = this.resolveScope(actor, RESOURCES.STUDENTS, ACTIONS.UPDATE);
    const scopeWhere = this.buildScopeWhere(actor, scope);

    const updated = await this.studentsRepo.updateStudent(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      id,
      {
        ...(input.firstName !== undefined ? { firstName: input.firstName } : {}),
        ...(input.lastName !== undefined ? { lastName: input.lastName } : {}),
        ...(input.dob !== undefined ? { dob: new Date(input.dob) } : {}),
        ...(input.gender !== undefined ? { gender: input.gender } : {}),
        ...(input.bloodGroup !== undefined ? { bloodGroup: input.bloodGroup } : {}),
        ...(input.healthAlert !== undefined ? { healthAlert: input.healthAlert } : {}),
        ...(input.address !== undefined ? { address: input.address } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.govId !== undefined
          ? {
              govIdEncrypted: this.crypto.encryptField(input.govId),
              govIdHmac: this.crypto.blindIndex(input.govId),
            }
          : {}),
        ...(input.medicalNotes !== undefined
          ? { medicalNotesEncrypted: this.crypto.encryptField(input.medicalNotes) }
          : {}),
      },
      scopeWhere,
    );

    if (!updated) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Student not found' });
    }

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'STUDENT_UPDATED',
      resource: RESOURCES.STUDENTS,
      resourceId: id,
      status: 'SUCCESS',
      ...meta,
    });

    return { id: updated.id, status: updated.status, healthAlert: updated.healthAlert };
  }

  async deleteStudent(
    actor: AuthenticatedUser,
    id: string,
    meta: { ipAddress?: string; userAgent?: string; requestId?: string },
  ) {
    const deleted = await this.studentsRepo.softDeleteStudent(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      id,
    );
    if (!deleted) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Student not found' });
    }
    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'STUDENT_SOFT_DELETED',
      resource: RESOURCES.STUDENTS,
      resourceId: id,
      status: 'SUCCESS',
      ...meta,
    });
    return { id: deleted.id, status: deleted.status };
  }

  async recordParentalConsent(
    actor: AuthenticatedUser,
    studentId: string,
    input: RecordParentalConsentInput,
    meta: { ipAddress?: string; userAgent?: string; requestId?: string },
  ) {
    const consent = await this.studentsRepo.addParentalConsent(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      {
        studentId,
        guardianId: input.guardianId,
        purpose: input.purpose,
        consentVersion: input.consentVersion,
        verifiedMethod: input.verifiedMethod,
        ipAddress: meta.ipAddress,
      },
    );
    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'PARENTAL_CONSENT_RECORDED',
      resource: RESOURCES.PRIVACY_DSAR,
      resourceId: consent.id,
      status: 'SUCCESS',
      ...meta,
      metadata: { studentId, purpose: input.purpose },
    });
    return consent;
  }

  async presignDocumentUpload(
    actor: AuthenticatedUser,
    studentId: string,
    input: PresignDocumentUploadInput,
  ) {
    const safeName = input.fileName.replace(/[^a-zA-Z0-9._-]/g, '_');
    const objectKey = `students/${studentId}/${randomUUID()}-${safeName}`;
    const doc = await this.studentsRepo.createDocumentMetadata(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      {
        studentId,
        type: input.type,
        fileName: input.fileName,
        mimeType: input.mimeType,
        sizeBytes: input.sizeBytes,
        objectKey,
        uploadedById: actor.userId,
      },
    );
    const uploadUrl = await this.storage.getPresignedUploadUrl(
      objectKey,
      input.mimeType,
      input.sizeBytes,
    );
    return { documentId: doc.id, objectKey, uploadUrl };
  }

  async getDocumentDownloadUrl(actor: AuthenticatedUser, studentId: string, docId: string) {
    const scope = this.resolveScope(actor, RESOURCES.STUDENTS_SENSITIVE, ACTIONS.READ);
    const scopeWhere = this.buildScopeWhere(actor, scope);
    const student = await this.studentsRepo.findById(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      studentId,
      scopeWhere,
    );
    if (!student) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Student not found' });
    }
    const doc = await this.studentsRepo.findDocument(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      studentId,
      docId,
    );
    if (!doc) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Document not found' });
    }
    const downloadUrl = await this.storage.getPresignedDownloadUrl(doc.objectKey);
    return { documentId: doc.id, fileName: doc.fileName, downloadUrl };
  }

  listClassSections(actor: AuthenticatedUser) {
    const privilegedRoles = new Set<string>([
      ROLE_CODES.PRINCIPAL,
      ROLE_CODES.ACADEMIC_COORDINATOR,
      ROLE_CODES.ADMISSIONS,
      ROLE_CODES.SUPER_ADMIN,
    ]);
    const isTeacherOnly =
      actor.roleCodes.includes(ROLE_CODES.TEACHER) &&
      !actor.roleCodes.some((r) => privilegedRoles.has(r));
    return this.studentsRepo.listClassSections(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      actor.staffProfileId,
      isTeacherOnly,
    );
  }

  private resolveScope(actor: AuthenticatedUser, resource: string, action: string): Scope {
    const matching = actor.permissions.filter((p) => p.resource === resource && p.action === action);
    if (matching.length === 0) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: `Missing permission ${resource}:${action}`,
      });
    }
    if (matching.some((m) => m.scope === SCOPES.ALL)) return SCOPES.ALL;
    if (matching.some((m) => m.scope === SCOPES.OWN_CLASSES)) return SCOPES.OWN_CLASSES;
    if (matching.some((m) => m.scope === SCOPES.OWN_CHILDREN)) return SCOPES.OWN_CHILDREN;
    return SCOPES.OWN;
  }

  private buildScopeWhere(actor: AuthenticatedUser, scope: Scope): Prisma.StudentWhereInput {
    switch (scope) {
      case SCOPES.ALL:
        return {};
      case SCOPES.OWN_CLASSES:
        return {
          enrollments: {
            some: {
              deletedAt: null,
              status: 'ACTIVE',
              classSection: {
                OR: [
                  { classTeacherId: actor.staffProfileId ?? '__none__' },
                  {
                    subjectTeachers: {
                      some: { staffProfileId: actor.staffProfileId ?? '__none__', deletedAt: null },
                    },
                  },
                ],
              },
            },
          },
        };
      case SCOPES.OWN_CHILDREN:
        return {
          guardians: {
            some: {
              deletedAt: null,
              guardian: { userId: actor.userId },
            },
          },
        };
      case SCOPES.OWN:
        return { userId: actor.userId };
    }
  }

  private canReadHealthAlert(actor: AuthenticatedUser): boolean {
    const allowedRoles = new Set<string>([
      ROLE_CODES.PRINCIPAL,
      ROLE_CODES.ACADEMIC_COORDINATOR,
      ROLE_CODES.TEACHER,
      ROLE_CODES.ADMISSIONS,
      ROLE_CODES.PARENT,
      ROLE_CODES.STUDENT,
    ]);
    return actor.roleCodes.some((r) => allowedRoles.has(r));
  }
}
