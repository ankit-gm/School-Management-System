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
  type AddBookCopyInput,
  type CreateBookInput,
  type CreateFineInvoiceInput,
  type EditLibraryFineInput,
  type IssueBookLoanInput,
  type PaginationQuery,
  type RequestFineWaiverInput,
  type ReturnBookLoanInput,
  type Scope,
} from '@sms/shared';
import { randomBytes } from 'crypto';
import type { AuthenticatedUser } from '../../common/decorators/auth.decorators';
import { AuditService } from '../audit/audit.service';
import { FeesService } from '../fees/fees.service';
import { LibraryRepository } from './library.repository';

export interface LibraryRequestMeta {
  ipAddress?: string;
  userAgent?: string;
  requestId?: string;
}

@Injectable()
export class LibraryService {
  constructor(
    private readonly repo: LibraryRepository,
    private readonly feesService: FeesService,
    private readonly audit: AuditService,
  ) {}

  listBooks(actor: AuthenticatedUser, query?: Partial<PaginationQuery>) {
    return this.repo.listBooks({ userId: actor.userId, roleCodes: actor.roleCodes }, query);
  }

  async createBook(actor: AuthenticatedUser, input: CreateBookInput, meta: LibraryRequestMeta) {
    const book = await this.repo.createBook(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      input,
    );
    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'LIBRARY_BOOK_CREATED',
      resource: RESOURCES.LIBRARY_CATALOG,
      resourceId: book.id,
      status: 'SUCCESS',
      ...meta,
    });
    return book;
  }

  async addBookCopy(actor: AuthenticatedUser, input: AddBookCopyInput, meta: LibraryRequestMeta) {
    const res = await this.repo.addBookCopy(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      input,
    );
    if (!res) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Book not found' });
    }
    if ('duplicateBarcode' in res) {
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT,
        message: 'Book copy barcode already exists',
      });
    }
    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'LIBRARY_COPY_ADDED',
      resource: RESOURCES.LIBRARY_CATALOG,
      resourceId: res.copy.id,
      status: 'SUCCESS',
      ...meta,
    });
    return res.copy;
  }

  async issueLoan(actor: AuthenticatedUser, input: IssueBookLoanInput, meta: LibraryRequestMeta) {
    const res = await this.repo.issueLoan(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      input,
    );
    if ('invalidBorrower' in res) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Borrower user must exist and be ACTIVE',
      });
    }
    if ('copyUnavailable' in res) {
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT,
        message: 'Book copy is not available for checkout',
      });
    }

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'LIBRARY_LOAN_ISSUED',
      resource: RESOURCES.LIBRARY_CIRCULATION,
      resourceId: res.loan.id,
      status: 'SUCCESS',
      ...meta,
      metadata: { borrowerUserId: input.borrowerUserId, bookCopyId: input.bookCopyId },
    });
    return res.loan;
  }

  async returnLoan(
    actor: AuthenticatedUser,
    loanId: string,
    input: ReturnBookLoanInput,
    meta: LibraryRequestMeta,
  ) {
    const res = await this.repo.returnLoan(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      loanId,
      input,
    );
    if (!res) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Book loan not found' });
    }
    if ('alreadyReturned' in res) {
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT,
        message: 'Book loan has already been returned',
      });
    }

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'LIBRARY_LOAN_RETURNED',
      resource: RESOURCES.LIBRARY_CIRCULATION,
      resourceId: loanId,
      status: 'SUCCESS',
      ...meta,
      metadata: {
        condition: input.condition,
        fineId: res.fine?.id ?? null,
        fineAmount: res.fine ? Number(res.fine.amount) : 0,
      },
    });
    return res;
  }

  async listLoans(actor: AuthenticatedUser, query?: Partial<PaginationQuery>) {
    const scope = this.resolveCirculationScope(actor, ACTIONS.READ);
    const rlsActor = { userId: actor.userId, roleCodes: actor.roleCodes };
    if (scope === SCOPES.ALL) {
      return this.repo.listLoans(rlsActor, undefined, query);
    }
    const borrowerIds = await this.repo.resolveScopedBorrowerUserIds(
      rlsActor,
      scope === SCOPES.OWN_CHILDREN ? 'OWN_CHILDREN' : 'OWN',
    );
    return this.repo.listLoans(rlsActor, borrowerIds, query);
  }

  async listFines(actor: AuthenticatedUser, query?: Partial<PaginationQuery>) {
    const scope = this.resolveCirculationScope(actor, ACTIONS.READ);
    const rlsActor = { userId: actor.userId, roleCodes: actor.roleCodes };
    if (scope === SCOPES.ALL) {
      return this.repo.listFines(rlsActor, undefined, query);
    }
    const borrowerIds = await this.repo.resolveScopedBorrowerUserIds(
      rlsActor,
      scope === SCOPES.OWN_CHILDREN ? 'OWN_CHILDREN' : 'OWN',
    );
    return this.repo.listFines(rlsActor, borrowerIds, query);
  }

  async editFine(
    actor: AuthenticatedUser,
    fineId: string,
    input: EditLibraryFineInput,
    meta: LibraryRequestMeta,
  ) {
    if (input.amount <= 0) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message:
          'Direct zeroing/waiving is disabled; route waivers through POST /library/fines/:id/waive-request (Fees Maker-Checker)',
      });
    }

    const res = await this.repo.editOrWaiveFine(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      fineId,
      input,
    );
    if (!res) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Library fine not found' });
    }
    if ('locked' in res) {
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT,
        message: 'Fine has already been invoiced, paid, or waived via Fees',
      });
    }

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'LIBRARY_FINE_EDITED',
      resource: RESOURCES.LIBRARY_CIRCULATION,
      resourceId: fineId,
      status: 'SUCCESS',
      ...meta,
      metadata: {
        reason: input.reason,
        previousAmount: res.previousAmount,
        newAmount: Number(res.updated.amount),
        previousStatus: res.previousStatus,
        newStatus: res.updated.status,
      },
    });

    return res.updated;
  }

  async requestFineWaiver(
    actor: AuthenticatedUser,
    fineId: string,
    input: RequestFineWaiverInput,
    meta: LibraryRequestMeta,
  ) {
    const rlsActor = { userId: actor.userId, roleCodes: actor.roleCodes };
    const fine = await this.repo.findFineById(rlsActor, fineId);
    if (!fine) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Library fine not found' });
    }
    if (fine.status === 'PAID' || fine.status === 'WAIVED') {
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT,
        message: `Fine is already ${fine.status}`,
      });
    }

    let invoiceId = fine.invoiceId;
    if (!invoiceId) {
      const dueDate =
        input.dueDate ?? new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
      const invoiced = await this.createFineInvoice(actor, fineId, { dueDate }, meta);
      invoiceId = invoiced.invoice.id;
    }

    const outcome = await this.feesService.createAdjustment(
      actor,
      {
        invoiceId,
        type: 'WAIVER',
        amount: Number(fine.amount),
        reason: input.reason,
      },
      meta,
      { forceMakerChecker: true },
    );

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'LIBRARY_FINE_WAIVER_REQUESTED',
      resource: RESOURCES.LIBRARY_CIRCULATION,
      resourceId: fineId,
      status: 'SUCCESS',
      ...meta,
      metadata: {
        invoiceId,
        adjustmentRequestId: outcome.request.id,
        amount: Number(fine.amount),
        reason: input.reason,
      },
    });

    return {
      fineId,
      invoiceId,
      adjustmentRequest: outcome.request,
    };
  }

  async createFineInvoice(
    actor: AuthenticatedUser,
    fineId: string,
    input: CreateFineInvoiceInput,
    meta: LibraryRequestMeta,
  ) {
    const invoiceNumber = `INV-LIB-${new Date().getUTCFullYear()}-${randomBytes(4).toString('hex').toUpperCase()}`;
    const res = await this.repo.createFeesInvoiceForFine(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      fineId,
      new Date(input.dueDate),
      invoiceNumber,
    );
    if (!res) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Library fine not found' });
    }
    if ('alreadyInvoiced' in res || 'invalidStatus' in res) {
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT,
        message: 'Only unpaid library fines can be routed into a fee invoice',
      });
    }
    if ('missingStudentProfile' in res || 'missingAcademicYear' in res || 'invalidAmount' in res) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Fine cannot be invoiced (missing linked student profile or positive amount)',
      });
    }

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'LIBRARY_FINE_ROUTED_TO_FEES_INVOICE',
      resource: RESOURCES.LIBRARY_CIRCULATION,
      resourceId: fineId,
      status: 'SUCCESS',
      ...meta,
      metadata: {
        invoiceId: res.invoice.id,
        invoiceNumber: res.invoice.invoiceNumber,
        amount: Number(res.invoice.totalAmount),
      },
    });

    return res;
  }

  private resolveCirculationScope(actor: AuthenticatedUser, action: 'read'): Scope {
    const matching = actor.permissions.filter(
      (p) => p.resource === RESOURCES.LIBRARY_CIRCULATION && p.action === action,
    );
    if (matching.length === 0) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'Missing library_circulation:read permission',
      });
    }
    if (matching.some((m) => m.scope === SCOPES.ALL)) return SCOPES.ALL;
    if (matching.some((m) => m.scope === SCOPES.OWN_CHILDREN)) return SCOPES.OWN_CHILDREN;
    return SCOPES.OWN;
  }
}
