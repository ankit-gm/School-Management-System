'use client';

import { ACTIONS, RESOURCES } from '@sms/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { ApiError, apiFetch, hasPermission, type AuthMeResponse } from '@/lib/api-client';

interface BookDto {
  id: string;
  isbn: string | null;
  title: string;
  author: string;
  shelfLocation: string | null;
  copies: Array<{ id: string; barcode: string; condition: string; status: string }>;
}

interface LoanDto {
  id: string;
  dueAt: string;
  returnedAt: string | null;
  bookCopy: { barcode: string; book: { title: string } };
  borrowerUser: { firstName: string; lastName: string };
}

interface FineDto {
  id: string;
  amount: string;
  status: string;
  effectiveStatus: string;
  reason: string | null;
  linkedInvoice: { invoiceNumber: string; status: string } | null;
}

export default function LibraryPage() {
  const t = useTranslations('library');
  const queryClient = useQueryClient();

  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);

  const { data: me } = useQuery({
    queryKey: ['auth', 'me'],
    queryFn: () => apiFetch<AuthMeResponse>('/auth/me'),
  });

  const canManageCatalog = hasPermission(me?.permissions, RESOURCES.LIBRARY_CATALOG, ACTIONS.CREATE);
  const canManageCirculation = hasPermission(
    me?.permissions,
    RESOURCES.LIBRARY_CIRCULATION,
    ACTIONS.MANAGE,
  );
  const canReadCirculation = hasPermission(
    me?.permissions,
    RESOURCES.LIBRARY_CIRCULATION,
    ACTIONS.READ,
  );

  const { data: books } = useQuery({
    queryKey: ['library', 'books'],
    queryFn: () => apiFetch<BookDto[]>('/library/books'),
  });

  const { data: loans } = useQuery({
    queryKey: ['library', 'loans'],
    queryFn: () => apiFetch<LoanDto[]>('/library/loans'),
    enabled: canReadCirculation,
  });

  const { data: fines } = useQuery({
    queryKey: ['library', 'fines'],
    queryFn: () => apiFetch<FineDto[]>('/library/fines'),
    enabled: canReadCirculation,
  });

  const addBookMutation = useMutation({
    mutationFn: (e: FormEvent) => {
      e.preventDefault();
      return apiFetch('/library/books', {
        method: 'POST',
        body: JSON.stringify({ title, author }),
      });
    },
    onSuccess: () => {
      setTitle('');
      setAuthor('');
      setFeedback('Book added to catalog.');
      void queryClient.invalidateQueries({ queryKey: ['library', 'books'] });
    },
    onError: (err) => setFeedback(err instanceof ApiError ? err.message : 'Failed to add book'),
  });

  const invoiceFineMutation = useMutation({
    mutationFn: (fineId: string) =>
      apiFetch(`/library/fines/${fineId}/invoice`, {
        method: 'POST',
        body: JSON.stringify({
          dueDate: new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10),
        }),
      }),
    onSuccess: () => {
      setFeedback('Fine routed to Fees invoice for payment.');
      void queryClient.invalidateQueries({ queryKey: ['library', 'fines'] });
    },
    onError: (err) => setFeedback(err instanceof ApiError ? err.message : 'Failed to create invoice'),
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">{t('title')}</h1>
        {feedback && (
          <p className="mt-2 rounded bg-blue-50 px-3 py-2 text-sm text-blue-800" role="status">
            {feedback}
          </p>
        )}
      </div>

      {canManageCatalog && (
        <Card className="p-4">
          <form onSubmit={(e) => addBookMutation.mutate(e)} className="flex flex-wrap gap-3">
            <Input
              aria-label="Book title"
              placeholder="Book title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
            />
            <Input
              aria-label="Author"
              placeholder="Author"
              value={author}
              onChange={(e) => setAuthor(e.target.value)}
              required
            />
            <Button type="submit" disabled={addBookMutation.isPending}>
              Add Book
            </Button>
          </form>
        </Card>
      )}

      <Card className="p-4">
        <h2 className="mb-3 text-lg font-semibold text-slate-800">{t('catalog')}</h2>
        <div className="space-y-2">
          {(books ?? []).map((b) => (
            <div key={b.id} className="flex flex-wrap items-center justify-between gap-2 rounded border p-3 text-sm">
              <div>
                <span className="font-medium">{b.title}</span> — {b.author}
              </div>
              <Badge>
                {b.copies.filter((c) => c.status === 'AVAILABLE').length}/{b.copies.length} available
              </Badge>
            </div>
          ))}
        </div>
      </Card>

      {canReadCirculation && (
        <Card className="p-4">
          <h2 className="mb-3 text-lg font-semibold text-slate-800">{t('loans')}</h2>
          <div className="space-y-2">
            {(loans ?? []).map((l) => (
              <div key={l.id} className="flex flex-wrap items-center justify-between gap-2 rounded border p-3 text-sm">
                <div>
                  <span className="font-medium">{l.bookCopy.book.title}</span> ({l.bookCopy.barcode}) —{' '}
                  {l.borrowerUser.firstName} {l.borrowerUser.lastName}
                </div>
                <Badge>{l.returnedAt ? 'RETURNED' : 'ACTIVE'}</Badge>
              </div>
            ))}
          </div>
        </Card>
      )}

      {canReadCirculation && (
        <Card className="p-4">
          <h2 className="mb-3 text-lg font-semibold text-slate-800">{t('fines')}</h2>
          <div className="space-y-2">
            {(fines ?? []).map((f) => (
              <div key={f.id} className="flex flex-wrap items-center justify-between gap-2 rounded border p-3 text-sm">
                <div>
                  INR {f.amount} — {f.reason ?? 'Library Fine'}
                  {f.linkedInvoice ? ` (Invoice ${f.linkedInvoice.invoiceNumber}: ${f.linkedInvoice.status})` : ''}
                </div>
                <div className="flex items-center gap-2">
                  <Badge>{f.effectiveStatus}</Badge>
                  {canManageCirculation && f.status === 'UNPAID' && (
                    <Button size="sm" onClick={() => invoiceFineMutation.mutate(f.id)}>
                      {t('routeToInvoice')}
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
