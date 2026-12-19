import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { resolvePaginationParams, type PaginationQuery } from '@sms/shared';
import { PrismaService, type RlsActorContext } from '../../common/prisma/prisma.service';

@Injectable()
export class PrivacyRepository {
  constructor(private readonly prisma: PrismaService) {}

  listDsarRequests(actor: RlsActorContext, pagination?: Partial<PaginationQuery>) {
    const { take, skip } = resolvePaginationParams(pagination, 50, 100);
    return this.prisma.withRlsContext(actor, (tx) =>
      tx.dataPrivacyRequest.findMany({
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        include: {
          targetUser: { select: { id: true, email: true, firstName: true, lastName: true } },
          requestedBy: { select: { id: true, email: true, firstName: true, lastName: true } },
        },
      }),
    );
  }

  findDsarById(actor: RlsActorContext, id: string) {
    return this.prisma.withRlsContext(actor, (tx) =>
      tx.dataPrivacyRequest.findFirst({
        where: { id },
        include: {
          targetUser: { select: { id: true, email: true, firstName: true, lastName: true } },
        },
      }),
    );
  }

  async resolveDsarTarget(
    actor: RlsActorContext,
    params: { targetUserId?: string; targetStudentId?: string },
  ): Promise<
    | { ok: true; targetUserId: string; targetStudentId: string | null }
    | { forbidden: true }
    | { notFound: true }
  > {
    const isAdmin =
      actor.roleCodes.includes('SUPER_ADMIN') || actor.roleCodes.includes('PRINCIPAL');
    const isParent = actor.roleCodes.includes('PARENT');

    return this.prisma.withRlsContext(actor, async (tx) => {
      if (params.targetStudentId) {
        if (isParent && !isAdmin) {
          const link = await tx.studentGuardian.findFirst({
            where: {
              studentId: params.targetStudentId,
              deletedAt: null,
              guardian: { userId: actor.userId, deletedAt: null },
            },
            include: { student: { select: { id: true, userId: true } } },
          });
          if (!link) return { forbidden: true as const };
          return {
            ok: true as const,
            targetUserId: link.student.userId ?? actor.userId,
            targetStudentId: link.student.id,
          };
        }

        if (!isAdmin) {
          const ownStudent = await tx.student.findFirst({
            where: { id: params.targetStudentId, userId: actor.userId, deletedAt: null },
            select: { id: true, userId: true },
          });
          if (!ownStudent) return { forbidden: true as const };
          return {
            ok: true as const,
            targetUserId: actor.userId,
            targetStudentId: ownStudent.id,
          };
        }

        const student = await tx.student.findFirst({
          where: { id: params.targetStudentId },
          select: {
            id: true,
            userId: true,
            guardians: {
              where: { deletedAt: null },
              include: { guardian: { select: { userId: true } } },
              take: 1,
            },
          },
        });
        if (!student) return { notFound: true as const };
        const linkedUserId =
          student.userId ?? student.guardians[0]?.guardian.userId ?? actor.userId;
        return {
          ok: true as const,
          targetUserId: linkedUserId,
          targetStudentId: student.id,
        };
      }

      const desiredUserId = params.targetUserId ?? actor.userId;
      if (!isAdmin && desiredUserId !== actor.userId) {
        return { forbidden: true as const };
      }

      const user = await tx.user.findUnique({
        where: { id: desiredUserId },
        select: { id: true, student: { select: { id: true } } },
      });
      if (!user) return { notFound: true as const };

      return {
        ok: true as const,
        targetUserId: user.id,
        targetStudentId: user.student?.id ?? null,
      };
    });
  }

  createDsarRequest(
    actor: RlsActorContext,
    data: {
      targetUserId: string;
      targetStudentId: string | null;
      type: 'EXPORT' | 'ERASURE';
      reason: string;
    },
  ) {
    return this.prisma.withRlsContext(actor, (tx) =>
      tx.dataPrivacyRequest.create({
        data: {
          targetUserId: data.targetUserId,
          targetStudentId: data.targetStudentId,
          requestedById: actor.userId,
          type: data.type,
          reason: data.reason,
          status: 'PENDING',
        },
      }),
    );
  }

