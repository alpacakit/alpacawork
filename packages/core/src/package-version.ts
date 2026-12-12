/** The local distribution facts shown by every CLI entry. No host adapter or server access. */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export function readPackageVersion(root: string) {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const source = readFileSync(join(root, 'SOURCE'), 'utf8').trim();
  if (!pkg.alpacawork || pkg.alpacawork.source !== source) throw new Error('Package/SOURCE mismatch');
  const format = readFileSync(join(root, 'FORMAT'), 'utf8').trim();
  if (pkg.alpacawork.format !== format) throw new Error('Package/FORMAT mismatch');
  return { name: pkg.name, version: pkg.version, node: process.versions.node, ...pkg.alpacawork };
}

function realOrResolved(path: string): string {
  try { return realpathSync(path); } catch { return resolve(path); }
}

/** Nearest package.json version above an entry file or package root; null when absent or unreadable. */
export function cliPackageVersion(entryOrRoot: string): string | null {
  let dir = realOrResolved(entryOrRoot);
  try {
    // If entryOrRoot is a file (e.g. dist/cli.js), start at its directory; if it's a directory, check it directly first.
    if (!existsSync(join(dir, 'package.json'))) dir = dirname(dir);
  } catch {
    dir = dirname(dir);
  }
  for (;;) {
    const file = join(dir, 'package.json');
    if (existsSync(file)) {
      try {
        const parsed = JSON.parse(readFileSync(file, 'utf8')) as { version?: unknown };
        if (typeof parsed.version === 'string' && parsed.version.trim()) return parsed.version.trim();
      } catch {
        return null;
      }
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * Single rule for ALPACAWORK_RUN_CLI redirection: redirect only when the Run's CLI belongs to the same package version
 * as this entry. A newer CLI invoked inside an older Run (e.g. npx alpacawork@0.2.0 inside a 0.1.x Run) runs itself.
 */
export function sameCliVersion(runCliPath: string, ownEntryOrRoot: string, ownVersion?: string): boolean {
  const own = ownVersion ?? cliPackageVersion(ownEntryOrRoot);
  const run = cliPackageVersion(runCliPath);
  if (own !== null && run !== null) return own === run;
  return false;
}
