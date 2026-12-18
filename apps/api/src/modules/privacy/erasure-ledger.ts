import { createHash, createHmac } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface PseudonymousErasureLedgerEntry {
  version: 'dpdp-erasure-ledger-v2';
  dsarHash: string;
  subjectUserHash: string;
  subjectStudentHash: string | null;
  anonymizeUser?: boolean;
  executedAt: string;
  recordHash: string;
}

export function pseudonymizeErasureIdentifier(rawId: string, hmacSecret: string): string {
  if (!hmacSecret || hmacSecret.length < 16) {
    throw new Error('HMAC secret (>= 16 chars) is required for pseudonymous erasure ledger');
  }
  return createHmac('sha256', hmacSecret).update(rawId.trim(), 'utf8').digest('hex');
}

export function computeErasureLedgerHash(
  entry: Omit<PseudonymousErasureLedgerEntry, 'recordHash'>,
): string {
  const canonical = JSON.stringify({
    version: entry.version,
    dsarHash: entry.dsarHash,
    subjectUserHash: entry.subjectUserHash,
    subjectStudentHash: entry.subjectStudentHash ?? null,
    anonymizeUser: entry.anonymizeUser ?? null,
    executedAt: entry.executedAt,
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/**
 * Appends a completed DPDP erasure record to an external append-only NDJSON ledger
 * stored outside PostgreSQL backups. Stores keyed HMAC pseudonymous tokens only
 * (zero raw UUIDs, emails, phone numbers, or names) so restoring any historical DB
 * backup can deterministically replay erasures without storing direct identifiers.
 */
export function appendExternalErasureLedger(
  ledgerPath: string,
  input: {
    dsarId: string;
    targetUserId: string;
    targetStudentId: string | null;
    anonymizeUser?: boolean;
    executedAt: string;
    hmacSecret: string;
  },
): PseudonymousErasureLedgerEntry {
  mkdirSync(dirname(ledgerPath), { recursive: true });
  const base: Omit<PseudonymousErasureLedgerEntry, 'recordHash'> = {
    version: 'dpdp-erasure-ledger-v2',
    dsarHash: pseudonymizeErasureIdentifier(input.dsarId, input.hmacSecret),
    subjectUserHash: pseudonymizeErasureIdentifier(input.targetUserId, input.hmacSecret),
    subjectStudentHash: input.targetStudentId
      ? pseudonymizeErasureIdentifier(input.targetStudentId, input.hmacSecret)
      : null,
    ...(input.anonymizeUser !== undefined ? { anonymizeUser: input.anonymizeUser } : {}),
    executedAt: input.executedAt,
  };
  const full: PseudonymousErasureLedgerEntry = {
    ...base,
    recordHash: computeErasureLedgerHash(base),
  };
  appendFileSync(ledgerPath, `${JSON.stringify(full)}\n`, {
    encoding: 'utf8',
    flag: 'a',
    mode: 0o600,
  });
  return full;
}

export function readExternalErasureLedger(ledgerPath: string): PseudonymousErasureLedgerEntry[] {
  if (!existsSync(ledgerPath)) {
    return [];
  }
  const raw = readFileSync(ledgerPath, 'utf8').trim();
  if (!raw) {
    return [];
  }

  if (raw.startsWith('[')) {
    return (JSON.parse(raw) as PseudonymousErasureLedgerEntry[]).map(validateEntry);
  }

  try {
    const whole = JSON.parse(raw) as
      | PseudonymousErasureLedgerEntry
      | { entries?: PseudonymousErasureLedgerEntry[]; items?: PseudonymousErasureLedgerEntry[] };
    const entries =
      'entries' in whole && Array.isArray(whole.entries)
        ? whole.entries
        : 'items' in whole && Array.isArray(whole.items)
          ? whole.items
          : [whole as PseudonymousErasureLedgerEntry];
    return entries.map(validateEntry);
  } catch {
    return raw
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .map((line) => validateEntry(JSON.parse(line) as PseudonymousErasureLedgerEntry));
  }
}

function validateEntry(entry: PseudonymousErasureLedgerEntry): PseudonymousErasureLedgerEntry {
  if (entry.version !== 'dpdp-erasure-ledger-v2') {
    throw new Error('Only dpdp-erasure-ledger-v2 pseudonymous ledger entries are accepted');
  }
  const uuidRegex = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
  if (
    uuidRegex.test(entry.dsarHash) ||
    uuidRegex.test(entry.subjectUserHash) ||
    (entry.subjectStudentHash && uuidRegex.test(entry.subjectStudentHash))
  ) {
    throw new Error('Raw UUID detected inside pseudonymous erasure ledger entry');
  }
  const expected = computeErasureLedgerHash(entry);
  if (entry.recordHash !== expected) {
    throw new Error(`Tampered external erasure ledger entry (subjectUserHash=${entry.subjectUserHash})`);
  }
  return entry;
}
