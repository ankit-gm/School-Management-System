import { containsCrLfOrNull } from '@sms/shared';
import { randomUUID } from 'node:crypto';
import * as net from 'node:net';
import nodemailer, { type Transporter } from 'nodemailer';
import type SMTPTransport from 'nodemailer/lib/smtp-transport';
import { readBoundedResponseText, validateExternalHttpsUrl } from '../security/ssrf-url';

export interface MailSendRequest {
  from: string;
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export interface MailSendResult {
  providerMessageId: string;
  mode: 'sandbox-smtp' | 'sandbox-buffer' | 'smtp-tls' | 'http-api';
}

export interface MailProvider {
  readonly modeName: 'sandbox' | 'smtp_tls' | 'http_api';
  send(request: MailSendRequest): Promise<MailSendResult>;
}

function assertSafeMailHeaders(request: MailSendRequest): void {
  if (
    containsCrLfOrNull(request.from) ||
    containsCrLfOrNull(request.to) ||
    containsCrLfOrNull(request.subject)
  ) {
    throw new Error('Header injection characters (CR/LF/NULL) are forbidden in mail headers');
  }
}

export interface SmtpTlsConfig {
  host: string;
  port: number;
  user: string;
  pass: string;
  rejectUnauthorized: boolean;
  timeoutMs: number;
  createTransportFn?: (options: SMTPTransport.Options) => Transporter<SMTPTransport.SentMessageInfo>;
}

/**
 * Authenticated SMTP over TLS via nodemailer (SMTPS on 465 or STARTTLS-enforced submission on 587).
 * Enforces TLS 1.2+ minimum protocol, mandatory AUTH strictly after TLS, strict certificate
 * validation in production, and CRLF header-injection blocking without logging PII/bodies.
 */
export class SmtpTlsMailProvider implements MailProvider {
  readonly modeName = 'smtp_tls' as const;

  constructor(private readonly cfg: SmtpTlsConfig) {}

  async send(request: MailSendRequest): Promise<MailSendResult> {
    assertSafeMailHeaders(request);

    if (!this.cfg.user || !this.cfg.pass) {
      throw new Error('SMTP_USER and SMTP_PASS are required for smtp_tls mail provider');
    }

    const messageId = `<${randomUUID()}@sms.local>`;
    const transportFactory =
      this.cfg.createTransportFn ??
      ((opts: SMTPTransport.Options) => nodemailer.createTransport(opts));

    const transporter = transportFactory({
      host: this.cfg.host,
      port: this.cfg.port,
      secure: this.cfg.port === 465,
      requireTLS: true,
      auth: {
        user: this.cfg.user,
        pass: this.cfg.pass,
      },
      tls: {
        minVersion: 'TLSv1.2',
        servername: this.cfg.host,
        rejectUnauthorized: this.cfg.rejectUnauthorized,
      },
      connectionTimeout: this.cfg.timeoutMs,
      greetingTimeout: this.cfg.timeoutMs,
      socketTimeout: this.cfg.timeoutMs,
    });

    try {
      const info = await transporter.sendMail({
        from: request.from,
        to: request.to,
        subject: request.subject,
        text: request.text,
        ...(request.html ? { html: request.html } : {}),
        messageId,
      });

      return {
        providerMessageId: info.messageId ?? messageId,
        mode: 'smtp-tls',
      };
    } catch (err) {
      const code = (err as { responseCode?: number; code?: string })?.responseCode ?? (err as { code?: string })?.code ?? 'error';
      throw new Error(`SMTP TLS delivery failed (${String(code)})`, { cause: err });
    } finally {
      transporter.close?.();
    }
  }
}

export interface HttpMailConfig {
  apiUrl: string;
  apiKey: string;
  timeoutMs: number;
  fetchFn?: typeof fetch;
}

/**
 * HTTPS transactional email API provider (SES / Postmark / Resend-compatible JSON API).
 */
export class HttpMailProvider implements MailProvider {
  readonly modeName = 'http_api' as const;

