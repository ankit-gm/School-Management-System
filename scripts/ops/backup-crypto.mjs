#!/usr/bin/env node
/**
 * Streaming authenticated AES-256-GCM backup cipher helper (O(1) memory).
 * Format: "SMSBAK02" (8B magic) || salt (16B) || iv (12B) || ciphertext || authTag (16B)
 * Key derivation: PBKDF2-HMAC-SHA256 (600,000 iterations) from BACKUP_ENCRYPTION_KEY env.
 */
import { createCipheriv, createDecipheriv, pbkdf2Sync, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, openSync, readSync, closeSync, statSync, rmSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';

const MAGIC = Buffer.from('SMSBAK02', 'ascii');
const SALT_LEN = 16;
const IV_LEN = 12;
const TAG_LEN = 16;
const HEADER_LEN = MAGIC.length + SALT_LEN + IV_LEN; // 36 bytes
const PBKDF2_ITERS = 600_000;

function requirePassphrase() {
  const key = process.env['BACKUP_ENCRYPTION_KEY'] ?? '';
  if (key.length < 16) {
    throw new Error('BACKUP_ENCRYPTION_KEY env var (>= 16 chars) is required');
  }
  return key;
}

async function encryptStdinToFile(outPath) {
  const passphrase = requirePassphrase();
  const salt = randomBytes(SALT_LEN);
  const iv = randomBytes(IV_LEN);
  const header = Buffer.concat([MAGIC, salt, iv]);
  const key = pbkdf2Sync(passphrase, salt, PBKDF2_ITERS, 32, 'sha256');

  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(header);

  const out = createWriteStream(outPath);
  await new Promise((resolve, reject) => {
    out.once('error', reject);
    out.write(header, (err) => (err ? reject(err) : resolve()));
  });

  try {
    await pipeline(process.stdin, cipher, out, { end: false });
    const authTag = cipher.getAuthTag();
    await new Promise((resolve, reject) => {
      out.once('error', reject);
      out.end(authTag, resolve);
    });
  } catch (err) {
    out.destroy();
    if (existsSync(outPath)) rmSync(outPath, { force: true });
    throw err;
  }
}

async function decryptFileToPath(inPath, outPath) {
  const passphrase = requirePassphrase();
  const totalSize = statSync(inPath).size;
  if (totalSize < HEADER_LEN + TAG_LEN) {
    throw new Error(`Corrupt encrypted archive (${totalSize} bytes < minimum ${HEADER_LEN + TAG_LEN})`);
  }

  const fd = openSync(inPath, 'r');
  const header = Buffer.allocUnsafe(HEADER_LEN);
  const authTag = Buffer.allocUnsafe(TAG_LEN);
  try {
    const hRead = readSync(fd, header, 0, HEADER_LEN, 0);
    const tRead = readSync(fd, authTag, 0, TAG_LEN, totalSize - TAG_LEN);
    if (hRead !== HEADER_LEN || tRead !== TAG_LEN) {
      throw new Error('Failed reading archive header or GCM authentication tag');
    }
  } finally {
    closeSync(fd);
  }

  if (!header.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error('Invalid backup archive header (expected SMSBAK02 AES-256-GCM format)');
  }

  const salt = header.subarray(MAGIC.length, MAGIC.length + SALT_LEN);
  const iv = header.subarray(MAGIC.length + SALT_LEN, HEADER_LEN);
  const key = pbkdf2Sync(passphrase, salt, PBKDF2_ITERS, 32, 'sha256');

  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(header);
  decipher.setAuthTag(authTag);

  const cipherEndInclusive = totalSize - TAG_LEN - 1;
  const source =
    cipherEndInclusive >= HEADER_LEN
      ? createReadStream(inPath, { start: HEADER_LEN, end: cipherEndInclusive })
      : createReadStream(inPath, { start: 0, end: 0 }); // impossible with non-empty pg_dump

  const out = createWriteStream(outPath);
  try {
    await pipeline(source, decipher, out);
  } catch (err) {
    out.destroy();
    if (existsSync(outPath)) rmSync(outPath, { force: true });
    throw err;
  }
}

const [, , mode, arg1, arg2] = process.argv;
if (mode === 'encrypt' && arg1) {
  encryptStdinToFile(arg1).catch((err) => {
    console.error(`BACKUP_ENCRYPT_ERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
} else if (mode === 'decrypt' && arg1 && arg2) {
  decryptFileToPath(arg1, arg2).catch((err) => {
    console.error(`BACKUP_DECRYPT_ERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
} else {
  console.error('Usage: backup-crypto.mjs <encrypt <outPath> | decrypt <inPath> <outPath>>');
  process.exit(2);
}
