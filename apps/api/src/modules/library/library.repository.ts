import { ConflictException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  resolvePaginationParams,
  type AddBookCopyInput,
  type CreateBookInput,
  type EditLibraryFineInput,
  type IssueBookLoanInput,
  type PaginationQuery,
  type ReturnBookLoanInput,
} from '@sms/shared';
import { PrismaService, type RlsActorContext } from '../../common/prisma/prisma.service';

@Injectable()
export class LibraryRepository {
  constructor(private readonly prisma: PrismaService) {}

  listBooks(actor: RlsActorContext, pagination?: Partial<PaginationQuery>) {
    const { take, skip } = resolvePaginationParams(pagination, 50, 100);
    return this.prisma.withRlsContext(actor, (tx) =>
      tx.book.findMany({
        where: { deletedAt: null },
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        include: {
          copies: {
            where: { deletedAt: null },
            orderBy: { createdAt: 'asc' },
          },
        },
      }),
    );
  }

  createBook(actor: RlsActorContext, input: CreateBookInput) {
    return this.prisma.withRlsContext(actor, (tx) =>
      tx.book.create({
        data: {
          isbn: input.isbn ?? null,
          title: input.title,
          author: input.author,
          publisher: input.publisher ?? null,
          category: input.category ?? null,
          shelfLocation: input.shelfLocation ?? null,
        },
      }),
    );
  }

  async addBookCopy(actor: RlsActorContext, input: AddBookCopyInput) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const book = await tx.book.findFirst({ where: { id: input.bookId, deletedAt: null } });
      if (!book) return null;

      const existingBarcode = await tx.bookCopy.findUnique({ where: { barcode: input.barcode } });
      if (existingBarcode) return { duplicateBarcode: true as const };

