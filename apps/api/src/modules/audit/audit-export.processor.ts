import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Injectable, Logger, Optional, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Job, Queue } from 'bullmq';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import type { AppEnv } from '../../common/config/env.config';
import { PrismaService } from '../../common/prisma/prisma.service';
import { RedisService } from '../../common/redis/redis.service';
import { AuditService, computeAuditEntryHash } from './audit.service';

const execFileAsync = promisify(execFile);

export const AUDIT_EXPORT_LAST_SUCCESS_KEY = 'metrics:audit_export:last_success_ts';
export const AUDIT_EXPORT_FAILURES_KEY = 'metrics:audit_export:failures';
export const AUDIT_WORM_UPLOADER = 'AUDIT_WORM_UPLOADER';

export type AuditWormLockMode = 'GOVERNANCE' | 'COMPLIANCE';

export interface AuditWormUploadInput {
  jsonlPath: string;
  manifestPath: string;
  sha256: string;
  destinationUri: string;
  lockMode: AuditWormLockMode;
  retentionDays: number;
}

export type AuditWormUploader = (input: AuditWormUploadInput) => Promise<void>;

const SYSTEM_AUDIT_READER = {
  userId: '00000000-0000-0000-0000-000000000000',
  roleCodes: ['SUPER_ADMIN'] as string[],
};

export interface AuditExportRunResult {
  valid: boolean;
  checkedCount: number;
  headHash: string | null;
  exportedPath: string | null;
  sha256: string | null;
  uploadedOffsite: boolean;
  completedAtEpochSeconds: number;
}

@Injectable()
@Processor('audit-export')
export class AuditExportProcessor extends WorkerHost implements OnModuleInit {
  private readonly logger = new Logger(AuditExportProcessor.name);
  private readonly archiveDir: string | undefined;
  private readonly cronPattern: string;
  private readonly wormS3Uri: string | undefined;
  private readonly wormLockMode: AuditWormLockMode;
  private readonly wormRetentionDays: number;
  private readonly nodeEnv: string;
  private readonly uploader: AuditWormUploader;

  constructor(
    @InjectQueue('audit-export') private readonly auditExportQueue: Queue,
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly redis: RedisService,
    config: ConfigService<AppEnv, true>,
    @Optional() @Inject(AUDIT_WORM_UPLOADER) uploader?: AuditWormUploader,
  ) {
    super();
    this.nodeEnv = config.get('NODE_ENV', { infer: true }) ?? process.env['NODE_ENV'] ?? 'development';
    const configuredDir = config.get('AUDIT_ARCHIVE_DIR', { infer: true });
    this.archiveDir = configuredDir && configuredDir.trim().length > 0 ? configuredDir.trim() : undefined;
    this.cronPattern = config.get('AUDIT_EXPORT_CRON', { infer: true }) ?? '0 2 * * *';
    const configuredWorm = config.get('AUDIT_WORM_S3_URI', { infer: true });
    this.wormS3Uri = configuredWorm && configuredWorm.trim().length > 0 ? configuredWorm.trim().replace(/\/+$/, '') : undefined;
    this.wormLockMode = config.get('AUDIT_WORM_LOCK_MODE', { infer: true }) ?? 'GOVERNANCE';
    this.wormRetentionDays = config.get('AUDIT_WORM_RETENTION_DAYS', { infer: true }) ?? 2555;
    this.uploader = uploader ?? ((input) => this.uploadViaAwsCliObjectLock(input));
  }

  private async uploadViaAwsCliObjectLock(input: AuditWormUploadInput): Promise<void> {
    if (input.lockMode === 'COMPLIANCE' && this.nodeEnv !== 'production') {
      throw new Error('AUDIT_WORM_LOCK_MODE=COMPLIANCE is permitted only when NODE_ENV=production');
    }
    const retainUntil = new Date(Date.now() + input.retentionDays * 86_400_000).toISOString();
    for (const localPath of [input.jsonlPath, input.manifestPath]) {
      const target = `${input.destinationUri}/${basename(localPath)}`;
      await execFileAsync(
        'aws',
        [
          's3',
          'cp',
          localPath,
          target,
          '--only-show-errors',
          '--metadata',
          `sha256=${input.sha256}`,
        ],
        { timeout: 60_000 },
      );
      const [, bucketAndKey] = target.split('s3://');
      const slashIdx = bucketAndKey ? bucketAndKey.indexOf('/') : -1;
      if (bucketAndKey && slashIdx > 0) {
        const bucket = bucketAndKey.slice(0, slashIdx);
        const key = bucketAndKey.slice(slashIdx + 1);
        await execFileAsync(
          'aws',
          [
            's3api',
            'put-object-retention',
            '--bucket',
            bucket,
            '--key',
            key,
            '--retention',
            `Mode=${input.lockMode},RetainUntilDate=${retainUntil}`,
          ],
          { timeout: 30_000 },
        );
      }
    }
  }

  async onModuleInit(): Promise<void> {
    if (process.env['NODE_ENV'] !== 'test') {
      await this.auditExportQueue.upsertJobScheduler(
        'daily-audit-chain-export',
        { pattern: this.cronPattern },
        { name: 'export-audit-chain', data: {} },
      );
    }
  }

