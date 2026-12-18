import { Logger, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import type { Job } from 'bullmq';
import { createHmac } from 'node:crypto';
import * as net from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  NOTIFICATIONS_DLQ_KEY,
  NotificationsProcessor,
  type NotificationDispatchJob,
} from '../../modules/communications/notifications.processor';
import { CommunicationsService } from '../../modules/communications/communications.service';
import { SandboxSmsProvider, TraiDltSmsProvider } from '../sms/sms.provider';
import { SmsTransportService } from '../sms/sms-transport.service';
import { MailTransportService } from './mail-transport.service';
import { HttpMailProvider, SandboxMailProvider, SmtpTlsMailProvider } from './mail.provider';

describe('PRE-LIVE-1 Email & TRAI DLT SMS Adapters (Mocked Providers, Retries, DLQ & Signed Callbacks)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('HttpMailProvider dispatches HTTPS email, handles 502 error, and surfaces timeout without leaking body', async () => {
    const okFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 'msg-http-1' }), { status: 202 }),
    );
    const provider = new HttpMailProvider({
      apiUrl: 'https://mail-api.example.org/v1/send',
      apiKey: 'mock-mail-api-key',
      timeoutMs: 1500,
      fetchFn: okFetch as unknown as typeof fetch,
    });

    const sent = await provider.send({
      from: 'no-reply@school.example',
      to: 'parent@example.org',
      subject: 'Term Fee Notice',
      text: 'Secret OTP 654321 for fee consent',
    });
    expect(sent).toEqual({ providerMessageId: 'msg-http-1', mode: 'http-api' });
    expect(okFetch).toHaveBeenCalledTimes(1);

    const failFetch = vi.fn().mockResolvedValue(new Response('bad gateway', { status: 502 }));
    const failProvider = new HttpMailProvider({
      apiUrl: 'https://mail-api.example.org/v1/send',
      apiKey: 'mock-mail-api-key',
      timeoutMs: 1500,
      fetchFn: failFetch as unknown as typeof fetch,
    });
    await expect(
      failProvider.send({
        from: 'no-reply@school.example',
        to: 'parent@example.org',
        subject: 'Subj',
        text: 'Sensitive body',
      }),
    ).rejects.toThrow('HTTP mail provider returned status 502');

    const timeoutFetch = vi.fn().mockRejectedValue(
      Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }),
    );
    const timeoutProvider = new HttpMailProvider({
      apiUrl: 'https://mail-api.example.org/v1/send',
      apiKey: 'mock-mail-api-key',
      timeoutMs: 200,
      fetchFn: timeoutFetch as unknown as typeof fetch,
    });
    await expect(
      timeoutProvider.send({
        from: 'no-reply@school.example',
        to: 'parent@example.org',
        subject: 'Subj',
        text: 'Sensitive body',
      }),
    ).rejects.toThrow(/aborted due to timeout/i);
  });

  it('TraiDltSmsProvider validates PE/Sender/Template IDs, handles failure/timeout, and leaks zero phone numbers or bodies in logs/errors', async () => {
    const logSpy = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const capturedPayloads: Array<Record<string, unknown>> = [];
    const okFetch = vi.fn(async (_url: string, init?: RequestInit) => {
      capturedPayloads.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(JSON.stringify({ messageId: 'dlt-msg-999' }), { status: 200 });
    });

    const smsProvider = new TraiDltSmsProvider({
      apiUrl: 'https://dlt.example.org/v1/sms',
      apiKey: 'mock-sms-api-key',
      peEntityId: '1101999999999999999',
      senderId: 'SCHSMS',
      timeoutMs: 1500,
      fetchFn: okFetch as unknown as typeof fetch,
    });

    const config = {
      get: vi.fn((k: string) => {
        if (k === 'NODE_ENV') return 'test';
        if (k === 'SMS_DLT_TEMPLATE_OTP') return '1107999000111222333';
        return undefined;
      }),
    };
    const svc = new SmsTransportService(
      config as never,
      { getClient: () => ({}) } as never,
      smsProvider,
    );

    const secretPhone = '+919876501234';
    const secretOtp = '847291';
    const res = await svc.sendSms({
      toPhone: secretPhone,
      purpose: 'OTP',
      variables: { var1: secretOtp, var2: '5' },
      renderedText: `Your verification OTP is ${secretOtp}. Valid for 5 minutes.`,
    });

    expect(res).toEqual({
      providerMessageId: 'dlt-msg-999',
      mode: 'trai-dlt-http',
      dltTemplateId: '1107999000111222333',
    });
    expect(capturedPayloads[0]).toMatchObject({
      peEntityId: '1101999999999999999',
      senderId: 'SCHSMS',
      templateId: '1107999000111222333',
      purpose: 'OTP',
      to: secretPhone,
    });

    // Verify logs NEVER include phone numbers or OTP/body
    const loggedSerialized = JSON.stringify(logSpy.mock.calls);
    expect(loggedSerialized).not.toContain(secretPhone);
    expect(loggedSerialized).not.toContain(secretOtp);
    expect(loggedSerialized).toContain('dlt-msg-999');

    // Error handling omits phone numbers and body
    const errFetch = vi.fn().mockResolvedValue(new Response('gateway reject', { status: 503 }));
    const failSms = new TraiDltSmsProvider({
      apiUrl: 'https://dlt.example.org/v1/sms',
      apiKey: 'mock-sms-api-key',
      peEntityId: '1101999999999999999',
      senderId: 'SCHSMS',
      timeoutMs: 1000,
      fetchFn: errFetch as unknown as typeof fetch,
    });
    let thrownMsg = '';
    try {
      await failSms.send({
        toPhone: secretPhone,
        purpose: 'OTP',
        dltTemplateId: '1107999000111222333',
        variables: { var1: secretOtp },
        renderedText: `OTP ${secretOtp}`,
      });
    } catch (err) {
      thrownMsg = (err as Error).message;
    }
    expect(thrownMsg).toContain('status=503');
    expect(thrownMsg).not.toContain(secretPhone);
    expect(thrownMsg).not.toContain(secretOtp);

    // Timeout error
    const timeoutSms = new TraiDltSmsProvider({
      apiUrl: 'https://dlt.example.org/v1/sms',
      apiKey: 'mock-sms-api-key',
      peEntityId: '1101999999999999999',
      senderId: 'SCHSMS',
      timeoutMs: 200,
      fetchFn: vi
        .fn()
        .mockRejectedValue(Object.assign(new Error('Request timeout'), { name: 'AbortError' })) as unknown as typeof fetch,
    });
    await expect(
      timeoutSms.send({
        toPhone: secretPhone,
        purpose: 'NOTICE',
        dltTemplateId: '1107999000111222444',
        variables: { var1: 'Holiday' },
        renderedText: 'School holiday tomorrow',
      }),
    ).rejects.toThrow(/timeout/i);
  });

  it('HTTP providers enforce HTTPS-only, block SSRF internal/metadata targets, disallow redirects, and cap response size without logging bodies', async () => {
    const logSpy = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);

    for (const badUrl of [
      'http://mail-api.example.org/v1/send',
      'https://127.0.0.1/send',
      'https://169.254.169.254/latest/meta-data/',
      'https://10.0.0.5/internal',
      'https://192.168.1.10/relay',
      'https://[::1]/send',
      'https://metadata.google.internal/computeMetadata/v1',
      'https://user:pass@mail-api.example.org/send',
    ]) {
      const ssrfMail = new HttpMailProvider({
        apiUrl: badUrl,
        apiKey: 'mock-key',
        timeoutMs: 1000,
        fetchFn: vi.fn() as unknown as typeof fetch,
      });
      await expect(
        ssrfMail.send({ from: 'no-reply@school.example', to: 'p@example.org', subject: 'Hi', text: 'Body' }),
      ).rejects.toThrow();

      const ssrfSms = new TraiDltSmsProvider({
        apiUrl: badUrl,
        apiKey: 'mock-key',
        peEntityId: '1101999999999999999',
        senderId: 'SCHSMS',
        timeoutMs: 1000,
        fetchFn: vi.fn() as unknown as typeof fetch,
      });
      await expect(
        ssrfSms.send({
          toPhone: '+919876501234',
          purpose: 'OTP',
          dltTemplateId: '1107999',
          variables: { var1: '123456' },
          renderedText: 'OTP 123456',
        }),
      ).rejects.toThrow();
    }

    // Redirects rejected explicitly (redirect: 'error')
    const redirectFetch = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.redirect).toBe('error');
      throw new TypeError('unexpected redirect');
    });
    const redirectProvider = new HttpMailProvider({
      apiUrl: 'https://mail-api.example.org/v1/send',
      apiKey: 'mock-key',
      timeoutMs: 1000,
      fetchFn: redirectFetch as unknown as typeof fetch,
    });
    await expect(
      redirectProvider.send({ from: 'a@b.c', to: 'x@y.z', subject: 'Test', text: 'Body' }),
    ).rejects.toThrow(/redirect/i);

    // Oversized upstream body (> 64 KB) rejected and never echoed in errors or logs
    const secretChunk = 'SENSITIVE-PROVIDER-LEAK-'.repeat(4000);
    const oversizedProvider = new HttpMailProvider({
      apiUrl: 'https://mail-api.example.org/v1/send',
      apiKey: 'mock-key',
      timeoutMs: 1000,
      fetchFn: vi.fn().mockResolvedValue(new Response(secretChunk, { status: 200 })) as unknown as typeof fetch,
    });
    await expect(
      oversizedProvider.send({ from: 'a@b.c', to: 'x@y.z', subject: 'Test', text: 'Body' }),
    ).rejects.toThrow(/safety limit/i);
    expect(JSON.stringify(logSpy.mock.calls)).not.toContain('SENSITIVE-PROVIDER-LEAK');
  });

  it('refuses SandboxMailProvider and SandboxSmsProvider when NODE_ENV=production', async () => {
    const sbMail = new SandboxMailProvider('localhost', 1025, async () => undefined, 'production');
    await expect(
      sbMail.send({ from: 'a@b.c', to: 'x@y.z', subject: 'hi', text: 'hi' }),
    ).rejects.toThrow(/forbidden when NODE_ENV=production/i);

    const sbSms = new SandboxSmsProvider(async () => undefined, 'production');
    await expect(
      sbSms.send({
        toPhone: '+919999999999',
        purpose: 'OTP',
        dltTemplateId: '1107',
        variables: { var1: '123456' },
        renderedText: '123456',
      }),
    ).rejects.toThrow(/forbidden when NODE_ENV=production/i);

    const prodConfig = {
      get: vi.fn((k: string) => {
        if (k === 'NODE_ENV') return 'production';
        if (k === 'MAIL_PROVIDER') return 'sandbox';
        if (k === 'SMS_PROVIDER') return 'sandbox';
        if (k === 'SMTP_FROM') return 'no-reply@school.example';
        return undefined;
      }),
    };
    expect(() => new MailTransportService(prodConfig as never, { getClient: () => ({}) } as never)).toThrow(
      /forbidden in production/i,
    );
    expect(() => new SmsTransportService(prodConfig as never, { getClient: () => ({}) } as never)).toThrow(
      /forbidden in production/i,
    );
  });

  it('SmtpTlsMailProvider uses nodemailer with TLS 1.2+, AUTH strictly after TLS, cert verification, and CRLF injection blocking', async () => {
    const capturedOpts: Array<Record<string, unknown>> = [];
    const fakeSendMail = vi.fn().mockResolvedValue({ messageId: '<nm-msg-1@sms.local>' });
    const fakeClose = vi.fn();

    const smtpTls = new SmtpTlsMailProvider({
      host: 'email-smtp.ap-south-1.amazonaws.com',
      port: 587,
      user: 'smtp-user',
      pass: 'smtp-pass-value',
      rejectUnauthorized: true,
      timeoutMs: 2500,
      createTransportFn: ((opts) => {
        capturedOpts.push(opts as unknown as Record<string, unknown>);
        return { sendMail: fakeSendMail, close: fakeClose } as never;
      }),
    });

    const sent = await smtpTls.send({
      from: 'no-reply@school.example',
      to: 'parent@example.org',
      subject: 'Hello',
      text: 'Secret OTP 998877',
    });
    expect(sent).toEqual({ providerMessageId: '<nm-msg-1@sms.local>', mode: 'smtp-tls' });
    expect(capturedOpts[0]).toMatchObject({
      host: 'email-smtp.ap-south-1.amazonaws.com',
      port: 587,
      secure: false,
      requireTLS: true,
      auth: { user: 'smtp-user', pass: 'smtp-pass-value' },
      tls: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
    });
    expect(fakeClose).toHaveBeenCalledTimes(1);

    // Reject CRLF / header-injection attempts BEFORE hitting nodemailer transport
    for (const badReq of [
      { from: 'a@b.c', to: 'victim@example.org\r\nBcc: attacker@evil.test', subject: 'Hi', text: 'x' },
      { from: 'a@b.c', to: 'victim@example.org', subject: 'Hi\nX-Injected: 1', text: 'x' },
      { from: 'a@b.c\0bad', to: 'victim@example.org', subject: 'Hi', text: 'x' },
    ]) {
      await expect(smtpTls.send(badReq)).rejects.toThrow(/Header injection/i);
    }
    expect(fakeSendMail).toHaveBeenCalledTimes(1);

    // Plain TCP server rejecting STARTTLS must still fail cleanly with real nodemailer transport
    const server = net.createServer((socket) => {
      socket.write('220 mock-smtp.local ESMTP\r\n');
      socket.on('data', (chunk) => {
        const line = chunk.toString('utf8');
        if (line.startsWith('EHLO')) {
          socket.write('250-mock-smtp.local\r\n250 STARTTLS\r\n');
        } else if (line.startsWith('STARTTLS')) {
          socket.write('454 TLS not available\r\n');
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as net.AddressInfo;

    try {
      const realSocketSmtp = new SmtpTlsMailProvider({
        host: '127.0.0.1',
        port: addr.port,
        user: 'smtp-user',
        pass: 'smtp-pass-value',
        rejectUnauthorized: true,
        timeoutMs: 1500,
      });
      await expect(
        realSocketSmtp.send({
          from: 'no-reply@school.example',
          to: 'parent@example.org',
          subject: 'Hello',
          text: 'Secret OTP 998877',
        }),
      ).rejects.toThrow(/SMTP TLS delivery failed/);
    } finally {
      server.close();
    }
  });

  it('NotificationsProcessor rethrows on transient failure for retry and dead-letters exhausted jobs without PII', async () => {
    const errSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const redisClient = {
      lpush: vi.fn().mockResolvedValue(1),
      ltrim: vi.fn().mockResolvedValue('OK'),
    };
    const repo = {
      markNotificationDelivered: vi.fn().mockResolvedValue(undefined),
      markNotificationFailed: vi.fn().mockResolvedValue(undefined),
      findNotificationRecipientPhone: vi.fn().mockResolvedValue('+919811112222'),
    };
    const mail = {
      sendMail: vi.fn().mockRejectedValue(new Error('Upstream mail timeout')),
    };
    const sms = {
      sendSms: vi.fn().mockResolvedValue({
        providerMessageId: 'dlt-ok-1',
        mode: 'trai-dlt-http',
        dltTemplateId: '1107',
      }),
    };

    const processor = new NotificationsProcessor(
      mail as never,
      sms as never,
      { getClient: () => redisClient } as never,
      repo as never,
    );

    const smsJob = {
      name: 'communications-dispatch',
      data: {
        notificationId: 'notif-sms-1',
        channel: 'SMS',
        title: 'Fee Reminder',
        body: 'Due on 20th',
      },
      attemptsMade: 1,
      opts: { attempts: 4 },
    } as unknown as Job<NotificationDispatchJob>;

    await expect(processor.process(smsJob)).resolves.toEqual({ delivered: true });
    expect(sms.sendSms).toHaveBeenCalledWith(
      expect.objectContaining({ toPhone: '+919811112222', purpose: 'NOTICE', correlationId: 'notif-sms-1' }),
    );
    expect(repo.markNotificationDelivered).toHaveBeenCalledWith('notif-sms-1', 'dlt-ok-1');

    // Transient email outage throws to trigger BullMQ backoff retry
    const emailJob = {
      name: 'communications-dispatch',
      data: {
        notificationId: 'notif-email-1',
        channel: 'EMAIL',
        recipientEmail: 'parent@example.org',
        title: 'Notice',
        body: 'Confidential student notice body',
      },
      attemptsMade: 4,
      opts: { attempts: 4 },
    } as unknown as Job<NotificationDispatchJob>;

    await expect(processor.process(emailJob)).rejects.toThrow('Upstream mail timeout');
    await processor.handleFailedJob(emailJob, new Error('Upstream mail timeout'));

    expect(repo.markNotificationFailed).toHaveBeenCalledWith('notif-email-1');
    expect(redisClient.lpush).toHaveBeenCalledWith(
      NOTIFICATIONS_DLQ_KEY,
      expect.stringContaining('"notificationId":"notif-email-1"'),
    );
    const dlqPayload = String(redisClient.lpush.mock.calls[0]?.[1] ?? '');
    expect(dlqPayload).not.toContain('Confidential student notice body');
    expect(dlqPayload).not.toContain('parent@example.org');
    expect(JSON.stringify(errSpy.mock.calls)).not.toContain('Confidential student notice body');
  });

  it('CommunicationsService enforces timestamp window, replay protection, secret rotation, and monotonic transitions', async () => {
    let currentState: 'QUEUED' | 'SENT' | 'DELIVERED' | 'FAILED' = 'QUEUED';
    const seenKeys = new Set<string>();
    const redisClient = {
      set: vi.fn(async (key: string, _val: string, _ex: string, _ttl: number, _nx: string) => {
        if (seenKeys.has(key)) return null;
        seenKeys.add(key);
        return 'OK';
      }),
    };
    const repo = {
      updateDeliveryStatusByProviderMessageId: vi.fn(
        async (_id: string, next: 'SENT' | 'DELIVERED' | 'FAILED') => {
          if (next === 'SENT' && currentState === 'QUEUED') {
            currentState = 'SENT';
            return 1;
          }
          if (
            (next === 'DELIVERED' || next === 'FAILED') &&
            (currentState === 'QUEUED' || currentState === 'SENT')
          ) {
            currentState = next;
            return 1;
          }
          return 0;
        },
      ),
    };
    const audit = {
      log: vi.fn().mockResolvedValue(undefined),
    };
    const activeSecret = 'ses-active-secret-at-least-32-chars!!';
    const previousSecret = 'ses-previous-secret-at-least-32-ch!';
    const config = {
      get: vi.fn((k: string) => {
        if (k === 'MESSAGE_RETENTION_DAYS') return 180;
        if (k === 'COMM_WEBHOOK_SECRET') return 'fallback-secret-at-least-32-chars!!';
        if (k === 'COMM_WEBHOOK_TOLERANCE_SECONDS') return 300;
        if (k === 'COMM_WEBHOOK_SECRETS_JSON') {
          return JSON.stringify({ ses: [activeSecret, previousSecret] });
        }
        return undefined;
      }),
    };

    const commService = new CommunicationsService(
      repo as never,
      audit as never,
      {} as never,
      { getClient: () => redisClient } as never,
      config as never,
      {} as never,
    );

    const sign = (secret: string, ts: string, rawBody: Buffer) =>
      createHmac('sha256', secret)
        .update(Buffer.concat([Buffer.from(`${ts}.`, 'utf8'), rawBody]))
        .digest('hex');

    const nowTs = String(Math.floor(Date.now() / 1000));
    const deliveredPayload = { providerMessageId: 'dlt-msg-999', event: 'DELIVERED' as const };
    const deliveredRaw = Buffer.from(JSON.stringify(deliveredPayload), 'utf8');

    // 1. Spoofed signature -> 401 DENIED
    await expect(
      commService.handleDeliveryCallback(
        deliveredRaw,
        { signature: 'deadbeef'.repeat(8), timestamp: nowTs, webhookId: 'evt-1', provider: 'ses' },
        deliveredPayload,
      ),
    ).rejects.toThrow(UnauthorizedException);

    // 2. Expired timestamp (> 300s) -> 401 DENIED even with valid HMAC
    const staleTs = String(Number(nowTs) - 600);
    await expect(
      commService.handleDeliveryCallback(
        deliveredRaw,
        { signature: sign(activeSecret, staleTs, deliveredRaw), timestamp: staleTs, webhookId: 'evt-2', provider: 'ses' },
        deliveredPayload,
      ),
    ).rejects.toThrow(UnauthorizedException);

    // 3. Unknown provider -> 401 DENIED
    await expect(
      commService.handleDeliveryCallback(
        deliveredRaw,
        { signature: sign(activeSecret, nowTs, deliveredRaw), timestamp: nowTs, webhookId: 'evt-3', provider: 'rogue' },
        deliveredPayload,
      ),
    ).rejects.toThrow(UnauthorizedException);

    // 4. Valid rotated (previous) secret transitions QUEUED -> DELIVERED
    const deliveredRes = await commService.handleDeliveryCallback(
      deliveredRaw,
      {
        signature: `sha256=${sign(previousSecret, nowTs, deliveredRaw)}`,
        timestamp: nowTs,
        webhookId: 'evt-delivered-1',
        provider: 'ses',
      },
      deliveredPayload,
    );
    expect(deliveredRes).toEqual({ received: true, updatedCount: 1, status: 'DELIVERED' });
    expect(currentState).toBe('DELIVERED');

    // 5. Exact replay of evt-delivered-1 -> 401 DENIED (Redis NX block)
    await expect(
      commService.handleDeliveryCallback(
        deliveredRaw,
        {
          signature: sign(previousSecret, nowTs, deliveredRaw),
          timestamp: nowTs,
          webhookId: 'evt-delivered-1',
          provider: 'ses',
        },
        deliveredPayload,
      ),
    ).rejects.toThrow(UnauthorizedException);

    // 6. Out-of-order late 'SENT' or 'BOUNCED' event with fresh webhookId MUST NOT overwrite DELIVERED
    const lateSentPayload = { providerMessageId: 'dlt-msg-999', event: 'SENT' as const };
    const lateSentRaw = Buffer.from(JSON.stringify(lateSentPayload), 'utf8');
    const lateSentRes = await commService.handleDeliveryCallback(
      lateSentRaw,
      {
        signature: sign(activeSecret, nowTs, lateSentRaw),
        timestamp: nowTs,
        webhookId: 'evt-late-sent',
        provider: 'ses',
      },
      lateSentPayload,
    );
    expect(lateSentRes).toEqual({ received: true, updatedCount: 0, status: 'SENT' });
    expect(currentState).toBe('DELIVERED');

    // 7. Fail closed (503) if Redis replay cache is down or unavailable; never mutate DB status
    const downRedisClient = {
      set: vi.fn().mockRejectedValue(new Error('ECONNREFUSED redis:6379')),
    };
    const downCommService = new CommunicationsService(
      repo as never,
      audit as never,
      {} as never,
      { getClient: () => downRedisClient } as never,
      config as never,
      {} as never,
    );
    const freshPayload = { providerMessageId: 'dlt-msg-999', event: 'FAILED' as const };
    const freshRaw = Buffer.from(JSON.stringify(freshPayload), 'utf8');
    const callsBeforeDown = repo.updateDeliveryStatusByProviderMessageId.mock.calls.length;
    await expect(
      downCommService.handleDeliveryCallback(
        freshRaw,
        {
          signature: sign(activeSecret, nowTs, freshRaw),
          timestamp: nowTs,
          webhookId: 'evt-redis-down',
          provider: 'ses',
        },
        freshPayload,
      ),
    ).rejects.toThrow(ServiceUnavailableException);
    expect(repo.updateDeliveryStatusByProviderMessageId).toHaveBeenCalledTimes(callsBeforeDown);
  });
});