  constructor(private readonly cfg: HttpMailConfig) {}

  async send(request: MailSendRequest): Promise<MailSendResult> {
    assertSafeMailHeaders(request);

    if (!this.cfg.apiUrl || !this.cfg.apiKey) {
      throw new Error('MAIL_API_URL and MAIL_API_KEY are required for http_api mail provider');
    }
    const targetUrl = validateExternalHttpsUrl(this.cfg.apiUrl, 'MAIL_API_URL');

    const fetchImpl = this.cfg.fetchFn ?? fetch;
    const response = await fetchImpl(targetUrl.toString(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.cfg.apiKey}`,
      },
      body: JSON.stringify({
        from: request.from,
        to: request.to,
        subject: request.subject,
        text: request.text,
        ...(request.html ? { html: request.html } : {}),
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(this.cfg.timeoutMs),
    });

    if (!response.ok) {
      await response.body?.cancel?.().catch(() => undefined);
      throw new Error(`HTTP mail provider returned status ${response.status}`);
    }

    const rawText = await readBoundedResponseText(response);
    let parsedId: string | undefined;
    try {
      const data = JSON.parse(rawText) as { id?: string; messageId?: string };
      parsedId = data.id ?? data.messageId;
    } catch {
      parsedId = undefined;
    }

    return {
      providerMessageId: parsedId ?? `http-mail-${randomUUID()}`,
      mode: 'http-api',
    };
  }
}

export class SandboxMailProvider implements MailProvider {
  readonly modeName = 'sandbox' as const;

  constructor(
    private readonly smtpHost: string,
    private readonly smtpPort: number,
    private readonly writeSandboxBuffer: (msg: {
      to: string;
      subject: string;
      text: string;
      transport: 'smtp-mailpit' | 'sandbox-buffer';
      providerMessageId: string;
      sentAt: string;
    }) => Promise<void>,
    private readonly nodeEnv: string,
  ) {}

  async send(request: MailSendRequest): Promise<MailSendResult> {
    if (this.nodeEnv === 'production') {
      throw new Error('SandboxMailProvider is strictly forbidden when NODE_ENV=production');
    }
    const providerMessageId = `<${randomUUID()}@sms.local>`;
    let transport: 'smtp-mailpit' | 'sandbox-buffer';

    try {
      await this.tryPlainSmtp(request, providerMessageId);
      transport = 'smtp-mailpit';
    } catch {
      transport = 'sandbox-buffer';
    }

    await this.writeSandboxBuffer({
      to: request.to,
      subject: request.subject,
      text: request.text,
      transport,
      providerMessageId,
      sentAt: new Date().toISOString(),
    });

    return {
      providerMessageId,
      mode: transport === 'smtp-mailpit' ? 'sandbox-smtp' : 'sandbox-buffer',
    };
  }

  private tryPlainSmtp(request: MailSendRequest, messageId: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ host: this.smtpHost, port: this.smtpPort });
      let step = 0;
      const lines = [
        'HELO localhost',
        `MAIL FROM:<${request.from}>`,
        `RCPT TO:<${request.to}>`,
        'DATA',
        `Message-ID: ${messageId}\r\nFrom: ${request.from}\r\nTo: ${request.to}\r\nSubject: ${request.subject}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${request.text}\r\n.`,
        'QUIT',
      ];
      socket.setTimeout(1500);
      socket.on('timeout', () => {
        socket.destroy();
        reject(new Error('Sandbox SMTP timeout'));
      });
      socket.on('error', (err) => {
        socket.destroy();
        reject(err);
      });
      socket.on('data', () => {
        if (step >= lines.length) {
          socket.end();
          resolve();
          return;
        }
        const cmd = lines[step++]!;
        socket.write(`${cmd}\r\n`);
      });
    });
  }
}
