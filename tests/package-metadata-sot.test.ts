import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { PROJECT_META } from '@alpacawork/contract/project';

const ROOT = resolve(import.meta.dirname, '..');

// Independently versioned workspace packages (published on their own release workflow).
const INDEPENDENT_PACKAGES = new Set(['@alpacakit/alpacawork-sdk']);

interface PackageManifest {
  name: string;
  version: string;
  productName?: string;
  author?: string;
  homepage?: string;
  bugs?: { url?: string };
  repository?: { url?: string };
}

function readManifest(relativePath: string): PackageManifest {
  return JSON.parse(readFileSync(join(ROOT, relativePath), 'utf8')) as PackageManifest;
}

/**
 * The desktop app ships with the server starting at 0.2.0.
 * While the root package is still on 0.1.x, desktop may stay at 0.1.0 or match the root;
 * from 0.2.0 onward, desktop must match the root package.json version.
 */
function desktopVersionMatchesPolicy(rootVersion: string, desktopVersion: string): boolean {
  const match = /^(\d+)\.(\d+)\.\d+(?:-.+)?$/.exec(rootVersion);
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  if (major > 0 || minor >= 2) return desktopVersion === rootVersion;
  return desktopVersion === '0.1.0' || desktopVersion === rootVersion;
}

function listWorkspacePackagePaths(): string[] {
  const paths: string[] = [];
  for (const dir of ['apps', 'packages']) {
    for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
      if (entry.isDirectory() && existsSync(join(ROOT, dir, entry.name, 'package.json'))) {
        paths.push(join(dir, entry.name, 'package.json'));
      }
    }
  }
  return paths.sort();
}

test('desktop version sync policy enforces matching versions from 0.2.0 onward', () => {
  assert.equal(desktopVersionMatchesPolicy('0.1.15', '0.1.0'), true);
  assert.equal(desktopVersionMatchesPolicy('0.1.15', '0.1.15'), true);
  assert.equal(desktopVersionMatchesPolicy('0.1.15', '0.1.14'), false);
  assert.equal(desktopVersionMatchesPolicy('0.2.0', '0.2.0'), true);
  assert.equal(desktopVersionMatchesPolicy('0.2.0', '0.1.0'), false);
  assert.equal(desktopVersionMatchesPolicy('0.2.0-beta.1', '0.1.0'), false);
  assert.equal(desktopVersionMatchesPolicy('0.2.0-beta.1', '0.2.0-beta.1'), true);
  assert.equal(desktopVersionMatchesPolicy('1.0.0', '0.2.0'), false);
});

test('workspace package versions and shared metadata stay aligned with their single sources of truth', () => {
  const root = readManifest('package.json');
  const expectedRepoGitUrl = `git+${PROJECT_META.repository.url}.git`;

  assert.equal(root.name, PROJECT_META.name);
  assert.equal(root.author, PROJECT_META.author);
  assert.equal(root.homepage?.replace(/#readme$/, ''), PROJECT_META.homepageUrl);
  assert.equal(root.bugs?.url, PROJECT_META.issuesUrl);
  assert.equal(root.repository?.url, expectedRepoGitUrl);

  for (const relativePath of listWorkspacePackagePaths()) {
    const manifest = readManifest(relativePath);
    if (INDEPENDENT_PACKAGES.has(manifest.name)) continue;

    if (manifest.name === '@alpacawork/desktop') {
      assert.equal(
        desktopVersionMatchesPolicy(root.version, manifest.version),
        true,
        `${relativePath} version (${manifest.version}) must match root package.json (${root.version}) from 0.2.0 onward`,
      );
      assert.equal(manifest.productName, PROJECT_META.name);
      assert.equal(manifest.author, PROJECT_META.author);
      assert.equal(manifest.homepage, PROJECT_META.homepageUrl);
      assert.equal(manifest.bugs?.url, PROJECT_META.issuesUrl);
      assert.equal(manifest.repository?.url, expectedRepoGitUrl);
    } else {
      assert.equal(
        manifest.version,
        root.version,
        `${relativePath} version (${manifest.version}) must match root package.json (${root.version})`,
      );
    }
  }
});
