import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ROLE_CODES } from '@sms/shared';
import cookieParser from 'cookie-parser';
import { createGuardrails, generateSync } from 'otplib';
import sharp from 'sharp';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { MailTransportService } from '../src/common/mail/mail-transport.service';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { RedisService } from '../src/common/redis/redis.service';

const DEMO_DEV_TOTP_SECRET = 'JBSWY3DPEHPK3PXP';

async function buildDirtyJpegBuffer(comment: string): Promise<Buffer> {
  return sharp({
    create: { width: 8, height: 8, channels: 3, background: { r: 120, g: 40, b: 200 } },
  })
    .withMetadata({ exif: { IFD0: { ImageDescription: comment } } })
    .jpeg({ quality: 90 })
    .toBuffer();
}

describe('Admissions & Communications Hardening Follow-ups (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let redis: RedisService;
  let mailTransport: MailTransportService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication<NestExpressApplication>({ rawBody: true });
    app.set('trust proxy', 1);
    app.setGlobalPrefix('api/v1');
    app.use(cookieParser());
    await app.init();

    prisma = app.get(PrismaService);
    redis = app.get(RedisService);
    mailTransport = app.get(MailTransportService);
  });

  async function clearRateKeys() {
    const client = redis.getClient();
    const keys = [
      ...(await client.keys('throttle:*')),
      ...(await client.keys('comm:sender-rate:*')),
      ...(await client.keys('captcha:*')),
      ...(await client.keys('admissions:otp*')),
    ];
    if (keys.length > 0) {
      await client.del(...keys);
    }
  }

  afterAll(async () => {
    await clearRateKeys();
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

  function solveChallenge(question: string): string {
    const m = /What is (\d+) \+ (\d+)\?/.exec(question)!;
    return String(Number(m[1]) + Number(m[2]));
  }

  async function getPublicCaptcha(agent: ReturnType<typeof request.agent>) {
    return (await agent.get('/api/v1/admissions/public/captcha').expect(200)).body as {
      challengeId: string;
      signature: string;
      question: string;
    };
  }

  it('PostgreSQL FORCE RLS denies Admissions & Communications tables without context and isolates notifications & lookup', async () => {
    for (const tbl of [
      'admission_enquiries',
      'admission_applications',
      'admission_documents',
      'announcements',
      'notifications',
      'notification_preferences',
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
  });

  it('enforces OTP consent verification, 2FA non-enumerable lookup, post-shortlist govId, malware/strip/cap uploads, Principal approval, capacity & rollback, and trust-proxy throttling', async () => {
    const { agent: admissionsAgent, csrf: admCsrf } = await loginAs('admissions@school.local');
    const { agent: principalAgent, csrf: prinCsrf } = await loginAs('principal@school.local', true);
    const { agent: coordAgent, csrf: coordCsrf } = await loginAs('coordinator@school.local');

    const years = (await admissionsAgent.get('/api/v1/academics/years').expect(200)).body as Array<{
      id: string;
    }>;
    const grades = (
      await admissionsAgent.get('/api/v1/academics/grade-levels').expect(200)
    ).body as Array<{ id: string; code: string }>;
    const sections = (
      await admissionsAgent.get('/api/v1/academics/class-sections').expect(200)
    ).body as Array<{ id: string; gradeLevel: { code: string }; capacity: number }>;
    const yearId = years[0]!.id;
    const grade5Id = grades.find((g) => g.code === 'GRADE_5')!.id;
    const sec5A = sections.find((s) => s.gradeLevel.code === 'GRADE_5')!;
    const sec6A = sections.find((s) => s.gradeLevel.code === 'GRADE_6')!;

    await clearRateKeys();

    // 1. OTP Request & Verify via guardian Email before enquiry consent counts
    const publicAgent = request.agent(app.getHttpServer());
    const pubCsrf = (await publicAgent.get('/api/v1/auth/csrf').expect(200)).body.csrfToken as string;
    const guardianEmail = `kapoor.otp.${Date.now()}@example.local`;

    await publicAgent
      .post('/api/v1/admissions/public/otp/request')
      .set('X-CSRF-Token', pubCsrf)
      .send({ channel: 'EMAIL', target: guardianEmail })
      .expect(200);

    const outboxOtp = await mailTransport.getSandboxOutbox();
    const otpMail = outboxOtp.find((m) => m.to === guardianEmail)!;
    const otpCode = /(\d{6})/.exec(otpMail.text)![1]!;

    // Wrong OTP blocked
    await publicAgent
      .post('/api/v1/admissions/public/otp/verify')
      .set('X-CSRF-Token', pubCsrf)
      .send({ channel: 'EMAIL', target: guardianEmail, code: '000000' })
      .expect(400);

    const verifyOtpRes = await publicAgent
      .post('/api/v1/admissions/public/otp/verify')
      .set('X-CSRF-Token', pubCsrf)
      .send({ channel: 'EMAIL', target: guardianEmail, code: otpCode })
      .expect(200);
    const otpToken = verifyOtpRes.body.verificationToken as string;

    const ch1 = await getPublicCaptcha(publicAgent);
    const enqRes = await publicAgent
      .post('/api/v1/admissions/public/enquiry')
      .set('X-CSRF-Token', pubCsrf)
      .send({
        applicantName: 'Diya Kapoor',
        guardianName: 'Rajiv Kapoor',
        guardianPhone: '+91-9811122233',
        guardianEmail,
        targetGradeId: grade5Id,
        academicYearId: yearId,
        consentAccepted: true,
        consentVersion: 'v1.0',
        otpVerificationToken: otpToken,
        captchaChallengeId: ch1.challengeId,
        captchaAnswer: solveChallenge(ch1.question),
        captchaSignature: ch1.signature,
      })
      .expect(201);

    const enqRef = enqRes.body.referenceNumber as string;
    expect(enqRef).toMatch(/^ENQ-\d{4}-[0-9A-F]{12}$/);

    // 2. Non-enumerable status lookup: wrong contact & unknown ref return IDENTICAL shape
    const chMiss1 = await getPublicCaptcha(publicAgent);
    const missWrongContact = await publicAgent
      .post('/api/v1/admissions/public/status')
      .set('X-CSRF-Token', pubCsrf)
      .send({
        referenceNumber: enqRef,
        guardianContact: 'wrong-person@example.local',
        captchaChallengeId: chMiss1.challengeId,
        captchaAnswer: solveChallenge(chMiss1.question),
        captchaSignature: chMiss1.signature,
      })
      .expect(200);

    const chMiss2 = await getPublicCaptcha(publicAgent);
    const missBadRef = await publicAgent
      .post('/api/v1/admissions/public/status')
      .set('X-CSRF-Token', pubCsrf)
      .send({
        referenceNumber: 'ENQ-2026-DEADBEEFCAFE',
        guardianContact: guardianEmail,
        captchaChallengeId: chMiss2.challengeId,
        captchaAnswer: solveChallenge(chMiss2.question),
        captchaSignature: chMiss2.signature,
      })
      .expect(200);

    expect(missWrongContact.body).toEqual(missBadRef.body);
    expect(missWrongContact.body.found).toBe(false);

    // Matching ref + matching second factor succeeds + uniform floor timing check
    const t0 = Date.now();
    const chHit = await getPublicCaptcha(publicAgent);
    const hitRes = await publicAgent
      .post('/api/v1/admissions/public/status')
      .set('X-CSRF-Token', pubCsrf)
      .send({
        referenceNumber: enqRef,
        guardianContact: guardianEmail,
        captchaChallengeId: chHit.challengeId,
        captchaAnswer: solveChallenge(chHit.question),
        captchaSignature: chHit.signature,
      })
      .expect(200);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(30);
    expect(hitRes.body.found).toBe(true);
    expect(hitRes.body.referenceNumber).toBe(enqRef);

    // Per-reference status lookup rate limit (> 5 calls for same ref triggers 429)
    let hitRefRateLimit = false;
    for (let i = 0; i < 6; i++) {
      const chR = await getPublicCaptcha(publicAgent);
      const r = await publicAgent
        .post('/api/v1/admissions/public/status')
        .set('X-CSRF-Token', pubCsrf)
        .send({
          referenceNumber: enqRef,
          guardianContact: guardianEmail,
          captchaChallengeId: chR.challengeId,
          captchaAnswer: solveChallenge(chR.question),
          captchaSignature: chR.signature,
        });
      if (r.status === 429) {
        hitRefRateLimit = true;
        break;
      }
    }
    expect(hitRefRateLimit).toBe(true);

    // Per-phone/email OTP target rate limit (> 3 OTP requests for same phone returns 429)
    const ratePhone = `+91-91${String(Date.now()).slice(-8)}`;
    let hitOtpTargetLimit = false;
    for (let i = 0; i < 5; i++) {
      const r = await publicAgent
        .post('/api/v1/admissions/public/otp/request')
        .set('X-CSRF-Token', pubCsrf)
        .send({ channel: 'PHONE', target: ratePhone });
      if (r.status === 429) {
        hitOtpTargetLimit = true;
        break;
      }
    }
    expect(hitOtpTargetLimit).toBe(true);

    const enqList = (await admissionsAgent.get('/api/v1/admissions/enquiries').expect(200))
      .body as Array<{
      id: string;
      enquiryNumber: string;
      consentVerifiedMethod: string | null;
      consentVerifiedAt: string | null;
    }>;
    const createdEnq = enqList.find((e) => e.enquiryNumber === enqRef)!;
    expect(createdEnq.consentVerifiedMethod).toBe('OTP_VERIFIED');
    expect(createdEnq.consentVerifiedAt).toBeTruthy();

    let createdAppId = '';
    let fullSectionId = '';
    let convSectionId = '';
    let fillerStudentId = '';
    let onboardedStudentId = '';
    let createdGuardianId = '';

    try {
      // 3. Create application (no initial govId), verify post-shortlist govId & Principal-only approval
      const uniquePhone = `+91-98${String(Date.now()).slice(-8)}`;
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
          guardianPhone: uniquePhone,
          guardianEmail: `rajiv.app.${Date.now()}@example.local`,
          guardianRelationship: 'FATHER',
          consentAccepted: true,
        })
        .expect(201);
      createdAppId = appRes.body.id as string;
      expect(appRes.body.applicationNumber).toMatch(/^APP-\d{4}-[0-9A-F]{12}$/);

      // Duplicate application returns 409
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
          guardianPhone: uniquePhone,
          guardianRelationship: 'FATHER',
          consentAccepted: true,
        })
        .expect(409);

      // Collecting govId BEFORE SHORTLISTED is blocked (400)
      await admissionsAgent
        .post(`/api/v1/admissions/applications/${createdAppId}/gov-id`)
        .set('X-CSRF-Token', admCsrf)
        .send({ govId: `GOV-PRE-${Date.now()}` })
        .expect(400);

      // 4. Uploads: EICAR malware block, magic bytes block, PNG tEXt metadata strip, download attachment, 5-file cap
      const eicarPdf = Buffer.from(
        '%PDF-1.4\nX5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*\n%%EOF',
      );
      await admissionsAgent
        .post(`/api/v1/admissions/applications/${createdAppId}/documents`)
        .set('X-CSRF-Token', admCsrf)
        .send({
          type: 'BIRTH_CERT',
          fileName: 'infected.pdf',
          declaredMimeType: 'application/pdf',
          contentBase64: eicarPdf.toString('base64'),
        })
        .expect(400);

      const dirtyJpeg = await buildDirtyJpegBuffer('GPS-SECRET-CAMERA-INFO');
      const pngUpload = await admissionsAgent
        .post(`/api/v1/admissions/applications/${createdAppId}/documents`)
        .set('X-CSRF-Token', admCsrf)
        .send({
          type: 'ID_PROOF',
          fileName: 'my-secret-original-filename.jpg',
          declaredMimeType: 'image/jpeg',
          contentBase64: dirtyJpeg.toString('base64'),
        })
        .expect(201);
      expect(pngUpload.body.metadataStripped).toBe(true);
      expect(pngUpload.body.document.objectKey).not.toContain('my-secret-original-filename');
      expect(pngUpload.body.document.objectKey).toMatch(/\.jpg$/);

      const dlRes = await admissionsAgent
        .get(`/api/v1/admissions/applications/${createdAppId}/documents/${pngUpload.body.document.id}/download`)
        .expect(200);
      expect(dlRes.body.downloadUrl).toContain('response-content-disposition=attachment');

      // Upload 4 more valid files to hit 5-file cap, then 6th fails
      const validPdf = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF').toString('base64');
      for (let i = 0; i < 4; i++) {
        await admissionsAgent
          .post(`/api/v1/admissions/applications/${createdAppId}/documents`)
          .set('X-CSRF-Token', admCsrf)
          .send({
            type: 'OTHER',
            fileName: `doc-${i}.pdf`,
            declaredMimeType: 'application/pdf',
            contentBase64: validPdf,
          })
          .expect(201);
      }
      await admissionsAgent
        .post(`/api/v1/admissions/applications/${createdAppId}/documents`)
        .set('X-CSRF-Token', admCsrf)
        .send({
          type: 'OTHER',
          fileName: 'doc-6.pdf',
          declaredMimeType: 'application/pdf',
          contentBase64: validPdf,
        })
        .expect(400);

      // 5. Admissions officer shortlists -> collects govId -> CANNOT self-approve (403); Principal approves (200)
      await admissionsAgent
        .post(`/api/v1/admissions/applications/${createdAppId}/review`)
        .set('X-CSRF-Token', admCsrf)
        .send({ decision: 'SHORTLISTED', decisionNotes: 'Ready for document & ID verification' })
        .expect(200);

      await admissionsAgent
        .post(`/api/v1/admissions/applications/${createdAppId}/gov-id`)
        .set('X-CSRF-Token', admCsrf)
        .send({ govId: `GOV-POST-${Date.now()}` })
        .expect(200);

      await admissionsAgent
        .post(`/api/v1/admissions/applications/${createdAppId}/review`)
        .set('X-CSRF-Token', admCsrf)
        .send({ decision: 'APPROVED', decisionNotes: 'Admissions trying to approve' })
        .expect(403);

      await principalAgent
        .post(`/api/v1/admissions/applications/${createdAppId}/review`)
        .set('X-CSRF-Token', prinCsrf)
        .send({ decision: 'APPROVED', decisionNotes: 'Principal approved admission' })
        .expect(200);

      // 6. Capacity full test: create a section with capacity 0 (Wait -> min 1, enroll existing or check sec6A? Create sec capacity 1 and fill or check error!)
      const capSecRes = await coordAgent
        .post('/api/v1/academics/class-sections')
        .set('X-CSRF-Token', coordCsrf)
        .send({
          academicYearId: yearId,
          gradeLevelId: grade5Id,
          name: `Z${String(Date.now()).slice(-3)}`,
          capacity: 1,
        })
        .expect(201);
      fullSectionId = capSecRes.body.id as string;

      // Put 1 enrollment into fullSectionId so it reaches capacity 1
      await prisma.withRlsContext(
        { userId: '00000000-0000-0000-0000-000000000000', roleCodes: [ROLE_CODES.PRINCIPAL] },
        async (tx) => {
          const fillerStudent = await tx.student.create({
            data: {
              admissionNumber: `ADM-FILL-${Date.now()}`,
              firstName: 'Capacity',
              lastName: 'Filler',
              dob: new Date('2016-02-02'),
              gender: 'OTHER',
              status: 'ACTIVE',
            },
          });
          fillerStudentId = fillerStudent.id;
          await tx.studentEnrollment.create({
            data: {
              studentId: fillerStudent.id,
              academicYearId: yearId,
              classSectionId: fullSectionId,
              status: 'ACTIVE',
            },
          });
        },
      );

      await admissionsAgent
        .post(`/api/v1/admissions/applications/${createdAppId}/convert`)
        .set('X-CSRF-Token', admCsrf)
        .send({ classSectionId: fullSectionId, admissionNumber: `ADM-CAP-${Date.now()}` })
        .expect(409);

      // 7. Conversion rollback check: existing admissionNumber triggers transaction rollback -> status stays APPROVED
      const existingAdmNum = (
        await prisma.withRlsContext(
          { userId: '00000000-0000-0000-0000-000000000000', roleCodes: [ROLE_CODES.PRINCIPAL] },
          (tx) => tx.student.findFirst({ where: { deletedAt: null } }),
        )
      )!.admissionNumber;

      await admissionsAgent
        .post(`/api/v1/admissions/applications/${createdAppId}/convert`)
        .set('X-CSRF-Token', admCsrf)
        .send({ classSectionId: sec5A.id, admissionNumber: existingAdmNum })
        .expect(409);

      const stillApproved = (
        await admissionsAgent.get('/api/v1/admissions/applications').expect(200)
      ).body as Array<{ id: string; status: string }>;
      expect(stillApproved.find((a) => a.id === createdAppId)?.status).toBe('APPROVED');

      // Successful conversion into a dedicated test section (avoids parallel race on seeded sec5A)
      const convSecRes = await coordAgent
        .post('/api/v1/academics/class-sections')
        .set('X-CSRF-Token', coordCsrf)
        .send({
          academicYearId: yearId,
          gradeLevelId: grade5Id,
          name: `C${String(Date.now()).slice(-3)}`,
          capacity: 5,
        })
        .expect(201);
      convSectionId = convSecRes.body.id as string;

      const convRes = await admissionsAgent
        .post(`/api/v1/admissions/applications/${createdAppId}/convert`)
        .set('X-CSRF-Token', admCsrf)
        .send({ classSectionId: convSectionId, admissionNumber: `ADM-OK-${Date.now()}` })
        .expect(201);
      onboardedStudentId = convRes.body.studentId as string;
      createdGuardianId = convRes.body.guardianId as string;

      // 8. Real-IP rate limiting test with X-Forwarded-For (IP A hits 429; IP B is unaffected)
      await clearRateKeys();
      let ipAHit429 = false;
      for (let i = 0; i < 12; i++) {
        const r = await publicAgent
          .post('/api/v1/admissions/public/enquiry')
          .set('X-CSRF-Token', pubCsrf)
          .set('X-Forwarded-For', '198.51.100.10')
          .send({
            applicantName: 'Rate A',
            guardianName: 'Guardian',
            guardianPhone: '+91-9000000000',
            targetGradeId: grade5Id,
            academicYearId: yearId,
            consentAccepted: true,
            otpVerificationToken: '12345678901234567890',
            captchaChallengeId: 'abcdefghij',
            captchaAnswer: '1',
            captchaSignature: '1234567890123456',
          });
        if (r.status === 429) {
          ipAHit429 = true;
          break;
        }
      }
      expect(ipAHit429).toBe(true);

      const ipBRes = await publicAgent
        .post('/api/v1/admissions/public/enquiry')
        .set('X-CSRF-Token', pubCsrf)
        .set('X-Forwarded-For', '203.0.113.77')
        .send({
          applicantName: 'Rate B',
          guardianName: 'Guardian',
          guardianPhone: '+91-9000000000',
          targetGradeId: grade5Id,
          academicYearId: yearId,
          consentAccepted: true,
          otpVerificationToken: '12345678901234567890',
          captchaChallengeId: 'abcdefghij',
          captchaAnswer: '1',
          captchaSignature: '1234567890123456',
        });
      expect(ipBRes.status).not.toBe(429);
    } finally {
      await clearRateKeys();
      await prisma.withRlsContext(
        { userId: '00000000-0000-0000-0000-000000000000', roleCodes: [ROLE_CODES.PRINCIPAL] },
        async (tx) => {
          if (convSectionId) {
            await tx.studentEnrollment.deleteMany({ where: { classSectionId: convSectionId } });
            await tx.classSection.deleteMany({ where: { id: convSectionId } });
          }
          if (fullSectionId) {
            await tx.studentEnrollment.deleteMany({ where: { classSectionId: fullSectionId } });
            await tx.classSection.deleteMany({ where: { id: fullSectionId } });
          }
          if (fillerStudentId) {
            await tx.student.deleteMany({ where: { id: fillerStudentId } });
          }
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
      expect(sec6A.id).toBeTruthy();
    }
  });

  it('enforces Communications CR/LF subject blocking, Principal emergency bypass, Guardian-default routing, Opt-out preferences, Sender rate-limits, and strict recipient RLS', async () => {
    await clearRateKeys();
    const { agent: teacherAgent, csrf: teacherCsrf } = await loginAs('teacher@school.local');
    const { agent: coordAgent, csrf: coordCsrf } = await loginAs('coordinator@school.local');
    const { agent: principalAgent, csrf: prinCsrf } = await loginAs('principal@school.local', true);
    const { agent: parentAgent, csrf: parentCsrf } = await loginAs('parent@school.local');
    const { agent: studentAgent } = await loginAs('student@school.local');
    const { agent: superAdminAgent } = await loginAs('superadmin@school.local', true);

    const sections = (
      await coordAgent.get('/api/v1/academics/class-sections').expect(200)
    ).body as Array<{ id: string; gradeLevel: { code: string } }>;
    const sec5AId = sections.find((s) => s.gradeLevel.code === 'GRADE_5')!.id;

    // 1. CR/LF injection in subject OR template variable -> 400
    await coordAgent
      .post('/api/v1/communications/announcements')
      .set('X-CSRF-Token', coordCsrf)
      .send({
        title: 'Notice\r\nBcc: evil@attacker.com',
        bodyTemplate: 'Body',
        audienceRoles: ['PARENT'],
      })
      .expect(400);

    await coordAgent
      .post('/api/v1/communications/announcements')
      .set('X-CSRF-Token', coordCsrf)
      .send({
        title: 'Alert {{inject}}',
        bodyTemplate: 'Body',
        templateVariables: { inject: 'hi\nX-Evil: 1' },
        audienceRoles: ['PARENT'],
      })
      .expect(400);

    // Subject template variables are HTML escaped too
    const createdIds: string[] = [];
    try {
      // 2. Teacher addressing STUDENT defaults to Guardians when TEACHER_DIRECT_STUDENT_MESSAGING_ENABLED=false
      const routedMarker = `ROUTED_${Date.now()}`;
      const routedRes = await teacherAgent
        .post('/api/v1/communications/announcements')
        .set('X-CSRF-Token', teacherCsrf)
        .send({
          title: `Class Note ${routedMarker} {{tag}}`,
          bodyTemplate: 'Please review chapter 4 for {{tag}}.',
          templateVariables: { tag: '<img src=x onerror=alert(1)>' },
          audienceRoles: ['STUDENT'],
          targetClassSectionId: sec5AId,
          channels: ['IN_APP', 'EMAIL'],
        })
        .expect(201);
      createdIds.push(routedRes.body.id as string);
      expect(routedRes.body.routedStudentAudienceToGuardians).toBe(true);
      expect(routedRes.body.title).not.toContain('<img');

      const parentInApp = (await parentAgent.get('/api/v1/communications/notifications').expect(200))
        .body as Array<{ id: string; title: string }>;
      const studentInApp = (await studentAgent.get('/api/v1/communications/notifications').expect(200))
        .body as Array<{ id: string; title: string }>;
      const parentGot = parentInApp.find((n) => n.title.includes(routedMarker));
      expect(parentGot).toBeDefined();
      expect(studentInApp.find((n) => n.title.includes(routedMarker))).toBeUndefined();

      // Strict recipient-only notifications RLS: Principal and SuperAdmin cannot see parent's notifications
      const prinNotifs = (await principalAgent.get('/api/v1/communications/notifications').expect(200))
        .body as Array<{ id: string }>;
      expect(prinNotifs.find((n) => n.id === parentGot!.id)).toBeUndefined();

      // 3. Opt-out preferences: Parent disables non-essential EMAIL/SMS; GENERAL skips Email, FEE_MANDATORY & EMERGENCY still deliver
      await parentAgent
        .patch('/api/v1/communications/preferences')
        .set('X-CSRF-Token', parentCsrf)
        .send({ allowNonEssentialEmail: false, allowNonEssentialSms: false })
        .expect(200);

      const genMarker = `GEN_OPT_${Date.now()}`;
      const genAnn = await principalAgent
        .post('/api/v1/communications/announcements')
        .set('X-CSRF-Token', prinCsrf)
        .send({
          title: `Newsletter ${genMarker}`,
          bodyTemplate: 'Optional newsletter content.',
          audienceRoles: ['PARENT'],
          targetClassSectionId: sec5AId,
          channels: ['IN_APP', 'EMAIL'],
          category: 'GENERAL',
        })
        .expect(201);
      createdIds.push(genAnn.body.id as string);

      const outboxAfterGen = await mailTransport.getSandboxOutbox();
      expect(outboxAfterGen.find((m) => m.subject.includes(genMarker))).toBeUndefined();

      // Emergency broadcast: non-Principal denied (403); Principal bypasses approval & ignores opt-out
      await coordAgent
        .post('/api/v1/communications/announcements')
        .set('X-CSRF-Token', coordCsrf)
        .send({
          title: 'Fake Emergency',
          bodyTemplate: 'Should be rejected',
          audienceRoles: ['PARENT'],
          isBroadcast: true,
          isEmergency: true,
          emergencyReason: 'Unauthorized attempt',
        })
        .expect(403);

      const emgMarker = `EMG_${Date.now()}`;
      const emgRes = await principalAgent
        .post('/api/v1/communications/announcements')
        .set('X-CSRF-Token', prinCsrf)
        .send({
          title: `Urgent Weather Closure ${emgMarker}`,
          bodyTemplate: 'School closed tomorrow due to severe waterlogging alert.',
          audienceRoles: ['PARENT'],
          channels: ['IN_APP', 'EMAIL'],
          isBroadcast: true,
          isEmergency: true,
          emergencyReason: 'Municipal red-alert monsoon advisory issued',
        })
        .expect(201);
      createdIds.push(emgRes.body.id as string);
      expect(emgRes.body.status).toBe('PUBLISHED');
      expect(emgRes.body.isEmergency).toBe(true);

      const outboxAfterEmg = await mailTransport.getSandboxOutbox();
      expect(
        outboxAfterEmg.find((m) => m.to === 'parent@school.local' && m.subject.includes(emgMarker)),
      ).toBeDefined();

      // 4. Per-sender Redis rate limit (> 10 non-emergency sends/min returns 429)
      let senderRateLimited = false;
      for (let i = 0; i < 12; i++) {
        const res = await coordAgent
          .post('/api/v1/communications/announcements')
          .set('X-CSRF-Token', coordCsrf)
          .send({
            title: `Rate Test Notice ${i}`,
            bodyTemplate: 'Checking per-sender throttle.',
            audienceRoles: ['PARENT'],
            isBroadcast: true,
          });
        if (res.body?.id) createdIds.push(res.body.id as string);
        if (res.status === 429) {
          senderRateLimited = true;
          break;
        }
      }
      expect(senderRateLimited).toBe(true);

      // Re-enable parent preferences cleanly
      await parentAgent
        .patch('/api/v1/communications/preferences')
        .set('X-CSRF-Token', parentCsrf)
        .send({ allowNonEssentialEmail: true, allowNonEssentialSms: true })
        .expect(200);

      // Confirm Emergency Broadcast audit log entry
      const emgAudits = await superAdminAgent
        .get('/api/v1/audit-logs?resource=announcements&limit=25')
        .expect(200);
      const actions = (emgAudits.body.items as Array<{ action: string }>).map((a) => a.action);
      expect(actions).toContain('COMMUNICATIONS_EMERGENCY_BROADCAST');
      expect(actions).toContain('COMMUNICATIONS_HEADER_INJECTION_BLOCKED');
    } finally {
      await clearRateKeys();
      await prisma.withRlsContext(
        { userId: '00000000-0000-0000-0000-000000000000', roleCodes: ['SYSTEM_PRIVACY', ROLE_CODES.SUPER_ADMIN] },
        async (tx) => {
          if (createdIds.length > 0) {
            await tx.notification.deleteMany({ where: { announcementId: { in: createdIds } } });
            await tx.announcement.deleteMany({ where: { id: { in: createdIds } } });
          }
        },
      );
    }
  });

  it('POST /communications/webhooks/delivery enforces HMAC, timestamp window, replay protection, and monotonic DB status', async () => {
    const { createHmac, randomUUID } = await import('node:crypto');
    const webhookSecret = process.env['COMM_WEBHOOK_SECRET'] ?? 'dev-comm-webhook-secret-change-me';
    const msgId = `e2e-wh-${randomUUID()}`;
    const parentUser = await prisma.withRlsContext(
      { userId: '00000000-0000-0000-0000-000000000000', roleCodes: ['SYSTEM_AUTH'] },
      (tx) => tx.user.findUniqueOrThrow({ where: { email: 'parent@school.local' }, select: { id: true } }),
    );
    const notifId = randomUUID();
    await prisma.withRlsContext(
      { userId: '00000000-0000-0000-0000-000000000000', roleCodes: [ROLE_CODES.PRINCIPAL] },
      (tx) => tx.$executeRaw`
        INSERT INTO "notifications" ("id", "recipientUserId", "channel", "title", "body", "deliveryStatus", "providerMessageId")
        VALUES (${notifId}, ${parentUser.id}, 'SMS'::"NotificationChannel", 'Webhook Monotonic Test', 'Body', 'QUEUED'::"NotificationStatus", ${msgId})
      `,
    );

    const sign = (ts: string, raw: string) =>
      createHmac('sha256', webhookSecret).update(`${ts}.${raw}`).digest('hex');

    try {
      const nowTs = String(Math.floor(Date.now() / 1000));
      const deliveredBody = JSON.stringify({ providerMessageId: msgId, event: 'DELIVERED' });

      // 1. Spoofed HMAC -> 401
      await request(app.getHttpServer())
        .post('/api/v1/communications/webhooks/delivery')
        .set('Content-Type', 'application/json')
        .set('x-comm-webhook-timestamp', nowTs)
        .set('x-comm-webhook-id', `wh-${msgId}-spoof`)
        .set('x-comm-webhook-signature', 'deadbeef'.repeat(8))
        .send(deliveredBody)
        .expect(401);

      // 2. Expired timestamp -> 401
      const staleTs = String(Number(nowTs) - 600);
      await request(app.getHttpServer())
        .post('/api/v1/communications/webhooks/delivery')
        .set('Content-Type', 'application/json')
        .set('x-comm-webhook-timestamp', staleTs)
        .set('x-comm-webhook-id', `wh-${msgId}-stale`)
        .set('x-comm-webhook-signature', sign(staleTs, deliveredBody))
        .send(deliveredBody)
        .expect(401);

      // 3. Valid DELIVERED webhook -> 200 & updatedCount = 1
      const okRes = await request(app.getHttpServer())
        .post('/api/v1/communications/webhooks/delivery')
        .set('Content-Type', 'application/json')
        .set('x-comm-webhook-timestamp', nowTs)
        .set('x-comm-webhook-id', `wh-${msgId}-1`)
        .set('x-comm-webhook-signature', sign(nowTs, deliveredBody))
        .send(deliveredBody)
        .expect(200);
      expect(okRes.body).toEqual({ received: true, updatedCount: 1, status: 'DELIVERED' });

      // 4. Replay of same x-comm-webhook-id -> 401
      await request(app.getHttpServer())
        .post('/api/v1/communications/webhooks/delivery')
        .set('Content-Type', 'application/json')
        .set('x-comm-webhook-timestamp', nowTs)
        .set('x-comm-webhook-id', `wh-${msgId}-1`)
        .set('x-comm-webhook-signature', sign(nowTs, deliveredBody))
        .send(deliveredBody)
        .expect(401);

      // 5. Out-of-order late SENT callback -> 200 but updatedCount = 0 (DELIVERED retained)
      const lateSentBody = JSON.stringify({ providerMessageId: msgId, event: 'SENT' });
      const lateRes = await request(app.getHttpServer())
        .post('/api/v1/communications/webhooks/delivery')
        .set('Content-Type', 'application/json')
        .set('x-comm-webhook-timestamp', nowTs)
        .set('x-comm-webhook-id', `wh-${msgId}-late`)
        .set('x-comm-webhook-signature', sign(nowTs, lateSentBody))
        .send(lateSentBody)
        .expect(200);
      expect(lateRes.body).toEqual({ received: true, updatedCount: 0, status: 'SENT' });

      const finalRow = await prisma.withRlsContext(
        { userId: '00000000-0000-0000-0000-000000000000', roleCodes: ['SYSTEM_NOTIF_WORKER'] },
        (tx) => tx.notification.findUniqueOrThrow({ where: { id: notifId }, select: { deliveryStatus: true } }),
      );
      expect(finalRow.deliveryStatus).toBe('DELIVERED');
    } finally {
      await clearRateKeys();
      await prisma.withRlsContext(
        { userId: '00000000-0000-0000-0000-000000000000', roleCodes: ['SYSTEM_RETENTION'] },
        async (tx) => {
          await tx.notification.deleteMany({ where: { id: notifId } });
        },
      );
    }
  });
});
