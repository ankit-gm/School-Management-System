'use client';

import { ACTIONS, RESOURCES } from '@sms/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ApiError, apiFetch, hasPermission, type AuthMeResponse } from '@/lib/api-client';

interface PaymentDto {
  id: string;
  amount: string;
  method: string;
  status: string;
  razorpayOrderId: string | null;
  receipt: { id: string; receiptNumber: string } | null;
}

interface InvoiceDto {
  id: string;
  invoiceNumber: string;
  dueDate: string;
  totalAmount: string;
  paidAmount: string;
  status: string;
  student: { admissionNumber: string; firstName: string; lastName: string };
  lineItems: { id: string; description: string; amount: string }[];
  payments: PaymentDto[];
}

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000/api/v1';

export default function FeesPage() {
  const t = useTranslations('fees');
  const queryClient = useQueryClient();
  const [feedback, setFeedback] = useState<string | null>(null);

  const { data: me } = useQuery({
    queryKey: ['auth', 'me'],
    queryFn: () => apiFetch<AuthMeResponse>('/auth/me'),
  });

  const canPayOnline = hasPermission(me?.permissions, RESOURCES.INVOICES_PAYMENTS, ACTIONS.CREATE);
  const canManageFees = hasPermission(me?.permissions, RESOURCES.INVOICES_PAYMENTS, ACTIONS.MANAGE);

  const { data: invoices, isLoading } = useQuery({
    queryKey: ['fees', 'invoices'],
    queryFn: () => apiFetch<InvoiceDto[]>('/fees/invoices'),
  });

  const orderMutation = useMutation({
    mutationFn: (invoiceId: string) =>
      apiFetch<{ orderId: string; amountPaise: number; mode: string }>(
        `/fees/invoices/${invoiceId}/razorpay-order`,
        {
          method: 'POST',
          body: JSON.stringify({ idempotencyKey: `ui_${invoiceId}_${Date.now()}` }),
        },
      ),
    onSuccess: (res) => {
      setFeedback(
        `Created Razorpay test-mode order ${res.orderId} for ₹${(res.amountPaise / 100).toFixed(2)}.`,
      );
      void queryClient.invalidateQueries({ queryKey: ['fees', 'invoices'] });
    },
    onError: (err) => setFeedback(err instanceof ApiError ? err.message : 'Unable to initiate payment'),
  });

  const manualMutation = useMutation({
    mutationFn: ({ invoiceId, amount }: { invoiceId: string; amount: number }) =>
      apiFetch(`/fees/invoices/${invoiceId}/payments/manual`, {
        method: 'POST',
        body: JSON.stringify({
          amount,
          method: 'UPI',
          transactionRef: `MANUAL-${Date.now()}`,
          idempotencyKey: `manual_${invoiceId}_${Date.now()}`,
        }),
      }),
    onSuccess: () => {
      setFeedback('Manual payment recorded and receipt issued.');
      void queryClient.invalidateQueries({ queryKey: ['fees', 'invoices'] });
    },
    onError: (err) => setFeedback(err instanceof ApiError ? err.message : 'Unable to record payment'),
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-bold text-slate-900">{t('title')}</h1>
        <Badge tone="warning">Razorpay Test Mode Only</Badge>
      </div>

      {feedback && (
        <p role="status" className="rounded-md border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900">
          {feedback}
        </p>
      )}

      {isLoading ? (
        <p className="text-sm text-slate-600">Loading invoices...</p>
      ) : (
        <div className="space-y-4">
          {invoices?.map((inv) => {
            const balance = Number(inv.totalAmount) - Number(inv.paidAmount);
            return (
              <Card key={inv.id} className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <h2 className="text-base font-semibold text-slate-900">
                        {inv.invoiceNumber} — {inv.student.firstName} {inv.student.lastName}
                      </h2>
                      <Badge tone={inv.status === 'PAID' ? 'success' : 'warning'}>
                        {inv.status}
                      </Badge>
                    </div>
                    <p className="text-xs text-slate-600">
                      Total: ₹{inv.totalAmount} • Paid: ₹{inv.paidAmount} • Balance: ₹
                      {balance.toFixed(2)} • Due {inv.dueDate.slice(0, 10)}
                    </p>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    {canPayOnline && balance > 0 && (
                      <Button
                        size="sm"
                        disabled={orderMutation.isPending}
                        onClick={() => orderMutation.mutate(inv.id)}
                      >
                        {t('payRazorpay')}
                      </Button>
                    )}
                    {canManageFees && balance > 0 && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={manualMutation.isPending}
                        onClick={() => manualMutation.mutate({ invoiceId: inv.id, amount: balance })}
                      >
                        {t('recordManual')}
                      </Button>
                    )}
                  </div>
                </div>

                {inv.payments.some((p) => p.receipt) && (
                  <div className="border-t border-slate-200 pt-3 space-y-2">
                    <p className="text-xs font-semibold uppercase text-slate-600">Receipts</p>
                    <div className="flex flex-wrap gap-2">
                      {inv.payments
                        .filter((p) => p.receipt)
                        .map((p) => (
                          <a
                            key={p.receipt!.id}
                            href={`${API_BASE}/fees/receipts/${p.receipt!.id}/pdf`}
                            target="_blank"
                            rel="noreferrer"
                            className="rounded-md border border-slate-300 px-3 py-1 text-xs font-medium text-slate-800 hover:bg-slate-50"
                          >
                            {t('downloadReceipt')} ({p.receipt!.receiptNumber})
                          </a>
                        ))}
                    </div>
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