  async getUserAuthSecrets(userId: string) {
    return this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, passwordHash: true, mfaEnabled: true, totpSecretEncrypted: true },
    });
  }

  async markDsarIdentityVerified(
    actor: RlsActorContext,
    id: string,
    verificationMethod: string,
  ) {
    return this.prisma.withRlsContext(actor, (tx) =>
      tx.dataPrivacyRequest.update({
        where: { id },
        data: {
          status: 'IDENTITY_VERIFIED',
          verificationMethod,
          identityVerifiedAt: new Date(),
        },
      }),
    );
  }

  async rejectDsarRequest(actor: RlsActorContext, id: string, notes?: string) {
    return this.prisma.withRlsContext(actor, (tx) =>
      tx.dataPrivacyRequest.update({
        where: { id },
        data: {
          status: 'REJECTED',
          processedById: actor.userId,
          decisionNotes: notes ?? 'Rejected by privacy reviewer',
          completedAt: new Date(),
        },
      }),
    );
  }

  async setStudentLegalHold(
    actor: RlsActorContext,
    studentId: string,
    legalHold: boolean,
    legalHoldReason?: string,
  ) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const existing = await tx.student.findUnique({
        where: { id: studentId },
        select: { id: true },
      });
      if (!existing) return null;
      return tx.student.update({
        where: { id: studentId },
        data: {
          legalHold,
          legalHoldReason: legalHold ? (legalHoldReason ?? 'Statutory legal hold active') : null,
        },
        select: { id: true, legalHold: true, legalHoldReason: true },
      });
    });
  }

  async checkLegalHoldForDsar(targetStudentId: string | null): Promise<{
    active: boolean;
    reason: string | null;
  }> {
    if (!targetStudentId) return { active: false, reason: null };
    const privacyActor: RlsActorContext = {
      userId: '00000000-0000-0000-0000-000000000000',
      roleCodes: ['SYSTEM_PRIVACY'],
    };
    return this.prisma.withRlsContext(privacyActor, async (tx) => {
      const student = await tx.student.findUnique({
        where: { id: targetStudentId },
        select: { legalHold: true, legalHoldReason: true },
      });
      if (student?.legalHold) {
        return {
          active: true,
          reason: student.legalHoldReason ?? 'Active legal hold blocks erasure',
        };
      }
      return { active: false, reason: null };
    });
  }

  async scheduleErasureGracePeriod(
    actor: RlsActorContext,
    id: string,
    scheduledFor: Date,
    legalHoldReason: string | null,
    legalHoldActive: boolean,
    notes?: string,
  ) {
    return this.prisma.withRlsContext(actor, (tx) =>
      tx.dataPrivacyRequest.update({
        where: { id },
        data: {
          ...(legalHoldActive
            ? {
                legalHoldCheckedAt: new Date(),
                legalHoldActive: true,
                legalHoldReason,
              }
            : {
                status: 'GRACE_PERIOD',
                scheduledFor,
                legalHoldCheckedAt: new Date(),
                legalHoldActive: false,
                legalHoldReason: null,
                processedById: actor.userId,
                decisionNotes:
                  notes ?? `Approved for grace period until ${scheduledFor.toISOString()}`,
              }),
        },
      }),
    );
  }

  async buildDsarExportBundle(targetUserId: string, targetStudentId: string | null) {
    const systemActor: RlsActorContext = {
      userId: '00000000-0000-0000-0000-000000000000',
      roleCodes: ['SYSTEM_PRIVACY'],
    };

    return this.prisma.withRlsContext(systemActor, async (tx) => {
      const user = await tx.user.findUnique({
        where: { id: targetUserId },
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          phone: true,
          status: true,
          createdAt: true,
        },
      });

      const student = targetStudentId
        ? await tx.student.findUnique({
            where: { id: targetStudentId },
            select: {
              id: true,
              admissionNumber: true,
              firstName: true,
              lastName: true,
              dob: true,
              gender: true,
              address: true,
              status: true,
              parentalConsents: {
                select: {
                  purpose: true,
                  consentVersion: true,
                  status: true,
                  verifiedMethod: true,
                  grantedAt: true,
                  withdrawnAt: true,
                },
              },
              attendanceRecords: {
                take: 100,
                select: { status: true, remarks: true, createdAt: true },
              },
              invoices: {
                select: {
                  invoiceNumber: true,
                  status: true,
                  totalAmount: true,
                  dueDate: true,
                },
              },
            },
          })
        : null;

      const loans = await tx.bookLoan.findMany({
        where: { borrowerUserId: targetUserId },
        select: {
          id: true,
          issuedAt: true,
          dueAt: true,
          returnedAt: true,
          bookCopy: { select: { barcode: true, book: { select: { title: true, author: true } } } },
        },
      });

      const emailLower = user?.email?.toLowerCase();
      const contactFilters: Prisma.PublicContactSubmissionWhereInput[] = [];
      const careerFilters: Prisma.PublicCareerApplicationWhereInput[] = [];
      if (emailLower) {
        contactFilters.push({ senderEmail: emailLower });
        careerFilters.push({ applicantEmail: emailLower });
      }
      if (user?.phone) {
        contactFilters.push({ senderPhone: user.phone });
        careerFilters.push({ applicantPhone: user.phone });
      }

      const [publicContactSubmissions, publicCareerApplications] = await Promise.all([
        contactFilters.length > 0
          ? tx.publicContactSubmission.findMany({
              where: { OR: contactFilters, deletedAt: null },
              select: {
                ticketNumber: true,
                subject: true,
                status: true,
                createdAt: true,
              },
            })
          : Promise.resolve([]),
        careerFilters.length > 0
          ? tx.publicCareerApplication.findMany({
              where: { OR: careerFilters, deletedAt: null },
              select: {
                applicationCode: true,
                resumeFileName: true,
                status: true,
                createdAt: true,
              },
            })
          : Promise.resolve([]),
      ]);

      return {
        generatedAt: new Date().toISOString(),
        schemaVersion: 'dpdp-dsar-v1',
        subjectUserId: targetUserId,
        subjectStudentId: targetStudentId,
        user,
        student,
        libraryLoans: loans,
        publicContactSubmissions,
        publicCareerApplications,
      };
    });
  }

  async markDsarExportCompleted(
    actor: RlsActorContext,
    id: string,
    exportObjectKey: string,
    exportExpiresAt: Date,
    notes?: string,
  ) {
    return this.prisma.withRlsContext(actor, (tx) =>
      tx.dataPrivacyRequest.update({
        where: { id },
        data: {
          status: 'COMPLETED',
          exportObjectKey,
          exportExpiresAt,
          processedById: actor.userId,
          decisionNotes: notes ?? 'DSAR data export generated',
          completedAt: new Date(),
        },
      }),
    );
  }

  async consumeExportDownloadOnce(actor: RlsActorContext, id: string) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const existing = await tx.dataPrivacyRequest.findUnique({ where: { id } });
      if (
        !existing ||
        existing.type !== 'EXPORT' ||
        existing.status !== 'COMPLETED' ||
        !existing.exportObjectKey
      ) {
        return { notFound: true as const };
      }
      if (!existing.exportExpiresAt || existing.exportExpiresAt <= new Date()) {
        return { expired: true as const };
      }

      const claimed = await tx.dataPrivacyRequest.updateMany({
        where: { id, exportDownloadedAt: null },
        data: { exportDownloadedAt: new Date() },
      });
      if (claimed.count === 0) {
        return { alreadyDownloaded: true as const };
      }

      return {
        ok: true as const,
        exportObjectKey: existing.exportObjectKey,
        exportExpiresAt: existing.exportExpiresAt,
      };
    });
  }

  async executeDsarErasureTx(
    actor: RlsActorContext,
    dsar: { id: string; targetUserId: string; targetStudentId: string | null },
    notes?: string,
  ) {
    const now = new Date();
    // Executed strictly inside minimal SYSTEM_PRIVACY context (no admin wildcard mix)
    const privacyActor: RlsActorContext = {
      userId: actor.userId,
      roleCodes: ['SYSTEM_PRIVACY'],
    };

    return this.prisma.withRlsContext(privacyActor, async (tx) => {
      let preservedInvoices = 0;
      let preservedPayments = 0;
      let preservedReceipts = 0;
      let preservedCreditNotes = 0;
      let scrubbedStudents = 0;
      let scrubbedDocuments = 0;
      let scrubbedApplications = 0;
      let scrubbedGuardians = 0;
      let scrubbedUsers = 0;
      let revokedSessions = 0;
      let scrubbedNotifications = 0;
      let unpublishedPublicItems = 0;
      let scrubbedPublicContactSubmissions = 0;
      let scrubbedPublicCareerApplications = 0;

      if (dsar.targetStudentId) {
        const unpub = await this.unpublishTaggedPublicContentTx(
          tx,
          dsar.targetStudentId,
          actor.userId,
        );
        unpublishedPublicItems = unpub.unpublishedGalleryCount + unpub.unpublishedNewsCount;
      }

      if (dsar.targetStudentId) {
        const invoiceIds = await tx.invoice.findMany({
          where: { studentId: dsar.targetStudentId },
          select: { id: true },
        });
        preservedInvoices = invoiceIds.length;
        if (invoiceIds.length > 0) {
          const idList = invoiceIds.map((i) => i.id);
          preservedPayments = await tx.payment.count({
            where: { invoiceId: { in: idList } },
          });
          preservedReceipts = await tx.receipt.count({
            where: { payment: { invoiceId: { in: idList } } },
          });
          preservedCreditNotes = await tx.creditNote.count({
            where: { invoiceId: { in: idList } },
          });
        }

        const stUpd = await tx.student.updateMany({
          where: { id: dsar.targetStudentId },
          data: {
            firstName: 'Anonymized',
            lastName: `Student-${dsar.targetStudentId.slice(0, 6)}`,
            govIdEncrypted: null,
            govIdHmac: null,
            healthAlert: null,
            medicalNotesEncrypted: null,
            address: null,
            status: 'WITHDRAWN',
            deletedAt: now,
          },
        });
        scrubbedStudents = stUpd.count;

        const docUpd = await tx.studentDocument.updateMany({
          where: { studentId: dsar.targetStudentId, deletedAt: null },
          data: { deletedAt: now },
        });
        scrubbedDocuments = docUpd.count;

        const appUpd = await tx.admissionApplication.updateMany({
          where: { onboardedStudentId: dsar.targetStudentId },
          data: {
            applicantFirstName: 'Anonymized',
            applicantLastName: 'Applicant',
            guardianFirstName: 'Anonymized',
            guardianLastName: 'Guardian',
            guardianPhone: '0000000000',
            guardianEmail: null,
            govIdEncrypted: null,
            govIdHmac: null,
            healthAlert: null,
            address: null,
          },
        });
        scrubbedApplications = appUpd.count;
      }

      const targetUser = await tx.user.findUnique({
        where: { id: dsar.targetUserId },
        select: { id: true, email: true, phone: true, student: { select: { id: true } } },
      });

      const isAlsoGuardian = await tx.guardian.findFirst({
        where: { userId: dsar.targetUserId },
        select: { id: true },
      });
      if (isAlsoGuardian) {
        const gUpd = await tx.guardian.updateMany({
          where: { userId: dsar.targetUserId },
          data: {
            firstName: 'Anonymized',
            lastName: 'Guardian',
            phone: '0000000000',
            email: null,
            address: null,
            deletedAt: now,
          },
        });
        scrubbedGuardians = gUpd.count;
      }

      const shouldAnonymizeUser =
        !dsar.targetStudentId || targetUser?.student?.id === dsar.targetStudentId;
      if (shouldAnonymizeUser && targetUser) {
        await tx.user.update({
          where: { id: dsar.targetUserId },
          data: {
            email: `erased-${dsar.targetUserId}@anonymized.local`,
            firstName: 'Anonymized',
            lastName: 'User',
            phone: null,
            status: 'SUSPENDED',
            deletedAt: now,
          },
        });
        scrubbedUsers = 1;
        const sesRes = await tx.userSession.updateMany({
          where: { userId: dsar.targetUserId, revokedAt: null },
          data: { revokedAt: now },
        });
        revokedSessions = sesRes.count;
        const notifRes = await tx.notification.updateMany({
          where: { recipientUserId: dsar.targetUserId },
          data: { title: '[Erased]', body: '[Erased under DPDP DSAR]' },
        });
        scrubbedNotifications = notifRes.count;

        const emailLower = targetUser.email.toLowerCase();
        const contactOr: Prisma.PublicContactSubmissionWhereInput[] = [{ senderEmail: emailLower }];
        const careerOr: Prisma.PublicCareerApplicationWhereInput[] = [{ applicantEmail: emailLower }];
        if (targetUser.phone) {
          contactOr.push({ senderPhone: targetUser.phone });
          careerOr.push({ applicantPhone: targetUser.phone });
        }
        const [contactScrub, careerScrub] = await Promise.all([
          tx.publicContactSubmission.updateMany({
            where: { OR: contactOr, deletedAt: null },
            data: {
              senderName: 'Anonymized',
              senderEmail: `erased-${dsar.targetUserId}@anonymized.local`,
              senderPhone: null,
              message: '[Erased under DPDP DSAR]',
              deletedAt: now,
            },
          }),
          tx.publicCareerApplication.updateMany({
            where: { OR: careerOr, deletedAt: null },
            data: {
              applicantName: 'Anonymized',
              applicantEmail: `erased-${dsar.targetUserId}@anonymized.local`,
              applicantPhone: '0000000000',
              coverNote: '[Erased under DPDP DSAR]',
              deletedAt: now,
            },
          }),
        ]);
        scrubbedPublicContactSubmissions = contactScrub.count;
        scrubbedPublicCareerApplications = careerScrub.count;
      }

      const preservedAuditLogs = await tx.auditLog.count({
        where: {
          OR: [
            { actorUserId: dsar.targetUserId },
            ...(dsar.targetStudentId ? [{ resourceId: dsar.targetStudentId }] : []),
          ],
        },
      });

      const retentionExceptions = {
        statutoryBasis: 'DPDP Act Sec 17 / Income Tax & GST Act statutory financial & audit retention',
        preservedInvoices,
        preservedPayments,
        preservedReceipts,
        preservedCreditNotes,
        preservedAuditLogs,
        anonymizedAt: now.toISOString(),
      };

      const anonymisationManifest = {
        version: 'dpdp-erasure-manifest-v1',
        executedAt: now.toISOString(),
        targetUserId: dsar.targetUserId,
        targetStudentId: dsar.targetStudentId,
        counts: {
          scrubbedStudents,
          scrubbedDocuments,
          scrubbedApplications,
          scrubbedGuardians,
          scrubbedUsers,
          revokedSessions,
          scrubbedNotifications,
          unpublishedPublicItems,
          scrubbedPublicContactSubmissions,
          scrubbedPublicCareerApplications,
        },
        scrubbedFieldsByTable: {
          students: [
            'firstName',
            'lastName',
            'govIdEncrypted',
            'govIdHmac',
            'healthAlert',
            'medicalNotesEncrypted',
            'address',
          ],
          users: ['email', 'firstName', 'lastName', 'phone', 'status', 'deletedAt'],
          admission_applications: [
            'applicantFirstName',
            'applicantLastName',
            'guardianPhone',
            'guardianEmail',
            'govIdEncrypted',
            'govIdHmac',
            'healthAlert',
            'address',
          ],
          notifications: ['title', 'body'],
        },
      };

      return tx.dataPrivacyRequest.update({
        where: { id: dsar.id },
        data: {
          status: 'COMPLETED',
          approvedById: actor.userId,
          approvedAt: now,
          decisionNotes: notes ?? 'Completed dual-approved PII anonymization after grace period',
          retentionExceptions: retentionExceptions as Prisma.InputJsonValue,
          anonymisationManifest: anonymisationManifest as Prisma.InputJsonValue,
          completedAt: now,
        },
      });
    });
  }

  listConsents(actor: RlsActorContext, pagination?: Partial<PaginationQuery>) {
    const { take, skip } = resolvePaginationParams(pagination, 50, 100);
    return this.prisma.withRlsContext(actor, (tx) =>
      tx.parentalConsent.findMany({
        orderBy: { grantedAt: 'desc' },
        skip,
        take,
        include: {
          student: { select: { id: true, firstName: true, lastName: true, admissionNumber: true } },
          guardian: { select: { id: true, firstName: true, lastName: true, userId: true } },
        },
      }),
    );
  }

  async withdrawConsentTx(
    actor: RlsActorContext,
    params: {
      studentId: string;
      purpose: 'CORE_EDUCATION' | 'HEALTH_EMERGENCY' | 'MEDIA_COMMUNICATION';
      reason: string;
    },
  ) {
    const isAdmin =
      actor.roleCodes.includes('SUPER_ADMIN') || actor.roleCodes.includes('PRINCIPAL');
    const isParent = actor.roleCodes.includes('PARENT');

    return this.prisma.withRlsContext(actor, async (tx) => {
      if (!isAdmin && !isParent) {
        return { forbidden: true as const };
      }

      const links = await tx.studentGuardian.findMany({
        where: { studentId: params.studentId, deletedAt: null },
        include: { guardian: { select: { id: true, userId: true } } },
      });
      if (isParent && !isAdmin) {
        const owns = links.some((l) => l.guardian.userId === actor.userId);
        if (!owns) return { forbidden: true as const };
      }
      if (links.length === 0) return { notFound: true as const };

      const targetLink =
        links.find((l) => l.guardian.userId === actor.userId) ?? links[0]!;

      const now = new Date();
      await tx.parentalConsent.updateMany({
        where: {
          studentId: params.studentId,
          purpose: params.purpose,
          status: 'GRANTED',
        },
        data: {
          status: 'WITHDRAWN',
          withdrawnAt: now,
        },
      });

      const withdrawnRecord = await tx.parentalConsent.create({
        data: {
          studentId: params.studentId,
          guardianId: targetLink.guardianId,
          purpose: params.purpose,
          consentVersion: 'withdrawal-v1',
          status: 'WITHDRAWN',
          verifiedMethod: 'OTP_VERIFIED',
          withdrawnAt: now,
        },
      });

      let disabledNonEssentialCommsForGuardians = 0;
      let publicContentUnpublished = {
        unpublishedGalleryCount: 0,
        unpublishedNewsCount: 0,
        disabledMediaCount: 0,
        affectedPaths: [] as string[],
      };
      if (params.purpose === 'MEDIA_COMMUNICATION') {
        publicContentUnpublished = await this.unpublishTaggedPublicContentTx(
          tx,
          params.studentId,
          actor.userId,
        );
        const guardianUserIds = links
          .map((l) => l.guardian.userId)
          .filter((id): id is string => Boolean(id));
        for (const gUserId of guardianUserIds) {
          if (isAdmin || gUserId === actor.userId) {
            await tx.notificationPreference.upsert({
              where: { userId: gUserId },
              update: { allowNonEssentialEmail: false, allowNonEssentialSms: false },
              create: {
                userId: gUserId,
                allowNonEssentialEmail: false,
                allowNonEssentialSms: false,
              },
            });
            disabledNonEssentialCommsForGuardians++;
          }
        }
      }

      return {
        withdrawnRecord,
        disabledNonEssentialCommsForGuardians,
        publicContentUnpublished,
      };
    });
  }

  private async unpublishTaggedPublicContentTx(
    tx: Prisma.TransactionClient,
    studentId: string,
    actorUserId: string,
  ): Promise<{
    unpublishedGalleryCount: number;
    unpublishedNewsCount: number;
    disabledMediaCount: number;
    affectedPaths: string[];
  }> {
    const [galleryTags, newsTags] = await Promise.all([
      tx.publicGalleryStudentTag.findMany({
        where: { studentId },
        select: { galleryItemId: true },
      }),
      tx.publicNewsStudentTag.findMany({
        where: { studentId },
        select: { newsPostId: true },
      }),
    ]);

    let unpublishedGalleryCount = 0;
    let unpublishedNewsCount = 0;
    const candidateMediaIds = new Set<string>();
    const affectedPaths = new Set<string>();

    const galleryIds = [...new Set(galleryTags.map((t) => t.galleryItemId))];
    if (galleryIds.length > 0) {
      const items = await tx.publicGalleryItem.findMany({
        where: { id: { in: galleryIds }, status: { in: ['PUBLISHED', 'APPROVED_SCHEDULED', 'IN_REVIEW'] } },
      });
      for (const item of items) {
        const nextVer = item.version + 1;
        const updated = await tx.publicGalleryItem.update({
          where: { id: item.id },
          data: {
            status: 'UNPUBLISHED',
            unpublishedReason: 'PARENTAL_CONSENT_WITHDRAWN',
            version: nextVer,
          },
        });
        await tx.$executeRaw`
          INSERT INTO "public_content_versions" (
            "id", "entityType", "entityId", "versionNumber", "action", "snapshotJson", "changeNote", "actorUserId", "createdAt"
          ) VALUES (
            ${randomUUID()},
            'GALLERY_ITEM'::"ContentEntityType",
            ${item.id},
            ${nextVer},
            'CONSENT_AUTO_UNPUBLISH'::"ContentVersionAction",
            ${JSON.stringify(updated)}::jsonb,
            'Synchronously unpublished on parental consent withdrawal',
            ${actorUserId},
            NOW()
          )
        `;
        candidateMediaIds.add(item.mediaAssetId);
        affectedPaths.add('/en/gallery');
        affectedPaths.add('/hi/gallery');
        unpublishedGalleryCount++;
      }
    }

    const newsIds = [...new Set(newsTags.map((t) => t.newsPostId))];
    if (newsIds.length > 0) {
      const posts = await tx.publicNewsPost.findMany({
        where: { id: { in: newsIds }, status: { in: ['PUBLISHED', 'APPROVED_SCHEDULED', 'IN_REVIEW'] } },
      });
      for (const post of posts) {
        const nextVer = post.version + 1;
        const updated = await tx.publicNewsPost.update({
          where: { id: post.id },
          data: {
            status: 'UNPUBLISHED',
            unpublishedReason: 'PARENTAL_CONSENT_WITHDRAWN',
            version: nextVer,
          },
        });
        await tx.$executeRaw`
          INSERT INTO "public_content_versions" (
            "id", "entityType", "entityId", "versionNumber", "action", "snapshotJson", "changeNote", "actorUserId", "createdAt"
          ) VALUES (
            ${randomUUID()},
            'NEWS'::"ContentEntityType",
            ${post.id},
            ${nextVer},
            'CONSENT_AUTO_UNPUBLISH'::"ContentVersionAction",
            ${JSON.stringify(updated)}::jsonb,
            'Synchronously unpublished on parental consent withdrawal',
            ${actorUserId},
            NOW()
          )
        `;
        if (post.coverMediaId) {
          candidateMediaIds.add(post.coverMediaId);
        }
        affectedPaths.add(`/en/news/${post.slug}`);
        affectedPaths.add(`/hi/news/${post.slug}`);
        affectedPaths.add('/en/news');
        affectedPaths.add('/hi/news');
        unpublishedNewsCount++;
      }
    }

    let disabledMediaCount = 0;
    if (candidateMediaIds.size > 0) {
      const res = await tx.publicMediaAsset.updateMany({
        where: { id: { in: [...candidateMediaIds] }, isPubliclyServable: true },
        data: { isPubliclyServable: false },
      });
      disabledMediaCount = res.count;
    }

    return {
      unpublishedGalleryCount,
      unpublishedNewsCount,
      disabledMediaCount,
      affectedPaths: [...affectedPaths],
    };
  }

  async runRetentionCleanup(params: {
    dryRun: boolean;
    rejectedApplicationDays: number;
    messageRetentionDays: number;
    contactInboxDays?: number;
    careerInboxDays?: number;
  }) {
    const retentionActor: RlsActorContext = {
      userId: '00000000-0000-0000-0000-000000000000',
      roleCodes: ['SYSTEM_RETENTION'],
    };

    const now = new Date();
    const appCutoff = new Date(
      now.getTime() - params.rejectedApplicationDays * 86_400_000,
    );
    const notifFallbackCutoff = new Date(
      now.getTime() - params.messageRetentionDays * 86_400_000,
    );
    const contactFallbackCutoff = new Date(
      now.getTime() - (params.contactInboxDays ?? 180) * 86_400_000,
    );
    const careerFallbackCutoff = new Date(
      now.getTime() - (params.careerInboxDays ?? 365) * 86_400_000,
    );

    return this.prisma.withRlsContext(retentionActor, async (tx) => {
      const appWhere: Prisma.AdmissionApplicationWhereInput = {
        status: { in: ['REJECTED', 'DRAFT'] },
        updatedAt: { lt: appCutoff },
        onboardedStudentId: null,
      };
      const notifWhere: Prisma.NotificationWhereInput = {
        OR: [
          { expiresAt: { lte: now } },
          { expiresAt: null, createdAt: { lt: notifFallbackCutoff } },
        ],
      };
      const annWhere: Prisma.AnnouncementWhereInput = {
        expiresAt: { lte: now },
      };
      const contactWhere: Prisma.PublicContactSubmissionWhereInput = {
        OR: [
          { retentionExpiresAt: { lte: now } },
          { createdAt: { lt: contactFallbackCutoff } },
        ],
      };
      const careerWhere: Prisma.PublicCareerApplicationWhereInput = {
        OR: [
          { retentionExpiresAt: { lte: now } },
          { createdAt: { lt: careerFallbackCutoff } },
        ],
      };

      if (params.dryRun) {
        const [
          abandonedApplicationsCount,
          expiredNotificationsCount,
          expiredAnnouncementsCount,
          expiredContactCount,
          expiredCareerCount,
        ] = await Promise.all([
          tx.admissionApplication.count({ where: appWhere }),
          tx.notification.count({ where: notifWhere }),
          tx.announcement.count({ where: annWhere }),
          tx.publicContactSubmission.count({ where: contactWhere }),
          tx.publicCareerApplication.count({ where: careerWhere }),
        ]);
        return {
          dryRun: true,
          deletedApplications: abandonedApplicationsCount,
          deletedNotifications: expiredNotificationsCount,
          deletedAnnouncements: expiredAnnouncementsCount,
          deletedContactSubmissions: expiredContactCount,
          deletedCareerApplications: expiredCareerCount,
          deletedResumeObjectKeys: [] as string[],
        };
      }

      const expiredCareers = await tx.publicCareerApplication.findMany({
        where: careerWhere,
        select: { resumeObjectKey: true },
      });

      const [appsRes, notifRes, annRes, contactRes, careerRes] = await Promise.all([
        tx.admissionApplication.deleteMany({ where: appWhere }),
        tx.notification.deleteMany({ where: notifWhere }),
        tx.announcement.deleteMany({ where: annWhere }),
        tx.publicContactSubmission.deleteMany({ where: contactWhere }),
        tx.publicCareerApplication.deleteMany({ where: careerWhere }),
      ]);

      return {
        dryRun: false,
        deletedApplications: appsRes.count,
        deletedNotifications: notifRes.count,
        deletedAnnouncements: annRes.count,
        deletedContactSubmissions: contactRes.count,
        deletedCareerApplications: careerRes.count,
        deletedResumeObjectKeys: expiredCareers.map((c) => c.resumeObjectKey),
      };
    });
  }
}
