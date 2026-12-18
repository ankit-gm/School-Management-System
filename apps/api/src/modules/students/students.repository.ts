import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService, type RlsActorContext } from '../../common/prisma/prisma.service';

@Injectable()
export class StudentsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async listStudents(
    actor: RlsActorContext,
    params: {
      page: number;
      limit: number;
      search?: string;
      scopeWhere: Prisma.StudentWhereInput;
    },
  ) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const where: Prisma.StudentWhereInput = {
        AND: [
          params.scopeWhere,
          {
            deletedAt: null,
            ...(params.search
              ? {
                  OR: [
                    { firstName: { contains: params.search, mode: 'insensitive' } },
                    { lastName: { contains: params.search, mode: 'insensitive' } },
                    { admissionNumber: { contains: params.search, mode: 'insensitive' } },
                  ],
                }
              : {}),
          },
        ],
      };

      const [items, total] = await Promise.all([
        tx.student.findMany({
          where,
          orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
          skip: (params.page - 1) * params.limit,
          take: params.limit,
          include: {
            enrollments: {
              where: { deletedAt: null, status: 'ACTIVE' },
              include: {
                classSection: { include: { gradeLevel: true } },
              },
            },
          },
        }),
        tx.student.count({ where }),
      ]);

      return { items, total, page: params.page, limit: params.limit };
    });
  }

  async findById(actor: RlsActorContext, id: string, scopeWhere: Prisma.StudentWhereInput) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      return tx.student.findFirst({
        where: { AND: [scopeWhere, { id, deletedAt: null }] },
        include: {
          enrollments: {
            where: { deletedAt: null },
            include: { classSection: { include: { gradeLevel: true, academicYear: true } } },
          },
          guardians: {
            where: { deletedAt: null },
            include: { guardian: true },
          },
          parentalConsents: {
            orderBy: { grantedAt: 'desc' },
          },
          documents: {
            where: { deletedAt: null },
            orderBy: { createdAt: 'desc' },
          },
        },
      });
    });
  }

  async createStudentWithEnrollment(
    actor: RlsActorContext,
    data: {
      admissionNumber: string;
      firstName: string;
      lastName: string;
      dob: Date;
      gender: 'MALE' | 'FEMALE' | 'OTHER' | 'PREFER_NOT_TO_SAY';
      bloodGroup?: string;
      healthAlert?: string;
      govIdEncrypted?: string;
      govIdHmac?: string;
      medicalNotesEncrypted?: string;
      address?: string;
      classSectionId: string;
      rollNumber?: number;
      guardian?: {
        firstName: string;
        lastName: string;
        phone: string;
        email?: string;
        relationship: 'MOTHER' | 'FATHER' | 'GUARDIAN';
        consentVersion?: string;
        verifiedMethod?: 'SIGNED_FORM' | 'OTP_VERIFIED' | 'DIGILOCKER';
        ipAddress?: string;
      };
    },
  ) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const classSection = await tx.classSection.findFirstOrThrow({
        where: { id: data.classSectionId, deletedAt: null },
      });

      const student = await tx.student.create({
        data: {
          admissionNumber: data.admissionNumber,
          firstName: data.firstName,
          lastName: data.lastName,
          dob: data.dob,
          gender: data.gender,
          bloodGroup: data.bloodGroup,
          healthAlert: data.healthAlert,
          govIdEncrypted: data.govIdEncrypted,
          govIdHmac: data.govIdHmac,
          medicalNotesEncrypted: data.medicalNotesEncrypted,
          address: data.address,
        },
      });

      await tx.studentEnrollment.create({
        data: {
          studentId: student.id,
          academicYearId: classSection.academicYearId,
          classSectionId: classSection.id,
          rollNumber: data.rollNumber,
        },
      });

      if (data.guardian) {
        const guardian = await tx.guardian.create({
          data: {
            firstName: data.guardian.firstName,
            lastName: data.guardian.lastName,
            phone: data.guardian.phone,
            email: data.guardian.email,
          },
        });
        await tx.studentGuardian.create({
          data: {
            studentId: student.id,
            guardianId: guardian.id,
            relationship: data.guardian.relationship,
            isPrimary: true,
          },
        });
        if (data.guardian.consentVersion && data.guardian.verifiedMethod) {
          await tx.parentalConsent.create({
            data: {
              studentId: student.id,
              guardianId: guardian.id,
              purpose: 'CORE_EDUCATION',
              consentVersion: data.guardian.consentVersion,
              verifiedMethod: data.guardian.verifiedMethod,
              ipAddress: data.guardian.ipAddress,
            },
          });
        }
      }

      return student;
    });
  }

  async updateStudent(
    actor: RlsActorContext,
    id: string,
    data: Prisma.StudentUpdateInput,
    scopeWhere: Prisma.StudentWhereInput,
  ) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const existing = await tx.student.findFirst({ where: { AND: [scopeWhere, { id, deletedAt: null }] } });
      if (!existing) return null;
      return tx.student.update({ where: { id }, data });
    });
  }

  async softDeleteStudent(actor: RlsActorContext, id: string) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const existing = await tx.student.findFirst({ where: { id, deletedAt: null } });
      if (!existing) return null;
      return tx.student.update({
        where: { id },
        data: { deletedAt: new Date(), status: 'WITHDRAWN' },
      });
    });
  }

  async addParentalConsent(
    actor: RlsActorContext,
    data: {
      studentId: string;
      guardianId: string;
      purpose: 'CORE_EDUCATION' | 'HEALTH_EMERGENCY' | 'MEDIA_COMMUNICATION';
      consentVersion: string;
      verifiedMethod: 'SIGNED_FORM' | 'OTP_VERIFIED' | 'DIGILOCKER';
      ipAddress?: string;
    },
  ) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      return tx.parentalConsent.create({ data });
    });
  }

  async createDocumentMetadata(
    actor: RlsActorContext,
    data: {
      studentId: string;
      type: 'BIRTH_CERT' | 'TRANSFER_CERT' | 'ID_PROOF' | 'MEDICAL' | 'OTHER';
      fileName: string;
      mimeType: string;
      sizeBytes: number;
      objectKey: string;
      uploadedById: string;
    },
  ) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      return tx.studentDocument.create({ data });
    });
  }

  async findDocument(actor: RlsActorContext, studentId: string, docId: string) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      return tx.studentDocument.findFirst({
        where: { id: docId, studentId, deletedAt: null },
      });
    });
  }

  async listClassSections(actor: RlsActorContext, staffProfileId?: string, teacherOnly = false) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      return tx.classSection.findMany({
        where: {
          deletedAt: null,
          ...(teacherOnly && staffProfileId
            ? {
                OR: [
                  { classTeacherId: staffProfileId },
                  { subjectTeachers: { some: { staffProfileId, deletedAt: null } } },
                ],
              }
            : {}),
        },
        orderBy: [{ gradeLevel: { sortOrder: 'asc' } }, { name: 'asc' }],
        include: {
          gradeLevel: true,
          academicYear: true,
          classTeacher: { include: { user: { select: { firstName: true, lastName: true } } } },
        },
      });
    });
  }
}
