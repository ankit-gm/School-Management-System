import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ROLE_CODES } from '@sms/shared';
import cookieParser from 'cookie-parser';
import { authenticator } from 'otplib';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { MailTransportService } from '../src/common/mail/mail-transport.service';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { RedisService } from '../src/common/redis/redis.service';

const DEMO_DEV_TOTP_SECRET = 'JBSWY3DPEHPK3PXP';

describe('Admissions & Communications Modules (CAPTCHA, Magic-Bytes, Conversion, Scope & Approvals) (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let redis: RedisService;
  let mailTransport: MailTransportService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication({ rawBody: true });
    app.setGlobalPrefix('api/v1');
    app.use(cookieParser());
    await app.init();

    prisma = app.get(PrismaService);
    redis = app.get(RedisService);
    mailTransport = app.get(MailTransportService);
  });

  async function clearThrottleKeys() {
    const keys = await redis.getClient().keys('throttle:*');
    if (keys.length > 0) {
      await redis.getClient().del(...keys);
    }
  }

  afterAll(async () => {
    await app.close();
  });

  async function loginAs(email: string, withTotp = false) {
    const agent = request.agent(app.getHttpServer());
    const csrfRes = await agent.get('/api/v1/auth/csrf').expect(200);
    const csrf = csrfRes.body.csrfToken as string;
    const loginRes = await agent
      .post('/api/v1/auth/login')
      .set('X-CSRF-Token', csrf)
      .send({ email, password: 'DemoPass!2026' })
      .expect(200);

    if (withTotp && loginRes.body.status === 'MFA_REQUIRED') {
      const code = authenticator.generate(DEMO_DEV_TOTP_SECRET);
      await agent
        .post('/api/v1/auth/mfa/verify')
        .set('X-CSRF-Token', csrf)
        .send({ token: code })
        .expect(200);
    }

    return { agent, csrf };
  }

  function solveChallenge(question: string): string {
    const m = /What is (\d+) \+ (\d+)\?/.exec(question)!;
    return String(Number(m[1]) + Number(m[2]));
  }

  it('PostgreSQL FORCE RLS denies Admissions & Communications tables without session context and under SYSTEM_WEBHOOK', async () => {
    for (const tbl of [
      'admission_enquiries',
      'admission_applications',
      'admission_documents',
      'announcements',
      'notifications',
    ]) {
      expect(await prisma.$queryRawUnsafe<unknown[]>(`SELECT id FROM "${tbl}"`)).toHaveLength(0);
    }

    await prisma.withRlsContext(
      { userId: '00000000-0000-0000-0000-000000000000', roleCodes: ['SYSTEM_WEBHOOK'] },
      async (tx) => {
        expect(await tx.admissionEnquiry.findMany()).toHaveLength(0);
        expect(await tx.admissionApplication.findMany()).toHaveLength(0);
        expect(await tx.announcement.findMany()).toHaveLength(0);
        expect(await tx.notification.findMany()).toHaveLength(0);
      },
    );

    // Public intake role cannot SELECT existing enquiries
    await prisma.withRlsContext(
      { userId: '00000000-0000-0000-0000-000000000000', roleCodes: ['PUBLIC_ADMISSIONS_INTAKE'] },
      async (tx) => {
        expect(await tx.admissionEnquiry.findMany()).toHaveLength(0);
      },
    );
  });

  it('enforces public enquiry CAPTCHA, DPDP consent, zero leakage, rate limit, magic-byte upload checks, and atomic deduplicated conversion', async () => {
    const { agent: admissionsAgent, csrf: admCsrf } = await loginAs('admissions@school.local');
    const { agent: teacherAgent } = await loginAs('teacher@school.local');
    const { agent: parentAgent } = await loginAs('parent@school.local');

    // Wrong-role access check
    await teacherAgent.get('/api/v1/admissions/enquiries').expect(403);
    await parentAgent.get('/api/v1/admissions/applications').expect(403);

    const years = (await admissionsAgent.get('/api/v1/academics/years').expect(200)).body as Array<{
      id: string;
    }>;
    const grades = (
      await admissionsAgent.get('/api/v1/academics/grade-levels').expect(200)
    ).body as Array<{ id: string; code: string }>;
    const sections = (
      await admissionsAgent.get('/api/v1/academics/class-sections').expect(200)
    ).body as Array<{ id: string; gradeLevel: { code: string } }>;
    const yearId = years[0]!.id;
    const grade5Id = grades.find((g) => g.code === 'GRADE_5')!.id;
    const sec5AId = sections.find((s) => s.gradeLevel.code === 'GRADE_5')!.id;

    await clearThrottleKeys();

    // 1. Public CAPTCHA + CSRF + DPDP consent + no PII leakage
    const publicAgent = request.agent(app.getHttpServer());
    const pubCsrf = (await publicAgent.get('/api/v1/auth/csrf').expect(200)).body.csrfToken as string;

    const ch1 = (await publicAgent.get('/api/v1/admissions/public/captcha').expect(200))
      .body as { challengeId: string; question: string; signature: string };

    // Missing CSRF fails (403)
    await request(app.getHttpServer())
      .post('/api/v1/admissions/public/enquiry')
      .send({
        applicantName: 'Diya Kapoor',
        guardianName: 'Rajiv Kapoor',
        guardianPhone: '+91-9811122233',
        targetGradeId: grade5Id,
        academicYearId: yearId,
        consentAccepted: true,
        captchaChallengeId: ch1.challengeId,
        captchaAnswer: solveChallenge(ch1.question),
        captchaSignature: ch1.signature,
      })
      .expect(403);

    // Wrong CAPTCHA fails (400)
    await publicAgent
      .post('/api/v1/admissions/public/enquiry')
      .set('X-CSRF-Token', pubCsrf)
      .send({
        applicantName: 'Diya Kapoor',
        guardianName: 'Rajiv Kapoor',
        guardianPhone: '+91-9811122233',
        targetGradeId: grade5Id,
        academicYearId: yearId,
        consentAccepted: true,
        captchaChallengeId: ch1.challengeId,
        captchaAnswer: '999',
        captchaSignature: ch1.signature,
      })
      .expect(400);

    // Get fresh challenge after single-use consumption
    const ch2 = (await publicAgent.get('/api/v1/admissions/public/captcha').expect(200))
      .body as { challengeId: string; question: string; signature: string };

    const enqRes = await publicAgent
      .post('/api/v1/admissions/public/enquiry')
      .set('X-CSRF-Token', pubCsrf)
      .send({
        applicantName: 'Diya Kapoor',
        guardianName: 'Rajiv Kapoor',
        guardianPhone: '+91-9811122233',
        guardianEmail: 'rajiv.kapoor@example.local',
        targetGradeId: grade5Id,
        academicYearId: yearId,
        consentAccepted: true,
        consentVersion: 'v1.0',
        captchaChallengeId: ch2.challengeId,
        captchaAnswer: solveChallenge(ch2.question),
        captchaSignature: ch2.signature,
      })
      .expect(201);

    // Response contains strictly referenceNumber + status + submittedAt (zero PII/ID leakage)
    expect(Object.keys(enqRes.body).sort()).toEqual(['referenceNumber', 'status', 'submittedAt']);
    expect(enqRes.body.referenceNumber).toMatch(/^ENQ-\d{4}-\d{6}$/);

    // Replaying same CAPTCHA challenge is blocked
    await publicAgent
      .post('/api/v1/admissions/public/enquiry')
      .set('X-CSRF-Token', pubCsrf)
      .send({
        applicantName: 'Replay Attempt',
        guardianName: 'Rajiv Kapoor',
        guardianPhone: '+91-9811122233',
        targetGradeId: grade5Id,
        academicYearId: yearId,
        consentAccepted: true,
        captchaChallengeId: ch2.challengeId,
        captchaAnswer: solveChallenge(ch2.question),
        captchaSignature: ch2.signature,
      })
      .expect(400);

    // Find created enquiry ID as Admissions officer for cleanup & linking
    const enqList = (await admissionsAgent.get('/api/v1/admissions/enquiries').expect(200))
      .body as Array<{ id: string; enquiryNumber: string; consentGranted: boolean }>;
    const createdEnq = enqList.find((e) => e.enquiryNumber === enqRes.body.referenceNumber)!;
    expect(createdEnq.consentGranted).toBe(true);

    let createdAppId = '';
    let onboardedStudentId = '';
    let createdGuardianId = '';

    try {
      // 2. Application creation + duplicate blocking + magic-byte upload check
      const govId = `ADM-GOV-${Date.now()}`;
      const appRes = await admissionsAgent
        .post('/api/v1/admissions/applications')
        .set('X-CSRF-Token', admCsrf)
        .send({
          enquiryId: createdEnq.id,
          academicYearId: yearId,
          targetGradeId: grade5Id,
          applicantFirstName: 'Diya',
          applicantLastName: 'Kapoor',
          dob: '2016-05-10',
          gender: 'FEMALE',
          guardianFirstName: 'Rajiv',
          guardianLastName: 'Kapoor',
          guardianPhone: `+91-98${String(Date.now()).slice(-8)}`,
          guardianEmail: `rajiv_${Date.now()}@example.local`,
          guardianRelationship: 'FATHER',
          govId,
          consentAccepted: true,
        })
        .expect(201);
      createdAppId = appRes.body.id as string;

      // Duplicate application with same identity/govId blocked (409)
      await admissionsAgent
        .post('/api/v1/admissions/applications')
        .set('X-CSRF-Token', admCsrf)
        .send({
          academicYearId: yearId,
          targetGradeId: grade5Id,
          applicantFirstName: 'Diya',
          applicantLastName: 'Kapoor',
          dob: '2016-05-10',
          gender: 'FEMALE',
          guardianFirstName: 'Rajiv',
          guardianLastName: 'Kapoor',
          guardianPhone: '+91-9999988888',
          guardianRelationship: 'FATHER',
          govId,
          consentAccepted: true,
        })
        .expect(409);

      // Magic-byte spoof test: PNG/HTML bytes pretending to be PDF -> 400 Bad Request
      await admissionsAgent
        .post(`/api/v1/admissions/applications/${createdAppId}/documents`)
        .set('X-CSRF-Token', admCsrf)
        .send({
          type: 'BIRTH_CERT',
          fileName: 'birth-cert.pdf',
          declaredMimeType: 'application/pdf',
          contentBase64: Buffer.from('<script>alert(1)</script>').toString('base64'),
        })
        .expect(400);

      // Valid %PDF- magic bytes -> 201 Created
      const uploadRes = await admissionsAgent
        .post(`/api/v1/admissions/applications/${createdAppId}/documents`)
        .set('X-CSRF-Token', admCsrf)
        .send({
          type: 'BIRTH_CERT',
          fileName: 'birth-cert.pdf',
          declaredMimeType: 'application/pdf',
          contentBase64: Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF').toString('base64'),
        })
        .expect(201);
      expect(uploadRes.body.uploadUrl).toContain('http');

      // Review & Approve
      await admissionsAgent
        .post(`/api/v1/admissions/applications/${createdAppId}/review`)
        .set('X-CSRF-Token', admCsrf)
        .send({ decision: 'APPROVED', decisionNotes: 'Verified birth certificate and consent' })
        .expect(200);

      // Atomic Conversion -> creates Student, Guardian, ParentalConsent, Enrollment
      const admNum = `ADM-CONV-${Date.now()}`;
      const convRes = await admissionsAgent
        .post(`/api/v1/admissions/applications/${createdAppId}/convert`)
        .set('X-CSRF-Token', admCsrf)
        .send({ classSectionId: sec5AId, admissionNumber: admNum, rollNumber: 99 })
        .expect(201);

      expect(convRes.body.converted).toBe(true);
      onboardedStudentId = convRes.body.studentId as string;
      createdGuardianId = convRes.body.guardianId as string;

      // Second conversion attempt on same application -> 409 Conflict
      await admissionsAgent
        .post(`/api/v1/admissions/applications/${createdAppId}/convert`)
        .set('X-CSRF-Token', admCsrf)
        .send({ classSectionId: sec5AId, admissionNumber: `${admNum}-DUP` })
        .expect(409);

      // Verify rate limiting on public enquiry endpoint (limit = 10 in test)
      let hit429 = false;
      for (let i = 0; i < 12; i++) {
        const r = await publicAgent
          .post('/api/v1/admissions/public/enquiry')
          .set('X-CSRF-Token', pubCsrf)
          .send({
            applicantName: 'Rate Check',
            guardianName: 'Guardian',
            guardianPhone: '+91-9000000000',
            targetGradeId: grade5Id,
            academicYearId: yearId,
            consentAccepted: true,
            captchaChallengeId: ch2.challengeId,
            captchaAnswer: '1',
            captchaSignature: ch2.signature,
          });
        if (r.status === 429) {
          hit429 = true;
          break;
        }
      }
      expect(hit429).toBe(true);
    } finally {
      await clearThrottleKeys();
      await prisma.withRlsContext(
        { userId: '00000000-0000-0000-0000-000000000000', roleCodes: [ROLE_CODES.PRINCIPAL] },
        async (tx) => {
          if (onboardedStudentId) {
            await tx.student.deleteMany({ where: { id: onboardedStudentId } });
          }
          if (createdGuardianId) {
            await tx.guardian.deleteMany({ where: { id: createdGuardianId } });
          }
          if (createdAppId) {
            await tx.admissionApplication.deleteMany({ where: { id: createdAppId } });
          }
          await tx.admissionEnquiry.deleteMany({ where: { id: createdEnq.id } });
        },
      );
    }

    const saAgent = (await loginAs('superadmin@school.local', true)).agent;
    const audits = await saAgent.get('/api/v1/audit-logs?resource=admissions&limit=20').expect(200);
    const actions = (audits.body.items as Array<{ action: string }>).map((a) => a.action);
    expect(actions).toContain('ADMISSIONS_PUBLIC_ENQUIRY_SUBMITTED');
    expect(actions).toContain('ADMISSIONS_INVALID_UPLOAD_BLOCKED');
    expect(actions).toContain('ADMISSIONS_APPLICATION_CONVERTED');
  });

  it('enforces Communications teacher class restriction, broadcast approval, HTML variable escaping, no body/phone audit leakage, and sandbox delivery', async () => {
    const { agent: teacherAgent, csrf: teacherCsrf } = await loginAs('teacher@school.local');
    const { agent: coordAgent, csrf: coordCsrf } = await loginAs('coordinator@school.local');
    const { agent: principalAgent, csrf: prinCsrf } = await loginAs('principal@school.local', true);
    const { agent: parentAgent, csrf: parentCsrf } = await loginAs('parent@school.local');
    const { agent: superAdminAgent } = await loginAs('superadmin@school.local', true);

    const sections = (
      await coordAgent.get('/api/v1/academics/class-sections').expect(200)
    ).body as Array<{ id: string; gradeLevel: { code: string } }>;
    const sec5AId = sections.find((s) => s.gradeLevel.code === 'GRADE_5')!.id;
    const sec6AId = sections.find((s) => s.gradeLevel.code === 'GRADE_6')!.id;

    // 1. Parent cannot create announcements
    await parentAgent
      .post('/api/v1/communications/announcements')
      .set('X-CSRF-Token', parentCsrf)
      .send({
        title: 'Unauthorized',
        bodyTemplate: 'Should fail',
        audienceRoles: ['PARENT'],
      })
      .expect(403);

    // 2. Teacher cannot send school-wide broadcast OR message parents of unassigned Grade 6-A
    await teacherAgent
      .post('/api/v1/communications/announcements')
      .set('X-CSRF-Token', teacherCsrf)
      .send({
        title: 'Whole School',
        bodyTemplate: 'Blocked broadcast',
        audienceRoles: ['PARENT'],
        isBroadcast: true,
      })
      .expect(403);

    await teacherAgent
      .post('/api/v1/communications/parent-message')
      .set('X-CSRF-Token', teacherCsrf)
      .send({
        classSectionId: sec6AId,
        title: 'Wrong Class',
        bodyTemplate: 'Should not reach Grade 6-A parents',
      })
      .expect(403);

    // 3. Teacher sends class-scoped parent message with XSS payload in template variable -> HTML escaped + delivered to Mailpit sandbox
    const marker = `CLASS5A_${Date.now()}`;
    const parentMsgRes = await teacherAgent
      .post('/api/v1/communications/parent-message')
      .set('X-CSRF-Token', teacherCsrf)
      .send({
        classSectionId: sec5AId,
        title: `Homework Update ${marker}`,
        bodyTemplate: 'Dear Parent, update for {{studentName}} regarding science lab.',
        templateVariables: { studentName: '<script>alert("xss")</script>' },
        channels: ['IN_APP', 'EMAIL'],
      })
      .expect(201);

    expect(parentMsgRes.body.status).toBe('PUBLISHED');
    expect(parentMsgRes.body.body).not.toContain('<script>');
    expect(parentMsgRes.body.body).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;&#x2F;script&gt;');
    expect(parentMsgRes.body.dispatchedCount).toBeGreaterThanOrEqual(2);

    const outbox = await mailTransport.getSandboxOutbox();
    const sentToParent = outbox.find(
      (m) => m.to === 'parent@school.local' && m.subject.includes(marker),
    );
    expect(sentToParent).toBeDefined();

    // Parent sees in-app notification & marks it read; teacher cannot mark parent's notification read
    const parentNotifs = (await parentAgent.get('/api/v1/communications/notifications').expect(200))
      .body as Array<{ id: string; title: string }>;
    const targetNotif = parentNotifs.find((n) => n.title.includes(marker))!;
    expect(targetNotif).toBeDefined();

    await teacherAgent
      .patch(`/api/v1/communications/notifications/${targetNotif.id}/read`)
      .set('X-CSRF-Token', teacherCsrf)
      .expect(403);

    await parentAgent
      .patch(`/api/v1/communications/notifications/${targetNotif.id}/read`)
      .set('X-CSRF-Token', parentCsrf)
      .expect(200);

    // 4. School-wide broadcast requires approval; Coordinator creates PENDING_APPROVAL, cannot approve, Principal approves
    const bcastMarker = `BCAST_${Date.now()}`;
    const bcastRes = await coordAgent
      .post('/api/v1/communications/announcements')
      .set('X-CSRF-Token', coordCsrf)
      .send({
        title: `Holiday Notice ${bcastMarker}`,
        bodyTemplate: 'School closes early on Friday due to {{reason}}.',
        templateVariables: { reason: 'Annual Sports Day' },
        audienceRoles: ['PARENT', 'STUDENT'],
        channels: ['IN_APP', 'SMS'],
        isBroadcast: true,
      })
      .expect(201);
    expect(bcastRes.body.status).toBe('PENDING_APPROVAL');
    expect(bcastRes.body.dispatchedCount).toBe(0);

    // Coordinator lacks announcements:approve -> 403
    await coordAgent
      .post(`/api/v1/communications/announcements/${bcastRes.body.id}/approve`)
      .set('X-CSRF-Token', coordCsrf)
      .send({ decision: 'APPROVE' })
      .expect(403);

    // Principal approves -> PUBLISHED & dispatched
    const approveRes = await principalAgent
      .post(`/api/v1/communications/announcements/${bcastRes.body.id}/approve`)
      .set('X-CSRF-Token', prinCsrf)
      .send({ decision: 'APPROVE' })
      .expect(200);
    expect(approveRes.body.announcement.status).toBe('PUBLISHED');
    expect(approveRes.body.dispatchedCount).toBeGreaterThanOrEqual(2);

    // Verify audit logs contain zero message bodies or phone numbers
    const auditLogs = (
      await superAdminAgent.get('/api/v1/audit-logs?resource=announcements&limit=20').expect(200)
    ).body.items as Array<{ action: string; metadata?: Record<string, unknown> }>;
    const serialized = JSON.stringify(auditLogs);
    expect(serialized).not.toContain('regarding science lab');
    expect(serialized).not.toContain('+91-9876543210');

    // Cleanup created announcements & notifications
    await prisma.withRlsContext(
      { userId: '00000000-0000-0000-0000-000000000000', roleCodes: [ROLE_CODES.SUPER_ADMIN] },
      async (tx) => {
        await tx.notification.deleteMany({
          where: { announcementId: { in: [parentMsgRes.body.id, bcastRes.body.id] } },
        });
        await tx.announcement.deleteMany({
          where: { id: { in: [parentMsgRes.body.id, bcastRes.body.id] } },
        });
      },
    );
  });
});
