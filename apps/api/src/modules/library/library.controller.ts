import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ACTIONS,
  addBookCopySchema,
  createBookSchema,
  createFineInvoiceSchema,
  editLibraryFineSchema,
  issueBookLoanSchema,
  paginationQuerySchema,
  requestFineWaiverSchema,
  RESOURCES,
  returnBookLoanSchema,
  type AddBookCopyInput,
  type CreateBookInput,
  type CreateFineInvoiceInput,
  type EditLibraryFineInput,
  type IssueBookLoanInput,
  type PaginationQuery,
  type RequestFineWaiverInput,
  type ReturnBookLoanInput,
} from '@sms/shared';
import type { Request } from 'express';
import {
  CheckPolicies,
  CurrentUser,
  type AuthenticatedUser,
} from '../../common/decorators/auth.decorators';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { LibraryService } from './library.service';

@ApiTags('Library')
@Controller('library')
export class LibraryController {
  constructor(private readonly libraryService: LibraryService) {}

  @Get('books')
  @CheckPolicies({ resource: RESOURCES.LIBRARY_CATALOG, action: ACTIONS.READ })
  @ApiOperation({ summary: 'List library catalog books and copy availability' })
  listBooks(
    @CurrentUser() actor: AuthenticatedUser,
    @Query(new ZodValidationPipe(paginationQuerySchema)) query?: PaginationQuery,
  ) {
    return this.libraryService.listBooks(actor, query);
  }

  @Post('books')
  @CheckPolicies({ resource: RESOURCES.LIBRARY_CATALOG, action: ACTIONS.CREATE })
  @ApiOperation({ summary: 'Add book to library catalog (Librarian only)' })
  createBook(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(new ZodValidationPipe(createBookSchema)) body: CreateBookInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.libraryService.createBook(actor, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Post('copies')
  @CheckPolicies({ resource: RESOURCES.LIBRARY_CATALOG, action: ACTIONS.CREATE })
  @ApiOperation({ summary: 'Register physical book copy with unique barcode' })
  addBookCopy(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(new ZodValidationPipe(addBookCopySchema)) body: AddBookCopyInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.libraryService.addBookCopy(actor, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Get('loans')
  @CheckPolicies({ resource: RESOURCES.LIBRARY_CIRCULATION, action: ACTIONS.READ })
  @ApiOperation({ summary: 'List book loans (scoped by role + RLS for Student OWN / Parent OWN_CHILDREN)' })
  listLoans(
    @CurrentUser() actor: AuthenticatedUser,
    @Query(new ZodValidationPipe(paginationQuerySchema)) query?: PaginationQuery,
  ) {
    return this.libraryService.listLoans(actor, query);
  }

  @Post('loans')
  @CheckPolicies({ resource: RESOURCES.LIBRARY_CIRCULATION, action: ACTIONS.CREATE })
  @ApiOperation({ summary: 'Issue a book copy to an active user' })
  issueLoan(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(new ZodValidationPipe(issueBookLoanSchema)) body: IssueBookLoanInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.libraryService.issueLoan(actor, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Post('loans/:id/return')
  @CheckPolicies({ resource: RESOURCES.LIBRARY_CIRCULATION, action: ACTIONS.UPDATE })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Return borrowed book copy and record unpaid fine if overdue or damaged' })
  returnLoan(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(returnBookLoanSchema)) body: ReturnBookLoanInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.libraryService.returnLoan(actor, id, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Get('fines')
  @CheckPolicies({ resource: RESOURCES.LIBRARY_CIRCULATION, action: ACTIONS.READ })
  @ApiOperation({ summary: 'List library fines (scoped by role + RLS, synced with Fees invoice status)' })
  listFines(
    @CurrentUser() actor: AuthenticatedUser,
    @Query(new ZodValidationPipe(paginationQuerySchema)) query?: PaginationQuery,
  ) {
    return this.libraryService.listFines(actor, query);
  }

  @Patch('fines/:id')
  @CheckPolicies({ resource: RESOURCES.LIBRARY_CIRCULATION, action: ACTIONS.MANAGE })
  @ApiOperation({ summary: 'Edit unpaid library fine amount (mandatory reason + audit log)' })
  editFine(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(editLibraryFineSchema)) body: EditLibraryFineInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.libraryService.editFine(actor, id, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Post('fines/:id/waive-request')
  @CheckPolicies({ resource: RESOURCES.LIBRARY_CIRCULATION, action: ACTIONS.MANAGE })
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Request library fine waiver routed strictly through Fees Maker-Checker workflow',
  })
  requestFineWaiver(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(requestFineWaiverSchema)) body: RequestFineWaiverInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.libraryService.requestFineWaiver(actor, id, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Post('fines/:id/invoice')
  @CheckPolicies({ resource: RESOURCES.LIBRARY_CIRCULATION, action: ACTIONS.MANAGE })
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Route unpaid library fine into a Fees invoice (all fine payments go strictly via Fees)',
  })
  createFineInvoice(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(createFineInvoiceSchema)) body: CreateFineInvoiceInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.libraryService.createFineInvoice(actor, id, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }
}
