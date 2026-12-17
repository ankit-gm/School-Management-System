import { Logger, UnauthorizedException } from '@nestjs/common';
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

  it('SmtpTlsMailProvider rejects unauthenticated STARTTLS / connection failure cleanly within timeout', async () => {
    // Plain TCP server returning 500 when STARTTLS is requested -> verifies TLS upgrade requirement enforced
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
      const smtpTls = new SmtpTlsMailProvider({
        host: '127.0.0.1',
        port: addr.port,
        user: 'smtp-user',
        pass: 'smtp-pass-value',
        rejectUnauthorized: false,
        timeoutMs: 1000,
      });
      await expect(
        smtpTls.send({
          from: 'no-reply@school.example',
          to: 'parent@example.org',
          subject: 'Hello',
          text: 'Secret OTP 998877',
        }),
      ).rejects.toThrow(/SMTP TLS command rejected with status 454/);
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

  it('CommunicationsService verifies delivery webhook HMAC signature, rejects spoofed callbacks (401), and updates status', async () => {
    const repo = {
      updateDeliveryStatusByProviderMessageId: vi.fn().mockResolvedValue(1),
    };
    const audit = {
      log: vi.fn().mockResolvedValue(undefined),
    };
    const webhookSecret = 'test-webhook-hmac-secret-32-chars-min';
    const config = {
      get: vi.fn((k: string) => {
        if (k === 'MESSAGE_RETENTION_DAYS') return 180;
        if (k === 'COMM_WEBHOOK_SECRET') return webhookSecret;
        return undefined;
      }),
    };

    const commService = new CommunicationsService(
      repo as never,
      audit as never,
      {} as never,
      {} as never,
      config as never,
      {} as never,
    );

    const payload = {
      providerMessageId: 'dlt-msg-999',
      event: 'BOUNCED' as const,
      reasonCode: 'INVALID_NUMBER',
    };
    const rawBody = Buffer.from(JSON.stringify(payload), 'utf8');

    // Spoofed signature must fail with 401 and audit DENIED
    await expect(
      commService.handleDeliveryCallback(rawBody, 'deadbeef'.repeat(8), payload),
    ).rejects.toThrow(UnauthorizedException);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'COMM_DELIVERY_CALLBACK_REJECTED',
        status: 'DENIED',
      }),
    );

    // Valid HMAC-SHA256 updates delivery status to FAILED
    const validSig = createHmac('sha256', webhookSecret).update(rawBody).digest('hex');
    const okRes = await commService.handleDeliveryCallback(rawBody, validSig, payload);
    expect(okRes).toEqual({ received: true, updatedCount: 1, status: 'FAILED' });
    expect(repo.updateDeliveryStatusByProviderMessageId).toHaveBeenCalledWith(
      'dlt-msg-999',
      'FAILED',
    );
  });
});
