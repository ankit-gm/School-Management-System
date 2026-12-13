import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..', '..');

const MANIFEST_PATHS = [
  'package.json',
  'apps/api/package.json',
  'apps/web/package.json',
  'packages/shared/package.json',
  'packages/config/package.json',
];

const EXACT_VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

describe('Dependency Version Pinning Policy', () => {
  it('requires every external dependency and devDependency across all workspace package.json files to be exact-pinned', () => {
    for (const relPath of MANIFEST_PATHS) {
      const fullPath = path.join(REPO_ROOT, relPath);
      const pkg = JSON.parse(fs.readFileSync(fullPath, 'utf8')) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };

      for (const section of ['dependencies', 'devDependencies'] as const) {
        const deps = pkg[section] ?? {};
        for (const [name, version] of Object.entries(deps)) {
          if (version === 'workspace:*') continue;
          expect(
            version,
            `${relPath} (${section}) dependency "${name}" must use an exact pinned X.Y.Z version instead of "${version}"`,
          ).toMatch(EXACT_VERSION_PATTERN);
        }
      }
    }
  });
});
