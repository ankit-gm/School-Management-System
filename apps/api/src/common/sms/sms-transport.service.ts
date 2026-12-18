import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppEnv } from '../config/env.config';
import { RedisService } from '../redis/redis.service';
import {
  SandboxSmsProvider,
  TraiDltSmsProvider,
  type SmsProvider,
  type SmsPurpose,
  type SmsSendResult,
} from './sms.provider';

export const SANDBOX_SMS_OUTBOX_KEY = 'sandbox:sms:outbox';
export const SMS_PROVIDER_OVERRIDE = 'SMS_PROVIDER_OVERRIDE';

@Injectable()
export class SmsTransportService {
  private readonly logger = new Logger(SmsTransportService.name);
  private readonly provider: SmsProvider;
  private readonly templates: Record<SmsPurpose, string>;

  constructor(
    private readonly config: ConfigService<AppEnv, true>,
    private readonly redis: RedisService,
    @Optional() @Inject(SMS_PROVIDER_OVERRIDE) overrideProvider?: SmsProvider,
  ) {
    this.templates = {
      OTP: this.config.get('SMS_DLT_TEMPLATE_OTP', { infer: true }) ?? '1107000000000000001',
      NOTICE: this.config.get('SMS_DLT_TEMPLATE_NOTICE', { infer: true }) ?? '1107000000000000002',
      INVITE: this.config.get('SMS_DLT_TEMPLATE_INVITE', { infer: true }) ?? '1107000000000000003',
    };
    this.provider = overrideProvider ?? this.buildProvider();
  }

  private buildProvider(): SmsProvider {
    const nodeEnv = this.config.get('NODE_ENV', { infer: true });
    const mode = this.config.get('SMS_PROVIDER', { infer: true }) ?? 'sandbox';
    const timeoutMs = this.config.get('COMM_PROVIDER_TIMEOUT_MS', { infer: true }) ?? 5000;

    if (mode === 'trai_dlt_http') {
      return new TraiDltSmsProvider({
        apiUrl: this.config.get('SMS_API_URL', { infer: true }) ?? '',
        apiKey: this.config.get('SMS_API_KEY', { infer: true }) ?? '',
        peEntityId: this.config.get('SMS_DLT_ENTITY_ID', { infer: true }) ?? '',
        senderId: this.config.get('SMS_DLT_SENDER_ID', { infer: true }) ?? '',
        timeoutMs,
      });
    }

    if (nodeEnv === 'production') {
      throw new Error('SMS_PROVIDER=sandbox is strictly forbidden in production');
    }

    return new SandboxSmsProvider(async (entry) => {
      const client = this.redis.getClient();
      await client.lpush(SANDBOX_SMS_OUTBOX_KEY, JSON.stringify(entry));
      await client.ltrim(SANDBOX_SMS_OUTBOX_KEY, 0, 99);
    }, nodeEnv);
  }

  /**
   * Sends transactional SMS via Sandbox buffer or TRAI DLT HTTP provider.
   * Strictly suppresses phone numbers, OTPs, and message bodies from logs.
   */
  async sendSms(params: {
    toPhone: string;
    purpose: SmsPurpose;
    variables: Record<string, string>;
    renderedText: string;
    dltTemplateId?: string;
    correlationId?: string;
  }): Promise<SmsSendResult> {
    const templateId = params.dltTemplateId ?? this.templates[params.purpose];
    const result = await this.provider.send({
      toPhone: params.toPhone,
      purpose: params.purpose,
      dltTemplateId: templateId,
      variables: params.variables,
      renderedText: params.renderedText,
      correlationId: params.correlationId,
    });

    this.logger.log({
      provider: this.provider.modeName,
      mode: result.mode,
      purpose: params.purpose,
      dltTemplateId: result.dltTemplateId,
      providerMessageId: result.providerMessageId,
      msg: 'SMS dispatched via configured TRAI DLT adapter',
    });

    return result;
  }
}
