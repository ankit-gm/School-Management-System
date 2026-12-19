import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ROLE_CODES } from '@sms/shared';
import cookieParser from 'cookie-parser';
import { randomUUID } from 'crypto';
import { createGuardrails, generateSync } from 'otplib';
import sharp from 'sharp';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { resolveCorsOptions } from '../src/common/config/cors.config';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { PublicPrismaService } from '../src/common/prisma/public-prisma.service';
import { RedisService } from '../src/common/redis/redis.service';
import { StorageService } from '../src/common/storage/storage.service';
import { MailTransportService } from '../src/common/mail/mail-transport.service';
import { PublicContentPurgeService } from '../src/modules/public-content/public-content-purge.service';

const DEMO_DEV_TOTP_SECRET = 'JBSWY3DPEHPK3PXP';

const FORBIDDEN_PUBLIC_DTO_KEYS = new Set([
  'id',
  'authorId',
  'lastEditedById',
  'submittedById',
  'publishedById',
  'deletedById',
  'deletedAt',
  'createdAt',
  'updatedAt',
  'staffProfileId',
  'studentId',
  'guardianId',
  'userId',
  'passwordHash',
  'govIdEncrypted',
  'bankAccountEncrypted',
  'salaryEncrypted',
  'medicalNotesEncrypted',
  'originalObjectKey',
]);

function assertNoForbiddenKeys(obj: unknown, path = 'root'): void {
  if (Array.isArray(obj)) {
    obj.forEach((item, idx) => assertNoForbiddenKeys(item, `${path}[${idx}]`));
    return;
  }
  if (obj && typeof obj === 'object') {
    for (const [key, val] of Object.entries(obj as Record<string, unknown>)) {
      expect(
        FORBIDDEN_PUBLIC_DTO_KEYS.has(key),
        `Forbidden key "${key}" leaked in public DTO at ${path}.${key}`,
      ).toBe(false);
      assertNoForbiddenKeys(val, `${path}.${key}`);
    }
  }
}

async function createSamplePngBuffer(): Promise<Buffer> {
  return sharp({
    create: { width: 16, height: 16, channels: 3, background: { r: 24, g: 120, b: 190 } },
  })
    .png()
    .toBuffer();
}

function createSamplePdfBuffer(): Buffer {
  return Buffer.from(
    '%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\n/Author (Secret Author)\ntrailer << /Root 1 0 R >>\n%%EOF\n',
    'latin1',
  );
}

