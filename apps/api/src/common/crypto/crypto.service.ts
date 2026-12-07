import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';
import type { AppEnv } from '../config/env.config';

@Injectable()
export class CryptoService {
  private readonly activeKid: string;
  private readonly keys: Map<string, Buffer>;
  private readonly hmacSecret: string;

  constructor(config: ConfigService<AppEnv, true>) {
    this.activeKid = config.get('ENCRYPTION_ACTIVE_KID', { infer: true });
    this.hmacSecret = config.get('BLIND_INDEX_HMAC_SECRET', { infer: true });

    const rawKeys = JSON.parse(config.get('ENCRYPTION_KEYS_JSON', { infer: true })) as Record<
      string,
      string
    >;
    this.keys = new Map();
    for (const [kid, b64] of Object.entries(rawKeys)) {
      const buf = Buffer.from(b64, 'base64');
      if (buf.length !== 32) {
        throw new Error(`Encryption key "${kid}" must decode to exactly 32 bytes for AES-256-GCM`);
      }
      this.keys.set(kid, buf);
    }

    if (!this.keys.has(this.activeKid)) {
      throw new Error(`Active encryption key "${this.activeKid}" is missing from ENCRYPTION_KEYS_JSON`);
    }
  }

  encryptField(plaintext: string): string {
    const key = this.keys.get(this.activeKid)!;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `v1:${this.activeKid}:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
  }

  decryptField(payload: string): string {
    const parts = payload.split(':');
    if (parts.length !== 5 || parts[0] !== 'v1') {
      throw new Error('Malformed encrypted payload');
    }
    const [, kid, ivB64, tagB64, dataB64] = parts;
    const key = this.keys.get(kid!);
    if (!key) {
      throw new Error(`Unknown encryption key id: ${kid}`);
    }
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64!, 'base64'));
    decipher.setAuthTag(Buffer.from(tagB64!, 'base64'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataB64!, 'base64')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  }

  blindIndex(value: string): string {
    return createHmac('sha256', this.hmacSecret)
      .update(value.trim().toLowerCase())
      .digest('hex');
  }

  sha256(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }

  randomToken(bytes = 32): string {
    return randomBytes(bytes).toString('base64url');
  }

  constantTimeEquals(a: string, b: string): boolean {
    const bufA = Buffer.from(a);
    const bufB = Buffer.from(b);
    if (bufA.length !== bufB.length) return false;
    return timingSafeEqual(bufA, bufB);
  }
}