      const copy = await tx.bookCopy.create({
        data: {
          bookId: input.bookId,
          barcode: input.barcode,
          condition: input.condition,
          status: 'AVAILABLE',
        },
      });
      return { copy };
    });
  }

  async issueLoan(actor: RlsActorContext, input: IssueBookLoanInput) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const borrower = await tx.user.findFirst({
        where: { id: input.borrowerUserId, deletedAt: null, status: 'ACTIVE' },
        select: { id: true },
      });
      if (!borrower) return { invalidBorrower: true as const };

      const claimed = await tx.bookCopy.updateMany({
        where: { id: input.bookCopyId, status: 'AVAILABLE', deletedAt: null },
        data: { status: 'LOANED' },
      });
      if (claimed.count === 0) return { copyUnavailable: true as const };

      const dueAt = new Date(Date.now() + input.dueDays * 86_400_000);
      const loan = await tx.bookLoan.create({
        data: {
          bookCopyId: input.bookCopyId,
          borrowerUserId: input.borrowerUserId,
          issuedById: actor.userId,
          dueAt,
        },
        include: {
          bookCopy: { include: { book: true } },
          borrowerUser: { select: { id: true, firstName: true, lastName: true, email: true } },
        },
      });
      return { loan };
    });
  }

  async returnLoan(actor: RlsActorContext, loanId: string, input: ReturnBookLoanInput) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const loan = await tx.bookLoan.findUnique({
        where: { id: loanId },
        include: {
          borrowerUser: { select: { id: true, student: { select: { id: true } } } },
        },
      });
      if (!loan) return null;
      if (loan.returnedAt) return { alreadyReturned: true as const };

      const now = new Date();
      const updatedLoan = await tx.bookLoan.update({
        where: { id: loanId },
        data: { returnedAt: now, returnedToId: actor.userId },
      });

      await tx.bookCopy.update({
        where: { id: loan.bookCopyId },
        data: { status: 'AVAILABLE', condition: input.condition },
      });

      const overdueDays = Math.max(
        0,
        Math.floor((now.getTime() - loan.dueAt.getTime()) / 86_400_000),
      );
      const computedAmount =
        input.fineAmount !== undefined ? input.fineAmount : overdueDays > 0 ? overdueDays * 10 : 0;

      let fine = null;
      if (computedAmount > 0) {
        fine = await tx.libraryFine.create({
          data: {
            bookLoanId: loanId,
            studentId: loan.borrowerUser.student?.id ?? null,
            amount: computedAmount,
            status: 'UNPAID',
            reason:
              input.reason ??
              (overdueDays > 0
                ? `Overdue return (${overdueDays} days)`
                : 'Library book condition fine'),
            editedById: actor.userId,
          },
        });
      }

      return { loan: updatedLoan, fine };
    });
  }

  listLoans(
    actor: RlsActorContext,
    allowedBorrowerUserIds?: string[],
    pagination?: Partial<PaginationQuery>,
  ) {
    const { take, skip } = resolvePaginationParams(pagination, 50, 100);
    return this.prisma.withRlsContext(actor, (tx) =>
      tx.bookLoan.findMany({
        where:
          allowedBorrowerUserIds !== undefined
            ? { borrowerUserId: { in: allowedBorrowerUserIds } }
            : undefined,
        orderBy: { issuedAt: 'desc' },
        skip,
        take,
        include: {
          bookCopy: {
            select: {
              id: true,
              barcode: true,
              condition: true,
              book: { select: { id: true, title: true, author: true } },
            },
          },
          borrowerUser: { select: { id: true, firstName: true, lastName: true, email: true } },
          fine: true,
        },
      }),
    );
  }

  async resolveScopedBorrowerUserIds(
    actor: RlsActorContext,
    scope: 'OWN' | 'OWN_CHILDREN',
  ): Promise<string[]> {
    if (scope === 'OWN') return [actor.userId];
    return this.prisma.withRlsContext(actor, async (tx) => {
      const children = await tx.student.findMany({
        where: {
          deletedAt: null,
          userId: { not: null },
          guardians: {
            some: {
              deletedAt: null,
              guardian: { userId: actor.userId, deletedAt: null },
            },
          },
        },
        select: { userId: true },
      });
      return children.map((c) => c.userId!).filter(Boolean);
    });
  }

  async listFines(
    actor: RlsActorContext,
    allowedBorrowerUserIds?: string[],
    pagination?: Partial<PaginationQuery>,
  ) {
    const { take, skip } = resolvePaginationParams(pagination, 50, 100);
    return this.prisma.withRlsContext(actor, async (tx) => {
      const fines = await tx.libraryFine.findMany({
        where:
          allowedBorrowerUserIds !== undefined
            ? { bookLoan: { borrowerUserId: { in: allowedBorrowerUserIds } } }
            : undefined,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        include: {
          bookLoan: {
            select: {
              id: true,
              borrowerUserId: true,
              dueAt: true,
              returnedAt: true,
              bookCopy: { select: { barcode: true, book: { select: { title: true } } } },
            },
          },
        },
      });

      const invoiceIds = fines.map((f) => f.invoiceId).filter((id): id is string => Boolean(id));
      const invoices =
        invoiceIds.length > 0
          ? await tx.invoice.findMany({
              where: { id: { in: invoiceIds } },
              select: { id: true, invoiceNumber: true, status: true, paidAmount: true, totalAmount: true },
            })
          : [];
      const invMap = new Map(invoices.map((i) => [i.id, i]));

      return fines.map((f) => {
        const linkedInv = f.invoiceId ? invMap.get(f.invoiceId) : undefined;
        return {
          ...f,
          effectiveStatus: linkedInv?.status === 'PAID' ? 'PAID' : f.status,
          linkedInvoice: linkedInv ?? null,
        };
      });
    });
  }

  async editOrWaiveFine(actor: RlsActorContext, fineId: string, input: EditLibraryFineInput) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const fine = await tx.libraryFine.findUnique({ where: { id: fineId } });
      if (!fine) return null;
      if (fine.status === 'INVOICED' || fine.status === 'PAID' || fine.status === 'WAIVED') {
        return { locked: true as const };
      }

      const previousAmount = Number(fine.amount);
      const previousStatus = fine.status;

      const updated = await tx.libraryFine.update({
        where: { id: fineId },
        data: {
          amount: input.amount,
          reason: input.reason,
          editedById: actor.userId,
        },
      });
      return { updated, previousAmount, previousStatus };
    });
  }

  async findFineById(actor: RlsActorContext, fineId: string) {
    return this.prisma.withRlsContext(actor, (tx) =>
      tx.libraryFine.findUnique({ where: { id: fineId } }),
    );
  }

  async createFeesInvoiceForFine(
    actor: RlsActorContext,
    fineId: string,
    dueDate: Date,
    invoiceNumber: string,
  ) {
    try {
      return await this.prisma.withRlsContext(actor, async (tx) => {
        const fine = await tx.libraryFine.findUnique({
          where: { id: fineId },
          include: {
            bookLoan: {
              include: {
                bookCopy: { include: { book: { select: { title: true } } } },
                borrowerUser: {
                  select: {
                    id: true,
                    student: {
                      select: {
                        id: true,
                        enrollments: {
                          where: { deletedAt: null },
                          orderBy: { enrolledAt: 'desc' },
                          take: 1,
                          select: { academicYearId: true },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        });
        if (!fine) return null;
        if (fine.status !== 'UNPAID') return { invalidStatus: true as const };
        if (fine.invoiceId) return { alreadyInvoiced: true as const };

        const studentId = fine.studentId ?? fine.bookLoan.borrowerUser.student?.id ?? null;
        if (!studentId) {
          return { missingStudentProfile: true as const };
        }

        let academicYearId =
          fine.bookLoan.borrowerUser.student?.enrollments[0]?.academicYearId ?? null;
        if (!academicYearId) {
          const currentYear = await tx.academicYear.findFirst({
            where: { deletedAt: null },
            orderBy: { isCurrent: 'desc' },
            select: { id: true },
          });
          academicYearId = currentYear?.id ?? null;
        }
        if (!academicYearId) return { missingAcademicYear: true as const };

        let feeStructure = await tx.feeStructure.findFirst({
          where: { academicYearId, deletedAt: null, isActive: true },
          orderBy: { createdAt: 'asc' },
          select: { id: true },
        });
        if (!feeStructure) {
          const grade = await tx.gradeLevel.findFirst({
            where: { deletedAt: null },
            select: { id: true },
          });
          if (!grade) return { missingAcademicYear: true as const };
          feeStructure = await tx.feeStructure.create({
            data: {
              academicYearId,
              gradeLevelId: grade.id,
              name: 'Library Fine Adjustments',
              frequency: 'ONE_TIME',
            },
            select: { id: true },
          });
        }

        const amountNum = Number(fine.amount);
        if (amountNum <= 0) return { invalidAmount: true as const };

        // Atomic insert with unique libraryFineId + conditional library_fines claim prevents double-invoicing
        const invoice = await tx.invoice.create({
          data: {
            invoiceNumber,
            studentId,
            academicYearId,
            feeStructureId: feeStructure.id,
            dueDate,
            subtotal: amountNum,
            discountAmount: 0,
            totalAmount: amountNum,
            paidAmount: 0,
            status: 'ISSUED',
            libraryFineId: fineId,
            lineItems: {
              create: [
                {
                  description: `Library Fine (${fine.bookLoan.bookCopy.book.title}): ${fine.reason ?? 'Overdue/Damage'}`,
                  amount: amountNum,
                },
              ],
            },
          },
          include: { lineItems: true },
        });

        const claimed = await tx.libraryFine.updateMany({
          where: { id: fineId, status: 'UNPAID', invoiceId: null },
          data: { status: 'INVOICED', invoiceId: invoice.id },
        });
        if (claimed.count === 0) {
          throw new ConflictException('Fine was concurrently invoiced by another transaction');
        }

        const updatedFine = await tx.libraryFine.findUniqueOrThrow({ where: { id: fineId } });
        return { fine: updatedFine, invoice };
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        return { alreadyInvoiced: true as const };
      }
      if (err instanceof ConflictException) {
        return { alreadyInvoiced: true as const };
      }
      throw err;
    }
  }
}
