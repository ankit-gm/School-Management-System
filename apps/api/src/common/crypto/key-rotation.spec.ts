import { describe, expect, it } from 'vitest';
import { randomBytes } from 'crypto';
import {
  decryptVersionedCiphertext,
  encryptVersionedCiphertext,
  parseEncryptionKeyring,
  rewrapVersionedCiphertext,
} from '../../../prisma/rotate-encryption-keys';

describe('Field Encryption Key Rotation Helpers', () => {
  const key1 = randomBytes(32);
  const key2 = randomBytes(32);
  const keysJson = JSON.stringify({
    k1: key1.toString('base64'),
    k2: key2.toString('base64'),
  });

  it('rewraps v1:k1 ciphertext to v1:k2 with a fresh IV and preserves exact UTF-8 plaintext', () => {
    const keyring = parseEncryptionKeyring(keysJson, 'k2');
    const secret = 'JBSWY3DPEHPK3PXP-₹-हिंदी';
    const original = encryptVersionedCiphertext(secret, 'k1', key1);

    const firstPass = rewrapVersionedCiphertext(original, keyring);
    expect(firstPass.rotated).toBe(true);
    expect(firstPass.reason).toBe('rotated');
    expect(firstPass.value).toMatch(/^v1:k2:/);
    expect(firstPass.value).not.toBe(original);

    // Must decrypt using ONLY k2 after k1 is retired
    const k2Only = parseEncryptionKeyring(
      JSON.stringify({ k2: key2.toString('base64') }),
      'k2',
    );
    expect(decryptVersionedCiphertext(firstPass.value, k2Only.keys)).toEqual({
      kid: 'k2',
      plaintext: secret,
    });

    // Second pass is idempotent
    const secondPass = rewrapVersionedCiphertext(firstPass.value, keyring);
    expect(secondPass.rotated).toBe(false);
    expect(secondPass.reason).toBe('already-active');
    expect(secondPass.value).toBe(firstPass.value);
  });

  it('respects --from-kid filter and rejects malformed or invalid key lengths', () => {
    const keyring = parseEncryptionKeyring(keysJson, 'k2');
    const c1 = encryptVersionedCiphertext('row-value', 'k1', key1);

    const skipped = rewrapVersionedCiphertext(c1, keyring, 'k0');
    expect(skipped.rotated).toBe(false);
    expect(skipped.reason).toBe('from-kid-mismatch');

    expect(() =>
      parseEncryptionKeyring(JSON.stringify({ k2: Buffer.from('short').toString('base64') }), 'k2'),
    ).toThrow(/32 bytes/);
    expect(() => parseEncryptionKeyring(keysJson, 'missing')).toThrow(/missing/);
  });
});
