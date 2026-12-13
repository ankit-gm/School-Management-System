'use client';

import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { ApiError, apiFetch } from '@/lib/api-client';

interface CaptchaAndOptions {
  challengeId: string;
  question: string;
  signature: string;
  academicYears: Array<{ id: string; name: string; isCurrent: boolean }>;
  gradeLevels: Array<{ id: string; code: string; name: string }>;
}

export default function PublicAdmissionsEnquiryPage() {
  const t = useTranslations('publicAdmissions');
  const locale = useLocale();

  const [meta, setMeta] = useState<CaptchaAndOptions | null>(null);
  const [guardianEmail, setGuardianEmail] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [otpVerificationToken, setOtpVerificationToken] = useState('');

  const [applicantName, setApplicantName] = useState('');
  const [guardianName, setGuardianName] = useState('');
  const [guardianPhone, setGuardianPhone] = useState('+91-9876500001');
  const [academicYearId, setAcademicYearId] = useState('');
  const [targetGradeId, setTargetGradeId] = useState('');
  const [captchaAnswer, setCaptchaAnswer] = useState('');
  const [consentAccepted, setConsentAccepted] = useState(false);

  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [referenceNumber, setReferenceNumber] = useState<string | null>(null);
  const [lookupResult, setLookupResult] = useState<string | null>(null);

  async function loadChallenge() {
    try {
      const data = await apiFetch<CaptchaAndOptions>('/admissions/public/captcha');
      setMeta(data);
      setAcademicYearId((prev) => prev || data.academicYears[0]?.id || '');
      setTargetGradeId((prev) => prev || data.gradeLevels[0]?.id || '');
    } catch {
      setErrorMessage('Unable to load admissions form metadata.');
    }
  }

  useEffect(() => {
    void apiFetch<CaptchaAndOptions>('/admissions/public/captcha')
      .then((data) => {
        setMeta(data);
        if (data.academicYears[0]) setAcademicYearId(data.academicYears[0].id);
        if (data.gradeLevels[0]) setTargetGradeId(data.gradeLevels[0].id);
      })
      .catch(() => {
        setErrorMessage('Unable to load admissions form metadata.');
      });
  }, []);

  async function handleRequestOtp() {
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      await apiFetch('/admissions/public/otp/request', {
        method: 'POST',
        body: JSON.stringify({ channel: 'EMAIL', target: guardianEmail }),
      });
      setOtpSent(true);
      setStatusMessage('Verification OTP sent to guardian email.');
    } catch (err) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Unable to send OTP');
    }
  }

  async function handleVerifyOtp() {
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await apiFetch<{ verified: boolean; verificationToken: string }>(
        '/admissions/public/otp/verify',
        {
          method: 'POST',
          body: JSON.stringify({ channel: 'EMAIL', target: guardianEmail, code: otpCode }),
        },
      );
      setOtpVerificationToken(res.verificationToken);
      setStatusMessage('Guardian email OTP verified.');
    } catch (err) {
      setErrorMessage(err instanceof ApiError ? err.message : 'OTP verification failed');
    }
  }

  async function handleSubmitEnquiry(e: FormEvent) {
    e.preventDefault();
    if (!meta) return;
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await apiFetch<{ referenceNumber: string }>('/admissions/public/enquiry', {
        method: 'POST',
        body: JSON.stringify({
          applicantName,
          guardianName,
          guardianPhone,
          guardianEmail,
          academicYearId,
          targetGradeId,
          consentAccepted,
          otpVerificationToken,
          captchaChallengeId: meta.challengeId,
          captchaAnswer,
          captchaSignature: meta.signature,
        }),
      });
      setReferenceNumber(res.referenceNumber);
      setStatusMessage(`Enquiry submitted! Reference: ${res.referenceNumber}`);
      await loadChallenge();
      setCaptchaAnswer('');
    } catch (err) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Unable to submit enquiry');
    }
  }

  async function handleCheckStatus() {
    if (!meta || !referenceNumber) return;
    setErrorMessage(null);
    try {
      const res = await apiFetch<{ found: boolean; status?: string }>(
        '/admissions/public/status',
        {
          method: 'POST',
          body: JSON.stringify({
            referenceNumber,
            guardianContact: guardianEmail,
            captchaChallengeId: meta.challengeId,
            captchaAnswer,
            captchaSignature: meta.signature,
          }),
        },
      );
      setLookupResult(res.found ? `Current status: ${res.status}` : 'No matching enquiry found');
    } catch (err) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Status check failed');
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
      <Card className="w-full max-w-xl space-y-6">
        <header className="space-y-1">
          <div className="flex items-center justify-between">
            <h1 className="text-xl font-semibold text-slate-900">{t('title')}</h1>
            <Link href={`/${locale}/login`} className="text-xs font-medium text-blue-700 hover:underline">
              {t('backToLogin')}
            </Link>
          </div>
          <p className="text-sm text-slate-600">{t('subtitle')}</p>
        </header>

        {errorMessage && (
          <div role="alert" className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-900">
            {errorMessage}
          </div>
        )}
        {statusMessage && (
          <div role="status" className="rounded-md border border-green-300 bg-green-50 px-3 py-2 text-sm text-green-900">
            {statusMessage}
          </div>
        )}

        <section aria-label="Guardian OTP verification" className="space-y-3 rounded-md border border-slate-200 p-4">
          <div className="space-y-1.5">
            <label htmlFor="guardian-email" className="block text-sm font-medium text-slate-800">
              {t('guardianEmail')}
            </label>
            <div className="flex gap-2">
              <Input
                id="guardian-email"
                type="email"
                value={guardianEmail}
                onChange={(e) => setGuardianEmail(e.target.value)}
                placeholder="guardian@example.local"
              />
              <Button type="button" onClick={handleRequestOtp} disabled={!guardianEmail}>
                {t('sendOtp')}
              </Button>
            </div>
          </div>

          {otpSent && (
            <div className="space-y-1.5">
              <label htmlFor="otp-code" className="block text-sm font-medium text-slate-800">
                {t('otpCode')}
              </label>
              <div className="flex gap-2">
                <Input
                  id="otp-code"
                  inputMode="numeric"
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value)}
                  placeholder="123456"
                />
                <Button type="button" variant="secondary" onClick={handleVerifyOtp} disabled={!otpCode}>
                  {t('verifyOtp')}
                </Button>
              </div>
            </div>
          )}
        </section>

        <form onSubmit={handleSubmitEnquiry} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label htmlFor="applicant-name" className="block text-sm font-medium text-slate-800">
                {t('applicantName')}
              </label>
              <Input
                id="applicant-name"
                required
                value={applicantName}
                onChange={(e) => setApplicantName(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="guardian-name" className="block text-sm font-medium text-slate-800">
                {t('guardianName')}
              </label>
              <Input
                id="guardian-name"
                required
                value={guardianName}
                onChange={(e) => setGuardianName(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="guardian-phone" className="block text-sm font-medium text-slate-800">
                {t('guardianPhone')}
              </label>
              <Input
                id="guardian-phone"
                required
                value={guardianPhone}
                onChange={(e) => setGuardianPhone(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="target-grade" className="block text-sm font-medium text-slate-800">
                {t('targetGrade')}
              </label>
              <select
                id="target-grade"
                value={targetGradeId}
                onChange={(e) => setTargetGradeId(e.target.value)}
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              >
                {meta?.gradeLevels.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5 sm:col-span-2">
              <label htmlFor="academic-year" className="block text-sm font-medium text-slate-800">
                {t('academicYear')}
              </label>
              <select
                id="academic-year"
                value={academicYearId}
                onChange={(e) => setAcademicYearId(e.target.value)}
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              >
                {meta?.academicYears.map((y) => (
                  <option key={y.id} value={y.id}>
                    {y.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="captcha-answer" className="block text-sm font-medium text-slate-800">
              {t('captchaLabel')}: {meta?.question ?? 'Loading...'}
            </label>
            <Input
              id="captcha-answer"
              required
              value={captchaAnswer}
              onChange={(e) => setCaptchaAnswer(e.target.value)}
            />
          </div>

          <label className="flex items-start gap-2 text-sm text-slate-700">
            <input
              type="checkbox"
              checked={consentAccepted}
              onChange={(e) => setConsentAccepted(e.target.checked)}
              className="mt-1"
            />
            <span>{t('consentLabel')}</span>
          </label>

          <Button type="submit" className="w-full" disabled={!otpVerificationToken || !consentAccepted}>
            {t('submit')}
          </Button>
        </form>

        {referenceNumber && (
          <div className="space-y-2 rounded-md border border-slate-200 bg-slate-50 p-4 text-sm">
            <p className="font-medium text-slate-900">Reference Number: {referenceNumber}</p>
            <div className="flex items-center gap-2">
              <Button type="button" size="sm" variant="outline" onClick={handleCheckStatus} disabled={!captchaAnswer}>
                Check Status with Ref + Email
              </Button>
              {lookupResult && <span className="text-slate-700">{lookupResult}</span>}
            </div>
          </div>
        )}
      </Card>
    </main>
  );
}
