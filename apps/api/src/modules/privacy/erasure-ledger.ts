import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface ErasureLedgerEntry {
  version: 'dpdp-erasure-ledger-v1';
  dsarId?: string;
  targetUserId: string;
  targetStudentId: string | null;
  anonymizeUser?: boolean;
  executedAt: string;
  recordHash?: string;
}

export function computeErasureLedgerHash(
  entry: Omit<ErasureLedgerEntry, 'recordHash'>,
): string {
  const canonical = JSON.stringify({
    version: entry.version,
    dsarId: entry.dsarId ?? null,
    targetUserId: entry.targetUserId,
    targetStudentId: entry.targetStudentId ?? null,
    anonymizeUser: entry.anonymizeUser ?? null,
    executedAt: entry.executedAt,
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/**
 * Appends a completed DPDP erasure record to an external append-only NDJSON ledger
 * stored outside the PostgreSQL data directory and database backup chain so restoring
 * any historical DB backup can deterministically replay subsequent erasures.
 */
export function appendExternalErasureLedger(
  ledgerPath: string,
  input: Omit<ErasureLedgerEntry, 'version' | 'recordHash'>,
): ErasureLedgerEntry {
  mkdirSync(dirname(ledgerPath), { recursive: true });
  const base: Omit<ErasureLedgerEntry, 'recordHash'> = {
    version: 'dpdp-erasure-ledger-v1',
    dsarId: input.dsarId,
    targetUserId: input.targetUserId,
    targetStudentId: input.targetStudentId,
    ...(input.anonymizeUser !== undefined ? { anonymizeUser: input.anonymizeUser } : {}),
    executedAt: input.executedAt,
  };
  const full: ErasureLedgerEntry = {
    ...base,
    recordHash: computeErasureLedgerHash(base),
  };
  appendFileSync(ledgerPath, `${JSON.stringify(full)}\n`, { encoding: 'utf8', flag: 'a' });
  return full;
}

export function readExternalErasureLedger(ledgerPath: string): ErasureLedgerEntry[] {
  if (!existsSync(ledgerPath)) {
    return [];
  }
  const raw = readFileSync(ledgerPath, 'utf8').trim();
  if (!raw) {
    return [];
  }

  // Try whole-document JSON first (JSON array or `{ entries / items }` manifest)
  if (raw.startsWith('[')) {
    return (JSON.parse(raw) as ErasureLedgerEntry[]).map(validateEntryHash);
  }

  try {
    const whole = JSON.parse(raw) as
      | ErasureLedgerEntry
      | { entries?: ErasureLedgerEntry[]; items?: ErasureLedgerEntry[] };
    const entries =
      'entries' in whole && Array.isArray(whole.entries)
        ? whole.entries
        : 'items' in whole && Array.isArray(whole.items)
          ? whole.items
          : [whole as ErasureLedgerEntry];
    return entries.map(validateEntryHash);
  } catch {
    // Fall back to append-only NDJSON (one JSON record per line)
    return raw
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .map((line) => validateEntryHash(JSON.parse(line) as ErasureLedgerEntry));
  }
}

function validateEntryHash(entry: ErasureLedgerEntry): ErasureLedgerEntry {
  if (entry.recordHash && entry.version === 'dpdp-erasure-ledger-v1') {
    const expected = computeErasureLedgerHash(entry);
    if (entry.recordHash !== expected) {
      throw new Error(`Tampered external erasure ledger entry for targetUserId=${entry.targetUserId}`);
    }
  }
  return entry;
}
