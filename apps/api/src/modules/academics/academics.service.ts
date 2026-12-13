import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ACTIONS,
  ERROR_CODES,
  RESOURCES,
  SCOPES,
  type AssignClassTeacherInput,
  type AssignSubjectTeacherInput,
  type CreateAcademicYearInput,
  type CreateClassSectionInput,
  type CreateGradeLevelInput,
  type CreateSubjectInput,
  type CreateSubstitutionInput,
  type CreateTermInput,
  type CreateTimetableSlotInput,
  type ListTimetableQuery,
  type PaginationQuery,
  type Scope,
  type UpdateAcademicYearInput,
  type UpdateTimetableSlotInput,
} from '@sms/shared';
import type { AuthenticatedUser } from '../../common/decorators/auth.decorators';
import { AuditService } from '../audit/audit.service';
import { AcademicsRepository } from './academics.repository';

export interface AcademicsRequestMeta {
  ipAddress?: string;
  userAgent?: string;
  requestId?: string;
}

@Injectable()
export class AcademicsService {
  constructor(
    private readonly repo: AcademicsRepository,
    private readonly audit: AuditService,
  ) {}

  listAcademicYears(query?: Partial<PaginationQuery>) {
    return this.repo.listAcademicYears(query);
  }

  async createAcademicYear(
    actor: AuthenticatedUser,
    input: CreateAcademicYearInput,
    meta: AcademicsRequestMeta,
  ) {
    if (input.endDate <= input.startDate) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Academic year endDate must be after startDate',
      });
    }
    const created = await this.repo.createAcademicYear(input);
    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'ACADEMIC_YEAR_CREATED',
      resource: RESOURCES.ACADEMIC_SETUP,
      resourceId: created.id,
      status: 'SUCCESS',
      ...meta,
      metadata: { name: created.name, isCurrent: created.isCurrent },
    });
    return created;
  }

  async updateAcademicYear(
    actor: AuthenticatedUser,
    id: string,
    input: UpdateAcademicYearInput,
    meta: AcademicsRequestMeta,
  ) {
    if (input.startDate && input.endDate && input.endDate <= input.startDate) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Academic year endDate must be after startDate',
      });
    }
    const updated = await this.repo.updateAcademicYear(id, input);
    if (!updated) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Academic year not found' });
    }
    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: input.isClosed !== undefined ? 'ACADEMIC_YEAR_LOCK_CHANGED' : 'ACADEMIC_YEAR_UPDATED',
      resource: RESOURCES.ACADEMIC_SETUP,
      resourceId: id,
      status: 'SUCCESS',
      ...meta,
      metadata: { isClosed: updated.isClosed, isCurrent: updated.isCurrent },
    });
    return updated;
  }

  listTerms(academicYearId?: string, query?: Partial<PaginationQuery>) {
    return this.repo.listTerms(academicYearId, query);
  }

  async createTerm(actor: AuthenticatedUser, input: CreateTermInput, meta: AcademicsRequestMeta) {
    if (input.endDate <= input.startDate) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Term endDate must be after startDate',
      });
    }
    const term = await this.repo.createTerm(input);
    if (!term) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Academic year not found' });
    }
    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'TERM_CREATED',
      resource: RESOURCES.ACADEMIC_SETUP,
      resourceId: term.id,
      status: 'SUCCESS',
      ...meta,
      metadata: { academicYearId: input.academicYearId, name: term.name },
    });
    return term;
  }

  listGradeLevels(query?: Partial<PaginationQuery>) {
    return this.repo.listGradeLevels(query);
  }

  async createGradeLevel(
    actor: AuthenticatedUser,
    input: CreateGradeLevelInput,
    meta: AcademicsRequestMeta,
  ) {
    const grade = await this.repo.createGradeLevel(input);
    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'GRADE_LEVEL_CREATED',
      resource: RESOURCES.ACADEMIC_SETUP,
      resourceId: grade.id,
      status: 'SUCCESS',
      ...meta,
      metadata: { code: grade.code, name: grade.name },
    });
    return grade;
  }

  listSubjects(query?: Partial<PaginationQuery>) {
    return this.repo.listSubjects(query);
  }

  async createSubject(
    actor: AuthenticatedUser,
    input: CreateSubjectInput,
    meta: AcademicsRequestMeta,
  ) {
    const subject = await this.repo.createSubject(input);
    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'SUBJECT_CREATED',
      resource: RESOURCES.ACADEMIC_SETUP,
      resourceId: subject.id,
      status: 'SUCCESS',
      ...meta,
      metadata: { code: subject.code, name: subject.name },
    });
    return subject;
  }

  listClassSections(actor: AuthenticatedUser, query?: Partial<PaginationQuery>) {
    return this.repo.listClassSections({ userId: actor.userId, roleCodes: actor.roleCodes }, query);
  }

  async createClassSection(
    actor: AuthenticatedUser,
    input: CreateClassSectionInput,
    meta: AcademicsRequestMeta,
  ) {
    const section = await this.repo.createClassSection(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      input,
    );
    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'CLASS_SECTION_CREATED',
      resource: RESOURCES.ACADEMIC_SETUP,
      resourceId: section.id,
      status: 'SUCCESS',
      ...meta,
      metadata: { name: section.name, gradeLevelId: section.gradeLevelId },
    });
    return section;
  }

  async assignClassTeacher(
    actor: AuthenticatedUser,
    classSectionId: string,
    input: AssignClassTeacherInput,
    meta: AcademicsRequestMeta,
  ) {
    const res = await this.repo.assignClassTeacher(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      classSectionId,
      input.classTeacherId,
    );
    if (!res) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Class section not found' });
    }
    if ('invalidTeacher' in res) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Staff profile is missing or inactive',
      });
    }
    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'CLASS_TEACHER_ASSIGNED',
      resource: RESOURCES.ACADEMIC_SETUP,
      resourceId: classSectionId,
      status: 'SUCCESS',
      ...meta,
      metadata: { classTeacherId: input.classTeacherId },
    });
    return res.updated;
  }

  async assignSubjectTeacher(
    actor: AuthenticatedUser,
    classSectionId: string,
    input: AssignSubjectTeacherInput,
    meta: AcademicsRequestMeta,
  ) {
    const res = await this.repo.assignSubjectTeacher(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      classSectionId,
      input.subjectId,
      input.staffProfileId,
    );
    if (!res) {
      throw new NotFoundException({
        code: ERROR_CODES.NOT_FOUND,
        message: 'Class section or subject not found',
      });
    }
    if ('invalidTeacher' in res) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Staff profile is missing or inactive',
      });
    }
    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'SUBJECT_TEACHER_ASSIGNED',
      resource: RESOURCES.ACADEMIC_SETUP,
      resourceId: res.assignment.id,
      status: 'SUCCESS',
      ...meta,
      metadata: {
        classSectionId,
        subjectId: input.subjectId,
        staffProfileId: input.staffProfileId,
      },
    });
    return res.assignment;
  }

  async listTimetableSlots(
    actor: AuthenticatedUser,
    query: ListTimetableQuery,
    meta: AcademicsRequestMeta,
  ) {
    const scope = this.resolveTimetableScope(actor);
    const rlsActor = { userId: actor.userId, roleCodes: actor.roleCodes };

    if (scope === SCOPES.OWN_CHILDREN || scope === SCOPES.OWN) {
      const allowedIds = await this.repo.getScopedClassSectionIds(
        rlsActor,
        scope === SCOPES.OWN_CHILDREN ? 'OWN_CHILDREN' : 'OWN',
      );
      if (query.classSectionId && !allowedIds.includes(query.classSectionId)) {
        await this.audit.log({
          actorUserId: actor.userId,
          actorEmail: actor.email,
          actorRole: actor.roleCodes.join(','),
          action: 'TIMETABLE_CROSS_SCOPE_DENIED',
          resource: RESOURCES.TIMETABLE,
          resourceId: query.classSectionId,
          status: 'DENIED',
          ...meta,
        });
        throw new ForbiddenException({
          code: ERROR_CODES.FORBIDDEN,
          message: 'Timetable access restricted to own enrolled class or linked children',
        });
      }
      return this.repo.listTimetableSlots(rlsActor, {
        ...query,
        allowedClassSectionIds: allowedIds,
      });
    }

    return this.repo.listTimetableSlots(rlsActor, query);
  }

  async createTimetableSlot(
    actor: AuthenticatedUser,
    input: CreateTimetableSlotInput,
    meta: AcademicsRequestMeta,
  ) {
    const res = await this.repo.createTimetableSlot(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      input,
    );
    if ('invalidReference' in res) {
      throw new NotFoundException({
        code: ERROR_CODES.NOT_FOUND,
        message: 'Class section, subject, or active teacher not found',
      });
    }
    if ('yearClosed' in res) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Cannot edit timetable for a closed academic year',
      });
    }
    if ('conflict' in res && res.conflict) {
      const conflictMessages: Record<string, string> = {
        TEACHER_CLASH: 'Teacher already has an active timetable slot during this period',
        ROOM_CLASH: 'Room is already booked by another class during this period',
        CLASS_SECTION_CLASH: 'Class section already has a scheduled subject during this period',
        SLOT_ALREADY_BOOKED: 'Timetable slot conflicts with an active class, teacher, or room booking',
      };
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT,
        message: conflictMessages[res.conflict] ?? 'Timetable conflict',
      });
    }

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'TIMETABLE_SLOT_CREATED',
      resource: RESOURCES.TIMETABLE,
      resourceId: res.slot.id,
      status: 'SUCCESS',
      ...meta,
      metadata: {
        classSectionId: input.classSectionId,
        subjectId: input.subjectId,
        teacherId: input.teacherId,
        dayOfWeek: input.dayOfWeek,
        periodNumber: input.periodNumber,
        roomNumber: res.slot.roomNumber,
      },
    });
    return res.slot;
  }

  async updateTimetableSlot(
    actor: AuthenticatedUser,
    id: string,
    input: UpdateTimetableSlotInput,
    meta: AcademicsRequestMeta,
  ) {
    const res = await this.repo.updateTimetableSlot(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      id,
      input,
    );
    if (!res) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Timetable slot not found' });
    }
    if ('yearClosed' in res) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Cannot edit timetable for a closed academic year',
      });
    }
    if ('invalidTimeRange' in res) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'endTime must be after startTime',
      });
    }
    if ('invalidReference' in res) {
      throw new NotFoundException({
        code: ERROR_CODES.NOT_FOUND,
        message: 'Active teacher not found',
      });
    }
    if ('conflict' in res) {
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT,
        message:
          res.conflict === 'TEACHER_CLASH'
            ? 'Teacher already scheduled for another class during this period'
            : res.conflict === 'ROOM_CLASH'
              ? 'Room is already booked during this period'
              : 'Class section already scheduled during this period',
      });
    }

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'TIMETABLE_SLOT_UPDATED',
      resource: RESOURCES.TIMETABLE,
      resourceId: id,
      status: 'SUCCESS',
      ...meta,
    });
    return res.slot;
  }

  async deleteTimetableSlot(
    actor: AuthenticatedUser,
    id: string,
    meta: AcademicsRequestMeta,
  ) {
    const res = await this.repo.softDeleteTimetableSlot(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      id,
    );
    if (!res) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Timetable slot not found' });
    }
    if ('yearClosed' in res) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Cannot delete timetable slot in a closed academic year',
      });
    }
    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'TIMETABLE_SLOT_DELETED',
      resource: RESOURCES.TIMETABLE,
      resourceId: id,
      status: 'SUCCESS',
      ...meta,
    });
    return { deleted: true, id };
  }

  async listSubstitutions(
    actor: AuthenticatedUser,
    date?: string,
    query?: Partial<PaginationQuery>,
  ) {
    const scope = this.resolveTimetableScope(actor);
    const rlsActor = { userId: actor.userId, roleCodes: actor.roleCodes };
    if (scope === SCOPES.OWN_CHILDREN || scope === SCOPES.OWN) {
      const allowedIds = await this.repo.getScopedClassSectionIds(
        rlsActor,
        scope === SCOPES.OWN_CHILDREN ? 'OWN_CHILDREN' : 'OWN',
      );
      return this.repo.listSubstitutions(rlsActor, { date, allowedClassSectionIds: allowedIds, ...query });
    }
    return this.repo.listSubstitutions(rlsActor, { date, ...query });
  }

  async createSubstitution(
    actor: AuthenticatedUser,
    input: CreateSubstitutionInput,
    meta: AcademicsRequestMeta,
  ) {
    const res = await this.repo.createSubstitution(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      input,
    );
    if ('invalidReference' in res) {
      throw new NotFoundException({
        code: ERROR_CODES.NOT_FOUND,
        message: 'Timetable slot or active substitute teacher not found',
      });
    }
    if ('yearClosed' in res) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Cannot create substitution for a closed academic year',
      });
    }
    if ('sameTeacher' in res) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Substitute teacher must differ from the regular slot teacher',
      });
    }
    if ('conflict' in res) {
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT,
        message:
          res.conflict === 'SUBSTITUTE_TEACHER_BUSY'
            ? 'Substitute teacher already has a class or substitution during this period'
            : 'An active substitution already exists for this timetable slot on that date',
      });
    }

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'TIMETABLE_SUBSTITUTION_CREATED',
      resource: RESOURCES.TIMETABLE,
      resourceId: res.substitution.id,
      status: 'SUCCESS',
      ...meta,
      metadata: {
        timetableSlotId: input.timetableSlotId,
        date: input.date,
        substituteTeacherId: input.substituteTeacherId,
        reason: input.reason,
      },
    });
    return res.substitution;
  }

  async cancelSubstitution(
    actor: AuthenticatedUser,
    id: string,
    meta: AcademicsRequestMeta,
  ) {
    const res = await this.repo.cancelSubstitution(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      id,
    );
    if (!res) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Substitution not found' });
    }
    if ('yearClosed' in res) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Cannot modify substitutions in a closed academic year',
      });
    }
    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'TIMETABLE_SUBSTITUTION_CANCELLED',
      resource: RESOURCES.TIMETABLE,
      resourceId: id,
      status: 'SUCCESS',
      ...meta,
    });
    return res.updated;
  }

  private resolveTimetableScope(actor: AuthenticatedUser): Scope {
    const matching = actor.permissions.filter(
      (p) => p.resource === RESOURCES.TIMETABLE && p.action === ACTIONS.READ,
    );
    if (matching.length === 0) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'Missing timetable:read permission',
      });
    }
    const order: Scope[] = [SCOPES.ALL, SCOPES.OWN_CLASSES, SCOPES.OWN_CHILDREN, SCOPES.OWN];
    for (const candidate of order) {
      if (matching.some((p) => p.scope === candidate)) return candidate;
    }
    return SCOPES.OWN;
  }
}
