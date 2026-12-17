import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppEnv } from '../config/env.config';
import { RedisService } from '../redis/redis.service';
import {
  HttpMailProvider,
  SandboxMailProvider,
  SmtpTlsMailProvider,
  type MailProvider,
  type MailSendResult,
} from './mail.provider';

const SANDBOX_MAIL_OUTBOX_KEY = 'sandbox:mail:outbox';
export const MAIL_PROVIDER_OVERRIDE = 'MAIL_PROVIDER_OVERRIDE';

export interface MailOutboxEntry {
  to: string;
  subject: string;
  text: string;
  transport?: 'smtp-mailpit' | 'sandbox-buffer';
  providerMessageId: string;
  sentAt: string;
}

@Injectable()
export class MailTransportService {
  private readonly logger = new Logger(MailTransportService.name);
  private readonly fromAddress: string;
  private readonly provider: MailProvider;

  constructor(
    private readonly config: ConfigService<AppEnv, true>,
    private readonly redis: RedisService,
    @Optional() @Inject(MAIL_PROVIDER_OVERRIDE) overrideProvider?: MailProvider,
  ) {
    this.fromAddress = this.config.get('SMTP_FROM', { infer: true });
    this.provider = overrideProvider ?? this.buildProvider();
  }

  private buildProvider(): MailProvider {
    const nodeEnv = this.config.get('NODE_ENV', { infer: true });
    const mode = this.config.get('MAIL_PROVIDER', { infer: true }) ?? 'sandbox';
    const timeoutMs = this.config.get('COMM_PROVIDER_TIMEOUT_MS', { infer: true }) ?? 5000;

    if (mode === 'smtp_tls') {
      const port = this.config.get('SMTP_PORT', { infer: true });
      const rejectUnauthorized =
        this.config.get('SMTP_TLS_REJECT_UNAUTHORIZED', { infer: true }) !== false;
      if (nodeEnv === 'production' && (!rejectUnauthorized || port === 25)) {
        throw new Error(
          'Production SMTP_TLS requires TLS certificate verification and submission port 587/465',
        );
      }
      return new SmtpTlsMailProvider({
        host: this.config.get('SMTP_HOST', { infer: true }),
        port,
        user: this.config.get('SMTP_USER', { infer: true }) ?? '',
        pass: this.config.get('SMTP_PASS', { infer: true }) ?? '',
        rejectUnauthorized,
        timeoutMs,
      });
    }

    if (mode === 'http_api') {
      return new HttpMailProvider({
        apiUrl: this.config.get('MAIL_API_URL', { infer: true }) ?? '',
        apiKey: this.config.get('MAIL_API_KEY', { infer: true }) ?? '',
        timeoutMs,
      });
    }

    if (nodeEnv === 'production') {
      throw new Error('MAIL_PROVIDER=sandbox is strictly forbidden in production');
    }

    return new SandboxMailProvider(
      this.config.get('SMTP_HOST', { infer: true }),
      this.config.get('SMTP_PORT', { infer: true }),
      async (entry) => {
        const client = this.redis.getClient();
        await client.rpush(SANDBOX_MAIL_OUTBOX_KEY, JSON.stringify(entry));
        await client.ltrim(SANDBOX_MAIL_OUTBOX_KEY, -50, -1);
      },
      nodeEnv,
    );
  }

  /**
   * Sends email via configured provider (Sandbox Mailpit/Redis, authenticated TLS SMTP, or HTTPS API).
   * Zero email bodies, OTP codes, or full recipient addresses are logged.
   */
  async sendMail(params: {
    to: string;
    subject: string;
    text: string;
    html?: string;
  }): Promise<MailSendResult> {
    const result = await this.provider.send({
      from: this.fromAddress,
      to: params.to,
      subject: params.subject,
      text: params.text,
      html: params.html,
    });

    this.logger.log({
      provider: this.provider.modeName,
      mode: result.mode,
      providerMessageId: result.providerMessageId,
      msg: 'Email dispatched via configured mail adapter',
    });

    return result;
  }

  async getOutbox(): Promise<MailOutboxEntry[]> {
    const raw = await this.redis.getClient().lrange(SANDBOX_MAIL_OUTBOX_KEY, 0, -1);
    return raw.map((item) => JSON.parse(item) as MailOutboxEntry);
  }

  getSandboxOutbox(): Promise<MailOutboxEntry[]> {
    return this.getOutbox();
  }

  async clearOutbox(): Promise<void> {
    await this.redis.getClient().del(SANDBOX_MAIL_OUTBOX_KEY);
  }
}
