import { z } from 'zod';

export const copyConditionEnum = z.enum(['NEW', 'GOOD', 'FAIR', 'DAMAGED']);

export const createBookSchema = z.object({
  isbn: z.string().trim().max(32).optional(),
  title: z.string().trim().min(1).max(200),
  author: z.string().trim().min(1).max(160),
  publisher: z.string().trim().max(160).optional(),
  category: z.string().trim().max(80).optional(),
  shelfLocation: z.string().trim().max(40).optional(),
});

export const addBookCopySchema = z.object({
  bookId: z.string().uuid(),
  barcode: z.string().trim().min(2).max(64),
  condition: copyConditionEnum.default('GOOD'),
});

export const issueBookLoanSchema = z.object({
  bookCopyId: z.string().uuid(),
  borrowerUserId: z.string().uuid(),
  dueDays: z.coerce.number().int().min(1).max(90).default(14),
});

export const returnBookLoanSchema = z.object({
  condition: copyConditionEnum.default('GOOD'),
  fineAmount: z.coerce.number().min(0).max(50_000).optional(),
  reason: z.string().trim().min(5).max(300).optional(),
});

export const editLibraryFineSchema = z.object({
  amount: z.coerce.number().min(0).max(50_000),
  reason: z.string().trim().min(5).max(300),
});

export const requestFineWaiverSchema = z.object({
  reason: z.string().trim().min(5).max(300),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

export const createFineInvoiceSchema = z.object({
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

export type CreateBookInput = z.infer<typeof createBookSchema>;
export type AddBookCopyInput = z.infer<typeof addBookCopySchema>;
export type IssueBookLoanInput = z.infer<typeof issueBookLoanSchema>;
export type ReturnBookLoanInput = z.infer<typeof returnBookLoanSchema>;
export type EditLibraryFineInput = z.infer<typeof editLibraryFineSchema>;
export type RequestFineWaiverInput = z.infer<typeof requestFineWaiverSchema>;
export type CreateFineInvoiceInput = z.infer<typeof createFineInvoiceSchema>;
