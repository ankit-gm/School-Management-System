import { randomUUID } from 'node:crypto';
import { readBoundedResponseText, validateExternalHttpsUrl } from '../security/ssrf-url';

export type SmsPurpose = 'OTP' | 'NOTICE' | 'INVITE';

export interface SmsSendRequest {
  toPhone: string;
  purpose: SmsPurpose;
  dltTemplateId: string;
  variables: Record<string, string>;
  renderedText: string;
  correlationId?: string;
}

export interface SmsSendResult {
  providerMessageId: string;
  mode: 'sandbox-sms' | 'trai-dlt-http';
  dltTemplateId: string;
}

export interface SmsProvider {
  readonly modeName: 'sandbox' | 'trai_dlt_http';
  send(request: SmsSendRequest): Promise<SmsSendResult>;
}

export interface TraiDltSmsConfig {
  apiUrl: string;
  apiKey: string;
  peEntityId: string;
  senderId: string;
  timeoutMs: number;
  fetchFn?: typeof fetch;
}

/**
 * India TRAI DLT-compliant transactional SMS HTTPS provider adapter.
 * Submits registered Principal Entity ID (peEntityId), Sender Header ID, DLT Template ID,
 * and template variable substitutions over TLS with request timeouts.
 */
export class TraiDltSmsProvider implements SmsProvider {
  readonly modeName = 'trai_dlt_http' as const;

  constructor(private readonly cfg: TraiDltSmsConfig) {}

  async send(request: SmsSendRequest): Promise<SmsSendResult> {
    if (!this.cfg.apiUrl || !this.cfg.apiKey) {
      throw new Error('SMS_API_URL and SMS_API_KEY are required for trai_dlt_http provider');
    }
    const targetUrl = validateExternalHttpsUrl(this.cfg.apiUrl, 'SMS_API_URL');

    if (!this.cfg.peEntityId || !this.cfg.senderId || !request.dltTemplateId) {
      throw new Error('TRAI DLT entity_id, sender_id, and template_id are mandatory');
    }
    if (!/^[A-Za-z0-9]{3,11}$/.test(this.cfg.senderId)) {
      throw new Error('Invalid TRAI DLT sender header format');
    }

    const fetchImpl = this.cfg.fetchFn ?? fetch;
    const response = await fetchImpl(targetUrl.toString(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.cfg.apiKey}`,
      },
      body: JSON.stringify({
        peEntityId: this.cfg.peEntityId,
        senderId: this.cfg.senderId,
        templateId: request.dltTemplateId,
        purpose: request.purpose,
        to: request.toPhone,
        variables: request.variables,
        message: request.renderedText,
        ...(request.correlationId ? { correlationId: request.correlationId } : {}),
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(this.cfg.timeoutMs),
    });

    if (!response.ok) {
      await response.body?.cancel?.().catch(() => undefined);
      // Deliberately omit phone numbers and SMS body from any thrown error string
      throw new Error(
        `TRAI DLT SMS gateway error status=${response.status} purpose=${request.purpose}`,
      );
    }

    const rawText = await readBoundedResponseText(response);
    let providerMessageId: string | undefined;
    try {
      const data = JSON.parse(rawText) as { id?: string; messageId?: string; requestId?: string };
      providerMessageId = data.id ?? data.messageId ?? data.requestId;
    } catch {
      providerMessageId = undefined;
    }

    return {
      providerMessageId: providerMessageId ?? `dlt-sms-${randomUUID()}`,
      mode: 'trai-dlt-http',
      dltTemplateId: request.dltTemplateId,
    };
  }
}

export class SandboxSmsProvider implements SmsProvider {
  readonly modeName = 'sandbox' as const;

  constructor(
    private readonly writeSandboxOutbox: (entry: {
      notificationId?: string;
      to?: string;
      channel: 'SMS';
      purpose: SmsPurpose;
      dltTemplateId: string;
      body: string;
      provider: 'SANDBOX_SMS';
      providerMessageId: string;
      sentAt: string;
    }) => Promise<void>,
    private readonly nodeEnv: string,
  ) {}

  async send(request: SmsSendRequest): Promise<SmsSendResult> {
    if (this.nodeEnv === 'production') {
      throw new Error('SandboxSmsProvider is strictly forbidden when NODE_ENV=production');
    }

    const providerMessageId = `sandbox-sms:${randomUUID()}`;
    await this.writeSandboxOutbox({
      ...(request.correlationId ? { notificationId: request.correlationId } : {}),
      ...(request.toPhone ? { to: request.toPhone } : {}),
      channel: 'SMS',
      purpose: request.purpose,
      dltTemplateId: request.dltTemplateId,
      body: request.renderedText,
      provider: 'SANDBOX_SMS',
      providerMessageId,
      sentAt: new Date().toISOString(),
    });

    return {
      providerMessageId,
      mode: 'sandbox-sms',
      dltTemplateId: request.dltTemplateId,
    };
  }
}
