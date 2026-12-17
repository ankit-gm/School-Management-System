import { randomUUID } from 'node:crypto';
import * as net from 'node:net';
import * as tls from 'node:tls';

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

function readSmtpReply(socket: net.Socket | tls.TLSSocket, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`SMTP TLS response timeout after ${timeoutMs}ms`));
    }, timeoutMs);

    const onData = (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split('\r\n').filter(Boolean);
      const last = lines[lines.length - 1];
      if (last && /^\d{3}\s/.test(last)) {
        cleanup();
        resolve(buffer);
      }
    };
    const onErr = (err: Error) => {
      cleanup();
      reject(new Error(`SMTP TLS socket error: ${err.message}`));
    };
    const cleanup = () => {
      clearTimeout(timer);
      socket.off('data', onData);
      socket.off('error', onErr);
    };

    socket.on('data', onData);
    socket.on('error', onErr);
  });
}

async function sendSmtpCommand(
  socket: net.Socket | tls.TLSSocket,
  command: string,
  expectedPrefix: string,
  timeoutMs: number,
): Promise<string> {
  socket.write(`${command}\r\n`);
  const reply = await readSmtpReply(socket, timeoutMs);
  if (!reply.startsWith(expectedPrefix)) {
    const code = reply.slice(0, 3);
    throw new Error(`SMTP TLS command rejected with status ${code || 'unknown'}`);
  }
  return reply;
}

export interface SmtpTlsConfig {
  host: string;
  port: number;
  user: string;
  pass: string;
  rejectUnauthorized: boolean;
  timeoutMs: number;
}

/**
 * Authenticated SMTP over TLS (direct SMTPS on 465 or STARTTLS upgrade on 587/25).
 * Never logs message bodies, credentials, or full recipient email addresses.
 */
export class SmtpTlsMailProvider implements MailProvider {
  readonly modeName = 'smtp_tls' as const;

  constructor(private readonly cfg: SmtpTlsConfig) {}

  async send(request: MailSendRequest): Promise<MailSendResult> {
    if (!this.cfg.user || !this.cfg.pass) {
      throw new Error('SMTP_USER and SMTP_PASS are required for smtp_tls mail provider');
    }

    const messageId = `<${randomUUID()}@sms.local>`;
    const useImplicitTls = this.cfg.port === 465;

    let socket: net.Socket | tls.TLSSocket = useImplicitTls
      ? tls.connect({
          host: this.cfg.host,
          port: this.cfg.port,
          servername: this.cfg.host,
          rejectUnauthorized: this.cfg.rejectUnauthorized,
        })
      : net.connect({ host: this.cfg.host, port: this.cfg.port });

    socket.setTimeout(this.cfg.timeoutMs);

    try {
      await new Promise<void>((resolve, reject) => {
        const eventName = useImplicitTls ? 'secureConnect' : 'connect';
        const timer = setTimeout(
          () => reject(new Error(`SMTP TLS connect timeout after ${this.cfg.timeoutMs}ms`)),
          this.cfg.timeoutMs,
        );
        socket.once(eventName, () => {
          clearTimeout(timer);
          resolve();
        });
        socket.once('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
      });

      const greeting = await readSmtpReply(socket, this.cfg.timeoutMs);
      if (!greeting.startsWith('220')) {
        throw new Error(`SMTP TLS unexpected greeting code ${greeting.slice(0, 3)}`);
      }

      await sendSmtpCommand(socket, 'EHLO sms-api.local', '250', this.cfg.timeoutMs);

      if (!useImplicitTls) {
        await sendSmtpCommand(socket, 'STARTTLS', '220', this.cfg.timeoutMs);
        socket = await new Promise<tls.TLSSocket>((resolve, reject) => {
          const upgraded = tls.connect(
            {
              socket,
              servername: this.cfg.host,
              rejectUnauthorized: this.cfg.rejectUnauthorized,
            },
            () => resolve(upgraded),
          );
          upgraded.once('error', reject);
        });
        await sendSmtpCommand(socket, 'EHLO sms-api.local', '250', this.cfg.timeoutMs);
      }

      const authPlain = Buffer.from(`\u0000${this.cfg.user}\u0000${this.cfg.pass}`, 'utf8').toString(
        'base64',
      );
      await sendSmtpCommand(socket, `AUTH PLAIN ${authPlain}`, '235', this.cfg.timeoutMs);
      await sendSmtpCommand(socket, `MAIL FROM:<${request.from}>`, '250', this.cfg.timeoutMs);
      await sendSmtpCommand(socket, `RCPT TO:<${request.to}>`, '250', this.cfg.timeoutMs);
      await sendSmtpCommand(socket, 'DATA', '354', this.cfg.timeoutMs);

      const safeBody = request.text.replace(/\r?\n\./g, '\r\n..').replace(/\r?\n/g, '\r\n');
      const payload = [
        `Message-ID: ${messageId}`,
        `From: <${request.from}>`,
        `To: <${request.to}>`,
        `Subject: ${request.subject}`,
        'MIME-Version: 1.0',
        'Content-Type: text/plain; charset=utf-8',
        '',
        safeBody,
        '.',
      ].join('\r\n');

      await sendSmtpCommand(socket, payload, '250', this.cfg.timeoutMs);
      socket.write('QUIT\r\n');

      return { providerMessageId: messageId, mode: 'smtp-tls' };
    } finally {
      socket.destroy();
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
    if (!this.cfg.apiUrl || !this.cfg.apiKey) {
      throw new Error('MAIL_API_URL and MAIL_API_KEY are required for http_api mail provider');
    }
    const fetchImpl = this.cfg.fetchFn ?? fetch;
    const response = await fetchImpl(this.cfg.apiUrl, {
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
      signal: AbortSignal.timeout(this.cfg.timeoutMs),
    });

    if (!response.ok) {
      throw new Error(`HTTP mail provider returned status ${response.status}`);
    }

    let parsedId: string | undefined;
    try {
      const data = (await response.json()) as { id?: string; messageId?: string };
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
