import { ConfigService } from '@nestjs/config';
import { describe, expect, it } from 'vitest';
import type { AppEnv } from '../config/env.config';
import { CryptoService } from './crypto.service';

describe('CryptoService', () => {
  const key1 = Buffer.alloc(32, 1).toString('base64');
  const key2 = Buffer.alloc(32, 2).toString('base64');

  const createService = (activeKid = 'k1') => {
    const mockConfig = {
      get: (k: string) => {
        if (k === 'ENCRYPTION_ACTIVE_KID') return activeKid;
        if (k === 'ENCRYPTION_KEYS_JSON') return JSON.stringify({ k1: key1, k2: key2 });
        if (k === 'BLIND_INDEX_HMAC_SECRET') return 'test-hmac-secret-1234';
        return '';
      },
    } as unknown as ConfigService<AppEnv, true>;
    return new CryptoService(mockConfig);
  };

  it('encrypts and decrypts sensitive PII with AES-256-GCM', () => {
    const svc = createService('k1');
    const cipher = svc.encryptField('AADHAAR-1234-5678');
    expect(cipher.startsWith('v1:k1:')).toBe(true);
    expect(svc.decryptField(cipher)).toBe('AADHAAR-1234-5678');
  });

  it('supports key rotation while decrypting older key versions', () => {
    const v1Svc = createService('k1');
    const oldCipher = v1Svc.encryptField('Peanut Allergy Notes');

    const v2Svc = createService('k2');
    expect(v2Svc.decryptField(oldCipher)).toBe('Peanut Allergy Notes');
    expect(v2Svc.encryptField('New Note').startsWith('v1:k2:')).toBe(true);
  });

  it('rejects tampered ciphertext', () => {
    const svc = createService('k1');
    const cipher = svc.encryptField('secret');
    const parts = cipher.split(':');
    parts[4] = Buffer.from('tampered').toString('base64');
    expect(() => svc.decryptField(parts.join(':'))).toThrow();
  });

  it('produces deterministic normalized blind index', () => {
    const svc = createService();
    expect(svc.blindIndex('  ABC-123  ')).toBe(svc.blindIndex('abc-123'));
  });
});