  async process(_job: Job): Promise<AuditExportRunResult> {
    const client = this.redis.getClient();
    try {
      if (this.wormS3Uri && this.wormLockMode === 'COMPLIANCE' && this.nodeEnv !== 'production') {
        throw new Error(
          'AUDIT_WORM_LOCK_MODE=COMPLIANCE is permitted only when NODE_ENV=production',
        );
      }
      const verification = await this.auditService.verifyHashChain(
        { userId: SYSTEM_AUDIT_READER.userId, roleCodes: [...SYSTEM_AUDIT_READER.roleCodes] },
        100_000,
      );
      if (!verification.valid) {
        throw new Error(
          `Audit hash chain verification failed before scheduled export: ${verification.reason ?? 'unknown'}`,
        );
      }

      let exportedPath: string | null = null;
      let sha256: string | null = null;
      let uploadedOffsite = false;

      if (this.archiveDir) {
        const exported = await this.writeVerifiedArchive(this.archiveDir);
        exportedPath = exported.filePath;
        sha256 = exported.sha256;

        if (this.wormS3Uri) {
          if (this.wormLockMode === 'COMPLIANCE' && this.nodeEnv !== 'production') {
            throw new Error(
              'AUDIT_WORM_LOCK_MODE=COMPLIANCE is permitted only when NODE_ENV=production',
            );
          }
          await this.uploader({
            jsonlPath: exported.filePath,
            manifestPath: `${exported.filePath}.manifest.json`,
            sha256: exported.sha256,
            destinationUri: this.wormS3Uri,
            lockMode: this.wormLockMode,
            retentionDays: this.wormRetentionDays,
          });
          uploadedOffsite = true;
        }
      } else if (this.wormS3Uri) {
        throw new Error('AUDIT_ARCHIVE_DIR must be set when AUDIT_WORM_S3_URI is configured');
      }

      const completedAtEpochSeconds = Math.floor(Date.now() / 1000);
      await client.set(AUDIT_EXPORT_LAST_SUCCESS_KEY, String(completedAtEpochSeconds));

      return {
        valid: verification.valid,
        checkedCount: verification.checkedCount,
        headHash: verification.headHash,
        exportedPath,
        sha256,
        uploadedOffsite,
        completedAtEpochSeconds,
      };
    } catch (err) {
      await client.incr(AUDIT_EXPORT_FAILURES_KEY).catch(() => undefined);
      this.logger.error({
        err: err instanceof Error ? err.message : String(err),
        msg: 'Scheduled audit-chain export or offsite WORM upload failed',
      });
      throw err;
    }
  }

  private async writeVerifiedArchive(outputDir: string): Promise<{ filePath: string; sha256: string }> {
    const rows = await this.prisma.withRlsContext(
      { userId: SYSTEM_AUDIT_READER.userId, roleCodes: [...SYSTEM_AUDIT_READER.roleCodes] },
      (tx) =>
        tx.auditLog.findMany({
          where: { chainSeq: { not: null } },
          orderBy: { chainSeq: 'asc' },
        }),
    );

    let expectedPrev = '0'.repeat(64);
    let expectedSeq = 1;
    const lines: string[] = [];

    for (const row of rows) {
      if (row.chainSeq !== expectedSeq || row.prevHash !== expectedPrev) {
        throw new Error(
          `Audit chain continuity broken during archive export at chainSeq=${row.chainSeq}`,
        );
      }
      const recomputed = computeAuditEntryHash({
        chainSeq: row.chainSeq,
        prevHash: row.prevHash,
        id: row.id,
        actorRole: row.actorRole,
        action: row.action,
        resource: row.resource,
        resourceId: row.resourceId,
        status: row.status,
        createdAt: row.createdAt,
      });
      if (recomputed !== row.entryHash) {
        throw new Error(`Audit hash mismatch during archive export at chainSeq=${row.chainSeq}`);
      }
      expectedPrev = recomputed;
      expectedSeq += 1;

      lines.push(
        JSON.stringify({
          chainSeq: row.chainSeq,
          prevHash: row.prevHash,
          entryHash: row.entryHash,
          id: row.id,
          actorUserId: row.actorUserId,
          actorRole: row.actorRole,
          action: row.action,
          resource: row.resource,
          resourceId: row.resourceId,
          status: row.status,
          requestId: row.requestId,
          metadata: row.metadata,
          createdAt: row.createdAt.toISOString(),
        }),
      );
    }

    mkdirSync(outputDir, { recursive: true, mode: 0o700 });
    const stamp = new Date().toISOString().replace(/[:.]/g, '').slice(0, 15) + 'Z';
    const filePath = join(outputDir, `sms_audit_archive_${stamp}.jsonl`);
    const content = lines.join('\n') + (lines.length > 0 ? '\n' : '');
    writeFileSync(filePath, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 });

    const sha256 = createHash('sha256').update(content, 'utf8').digest('hex');
    writeFileSync(
      `${filePath}.manifest.json`,
      JSON.stringify(
        {
          archiveFile: filePath,
          sha256,
          exportedCount: rows.length,
          headHash: rows.length > 0 ? expectedPrev : null,
          exportedAtUtc: new Date().toISOString(),
        },
        null,
        2,
      ),
      { encoding: 'utf8', flag: 'wx', mode: 0o600 },
    );

    return { filePath, sha256 };
  }
}
