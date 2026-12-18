import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';

interface AutocannonRequest {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path?: string;
  headers?: Record<string, string>;
  body?: string;
  setupRequest?: (req: AutocannonRequest) => AutocannonRequest;
}

interface AutocannonResult {
  requests: { total: number; average: number };
  latency: { p50: number; p97_5: number; p99: number };
  errors: number;
  timeouts: number;
  '2xx'?: number;
  '4xx'?: number;
  '5xx'?: number;
}

type AutocannonFn = (
  opts: {
    title: string;
    url: string;
    connections: number;
    duration: number;
    timeout: number;
    requests: AutocannonRequest[];
  },
  cb: (err: unknown, result: AutocannonResult) => void,
) => { on: (event: string, cb: (err: unknown) => void) => void };

// eslint-disable-next-line @typescript-eslint/no-require-imports
const autocannon = require('autocannon') as AutocannonFn;

interface BenchManifest {
  benchPass: string;
  principalUserId: string;
  currentAcademicYearId: string;
  publishedCurrentExamId: string;
  sampleClassSectionId: string;
  teacherPayloads: Array<{ email: string; classSectionId: string; studentIds: string[] }>;
  sampleParents: Array<{ email: string; userId: string; guardianId: string; studentId: string }>;
  sampleInvoices: Array<{ id: string; studentId: string }>;
}

interface AuthedSession {
  email: string;
  cookie: string;
  csrf: string;
  forwardedFor: string;
  studentId?: string;
  classSectionId?: string;
  studentIds?: string[];
  invoiceId?: string;
}

const SCRATCH_MANIFEST =
  process.env['BENCH_MANIFEST_PATH'] ??
  '/Users/ankityadav/.gemini/antigravity/brain/fa6787ef-9035-434c-883f-e14a68d568e4/scratch/bench-manifest.json';

const API_ROOT = process.env['BENCH_API_ROOT'] ?? join(__dirname, '..');
const DIST_MAIN =
  process.env['BENCH_DIST_MAIN'] ?? join(API_ROOT, 'dist', 'src', 'main.js');
const BENCH_PORT = Number(process.env['BENCH_PORT'] ?? '4105');
const BASE_URL = `http://127.0.0.1:${BENCH_PORT}`;
const BENCH_DB_URL =
  process.env['BENCH_DATABASE_URL'] ??
  'postgresql://sms_app:dev_app_pass_change_me@localhost:5432/sms_bench?schema=public&connection_limit=20';
const BENCH_REDIS_URL = process.env['BENCH_REDIS_URL'] ?? 'redis://localhost:6379/3';

async function waitForHealth(timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE_URL}/api/v1/health/live`);
      if (res.ok) return;
    } catch {
      // Wait for Nest boot
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Benchmark API failed to respond on ${BASE_URL} within ${timeoutMs}ms`);
}

function parseSetCookies(res: Response): string {
  const raw = res.headers.getSetCookie?.() ?? [];
  return raw.map((c) => c.split(';')[0]!).join('; ');
}

