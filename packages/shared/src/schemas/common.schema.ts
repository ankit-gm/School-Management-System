import { z } from 'zod';

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(100).optional(),
});

export type PaginationQuery = z.infer<typeof paginationQuerySchema>;

export function resolvePaginationParams(
  query?: { page?: number; limit?: number },
  defaultLimit = 50,
  maxLimit = 100,
): { take: number; skip: number; page: number } {
  const limit = Math.min(maxLimit, Math.max(1, Math.trunc(query?.limit ?? defaultLimit)));
  const page = Math.max(1, Math.trunc(query?.page ?? 1));
  return { take: limit, skip: (page - 1) * limit, page };
}

export const uuidParamSchema = z.object({
  id: z.string().uuid(),
});
