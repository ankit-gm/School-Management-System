import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'node:crypto';
import type { AppEnv } from '../config/env.config';

export interface CaptchaChallenge {
  provider: 'builtin_hmac' | 'turnstile' | 'hcaptcha';
  challengeId: string;
  signature: string;
  challengeToken: string;
  question: string;
  expiresAt: string;
}

export interface CaptchaVerificationInput {
  token: string;
  answer?: string;
  remoteIp?: string;
}

export interface CaptchaProvider {
  createChallenge(): CaptchaChallenge;
  verify(input: CaptchaVerificationInput): Promise<boolean>;
}

@Injectable()
export class CaptchaProviderService implements CaptchaProvider {
  constructor(private readonly config: ConfigService<AppEnv, true>) {}

  createChallenge(): CaptchaChallenge {
    const provider = this.config.get('CAPTCHA_PROVIDER', { infer: true });
    const a = crypto.randomInt(2, 19);
    const b = crypto.randomInt(2, 19);
    const exp = Date.now() + 10 * 60 * 1000;
    const nonce = crypto.randomBytes(12).toString('hex');
    const payload = Buffer.from(JSON.stringify({ answer: String(a + b), exp, nonce }), 'utf8').toString(
      'base64url',
    );
    const sig = this.sign(payload);
    return {
      provider,
      challengeId: payload,
      signature: sig,
      challengeToken: `${payload}.${sig}`,
      question: `What is ${a} + ${b}?`,
      expiresAt: new Date(exp).toISOString(),
    };
  }

  async verify(input: CaptchaVerificationInput): Promise<boolean> {
    const provider = this.config.get('CAPTCHA_PROVIDER', { infer: true });
    const secret = this.config.get('CAPTCHA_SECRET', { infer: true });
    if (provider === 'turnstile') {
      return this.verifyTurnstile(secret, input.token, input.remoteIp);
    }
    if (provider === 'hcaptcha') {
      return this.verifyHcaptcha(secret, input.token, input.remoteIp);
    }
    return this.verifyBuiltinHmac(input.token, input.answer);
  }

  private verifyBuiltinHmac(token: string, answer?: string): boolean {
    if (!token || !answer) return false;
    const parts = token.split('.');
    if (parts.length !== 2) return false;
    const [payload, sig] = parts;
    if (!payload || !sig) return false;

    const expectedSig = this.sign(payload);
    const sigBuf = Buffer.from(sig, 'utf8');
    const expectedBuf = Buffer.from(expectedSig, 'utf8');
    if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
      return false;
    }

    try {
      const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
        answer: string;
        exp: number;
      };
      if (Date.now() > parsed.exp) return false;
      return parsed.answer === answer.trim();
    } catch {
      return false;
    }
  }

  private async verifyTurnstile(secret: string, token: string, remoteIp?: string): Promise<boolean> {
    const body = new URLSearchParams({ secret, response: token });
    if (remoteIp) body.set('remoteip', remoteIp);
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body,
    });
    if (!res.ok) throw new UnauthorizedException('CAPTCHA provider verification failed');
    const data = (await res.json()) as { success?: boolean };
    return data.success === true;
  }

  private async verifyHcaptcha(secret: string, token: string, remoteIp?: string): Promise<boolean> {
    const body = new URLSearchParams({ secret, response: token });
    if (remoteIp) body.set('remoteip', remoteIp);
    const res = await fetch('https://api.hcaptcha.com/siteverify', {
      method: 'POST',
      body,
    });
    if (!res.ok) throw new UnauthorizedException('CAPTCHA provider verification failed');
    const data = (await res.json()) as { success?: boolean };
    return data.success === true;
  }

  private sign(payload: string): string {
    const secret =
      this.config.get('CAPTCHA_SECRET', { infer: true }) ||
      this.config.get('BLIND_INDEX_HMAC_SECRET', { infer: true });
    return crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  }
}
