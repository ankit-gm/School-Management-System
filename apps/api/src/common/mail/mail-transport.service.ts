import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createConnection } from 'net';
import type { AppEnv } from '../config/env.config';
import { RedisService } from '../redis/redis.service';

export interface SandboxMailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
  sentAt: string;
  transport: 'smtp-mailpit' | 'sandbox-buffer';
}

const SANDBOX_MAIL_OUTBOX_KEY = 'sandbox:mail:outbox';

@Injectable()
export class MailTransportService {
  private readonly host: string;
  private readonly port: number;
  private readonly from: string;
  private readonly nodeEnv: string;

  constructor(
    config: ConfigService<AppEnv, true>,
    private readonly redis: RedisService,
  ) {
    this.host = config.get('SMTP_HOST', { infer: true });
    this.port = config.get('SMTP_PORT', { infer: true });
    this.from = config.get('SMTP_FROM', { infer: true });
    this.nodeEnv = config.get('NODE_ENV', { infer: true });
  }

  /**
   * Sends email strictly via sandbox Mailpit SMTP (localhost:1025) or test sandbox buffer.
   * Never logs message bodies, tokens, or personal data to Pino/stdout.
   */
  async sendMail(params: { to: string; subject: string; text: string; html?: string }): Promise<{
    providerMessageId: string;
    transport: 'smtp-mailpit' | 'sandbox-buffer';
  }> {
    if (/[\r\n\0]/.test(params.to) || /[\r\n\0]/.test(params.subject)) {
      throw new Error('Mail header injection rejected: CR/LF/NUL not allowed in recipient or subject');
    }
    let deliveredViaSmtp = false;
    if (this.nodeEnv !== 'test' || process.env['MAILPIT_SMTP_ENABLED'] === 'true') {
      deliveredViaSmtp = await this.trySendSmtpMailpit(params).catch(() => false);
    }

    const transport: 'smtp-mailpit' | 'sandbox-buffer' = deliveredViaSmtp
      ? 'smtp-mailpit'
      : 'sandbox-buffer';

    if (this.nodeEnv !== 'production') {
      const record: SandboxMailMessage = {
        to: params.to,
        subject: params.subject,
        text: params.text,
        html: params.html,
        sentAt: new Date().toISOString(),
        transport,
      };
      const client = this.redis.getClient();
      await client.lpush(SANDBOX_MAIL_OUTBOX_KEY, JSON.stringify(record));
      await client.ltrim(SANDBOX_MAIL_OUTBOX_KEY, 0, 99);
    }

    return {
      providerMessageId: `${transport}:${Date.now()}`,
      transport,
    };
  }

  async getSandboxOutbox(): Promise<SandboxMailMessage[]> {
    if (this.nodeEnv === 'production') return [];
    const raw = await this.redis.getClient().lrange(SANDBOX_MAIL_OUTBOX_KEY, 0, 49);
    return raw.map((item) => JSON.parse(item) as SandboxMailMessage);
  }

  private trySendSmtpMailpit(params: {
    to: string;
    subject: string;
    text: string;
    html?: string;
  }): Promise<boolean> {
    return new Promise((resolve) => {
      const socket = createConnection({ host: this.host, port: this.port, timeout: 1500 });
      let step = 0;
      const body = params.html ?? params.text;
      const contentType = params.html ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8';
      const lines = [
        `EHLO sms.local`,
        `MAIL FROM:<${this.from}>`,
        `RCPT TO:<${params.to}>`,
        `DATA`,
        `From: <${this.from}>\r\nTo: <${params.to}>\r\nSubject: ${params.subject.replace(/[\r\n]/g, '')}\r\nMIME-Version: 1.0\r\nContent-Type: ${contentType}\r\n\r\n${body}\r\n.`,
        `QUIT`,
      ];

      socket.on('error', () => {
        socket.destroy();
        resolve(false);
      });
      socket.on('timeout', () => {
        socket.destroy();
        resolve(false);
      });
      socket.on('data', () => {
        if (step < lines.length) {
          socket.write(`${lines[step]}\r\n`);
          step++;
        } else {
          socket.end();
          resolve(true);
        }
      });
    });
  }
}
