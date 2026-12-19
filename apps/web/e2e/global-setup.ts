import { execFileSync } from 'node:child_process';
import * as net from 'node:net';
import * as path from 'node:path';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const API_DIR = path.join(REPO_ROOT, 'apps', 'api');

const E2E_DIRECT_DB_URL =
  process.env.E2E_DIRECT_DATABASE_URL ??
  'postgresql://sms_migrator:dev_migrator_pass_change_me@localhost:5432/sms_e2e?schema=public';
const E2E_APP_DB_URL =
  process.env.E2E_DATABASE_URL ??
  'postgresql://sms_app:dev_app_pass_change_me@localhost:5432/sms_e2e?schema=public';
const E2E_PUBLIC_DB_URL =
  process.env.E2E_PUBLIC_DATABASE_URL ??
  'postgresql://sms_public:dev_public_pass_local_only@localhost:5432/sms_e2e?schema=public';
const E2E_REDIS_URL = process.env.E2E_REDIS_URL ?? 'redis://localhost:6379/2';

function sendRedisCommand(redisUrl: string, commands: string[]): Promise<void> {
  const parsed = new URL(redisUrl);
  const dbIndex = Number(parsed.pathname.replace('/', '') || '0');
  const host = parsed.hostname || 'localhost';
  const port = Number(parsed.port || '6379');

  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    const allCmds = dbIndex > 0 ? [`SELECT ${dbIndex}`, ...commands, 'QUIT'] : [...commands, 'QUIT'];
    let payload = '';
    for (const cmd of allCmds) {
      const parts = cmd.split(' ');
      payload += `*${parts.length}\r\n`;
      for (const p of parts) {
        payload += `$${Buffer.byteLength(p)}\r\n${p}\r\n`;
      }
    }
    socket.on('connect', () => socket.write(payload));
    socket.on('error', reject);
    socket.on('close', () => resolve());
    socket.on('data', () => {
      // drained until QUIT closes socket
    });
  });
}

export default async function globalSetup() {
  const dbUrl = new URL(E2E_DIRECT_DB_URL);
  const dbName = dbUrl.pathname.replace('/', '');

  // Ensure isolated E2E database exists when running locally
  if (!process.env.E2E_DIRECT_DATABASE_URL) {
    const adminUrl = new URL(E2E_DIRECT_DB_URL);
    adminUrl.pathname = '/postgres';
    adminUrl.search = '';
    const existsOut = execFileSync(
      'psql',
      [adminUrl.toString(), '-tAc', `SELECT 1 FROM pg_database WHERE datname='${dbName}'`],
      { encoding: 'utf8' },
    ).trim();

    if (existsOut !== '1') {
      execFileSync('psql', [adminUrl.toString(), '-c', `CREATE DATABASE ${dbName};`], {
        stdio: 'inherit',
      });
    }
  }

  // Always reset isolated E2E schema cleanly before migrate+seed so repeated runs are deterministic
  const directNoQuery = new URL(E2E_DIRECT_DB_URL);
  directNoQuery.search = '';
  execFileSync(
    'psql',
    [
      directNoQuery.toString(),
      '-c',
      'DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public; GRANT USAGE ON SCHEMA public TO sms_app, sms_public;',
    ],
    { stdio: 'inherit' },
  );

  // Deploy migrations & reset/seed synthetic data into the isolated E2E DB only
  const dbEnv = {
    ...process.env,
    DATABASE_URL: E2E_APP_DB_URL,
    PUBLIC_DATABASE_URL: E2E_PUBLIC_DB_URL,
    DIRECT_MIGRATION_URL: E2E_DIRECT_DB_URL,
    REDIS_URL: E2E_REDIS_URL,
    ENCRYPTION_ACTIVE_KID: 'k1',
    ENCRYPTION_KEYS_JSON:
      process.env.ENCRYPTION_KEYS_JSON ??
      '{"k1":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="}',
    BLIND_INDEX_HMAC_SECRET:
      process.env.BLIND_INDEX_HMAC_SECRET ?? 'ci_hmac_secret_for_tests',
  };

  execFileSync('pnpm', ['--filter', '@sms/api', 'exec', 'prisma', 'migrate', 'deploy'], {
    cwd: REPO_ROOT,
    env: dbEnv,
    stdio: 'inherit',
  });

  execFileSync('pnpm', ['--filter', '@sms/api', 'exec', 'tsx', 'prisma/seed.ts'], {
    cwd: API_DIR,
    env: dbEnv,
    stdio: 'inherit',
  });

  // Reset only the isolated Redis DB index used for Playwright E2E
  await sendRedisCommand(E2E_REDIS_URL, ['FLUSHDB']);
}

if (require.main === module) {
  globalSetup().catch((err) => {
    console.error('E2E setup failed:', err);
    process.exit(1);
  });
}
