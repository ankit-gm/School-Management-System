import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  resolvePaginationParams,
  type AdmissionUploadInput,
  type ConvertApplicationInput,
  type CreateApplicationInput,
  type PaginationQuery,
  type PublicEnquiryInput,
  type ReviewApplicationInput,
} from '@sms/shared';
import { randomUUID } from 'crypto';
import { PrismaService, type RlsActorContext } from '../../common/prisma/prisma.service';

@Injectable()
export class AdmissionsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async listPublicIntakeOptions() {
    const publicActor: RlsActorContext = {
      userId: '00000000-0000-0000-0000-000000000000',
      roleCodes: ['PUBLIC_ADMISSIONS_INTAKE'],
    };

    return this.prisma.withRlsContext(publicActor, async (tx) => {
      const [academicYears, gradeLevels] = await Promise.all([
        tx.academicYear.findMany({
          where: { deletedAt: null, isClosed: false },
          orderBy: { startDate: 'desc' },
          select: { id: true, name: true, isCurrent: true },
        }),
        tx.gradeLevel.findMany({
          where: { deletedAt: null },
          orderBy: { sortOrder: 'asc' },
          select: { id: true, code: true, name: true },
        }),
      ]);
      return { academicYears, gradeLevels };
    });
  }

  async createPublicEnquiry(params: {
    input: PublicEnquiryInput;
    enquiryNumber: string;
    ipAddress?: string;
    consentVerifiedAt: Date;
  }): Promise<{ ok: true; referenceNumber: string } | { invalidGradeOrYear: true }> {
    const publicActor: RlsActorContext = {
      userId: '00000000-0000-0000-0000-000000000000',
      roleCodes: ['PUBLIC_ADMISSIONS_INTAKE'],
    };

    return this.prisma.withRlsContext(publicActor, async (tx) => {
      const [year, grade] = await Promise.all([
        tx.academicYear.findFirst({
          where: { id: params.input.academicYearId, deletedAt: null },
          select: { id: true },
        }),
        tx.gradeLevel.findFirst({
          where: { id: params.input.targetGradeId, deletedAt: null },
          select: { id: true },
        }),
      ]);
      if (!year || !grade) {
        return { invalidGradeOrYear: true as const };
      }

      const id = randomUUID();
      const now = new Date();
      // PUBLIC_ADMISSIONS_INTAKE intentionally holds INSERT-only permission without SELECT on admission_enquiries
      await tx.$executeRaw`
        INSERT INTO "admission_enquiries" (
          "id", "enquiryNumber", "applicantName", "guardianName", "guardianPhone",
          "guardianEmail", "targetGradeId", "academicYearId", "source", "status",
          "notes", "consentGranted", "consentVersion", "consentVerifiedMethod",
          "consentVerifiedAt", "consentIpAddress", "consentRecordedAt",
          "createdAt", "updatedAt"
        ) VALUES (
          ${id}, ${params.enquiryNumber}, ${params.input.applicantName}, ${params.input.guardianName},
          ${params.input.guardianPhone}, ${params.input.guardianEmail ?? null},
          ${params.input.targetGradeId}, ${params.input.academicYearId}, ${params.input.source},
          'NEW'::"EnquiryStatus", ${params.input.notes ?? null}, true, ${params.input.consentVersion},
          'OTP_VERIFIED'::"ConsentVerificationMethod", ${params.consentVerifiedAt},
          ${params.ipAddress ?? null}, ${now}, ${now}, ${now}
        )
      `;

      return { ok: true as const, referenceNumber: params.enquiryNumber };
    });
  }

  async lookupPublicEnquiryStatus(referenceNumber: string, guardianContact: string) {
    const lookupActor: RlsActorContext = {
      userId: '00000000-0000-0000-0000-000000000000',
      roleCodes: ['PUBLIC_STATUS_LOOKUP'],
    };

    return this.prisma.withRlsContext(lookupActor, async (tx) => {
      const normalizedRef = referenceNumber.trim().toUpperCase();
      const normalizedContact = guardianContact.trim().toLowerCase();
      await tx.$executeRaw`SELECT set_config('app.lookup_ref', ${normalizedRef}, true)`;
      await tx.$executeRaw`SELECT set_config('app.lookup_contact', ${normalizedContact}, true)`;

      const row = await tx.admissionEnquiry.findFirst({
        where: {
          enquiryNumber: normalizedRef,
          deletedAt: null,
        },
        select: {
          enquiryNumber: true,
          status: true,
          createdAt: true,
          updatedAt: true,
        },
      });
      return row;
    });
  }

  listEnquiries(actor: RlsActorContext, pagination?: Partial<PaginationQuery>) {
    const { take, skip } = resolvePaginationParams(pagination, 50, 100);
    return this.prisma.withRlsContext(actor, (tx) =>
      tx.admissionEnquiry.findMany({
        where: { deletedAt: null },
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        include: {
          targetGrade: { select: { id: true, name: true } },
          academicYear: { select: { id: true, name: true } },
        },
      }),
    );
  }

  async updateEnquiryStatus(
    actor: RlsActorContext,
    id: string,
    status: 'NEW' | 'CONTACTED' | 'CONVERTED' | 'CLOSED',
  ) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const existing = await tx.admissionEnquiry.findFirst({ where: { id, deletedAt: null } });
      if (!existing) return null;
      return tx.admissionEnquiry.update({ where: { id }, data: { status } });
    });
  }

  listApplications(actor: RlsActorContext, pagination?: Partial<PaginationQuery>) {
    const { take, skip } = resolvePaginationParams(pagination, 50, 100);
    return this.prisma.withRlsContext(actor, (tx) =>
      tx.admissionApplication.findMany({
        where: { deletedAt: null },
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        include: {
          targetGrade: { select: { id: true, name: true } },
          academicYear: { select: { id: true, name: true } },
          documents: {
            where: { deletedAt: null },
            select: { id: true, type: true, fileName: true, mimeType: true, sizeBytes: true },
          },
        },
      }),
    );
  }

  async createApplication(
    actor: RlsActorContext,
    params: {
      input: CreateApplicationInput;
      applicationNumber: string;
      dedupKey: string;
      ipAddress?: string;
    },
  ) {
    try {
      return await this.prisma.withRlsContext(actor, async (tx) => {
        const [year, grade] = await Promise.all([
          tx.academicYear.findFirst({
            where: { id: params.input.academicYearId, deletedAt: null },
          }),
          tx.gradeLevel.findFirst({
            where: { id: params.input.targetGradeId, deletedAt: null },
          }),
        ]);
        if (!year || !grade) return { invalidReference: true as const };

        const existingDup = await tx.admissionApplication.findFirst({
          where: {
            deletedAt: null,
            dedupKey: params.dedupKey,
          },
          select: { id: true },
        });
        if (existingDup) return { duplicate: true as const };

        const dobDate = new Date(params.input.dob);
        const existingStudent = await tx.student.findFirst({
          where: {
            deletedAt: null,
            firstName: { equals: params.input.applicantFirstName, mode: 'insensitive' },
            lastName: { equals: params.input.applicantLastName, mode: 'insensitive' },
            dob: dobDate,
          },
          select: { id: true },
        });
        if (existingStudent) return { duplicate: true as const };

        const app = await tx.admissionApplication.create({
          data: {
            applicationNumber: params.applicationNumber,
            enquiryId: params.input.enquiryId ?? null,
            academicYearId: params.input.academicYearId,
            targetGradeId: params.input.targetGradeId,
            applicantFirstName: params.input.applicantFirstName,
            applicantLastName: params.input.applicantLastName,
            dob: dobDate,
            gender: params.input.gender,
            guardianFirstName: params.input.guardianFirstName,
            guardianLastName: params.input.guardianLastName,
            guardianPhone: params.input.guardianPhone,
            guardianEmail: params.input.guardianEmail ?? null,
            guardianRelationship: params.input.guardianRelationship,
            healthAlert: params.input.healthAlert ?? null,
            address: params.input.address ?? null,
            dedupKey: params.dedupKey,
            consentVersion: params.input.consentVersion,
            consentMethod: params.input.verifiedMethod,
            consentIpAddress: params.ipAddress ?? null,
            status: 'SUBMITTED',
          },
        });

        return { application: app };
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        return { duplicate: true as const };
      }
      throw err;
    }
  }

  async attachGovIdPostShortlist(
    actor: RlsActorContext,
    applicationId: string,
    govIdEncrypted: string,
    govIdHmac: string,
  ) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const app = await tx.admissionApplication.findFirst({
        where: { id: applicationId, deletedAt: null },
      });
      if (!app) return null;

      if (app.status !== 'SHORTLISTED' && app.status !== 'APPROVED') {
        return { invalidStage: true as const };
      }

      const [dupApp, dupStudent] = await Promise.all([
        tx.admissionApplication.findFirst({
          where: { govIdHmac, deletedAt: null, id: { not: applicationId } },
          select: { id: true },
        }),
        tx.student.findFirst({
          where: { govIdHmac, deletedAt: null },
          select: { id: true },
        }),
      ]);

      if (dupApp || dupStudent) {
        return { duplicate: true as const };
      }

      const updated = await tx.admissionApplication.update({
        where: { id: applicationId },
        data: { govIdEncrypted, govIdHmac },
        select: { id: true, applicationNumber: true, status: true },
      });
      return { updated };
    });
  }

  async addDocument(
    actor: RlsActorContext,
    applicationId: string,
    params: {
      input: AdmissionUploadInput;
      sizeBytes: number;
      sha256: string;
      objectKey: string;
      ipAddress?: string;
      maxFilesPerApplication: number;
      maxTotalBytesPerApplication: number;
    },
  ) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const app = await tx.admissionApplication.findFirst({
        where: { id: applicationId, deletedAt: null },
      });
      if (!app) return null;

      const existingStats = await tx.admissionDocument.aggregate({
        where: { applicationId, deletedAt: null },
        _count: { id: true },
        _sum: { sizeBytes: true },
      });
      const currentCount = existingStats._count.id;
      const currentBytes = existingStats._sum.sizeBytes ?? 0;

      if (
        currentCount >= params.maxFilesPerApplication ||
        currentBytes + params.sizeBytes > params.maxTotalBytesPerApplication
      ) {
        return { capExceeded: true as const };
      }

      const doc = await tx.admissionDocument.create({
        data: {
          applicationId,
          type: params.input.type,
          fileName: params.input.fileName,
          mimeType: params.input.declaredMimeType,
          sizeBytes: params.sizeBytes,
          objectKey: params.objectKey,
          sha256: params.sha256,
          uploadedByIp: params.ipAddress ?? null,
        },
      });
      return { doc };
    });
  }

  findDocumentForDownload(actor: RlsActorContext, applicationId: string, docId: string) {
    return this.prisma.withRlsContext(actor, (tx) =>
      tx.admissionDocument.findFirst({
        where: { id: docId, applicationId, deletedAt: null },
      }),
    );
  }

  async reviewApplication(
    actor: RlsActorContext,
    id: string,
    input: ReviewApplicationInput,
  ) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const existing = await tx.admissionApplication.findFirst({
        where: { id, deletedAt: null },
      });
      if (!existing) return null;
      if (existing.status === 'ENROLLED') return { alreadyEnrolled: true as const };

      const updated = await tx.admissionApplication.update({
        where: { id },
        data: {
          status: input.decision,
          decisionNotes: input.decisionNotes,
          reviewedById: actor.userId,
          reviewedAt: new Date(),
        },
      });
      return { updated };
    });
  }

  async convertApplicationToStudentTx(
    actor: RlsActorContext,
    applicationId: string,
    input: ConvertApplicationInput,
  ) {
    try {
      return await this.prisma.withRlsContext(actor, async (tx) => {
        const app = await tx.admissionApplication.findFirst({
          where: { id: applicationId, deletedAt: null },
        });
        if (!app) return null;
        if (app.onboardedStudentId || app.status === 'ENROLLED') {
          return { alreadyConverted: true as const };
        }
        if (app.status !== 'APPROVED') {
          return { notApproved: true as const };
        }

        const classSection = await tx.classSection.findFirst({
          where: { id: input.classSectionId, deletedAt: null },
        });
        if (!classSection || classSection.academicYearId !== app.academicYearId) {
          return { invalidClassSection: true as const };
        }

        const activeEnrollments = await tx.studentEnrollment.count({
          where: { classSectionId: input.classSectionId, status: 'ACTIVE', deletedAt: null },
        });
        if (activeEnrollments >= classSection.capacity) {
          return { sectionFull: true as const };
        }

        if (app.govIdHmac) {
          const dupStudent = await tx.student.findFirst({
            where: { govIdHmac: app.govIdHmac, deletedAt: null },
          });
          if (dupStudent) return { duplicateStudent: true as const };
        }

        const dupIdentityStudent = await tx.student.findFirst({
          where: {
            deletedAt: null,
            firstName: { equals: app.applicantFirstName, mode: 'insensitive' },
            lastName: { equals: app.applicantLastName, mode: 'insensitive' },
            dob: app.dob,
          },
          select: { id: true },
        });
        if (dupIdentityStudent) return { duplicateStudent: true as const };

        const claimed = await tx.admissionApplication.updateMany({
          where: { id: applicationId, status: 'APPROVED', onboardedStudentId: null },
          data: { status: 'ENROLLED' },
        });
        if (claimed.count === 0) {
          return { alreadyConverted: true as const };
        }

        const student = await tx.student.create({
          data: {
            admissionNumber: input.admissionNumber,
            firstName: app.applicantFirstName,
            lastName: app.applicantLastName,
            dob: app.dob,
            gender: app.gender,
            healthAlert: app.healthAlert,
            govIdEncrypted: app.govIdEncrypted,
            govIdHmac: app.govIdHmac,
            address: app.address,
            status: 'ACTIVE',
          },
        });

        let guardian = app.guardianEmail
          ? await tx.guardian.findFirst({
              where: { email: app.guardianEmail, deletedAt: null },
            })
          : null;
        if (!guardian) {
          guardian = await tx.guardian.create({
            data: {
              firstName: app.guardianFirstName,
              lastName: app.guardianLastName,
              phone: app.guardianPhone,
              email: app.guardianEmail,
              address: app.address,
            },
          });
        }

        await tx.studentGuardian.create({
          data: {
            studentId: student.id,
            guardianId: guardian.id,
            relationship: app.guardianRelationship,
            isPrimary: true,
          },
        });

        await tx.parentalConsent.create({
          data: {
            studentId: student.id,
            guardianId: guardian.id,
            purpose: 'CORE_EDUCATION',
            consentVersion: app.consentVersion,
            status: 'GRANTED',
            verifiedMethod: app.consentMethod,
            ipAddress: app.consentIpAddress,
          },
        });

        await tx.studentEnrollment.create({
          data: {
            studentId: student.id,
            academicYearId: app.academicYearId,
            classSectionId: input.classSectionId,
            rollNumber: input.rollNumber ?? null,
            status: 'ACTIVE',
          },
        });

        await tx.admissionApplication.update({
          where: { id: applicationId },
          data: { onboardedStudentId: student.id },
        });

        if (app.enquiryId) {
          await tx.admissionEnquiry.updateMany({
            where: { id: app.enquiryId, deletedAt: null },
            data: { status: 'CONVERTED' },
          });
        }

        return { student, guardianId: guardian.id };
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        return { duplicateStudent: true as const };
      }
      throw err;
    }
  }
}