describe('Public Website, CMS Maker-Checker, DPDP Consent & RLS Isolation (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let publicPrisma: PublicPrismaService;
  let redis: RedisService;
  let purgeService: PublicContentPurgeService;
  const capturedEmails: Array<{ to: string; subject: string; text: string }> = [];

  const memoryBucket = new Map<string, Buffer>();
  const createdIds = {
    pages: [] as string[],
    news: [] as string[],
    notices: [] as string[],
    albums: [] as string[],
    items: [] as string[],
    media: [] as string[],
    staffDir: [] as string[],
    jobs: [] as string[],
  };

  async function loginWithMfa(email: string) {
    const agent = request.agent(app.getHttpServer());
    const csrfRes = await agent.get('/api/v1/auth/csrf').expect(200);
    const csrf = csrfRes.body.csrfToken as string;
    const loginRes = await agent
      .post('/api/v1/auth/login')
      .set('X-CSRF-Token', csrf)
      .send({ email, password: 'DemoPass!2026' })
      .expect(200);
    if (loginRes.body.status === 'MFA_REQUIRED') {
      const code = generateSync({
        secret: DEMO_DEV_TOTP_SECRET,
        guardrails: createGuardrails({ MIN_SECRET_BYTES: 10 }),
      });
      await agent
        .post('/api/v1/auth/mfa/verify')
        .set('X-CSRF-Token', csrf)
        .send({ token: code })
        .expect(200);
    }
    return { agent, csrf };
  }

  async function clearKeys() {
    const client = redis.getClient();
    const keys = [
      ...(await client.keys('throttle:*')),
      ...(await client.keys('public-content:*')),
      ...(await client.keys('public-inbox:*')),
      ...(await client.keys('captcha:*')),
    ];
    if (keys.length > 0) await client.del(...keys);
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(MailTransportService)
      .useValue({
        sendMail: async (req: { to: string; subject: string; text: string }) => {
          capturedEmails.push({ to: req.to, subject: req.subject, text: req.text });
          return { providerMessageId: 'test-msg-id', mode: 'sandbox-buffer' };
        },
      })
      .overrideProvider(StorageService)
      .useValue({
        getPresignedUploadUrl: async (key: string) => `https://minio.test/upload/${key}`,
        getPresignedDownloadUrl: async (
          key: string,
          opts?: { downloadFileName?: string; expiresInSeconds?: number },
        ) =>
          `https://minio.test/download/${key}?response-content-disposition=attachment&expires=${opts?.expiresInSeconds ?? 60}`,
        putObjectBuffer: async (key: string, buf: Buffer) => {
          memoryBucket.set(key, buf);
        },
        getObjectBuffer: async (key: string) => {
          const buf = memoryBucket.get(key);
          if (!buf) throw new Error(`Missing test object: ${key}`);
          return buf;
        },
        deleteObject: async (key: string) => {
          memoryBucket.delete(key);
        },
      })
      .compile();

    app = moduleRef.createNestApplication<NestExpressApplication>({ rawBody: true });
    app.setGlobalPrefix('api/v1');
    app.use(cookieParser());
    app.enableCors((req: Parameters<typeof resolveCorsOptions>[0], cb) => {
      cb(
        null,
        resolveCorsOptions(req, {
          webOrigin: process.env['WEB_ORIGIN'] ?? 'http://localhost:3000',
          siteOrigin: process.env['SITE_ORIGIN'] ?? 'http://localhost:3001',
        }),
      );
    });
    await app.init();

    prisma = app.get(PrismaService);
    publicPrisma = app.get(PublicPrismaService);
    redis = app.get(RedisService);
    purgeService = app.get(PublicContentPurgeService);
    await clearKeys();
  });

  afterAll(async () => {
    await clearKeys();
    const principal = await prisma.user.findUnique({ where: { email: 'principal@school.local' } });
    if (principal) {
      await prisma.withRlsContext(
        { userId: principal.id, roleCodes: [ROLE_CODES.PRINCIPAL, 'SYSTEM_RETENTION'] },
        async (tx) => {
          if (createdIds.items.length) {
            await tx.publicGalleryItem.deleteMany({ where: { id: { in: createdIds.items } } });
          }
          if (createdIds.albums.length) {
            await tx.publicGalleryAlbum.deleteMany({ where: { id: { in: createdIds.albums } } });
          }
          if (createdIds.news.length) {
            await tx.publicNewsPost.deleteMany({ where: { id: { in: createdIds.news } } });
          }
          if (createdIds.notices.length) {
            await tx.publicNotice.deleteMany({ where: { id: { in: createdIds.notices } } });
          }
          if (createdIds.pages.length) {
            await tx.publicPage.deleteMany({ where: { id: { in: createdIds.pages } } });
          }
          if (createdIds.staffDir.length) {
            await tx.publicStaffDirectory.deleteMany({ where: { id: { in: createdIds.staffDir } } });
          }
          if (createdIds.jobs.length) {
            await tx.publicJobPosting.deleteMany({ where: { id: { in: createdIds.jobs } } });
          }
          if (createdIds.media.length) {
            await tx.publicMediaAsset.deleteMany({ where: { id: { in: createdIds.media } } });
          }
        },
      );
    }
    await app.close();
  });

  it('enforces exhaustive "nothing outside the allowlist" RLS isolation for PUBLIC_CONTENT and PUBLIC_INBOX_INTAKE across all public schema tables', async () => {
    const actorSystem = '00000000-0000-0000-0000-000000000000';
    const allTables = await prisma.withRlsContext(
      { userId: actorSystem, roleCodes: [ROLE_CODES.SUPER_ADMIN] },
      (tx) =>
        tx.$queryRaw<Array<{ relname: string }>>`
          SELECT c.relname::text AS relname
          FROM pg_catalog.pg_class c
          JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> '_prisma_migrations'
          ORDER BY c.relname
        `,
    );

    const publicContentAllowedSelect = new Set([
      'public_site_settings',
      'public_pages',
      'public_news_posts',
      'public_events',
      'public_notices',
      'public_gallery_albums',
      'public_gallery_items',
      'public_downloads',
      'public_staff_directory',
      'public_testimonials',
      'public_job_postings',
      'public_media_assets',
    ]);

    const publicInboxAllowedSelect = new Set(['public_job_postings']);

    // 1. PUBLIC_CONTENT sees 0 rows on EVERY pre-existing table & private CMS/inbox table (via RLS),
    // and sms_public DB login role gets SQL permission denied outside its allowlist
    for (const { relname } of allTables) {
      if (!publicContentAllowedSelect.has(relname)) {
        const rows = await prisma.withRlsContext(
          { userId: actorSystem, roleCodes: ['PUBLIC_CONTENT'] },
          (tx) => tx.$queryRawUnsafe<Array<{ cnt: number }>>(`SELECT COUNT(*)::int AS cnt FROM "${relname}"`),
        );
        expect(rows[0]!.cnt, `PUBLIC_CONTENT must see 0 rows on ${relname}`).toBe(0);

        await expect(
          publicPrisma.withRlsContext(
            { userId: actorSystem, roleCodes: ['PUBLIC_CONTENT'] },
            (tx) => tx.$queryRawUnsafe(`SELECT COUNT(*)::int AS cnt FROM "${relname}"`),
          ),
        ).rejects.toThrow(/permission denied/i);
      }
    }

    // Verify pg_policies restrictive system write guards deny PUBLIC_CONTENT everywhere and restrict PUBLIC_INBOX_INTAKE strictly to 2 intake inserts
    const restrictPolicies = await prisma.withRlsContext(
      { userId: actorSystem, roleCodes: ['SYSTEM_PRIVACY'] },
      (tx) =>
        tx.$queryRaw<Array<{ tablename: string; policyname: string; qual: string | null; with_check: string | null }>>`
          SELECT tablename, policyname, qual, with_check
          FROM pg_policies
          WHERE schemaname = 'public'
            AND policyname IN ('restrict_sys_insert', 'restrict_sys_update', 'restrict_sys_delete')
          ORDER BY tablename, policyname
        `,
    );
    const inboxInsertAllowedTables = new Set(['public_contact_submissions', 'public_career_applications']);
    expect(restrictPolicies.length).toBeGreaterThanOrEqual(allTables.length * 3);
    for (const pol of restrictPolicies) {
      const expr = `${pol.qual ?? ''} ${pol.with_check ?? ''}`;
      expect(expr, `${pol.tablename}.${pol.policyname} must never allow PUBLIC_CONTENT`).not.toContain('PUBLIC_CONTENT');
      if (pol.policyname === 'restrict_sys_insert' && inboxInsertAllowedTables.has(pol.tablename)) {
        expect(expr).toContain('PUBLIC_INBOX_INTAKE');
      } else {
        expect(expr, `${pol.tablename}.${pol.policyname} must not allow PUBLIC_INBOX_INTAKE`).not.toContain('PUBLIC_INBOX_INTAKE');
      }
    }

    // Runtime verification: PUBLIC_CONTENT & PUBLIC_INBOX_INTAKE cannot mutate existing rows (RLS)
    // and sms_public gets SQL permission denied on write targets too
    for (const role of ['PUBLIC_CONTENT', 'PUBLIC_INBOX_INTAKE'] as const) {
      const updatedGrades = await prisma.withRlsContext({ userId: actorSystem, roleCodes: [role] }, (tx) =>
        tx.$executeRawUnsafe(`UPDATE "grade_levels" SET "name" = "name"`),
      );
      expect(updatedGrades).toBe(0);

      await expect(
        publicPrisma.withRlsContext({ userId: actorSystem, roleCodes: [role] }, (tx) =>
          tx.$executeRawUnsafe(`UPDATE "grade_levels" SET "name" = "name"`),
        ),
      ).rejects.toThrow(/permission denied/i);

      await expect(
        prisma.withRlsContext({ userId: actorSystem, roleCodes: [role] }, (tx) =>
          tx.$executeRaw`
            INSERT INTO "public_pages" ("id", "slug", "pageType", "titleEn", "titleHi", "bodyEn", "bodyHi", "authorId", "updatedAt")
            VALUES (${randomUUID()}, 'rls-deny', 'CUSTOM'::"PageType", 'T', 'T', '<p>T</p>', '<p>T</p>', ${actorSystem}, NOW())
          `,
        ),
      ).rejects.toThrow(/row-level security/i);
    }

    await expect(
      prisma.withRlsContext({ userId: actorSystem, roleCodes: ['PUBLIC_CONTENT'] }, (tx) =>
        tx.$executeRaw`
          INSERT INTO "public_contact_submissions" ("id", "ticketNumber", "senderName", "senderEmail", "subject", "message", "retentionExpiresAt", "updatedAt")
          VALUES (${randomUUID()}, 'CNT-DENY', 'Test', 't@example.com', 'S', 'M', NOW(), NOW())
        `,
      ),
    ).rejects.toThrow(/row-level security/i);

    await expect(
      publicPrisma.withRlsContext({ userId: actorSystem, roleCodes: ['PUBLIC_CONTENT'] }, (tx) =>
        tx.$executeRaw`
          INSERT INTO "public_contact_submissions" ("id", "ticketNumber", "senderName", "senderEmail", "subject", "message", "retentionExpiresAt", "updatedAt")
          VALUES (${randomUUID()}, 'CNT-DENY-2', 'Test', 't@example.com', 'S', 'M', NOW(), NOW())
        `,
      ),
    ).rejects.toThrow(/row-level security/i);

    await expect(
      publicPrisma.withRlsContext({ userId: actorSystem, roleCodes: ['PUBLIC_CONTENT'] }, (tx) =>
        tx.$executeRaw`
          INSERT INTO "public_pages" ("id", "slug", "pageType", "titleEn", "titleHi", "bodyEn", "bodyHi", "authorId", "updatedAt")
          VALUES (${randomUUID()}, 'rls-deny-2', 'CUSTOM'::"PageType", 'T', 'T', '<p>T</p>', '<p>T</p>', ${actorSystem}, NOW())
        `,
      ),
    ).rejects.toThrow(/permission denied/i);

    // 2. PUBLIC_INBOX_INTAKE sees 0 rows on EVERY pre-existing table AND on public_contact_submissions / public_career_applications
    for (const { relname } of allTables) {
      if (!publicInboxAllowedSelect.has(relname)) {
        const rows = await prisma.withRlsContext(
          { userId: actorSystem, roleCodes: ['PUBLIC_INBOX_INTAKE'] },
          (tx) => tx.$queryRawUnsafe<Array<{ cnt: number }>>(`SELECT COUNT(*)::int AS cnt FROM "${relname}"`),
        );
        expect(rows[0]!.cnt, `PUBLIC_INBOX_INTAKE must see 0 rows on ${relname}`).toBe(0);
      }
    }

    // PUBLIC_INBOX_INTAKE cannot use RETURNING on INSERT (no SELECT permission on sms_public SQL grant or RLS)
    await expect(
      publicPrisma.withRlsContext({ userId: actorSystem, roleCodes: ['PUBLIC_INBOX_INTAKE'] }, (tx) =>
        tx.$queryRaw`
          INSERT INTO "public_contact_submissions" (
            "id", "ticketNumber", "senderName", "senderEmail", "subject", "message", "retentionExpiresAt", "updatedAt"
          ) VALUES (
            ${randomUUID()}, 'CNT-RET-TEST', 'Test', 't@example.com', 'Subj', 'Message body', NOW(), NOW()
          )
          RETURNING "id"
        `,
      ),
    ).rejects.toThrow(/permission denied/i);

    await expect(
      prisma.withRlsContext({ userId: actorSystem, roleCodes: ['PUBLIC_INBOX_INTAKE'] }, (tx) =>
        tx.$queryRaw`
          INSERT INTO "public_contact_submissions" (
            "id", "ticketNumber", "senderName", "senderEmail", "subject", "message", "retentionExpiresAt", "updatedAt"
          ) VALUES (
            ${randomUUID()}, 'CNT-RET-TEST-2', 'Test', 't@example.com', 'Subj', 'Message body', NOW(), NOW()
          )
          RETURNING "id"
        `,
      ),
    ).rejects.toThrow(/row-level security/i);

    // 3. Dedicated sms_public DB login role: prove zero access to ANY portal table or non-public function,
    // even if a caller attempts a forged app.role_codes / app.user_id setting
    const roleCheck = await publicPrisma.$queryRaw<Array<{ current_user: string; rolbypassrls: boolean }>>`
      SELECT current_user::text AS current_user, rolbypassrls
      FROM pg_roles WHERE rolname = current_user
    `;
    expect(roleCheck[0]!.current_user).toBe('sms_public');
    expect(roleCheck[0]!.rolbypassrls).toBe(false);

    expect(() =>
      publicPrisma.withRlsContext({ userId: actorSystem, roleCodes: ['SUPER_ADMIN', 'PRINCIPAL'] }, (tx) =>
        tx.$queryRawUnsafe('SELECT COUNT(*)::int FROM "students"'),
      ),
    ).toThrow(/PUBLIC_CONTENT or PUBLIC_INBOX_INTAKE/i);

    const forgedPortalTables = [
      'students',
      'users',
      'guardians',
      'invoices',
      'payments',
      'audit_logs',
      'admission_enquiries',
      'public_content_versions',
      'public_gallery_student_tags',
      'public_news_student_tags',
    ];
    for (const portalTable of forgedPortalTables) {
      await expect(
        publicPrisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.user_id', ${actorSystem}, true)`;
          await tx.$executeRaw`SELECT set_config('app.role_codes', 'SUPER_ADMIN,PRINCIPAL,SYSTEM_PRIVACY', true)`;
          return tx.$queryRawUnsafe(`SELECT COUNT(*)::int AS cnt FROM "${portalTable}"`);
        }),
      ).rejects.toThrow(/permission denied/i);
    }
    await expect(
      publicPrisma.$queryRaw`SELECT kind, label FROM public.sms_content_pii_scan_terms()`,
    ).rejects.toThrow(/permission denied/i);

    // 4. SYSTEM_CONTENT_PII_SCAN reads ONLY student names & class labels via sms_content_pii_scan_terms()
    // and sees 0 rows when querying students, class_sections, grade_levels, or other portal tables directly
    const narrowTerms = await prisma.withRlsContext(
      { userId: actorSystem, roleCodes: ['SYSTEM_CONTENT_PII_SCAN'] },
      (tx) => tx.$queryRaw<Array<{ kind: string; label: string }>>`SELECT kind, label FROM public.sms_content_pii_scan_terms()`,
    );
    expect(narrowTerms.length).toBeGreaterThan(0);
    expect(narrowTerms.every((r) => r.kind === 'STUDENT_NAME' || r.kind === 'CLASS_SECTION')).toBe(true);

    for (const hiddenTable of ['students', 'class_sections', 'grade_levels', 'users', 'guardians', 'invoices']) {
      const directRows = await prisma.withRlsContext(
        { userId: actorSystem, roleCodes: ['SYSTEM_CONTENT_PII_SCAN'] },
        (tx) => tx.$queryRawUnsafe<Array<{ cnt: number }>>(`SELECT COUNT(*)::int AS cnt FROM "${hiddenTable}"`),
      );
      expect(directRows[0]!.cnt, `SYSTEM_CONTENT_PII_SCAN must see 0 direct rows on ${hiddenTable}`).toBe(0);
    }
  });

  it('serves only published, allowlisted DTOs with caching/ETag and excludes drafts, scheduled-future, and soft-deleted items', async () => {
    const editor = await loginWithMfa('contenteditor@school.local');
    const principal = await loginWithMfa('principal@school.local');
    const tag = Date.now().toString(36);

    // Draft page (never published)
    const draftPage = await editor.agent
      .post('/api/v1/content/pages')
      .set('X-CSRF-Token', editor.csrf)
      .send({
        slug: `draft-page-${tag}`,
        pageType: 'CUSTOM',
        titleEn: `Draft Secret Title ${tag}`,
        titleHi: `ड्राफ्ट ${tag}`,
        bodyEn: '<p>Draft secret body</p>',
        bodyHi: '<p>ड्राफ्ट</p>',
      })
      .expect(201);
    createdIds.pages.push(draftPage.body.id);

    // Scheduled future news post (approved for +1 day)
    const schedNews = await editor.agent
      .post('/api/v1/content/news')
      .set('X-CSRF-Token', editor.csrf)
      .send({
        slug: `future-news-${tag}`,
        category: 'CAMPUS',
        titleEn: `Future News ${tag}`,
        titleHi: `भविष्य समाचार ${tag}`,
        excerptEn: 'Future excerpt',
        excerptHi: 'भविष्य सारांश',
        bodyEn: '<p>Future scheduled body</p>',
        bodyHi: '<p>भविष्य</p>',
        containsIdentifiableMinor: false,
      })
      .expect(201);
    createdIds.news.push(schedNews.body.id);

    await editor.agent
      .post(`/api/v1/content/entities/NEWS/${schedNews.body.id}/submit`)
      .set('X-CSRF-Token', editor.csrf)
      .send({})
      .expect(201);

    const futureIso = new Date(Date.now() + 86_400_000).toISOString();
    const schedPub = await principal.agent
      .post(`/api/v1/content/entities/NEWS/${schedNews.body.id}/publish`)
      .set('X-CSRF-Token', principal.csrf)
      .send({ publishAt: futureIso })
      .expect(201);
    expect(schedPub.body.status).toBe('APPROVED_SCHEDULED');

    // Soft-deleted notice (published then deleted)
    const delNotice = await editor.agent
      .post('/api/v1/content/notices')
      .set('X-CSRF-Token', editor.csrf)
      .send({
        slug: `deleted-notice-${tag}`,
        noticeNumber: `DEL-${tag}`,
        category: 'GENERAL',
        titleEn: `Deleted Notice ${tag}`,
        titleHi: `हटाया गया नोटिस ${tag}`,
        bodyEn: '<p>Should never appear publicly</p>',
        bodyHi: '<p>हटाया गया</p>',
      })
      .expect(201);
    createdIds.notices.push(delNotice.body.id);

    await editor.agent
      .post(`/api/v1/content/entities/NOTICE/${delNotice.body.id}/submit`)
      .set('X-CSRF-Token', editor.csrf)
      .send({})
      .expect(201);
    await principal.agent
      .post(`/api/v1/content/entities/NOTICE/${delNotice.body.id}/publish`)
      .set('X-CSRF-Token', principal.csrf)
      .send({})
      .expect(201);
    await principal.agent
      .delete(`/api/v1/content/entities/NOTICE/${delNotice.body.id}`)
      .set('X-CSRF-Token', principal.csrf)
      .expect(200);

    // Public API checks
    const pubAgent = request.agent(app.getHttpServer());
    await pubAgent.get(`/api/v1/public-content/pages/draft-page-${tag}`).expect(404);
    await pubAgent.get(`/api/v1/public-content/news/future-news-${tag}`).expect(404);

    const searchRes = await pubAgent.get(`/api/v1/public-content/search?q=${tag}`).expect(200);
    expect(searchRes.body.items).toEqual([]);

    const endpoints = [
      '/api/v1/public-content/site-settings',
      '/api/v1/public-content/pages/about',
      '/api/v1/public-content/news',
      '/api/v1/public-content/events',
      '/api/v1/public-content/notices',
      '/api/v1/public-content/gallery/albums',
      '/api/v1/public-content/downloads',
      '/api/v1/public-content/staff-directory',
      '/api/v1/public-content/testimonials',
      '/api/v1/public-content/careers',
    ];
    for (const ep of endpoints) {
      const res = await pubAgent.get(ep).expect(200);
      expect(res.headers['cache-control']).toContain('public');
      expect(res.headers['etag']).toBeTruthy();
      expect(res.headers['set-cookie']).toBeUndefined();
      expect((res.headers['vary'] ?? '').toLowerCase()).not.toContain('cookie');
      assertNoForbiddenKeys(res.body, ep);
    }

    const captchaHeadersRes = await pubAgent.get('/api/v1/admissions/public/captcha').expect(200);
    expect(captchaHeadersRes.headers['set-cookie']).toBeUndefined();
    expect((captchaHeadersRes.headers['vary'] ?? '').toLowerCase()).not.toContain('cookie');

    // Verify 304 Not Modified via ETag
    const settingsRes = await pubAgent.get('/api/v1/public-content/site-settings').expect(200);
    await pubAgent
      .get('/api/v1/public-content/site-settings')
      .set('If-None-Match', settingsRes.headers['etag']!)
      .expect(304);
  });

  it('enforces Maker-Checker, PII text scan blocking, Principal emergency notice, and immutable version rollback', async () => {
    const editor = await loginWithMfa('contenteditor@school.local');
    const principal = await loginWithMfa('principal@school.local');
    const tag = Date.now().toString(36);

    // Resolve an active student name to test PII scan blocking
    const principalUser = await prisma.user.findUniqueOrThrow({
      where: { email: 'principal@school.local' },
    });
    const student = await prisma.withRlsContext(
      { userId: principalUser.id, roleCodes: [ROLE_CODES.PRINCIPAL] },
      (tx) => tx.student.findUniqueOrThrow({ where: { admissionNumber: 'ADM-2026-001' } }),
    );

    const piiDraft = await editor.agent
      .post('/api/v1/content/news')
      .set('X-CSRF-Token', editor.csrf)
      .send({
        slug: `pii-blocked-${tag}`,
        category: 'ACHIEVEMENT',
        titleEn: `Winner ${student.firstName} ${student.lastName}`,
        titleHi: 'विजेता',
        excerptEn: 'Great effort in Grade 5-A',
        excerptHi: 'उत्कृष्ट प्रयास',
        bodyEn: `<p>Congrats to ${student.firstName} ${student.lastName}</p>`,
        bodyHi: '<p>बधाई</p>',
        containsIdentifiableMinor: false,
      })
      .expect(201);
    createdIds.news.push(piiDraft.body.id);

    await editor.agent
      .post(`/api/v1/content/entities/NEWS/${piiDraft.body.id}/submit`)
      .set('X-CSRF-Token', editor.csrf)
      .send({})
      .expect(422);

    // Principal cannot self-publish own draft
    const principalPage = await principal.agent
      .post('/api/v1/content/pages')
      .set('X-CSRF-Token', principal.csrf)
      .send({
        slug: `self-pub-test-${tag}`,
        pageType: 'CUSTOM',
        titleEn: 'Principal Self Draft',
        titleHi: 'ड्राफ्ट',
        bodyEn: '<p>Version one body</p><script>alert(1)</script>',
        bodyHi: '<p>संस्करण एक</p>',
      })
      .expect(201);
    createdIds.pages.push(principalPage.body.id);

    // Sanitized on write
    expect(principalPage.body.bodyEn).not.toContain('<script');

    await principal.agent
      .post(`/api/v1/content/entities/PAGE/${principalPage.body.id}/submit`)
      .set('X-CSRF-Token', principal.csrf)
      .send({})
      .expect(201);

    await principal.agent
      .post(`/api/v1/content/entities/PAGE/${principalPage.body.id}/publish`)
      .set('X-CSRF-Token', principal.csrf)
      .send({})
      .expect(403);

    // Editor creates -> Principal publishes (v1) -> Editor updates -> Principal publishes -> rollback to v1
    const rollbackTargetPage = await editor.agent
      .post('/api/v1/content/pages')
      .set('X-CSRF-Token', editor.csrf)
      .send({
        slug: `rollback-test-${tag}`,
        pageType: 'CUSTOM',
        titleEn: 'Original Title v1',
        titleHi: 'मूल शीर्षक',
        bodyEn: '<p>Version one body</p>',
        bodyHi: '<p>संस्करण एक</p>',
      })
      .expect(201);
    createdIds.pages.push(rollbackTargetPage.body.id);

    await editor.agent
      .post(`/api/v1/content/entities/PAGE/${rollbackTargetPage.body.id}/submit`)
      .set('X-CSRF-Token', editor.csrf)
      .send({})
      .expect(201);

    await principal.agent
      .post(`/api/v1/content/entities/PAGE/${rollbackTargetPage.body.id}/publish`)
      .set('X-CSRF-Token', principal.csrf)
      .send({})
      .expect(201);

    await editor.agent
      .put(`/api/v1/content/pages/${rollbackTargetPage.body.id}`)
      .set('X-CSRF-Token', editor.csrf)
      .send({
        slug: `rollback-test-${tag}`,
        pageType: 'CUSTOM',
        titleEn: 'Edited Title v3',
        titleHi: 'संपादित शीर्षक',
        bodyEn: '<p>Version three body</p>',
        bodyHi: '<p>संस्करण तीन</p>',
      })
      .expect(200);

    await editor.agent
      .post(`/api/v1/content/entities/PAGE/${rollbackTargetPage.body.id}/submit`)
      .set('X-CSRF-Token', editor.csrf)
      .send({})
      .expect(201);

    await principal.agent
      .post(`/api/v1/content/entities/PAGE/${rollbackTargetPage.body.id}/publish`)
      .set('X-CSRF-Token', principal.csrf)
      .send({})
      .expect(201);

    const rolled = await principal.agent
      .post(`/api/v1/content/entities/PAGE/${rollbackTargetPage.body.id}/rollback`)
      .set('X-CSRF-Token', principal.csrf)
      .send({ versionNumber: 1, changeNote: 'Revert title', immediatePublish: true })
      .expect(201);
    expect(rolled.body.titleEn).toBe('Original Title v1');

    // Immutable public_content_versions rejects UPDATE/DELETE
    await expect(
      prisma.withRlsContext(
        { userId: principalUser.id, roleCodes: [ROLE_CODES.PRINCIPAL] },
        (tx) => tx.publicContentVersion.deleteMany({ where: { entityId: principalPage.body.id } }),
      ),
    ).rejects.toThrow(/permission denied/i);

    // Principal-only emergency notice path
    const emergencyNotice = await editor.agent
      .post('/api/v1/content/notices')
      .set('X-CSRF-Token', editor.csrf)
      .send({
        slug: `emerg-notice-${tag}`,
        noticeNumber: `EMG-${tag}`,
        category: 'SAFETY',
        titleEn: 'School Closed Due To Weather Advisory',
        titleHi: 'मौसम सलाह के कारण अवकाश',
        bodyEn: '<p>All classes suspended tomorrow.</p>',
        bodyHi: '<p>कल सभी कक्षाएं बंद रहेंगी।</p>',
      })
      .expect(201);
    createdIds.notices.push(emergencyNotice.body.id);

    await editor.agent
      .post(`/api/v1/content/notices/${emergencyNotice.body.id}/emergency-publish`)
      .set('X-CSRF-Token', editor.csrf)
      .send({ emergencyReason: 'Editor attempt' })
      .expect(403);

    const emgPub = await principal.agent
      .post(`/api/v1/content/notices/${emergencyNotice.body.id}/emergency-publish`)
      .set('X-CSRF-Token', principal.csrf)
      .send({ emergencyReason: 'District weather advisory issued late evening' })
      .expect(201);
    expect(emgPub.body.isEmergency).toBe(true);
    expect(emgPub.body.status).toBe('PUBLISHED');
  });

  it('synchronously unpublishes identifiable student gallery/media inside the same DB transaction on parental consent withdrawal even when CDN purge is broken', async () => {
    const editor = await loginWithMfa('contenteditor@school.local');
    const principal = await loginWithMfa('principal@school.local');
    const parent = await loginWithMfa('parent@school.local');
    const tag = Date.now().toString(36);

    const principalUser = await prisma.user.findUniqueOrThrow({
      where: { email: 'principal@school.local' },
    });
    const student = await prisma.withRlsContext(
      { userId: principalUser.id, roleCodes: [ROLE_CODES.PRINCIPAL] },
      (tx) =>
        tx.student.findUniqueOrThrow({
          where: { admissionNumber: 'ADM-2026-001' },
          include: { guardians: { take: 1 } },
        }),
    );

    // Ensure student1 has active MEDIA_COMMUNICATION parental consent
    await prisma.withRlsContext(
      { userId: principalUser.id, roleCodes: [ROLE_CODES.PRINCIPAL] },
      async (tx) => {
        await tx.parentalConsent.create({
          data: {
            studentId: student.id,
            guardianId: student.guardians[0]!.guardianId,
            purpose: 'MEDIA_COMMUNICATION',
            consentVersion: 'v1.0',
            status: 'GRANTED',
            verifiedMethod: 'OTP_VERIFIED',
          },
        });
      },
    );

    // Upload & finalize PNG
    const presign = await editor.agent
      .post('/api/v1/content/media/presign')
      .set('X-CSRF-Token', editor.csrf)
      .send({
        assetKind: 'IMAGE',
        fileName: 'campus-photo.png',
        declaredMimeType: 'image/png',
        sizeBytes: 512,
        altEn: 'Students at robotics bench',
        altHi: 'रोबोटिक्स बेंच पर विद्यार्थी',
      })
      .expect(201);
    const mediaId = presign.body.asset.id as string;
    const publicKey = presign.body.asset.publicKey as string;
    createdIds.media.push(mediaId);

    const pngBuf = await createSamplePngBuffer();
    await editor.agent
      .post(`/api/v1/content/media/${mediaId}/finalize`)
      .set('X-CSRF-Token', editor.csrf)
      .send({ contentBase64: pngBuf.toString('base64') })
      .expect(201);

    const album = await editor.agent
      .post('/api/v1/content/gallery/albums')
      .set('X-CSRF-Token', editor.csrf)
      .send({
        slug: `consent-album-${tag}`,
        titleEn: `Consent Album ${tag}`,
        titleHi: `सहमति एल्बम ${tag}`,
        eventDate: '2026-12-01',
        coverMediaId: mediaId,
      })
      .expect(201);
    createdIds.albums.push(album.body.id);

    await editor.agent
      .post(`/api/v1/content/entities/GALLERY_ALBUM/${album.body.id}/submit`)
      .set('X-CSRF-Token', editor.csrf)
      .send({})
      .expect(201);
    await principal.agent
      .post(`/api/v1/content/entities/GALLERY_ALBUM/${album.body.id}/publish`)
      .set('X-CSRF-Token', principal.csrf)
      .send({})
      .expect(201);

    const item = await editor.agent
      .post('/api/v1/content/gallery/items')
      .set('X-CSRF-Token', editor.csrf)
      .send({
        albumId: album.body.id,
        mediaAssetId: mediaId,
        captionEn: 'Annual robotics workshop',
        captionHi: 'वार्षिक रोबोटिक्स कार्यशाला',
        subjectType: 'IDENTIFIABLE_STUDENT',
        containsIdentifiableMinor: true,
        taggedStudentIds: [student.id],
      })
      .expect(201);
    createdIds.items.push(item.body.id);

    await editor.agent
      .post(`/api/v1/content/entities/GALLERY_ITEM/${item.body.id}/submit`)
      .set('X-CSRF-Token', editor.csrf)
      .send({})
      .expect(201);
    await principal.agent
      .post(`/api/v1/content/entities/GALLERY_ITEM/${item.body.id}/publish`)
      .set('X-CSRF-Token', principal.csrf)
      .send({})
      .expect(201);

    // Public endpoints serve the item & short-TTL identifiable media
    const pubAgent = request.agent(app.getHttpServer());
    const beforeAlbum = await pubAgent
      .get(`/api/v1/public-content/gallery/albums/consent-album-${tag}`)
      .expect(200);
    expect(beforeAlbum.body.items).toHaveLength(1);

    const beforeMedia = await pubAgent
      .get(`/api/v1/public-content/media/${publicKey}/640w.webp`)
      .expect(200);
    expect(beforeMedia.headers['cache-control']).toBe('public, max-age=30, s-maxage=60, must-revalidate');

    // Break the async CDN/ISR purge service completely and withdraw consent as PARENT
    const origPurge = purgeService.requestPurge.bind(purgeService);
    purgeService.requestPurge = async () => {
      throw new Error('Simulated broken CDN purge queue');
    };

    try {
      const withdrawRes = await parent.agent
        .post('/api/v1/privacy/consents/withdraw')
        .set('X-CSRF-Token', parent.csrf)
        .send({
          studentId: student.id,
          purpose: 'MEDIA_COMMUNICATION',
          reason: 'Parent withdraws media consent',
        })
        .expect(200);

      expect(withdrawRes.body.publicContentUnpublished.unpublishedGalleryCount).toBeGreaterThanOrEqual(1);
      expect(withdrawRes.body.publicContentUnpublished.disabledMediaCount).toBeGreaterThanOrEqual(1);
    } finally {
      purgeService.requestPurge = origPurge;
    }

    // Even with a broken purge job (and even before Redis cache TTL expires, bump or query directly),
    // clear Redis cache to verify DB/PUBLIC_CONTENT RLS immediately returns nothing:
    const vKeys = await redis.getClient().keys('public-content:*');
    if (vKeys.length > 0) await redis.getClient().del(...vKeys);

    const afterAlbum = await pubAgent
      .get(`/api/v1/public-content/gallery/albums/consent-album-${tag}`)
      .expect(200);
    expect(afterAlbum.body.items).toEqual([]);

    await pubAgent.get(`/api/v1/public-content/media/${publicKey}/640w.webp`).expect(404);
  });

  it('validates route-scoped CORS isolation and Contact/Careers intake + PDF resume + DSAR/Retention', async () => {
    const pubAgent = request.agent(app.getHttpServer());
    const siteOrigin = process.env['SITE_ORIGIN'] ?? 'http://localhost:3001';
    const principal = await loginWithMfa('principal@school.local');
    const admissions = await loginWithMfa('admissions@school.local');
    const superAdmin = await loginWithMfa('superadmin@school.local');
    capturedEmails.length = 0;

    // CORS allows SITE_ORIGIN (without credentials) on public-content
    const pubCors = await pubAgent
      .get('/api/v1/public-content/site-settings')
      .set('Origin', siteOrigin)
      .expect(200);
    expect(pubCors.headers['access-control-allow-origin']).toBe(siteOrigin);
    expect(pubCors.headers['access-control-allow-credentials']).toBeUndefined();

    // CORS rejects SITE_ORIGIN on authenticated portal routes
    const privCors = await pubAgent
      .get('/api/v1/students')
      .set('Origin', siteOrigin)
      .expect(401);
    expect(privCors.headers['access-control-allow-origin']).toBeUndefined();

    // Contact form intake (CRLF blocked, honeypot dropped, valid accepted)
    const captcha1 = await pubAgent.get('/api/v1/admissions/public/captcha').expect(200);
    const match1 = /(\d+)\s*\+\s*(\d+)/.exec(captcha1.body.question as string)!;
    const ans1 = String(Number(match1[1]) + Number(match1[2]));

    await pubAgent
      .post('/api/v1/public-inbox/contact')
      .send({
        senderName: 'Test Visitor',
        senderEmail: 'visitor@example.com',
        subject: 'Admission Enquiry\r\nBcc: evil@attacker.com',
        message: 'Hello school office team.',
        locale: 'en',
        captchaChallengeId: captcha1.body.challengeId,
        captchaAnswer: ans1,
        captchaSignature: captcha1.body.signature,
      })
      .expect(400);

    const contactRes = await pubAgent
      .post('/api/v1/public-inbox/contact')
      .send({
        senderName: 'Test Visitor',
        senderEmail: 'visitor@example.com',
        subject: 'Campus Visit Request',
        message: 'We would like to schedule a campus visit next week.',
        locale: 'en',
        captchaChallengeId: captcha1.body.challengeId,
        captchaAnswer: ans1,
        captchaSignature: captcha1.body.signature,
      })
      .expect(201);
    expect(contactRes.body.ticketNumber).toMatch(/^CNT-\d{4}-/);

    // Career application with PDF resume (submitted WITHOUT CSRF cookies/headers, compensated by CAPTCHA+honeypot+throttle)
    const captcha2 = await pubAgent.get('/api/v1/admissions/public/captcha').expect(200);
    const match2 = /(\d+)\s*\+\s*(\d+)/.exec(captcha2.body.question as string)!;
    const ans2 = String(Number(match2[1]) + Number(match2[2]));

    const careerRes = await pubAgent
      .post('/api/v1/public-inbox/careers/apply')
      .send({
        jobPostingSlug: 'sample-tgt-science-2026',
        applicantName: 'Test Candidate',
        applicantEmail: 'candidate@example.com',
        applicantPhone: '+919800000001',
        coverNote: 'Experienced science educator applying for TGT role.',
        resumeFileName: 'private_candidate_resume.pdf',
        resumeMimeType: 'application/pdf',
        resumeBase64: createSamplePdfBuffer().toString('base64'),
        consentAccepted: true,
        captchaChallengeId: captcha2.body.challengeId,
        captchaAnswer: ans2,
        captchaSignature: captcha2.body.signature,
      })
      .expect(201);
    expect(careerRes.body.applicationCode).toMatch(/^CAR-\d{4}-/);

    // Public admissions enquiry lookup works cleanly without CSRF cookies when called from www.<domain>
    const captchaStatus = await pubAgent.get('/api/v1/admissions/public/captcha').expect(200);
    const matchStatus = /(\d+)\s*\+\s*(\d+)/.exec(captchaStatus.body.question as string)!;
    const ansStatus = String(Number(matchStatus[1]) + Number(matchStatus[2]));
    await request(app.getHttpServer())
      .post('/api/v1/admissions/public/status')
      .set('Origin', siteOrigin)
      .send({
        referenceNumber: 'ENQ-99999999',
        guardianContact: 'nobody@example.com',
        captchaChallengeId: captchaStatus.body.challengeId,
        captchaAnswer: ansStatus,
        captchaSignature: captchaStatus.body.signature,
      })
      .expect(200);

    // Notification emails contain ONLY reference code & portal link (no message body, phone, email, subject, coverNote, or resume)
    expect(capturedEmails).toHaveLength(2);
    for (const mailItem of capturedEmails) {
      expect(mailItem.text).toContain('/en/inbox');
      for (const secretField of [
        'Test Visitor',
        'visitor@example.com',
        'Campus Visit Request',
        'We would like to schedule a campus visit next week',
        'Test Candidate',
        'candidate@example.com',
        '9800000001',
        'Experienced science educator applying for TGT role',
        'private_candidate_resume.pdf',
      ]) {
        expect(mailItem.subject).not.toContain(secretField);
        expect(mailItem.text).not.toContain(secretField);
      }
    }

    // RBAC on inbox: ADMISSIONS can list careers + download resume attachment, denied contact inbox;
    // PRINCIPAL accesses both; SUPER_ADMIN denied without X-Break-Glass-Reason and audited when break-glass supplied
    await admissions.agent.get('/api/v1/public-inbox/contact').expect(403);
    const careersList = await admissions.agent.get('/api/v1/public-inbox/careers').expect(200);
    expect(careersList.body.items.length).toBeGreaterThanOrEqual(1);
    const appId = careersList.body.items[0].id as string;

    const resumeDl = await admissions.agent
      .get(`/api/v1/public-inbox/careers/${appId}/resume`)
      .expect(200);
    expect(resumeDl.headers['cache-control']).toBe('no-store');
    expect(resumeDl.body.expiresInSeconds).toBe(60);
    expect(resumeDl.body.contentDisposition).toBe('attachment');
    expect(resumeDl.body.downloadUrl).toContain('response-content-disposition=attachment');

    await superAdmin.agent.get('/api/v1/public-inbox/contact').expect(403);
    await superAdmin.agent.get('/api/v1/public-inbox/careers').expect(403);
    await superAdmin.agent.get(`/api/v1/public-inbox/careers/${appId}/resume`).expect(403);
    await superAdmin.agent
      .get('/api/v1/public-inbox/contact')
      .set('X-Break-Glass-Reason', 'Grievance investigation ref #GRV-2026-11')
      .expect(200);

    const contactsList = await principal.agent.get('/api/v1/public-inbox/contact').expect(200);
    expect(contactsList.body.items.length).toBeGreaterThanOrEqual(1);

    // Retention dry-run includes public inbox counts
    const dryRun = await principal.agent
      .post('/api/v1/privacy/retention/run')
      .set('X-CSRF-Token', principal.csrf)
      .send({ dryRun: true, confirmExecution: false })
      .expect(200);
    expect(dryRun.body.deletedContactSubmissions).toBeDefined();
    expect(dryRun.body.deletedCareerApplications).toBeDefined();
  });
});
