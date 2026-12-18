'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { loginSchema, mfaVerifySchema, type LoginInput, type MfaVerifyInput } from '@sms/shared';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { ApiError, apiFetch } from '@/lib/api-client';

type AuthStep = 'LOGIN' | 'MFA_REQUIRED' | 'MFA_ENROLLMENT_REQUIRED' | 'BACKUP_CODES';

export default function LoginPage() {
  const t = useTranslations('auth');
  const locale = useLocale();
  const router = useRouter();
  const [step, setStep] = useState<AuthStep>('LOGIN');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [manualSecret, setManualSecret] = useState<string | null>(null);
  const [backupCodes, setBackupCodes] = useState<string[]>([]);

  const loginForm = useForm<LoginInput>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: '', password: '' },
  });

  const mfaForm = useForm<MfaVerifyInput>({
    resolver: zodResolver(mfaVerifySchema),
    defaultValues: { token: '' },
  });

  async function onLogin(values: LoginInput) {
    setErrorMsg(null);
    try {
      const res = await apiFetch<{ status: string }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify(values),
      });
      if (res.status === 'AUTHENTICATED') {
        router.push(`/${locale}/dashboard`);
        return;
      }
      if (res.status === 'MFA_REQUIRED') {
        setStep('MFA_REQUIRED');
        return;
      }
      if (res.status === 'MFA_ENROLLMENT_REQUIRED') {
        const setup = await apiFetch<{ secret: string; qrCodeDataUrl: string }>('/auth/mfa/setup', {
          method: 'POST',
        });
        setQrDataUrl(setup.qrCodeDataUrl);
        setManualSecret(setup.secret);
        setStep('MFA_ENROLLMENT_REQUIRED');
      }
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.statusCode === 429 || err.statusCode === 503) {
          setErrorMsg(t('serverBusy', { seconds: err.retryAfterSeconds ?? 60 }));
          return;
        }
        if (err.statusCode === 403 && err.code === 'ACCOUNT_LOCKED') {
          setErrorMsg(t('accountLocked'));
          return;
        }
        setErrorMsg(err.message);
        return;
      }
      setErrorMsg('Unable to sign in');
    }
  }

  async function onVerifyMfa(values: MfaVerifyInput) {
    setErrorMsg(null);
    try {
      if (step === 'MFA_ENROLLMENT_REQUIRED') {
        const res = await apiFetch<{ status: string; backupCodes: string[] }>('/auth/mfa/enable', {
          method: 'POST',
          body: JSON.stringify(values),
        });
        setBackupCodes(res.backupCodes);
        setStep('BACKUP_CODES');
        return;
      }
      await apiFetch<{ status: string }>('/auth/mfa/verify', {
        method: 'POST',
        body: JSON.stringify(values),
      });
      router.push(`/${locale}/dashboard`);
    } catch (err) {
      if (err instanceof ApiError && (err.statusCode === 429 || err.statusCode === 503)) {
        setErrorMsg(t('serverBusy', { seconds: err.retryAfterSeconds ?? 60 }));
        return;
      }
      setErrorMsg(err instanceof ApiError ? err.message : 'Verification failed');
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
      <Card className="w-full max-w-md space-y-6">
        <header className="space-y-1">
          <h1 className="text-xl font-semibold text-slate-900">
            {step === 'LOGIN'
              ? t('signInTitle')
              : step === 'MFA_ENROLLMENT_REQUIRED'
                ? t('mfaSetupTitle')
                : t('mfaVerifyTitle')}
          </h1>
          <p className="text-sm text-slate-600">
            {step === 'MFA_ENROLLMENT_REQUIRED' ? t('mfaSetupHint') : 'RBAC + MFA Protected Portal'}
          </p>
        </header>

        {errorMsg && (
          <div
            role="alert"
            className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-900"
          >
            {errorMsg}
          </div>
        )}

        {step === 'LOGIN' && (
          <form onSubmit={loginForm.handleSubmit(onLogin)} className="space-y-4" noValidate>
            <div className="space-y-1.5">
              <label htmlFor="email" className="block text-sm font-medium text-slate-800">
                {t('email')}
              </label>
              <Input id="email" type="email" autoComplete="email" {...loginForm.register('email')} />
              {loginForm.formState.errors.email && (
                <p className="text-xs text-red-700">{loginForm.formState.errors.email.message}</p>
              )}
            </div>

            <div className="space-y-1.5">
              <label htmlFor="password" className="block text-sm font-medium text-slate-800">
                {t('password')}
              </label>
              <Input
                id="password"
                type="password"
                autoComplete="current-password"
                {...loginForm.register('password')}
              />
              {loginForm.formState.errors.password && (
                <p className="text-xs text-red-700">{loginForm.formState.errors.password.message}</p>
              )}
            </div>

            <Button type="submit" className="w-full" disabled={loginForm.formState.isSubmitting}>
              {loginForm.formState.isSubmitting ? t('signingInButton') : t('signInButton')}
            </Button>
          </form>
        )}

        {(step === 'MFA_REQUIRED' || step === 'MFA_ENROLLMENT_REQUIRED') && (
          <form onSubmit={mfaForm.handleSubmit(onVerifyMfa)} className="space-y-4" noValidate>
            {qrDataUrl && (
              <div className="flex flex-col items-center space-y-2 rounded-md border border-slate-200 bg-slate-50 p-3">
                <img src={qrDataUrl} alt="Authenticator QR Code" className="h-40 w-40" />
                {manualSecret && (
                  <code className="text-xs text-slate-700">Secret: {manualSecret}</code>
                )}
              </div>
            )}

            <div className="space-y-1.5">
              <label htmlFor="totp" className="block text-sm font-medium text-slate-800">
                {t('totpCode')}
              </label>
              <Input id="totp" inputMode="numeric" autoComplete="one-time-code" {...mfaForm.register('token')} />
              {mfaForm.formState.errors.token && (
                <p className="text-xs text-red-700">{mfaForm.formState.errors.token.message}</p>
              )}
            </div>

            <Button type="submit" className="w-full" disabled={mfaForm.formState.isSubmitting}>
              {step === 'MFA_ENROLLMENT_REQUIRED' ? t('enableMfaButton') : t('verifyButton')}
            </Button>
          </form>
        )}

        {step === 'BACKUP_CODES' && (
          <div className="space-y-4">
            <p className="text-sm text-slate-700">
              Store these single-use backup codes safely. They will not be shown again:
            </p>
            <ul className="grid grid-cols-2 gap-2 rounded-md border border-slate-200 bg-slate-50 p-3 font-mono text-xs">
              {backupCodes.map((code) => (
                <li key={code}>{code}</li>
              ))}
            </ul>
            <Button className="w-full" onClick={() => router.push(`/${locale}/dashboard`)}>
              Continue to Dashboard
            </Button>
          </div>
        )}

        <footer className="flex items-center justify-between border-t border-slate-200 pt-4 text-xs text-slate-700">
          <Link href={`/${locale}/admissions-enquiry`} className="font-medium text-blue-700 hover:underline">
            Public Admissions Enquiry
          </Link>
          <Link
            href={`/${locale === 'en' ? 'hi' : 'en'}/login`}
            className="font-medium text-slate-700 hover:underline"
          >
            {locale === 'en' ? 'हिन्दी' : 'English'}
          </Link>
        </footer>
      </Card>
    </main>
  );
}