async function loginSession(
  email: string,
  password: string,
  idx: number,
  extra?: Partial<AuthedSession>,
): Promise<AuthedSession> {
  const forwardedFor = `10.99.${Math.floor(idx / 250) + 1}.${(idx % 250) + 1}`;
  const csrfRes = await fetch(`${BASE_URL}/api/v1/auth/csrf`, {
    headers: { 'X-Forwarded-For': forwardedFor },
  });
  const csrfJson = (await csrfRes.json()) as { csrfToken: string };
  const csrfCookie = parseSetCookies(csrfRes);

  const loginRes = await fetch(`${BASE_URL}/api/v1/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: csrfCookie,
      'X-CSRF-Token': csrfJson.csrfToken,
      'X-Forwarded-For': forwardedFor,
    },
    body: JSON.stringify({ email, password }),
  });
  if (!loginRes.ok) {
    throw new Error(`Benchmark login failed for ${email}: HTTP ${loginRes.status}`);
  }
  const authCookies = parseSetCookies(loginRes);
  const mergedCookie = [csrfCookie, authCookies].filter(Boolean).join('; ');

  return {
    email,
    cookie: mergedCookie,
    csrf: csrfJson.csrfToken,
    forwardedFor,
    ...extra,
  };
}

function runAutocannonScenario(opts: {
  title: string;
  connections: number;
  duration: number;
  requests: AutocannonRequest[];
}): Promise<AutocannonResult> {
  return new Promise((resolve, reject) => {
    const inst = autocannon(
      {
        title: opts.title,
        url: BASE_URL,
        connections: opts.connections,
        duration: opts.duration,
        timeout: 15,
        requests: opts.requests,
      },
      (err: unknown, result: AutocannonResult) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(result);
      },
    );
    inst.on('error', reject);
  });
}

function summarize(name: string, r: AutocannonResult) {
  const total = r.requests.total;
  const ok2xx = r['2xx'] ?? 0;
  const non2xx = (r['4xx'] ?? 0) + (r['5xx'] ?? 0) + r.errors + r.timeouts;
  const errorPct = total > 0 ? ((non2xx / (ok2xx + non2xx || 1)) * 100).toFixed(2) : '0.00';
  return {
    scenario: name,
    totalRequests: total,
    ok2xx,
    non2xxOrErr: non2xx,
    errorRatePct: `${errorPct}%`,
    reqPerSec: r.requests.average,
    p50Ms: r.latency.p50,
    p95Ms: r.latency.p97_5, // autocannon v9 exposes p50/p75/p90/p97_5/p99
    p99Ms: r.latency.p99,
  };
}

async function main(): Promise<void> {
  if (!existsSync(SCRATCH_MANIFEST)) {
    execFileSync('pnpm', ['exec', 'tsx', 'prisma/seed-benchmark.ts', '--manifest-only'], {
      cwd: API_ROOT,
      env: {
        ...process.env,
        NODE_ENV: 'test',
        DIRECT_MIGRATION_URL: BENCH_DB_URL,
        BENCH_MANIFEST_PATH: SCRATCH_MANIFEST,
      },
      stdio: 'inherit',
    });
  }

  const manifest = JSON.parse(readFileSync(SCRATCH_MANIFEST, 'utf8')) as BenchManifest;
  if (!existsSync(DIST_MAIN)) {
    throw new Error(`Built dist main not found at ${DIST_MAIN}. Run pnpm --filter @sms/api build first.`);
  }

  // Isolate benchmark API on target DB + Redis DB 3
  const child: ChildProcess = spawn('node', [DIST_MAIN], {
    cwd: API_ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(BENCH_PORT),
      DATABASE_URL: BENCH_DB_URL,
      REDIS_URL: BENCH_REDIS_URL,
      LOG_LEVEL: 'error',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForHealth(25_000);
    console.log(`[bench] API ready on ${BASE_URL} targeting sms_bench (non-owner sms_app + FORCE RLS)`);

    // Flush Redis DB 3 throttle/session keys via API Redis URL not needed if fresh,
    // use distinct X-Forwarded-For per simulated client IP.
    const teacherSessions: AuthedSession[] = [];
    for (let i = 0; i < Math.min(25, manifest.teacherPayloads.length); i += 1) {
      const t = manifest.teacherPayloads[i]!;
      teacherSessions.push(
        await loginSession(t.email, manifest.benchPass, i + 1, {
          classSectionId: t.classSectionId,
          studentIds: t.studentIds,
        }),
      );
    }

    const parentSessions: AuthedSession[] = [];
    for (let i = 0; i < Math.min(25, manifest.sampleParents.length); i += 1) {
      const p = manifest.sampleParents[i]!;
      const sess = await loginSession(p.email, manifest.benchPass, i + 101, {
        studentId: p.studentId,
      });
      const invRes = await fetch(`${BASE_URL}/api/v1/fees/invoices?limit=10`, {
        headers: { Cookie: sess.cookie, 'X-Forwarded-For': sess.forwardedFor },
      });
      if (invRes.ok) {
        const invList = (await invRes.json()) as Array<{ id: string; status: string }>;
        const issued = invList.find((inv) => inv.status === 'ISSUED') ?? invList[0];
        if (issued) sess.invoiceId = issued.id;
      }
      parentSessions.push(sess);
    }

    // Scenario 1: Morning Attendance Bulk Entry (50 concurrent connections -> 40 students/request)
    let tIdx = 0;
    const sc1 = await runAutocannonScenario({
      title: 'Scenario 1: Morning Attendance Bulk',
      connections: 50,
      duration: 8,
      requests: [
        {
          method: 'POST',
          path: '/api/v1/attendance/bulk',
          setupRequest: (req: AutocannonRequest) => {
            const s = teacherSessions[tIdx++ % teacherSessions.length]!;
            return {
              ...req,
              headers: {
                'content-type': 'application/json',
                cookie: s.cookie,
                'x-csrf-token': s.csrf,
                'x-forwarded-for': s.forwardedFor,
              },
              body: JSON.stringify({
                classSectionId: s.classSectionId,
                date: '2026-12-18',
                entries: (s.studentIds ?? []).slice(0, 40).map((studentId) => ({
                  studentId,
                  status: 'PRESENT',
                })),
              }),
            };
          },
        },
      ],
    });

    // Scenario 2: Report-Card Publication Day (100 concurrent parents)
    let pIdx2 = 0;
    const sc2 = await runAutocannonScenario({
      title: 'Scenario 2: Report-Card Publication Day (paginated ?limit=20)',
      connections: 100,
      duration: 8,
      requests: [
        {
          method: 'GET',
          path: `/api/v1/exams/${manifest.publishedCurrentExamId}/report-cards?limit=20`,
          setupRequest: (req: AutocannonRequest) => {
            const s = parentSessions[pIdx2++ % parentSessions.length]!;
            return {
              ...req,
              headers: {
                cookie: s.cookie,
                'x-forwarded-for': s.forwardedFor,
              },
            };
          },
        },
      ],
    });

    // Scenario 3a: Fee Due-Date Invoice List (50 concurrent parents)
    let pIdx3a = 0;
    const sc3a = await runAutocannonScenario({
      title: 'Scenario 3a: Fee Due-Date Invoice Listing (?limit=20)',
      connections: 50,
      duration: 8,
      requests: [
        {
          method: 'GET',
          path: '/api/v1/fees/invoices?limit=20',
          setupRequest: (req: AutocannonRequest) => {
            const s = parentSessions[pIdx3a++ % parentSessions.length]!;
            return {
              ...req,
              headers: {
                cookie: s.cookie,
                'x-forwarded-for': s.forwardedFor,
              },
            };
          },
        },
      ],
    });

    // Scenario 3b: Fee Due-Date Razorpay Test-Mode Order Creation (25 concurrent parents)
    const parentsWithInv = parentSessions.filter((s) => Boolean(s.invoiceId));
    let pIdx3b = 0;
    const sc3b = await runAutocannonScenario({
      title: 'Scenario 3b: Fee Due-Date Razorpay Order Creation',
      connections: 25,
      duration: 8,
      requests: [
        {
          method: 'POST',
          path: `/api/v1/fees/invoices/${parentsWithInv[0]?.invoiceId ?? manifest.sampleInvoices[0]?.id}/razorpay-order`,
          setupRequest: (req: AutocannonRequest) => {
            const s = parentsWithInv[pIdx3b % parentsWithInv.length] ?? parentSessions[0]!;
            const seq = pIdx3b++;
            return {
              ...req,
              path: `/api/v1/fees/invoices/${s.invoiceId}/razorpay-order`,
              headers: {
                'content-type': 'application/json',
                cookie: s.cookie,
                'x-csrf-token': s.csrf,
                'x-forwarded-for': `10.98.${Math.floor(seq / 250) + 1}.${(seq % 250) + 1}`,
              },
              body: JSON.stringify({ idempotencyKey: `bench-idem-${Date.now()}-${seq}` }),
            };
          },
        },
      ],
    });

    // Scenario 4: Login Storm (Argon2id cost verification with CSRF + distributed IPs)
    const loginCreds = [
      ...manifest.teacherPayloads.slice(0, 25).map((t) => t.email),
      ...manifest.sampleParents.slice(0, 25).map((p) => p.email),
    ];
    let lIdx = 0;
    const loginCsrfRes = await fetch(`${BASE_URL}/api/v1/auth/csrf`);
    const loginCsrfJson = (await loginCsrfRes.json()) as { csrfToken: string };
    const loginCsrfCookie = parseSetCookies(loginCsrfRes);

    const sc4 = await runAutocannonScenario({
      title: 'Scenario 4: Login Storm (Argon2id + audit)',
      connections: 25,
      duration: 8,
      requests: [
        {
          method: 'POST',
          path: '/api/v1/auth/login',
          setupRequest: (req: AutocannonRequest) => {
            const seq = lIdx++;
            const email = loginCreds[seq % loginCreds.length]!;
            return {
              ...req,
              headers: {
                'content-type': 'application/json',
                cookie: loginCsrfCookie,
                'x-csrf-token': loginCsrfJson.csrfToken,
                'x-forwarded-for': `10.97.${Math.floor(seq / 250) + 1}.${(seq % 250) + 1}`,
              },
              body: JSON.stringify({ email, password: manifest.benchPass }),
            };
          },
        },
      ],
    });

    const summary = [
      summarize('1. Morning Attendance Bulk', sc1),
      summarize('2. Report-Card Publication Day', sc2),
      summarize('3a. Fee Invoice List (?limit=20)', sc3a),
      summarize('3b. Fee Razorpay Order Creation', sc3b),
      summarize('4. Login Storm (Argon2id + Hash Chain)', sc4),
    ];

    console.table(summary);
    const outDir = join(API_ROOT, 'coverage');
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, 'bench-results.json'), JSON.stringify(summary, null, 2), 'utf8');
  } finally {
    child.kill('SIGTERM');
  }
}

main().catch((err) => {
  console.error('[bench] Failed:', err);
  process.exit(1);
});
