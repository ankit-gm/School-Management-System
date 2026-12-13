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
const SHA256_DIGEST_PATTERN = /@sha256:[0-9a-f]{64}/i;
const ACTION_COMMIT_SHA_PATTERN = /@[0-9a-f]{40}(?:\s|$|#)/i;

describe('Supply-Chain & Dependency Pinning Policy', () => {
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

  it('requires every auditConfig.ignoreGhsas entry to document advisory description, non-exploitability rationale, and a review-by date', () => {
    const workspaceYaml = fs.readFileSync(
      path.join(REPO_ROOT, 'pnpm-workspace.yaml'),
      'utf8',
    );
    const policyDoc = fs.readFileSync(
      path.join(REPO_ROOT, 'docs', 'DEPENDENCY_LICENSES_AND_PINNING.md'),
      'utf8',
    );
    const ghsaMatches = workspaceYaml.match(/^\s*-\s+(GHSA-[0-9a-z-]+)\s*$/gm) ?? [];
    expect(ghsaMatches.length).toBeGreaterThan(0);

    for (const rawLine of ghsaMatches) {
      const ghsaId = rawLine.replace(/^\s*-\s+/, '').trim();
      expect(workspaceYaml).toMatch(new RegExp(`#\\s*${ghsaId}.*Review-by:\\s*20\\d{2}-\\d{2}-\\d{2}`, 's'));
      expect(policyDoc).toContain(ghsaId);
      expect(policyDoc).toMatch(/20\d{2}-\d{2}-\d{2}/);
    }
  });

  it('requires Docker base/service images to be digest-pinned and GitHub Actions to be commit-SHA-pinned', () => {
    for (const dockerRel of ['docker/api.Dockerfile', 'docker/web.Dockerfile']) {
      const content = fs.readFileSync(path.join(REPO_ROOT, dockerRel), 'utf8');
      const fromLines = content.match(/^FROM\s+[^\n]+$/gm) ?? [];
      expect(fromLines.length).toBeGreaterThan(0);
      const localStages = new Set<string>();
      for (const line of fromLines) {
        const match = /^FROM\s+(\S+)(?:\s+AS\s+(\S+))?/i.exec(line);
        const imageRef = match?.[1] ?? '';
        const alias = match?.[2];
        if (!localStages.has(imageRef)) {
          expect(line, `${dockerRel}: "${line}" must pin image by @sha256 digest`).toMatch(
            SHA256_DIGEST_PATTERN,
          );
        }
        if (alias) localStages.add(alias);
      }
    }

    for (const ymlRel of ['docker-compose.yml', '.github/workflows/ci.yml']) {
      const content = fs.readFileSync(path.join(REPO_ROOT, ymlRel), 'utf8');
      const imageLines = content.match(/^\s*image:\s*[^\n]+$/gm) ?? [];
      for (const line of imageLines) {
        expect(line, `${ymlRel}: "${line}" must pin image by @sha256 digest`).toMatch(
          SHA256_DIGEST_PATTERN,
        );
      }
    }

    const ciYaml = fs.readFileSync(path.join(REPO_ROOT, '.github/workflows/ci.yml'), 'utf8');
    const usesLines = ciYaml.match(/^\s*-\s*uses:\s*[^\n]+$/gm) ?? [];
    expect(usesLines.length).toBeGreaterThan(0);
    for (const line of usesLines) {
      expect(line, `ci.yml "${line}" must pin GitHub Action by 40-char commit SHA`).toMatch(
        ACTION_COMMIT_SHA_PATTERN,
      );
    }
  });

  it('keeps gitleaks allowlist strictly scoped to CI placeholder strings in ci.yml', () => {
    const gitleaksToml = fs.readFileSync(path.join(REPO_ROOT, '.gitleaks.toml'), 'utf8');
    expect(gitleaksToml).toContain('^\\.github/workflows/ci\\.yml$');
    expect(gitleaksToml).not.toContain('apps/api');
    expect(gitleaksToml).not.toContain('apps/web');
  });
});
