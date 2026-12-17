/**
 * Rewrites relative `.ts` imports in emitted declaration files to `.js` so older TypeScript versions can resolve them.
 * TypeScript rewrites `.ts` to `.js` in emitted JavaScript but keeps the original specifier in `.d.ts` files.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const dist = fileURLToPath(new URL('../dist', import.meta.url));
const specifier = /((?:from\s+|import\s*\(\s*)['"])(\.\.?\/[^'"]+)\.ts(['"])/g;
for (const name of readdirSync(dist).filter(entry => entry.endsWith('.d.ts'))) {
  const file = new URL('../dist/' + name, import.meta.url);
  const source = readFileSync(file, 'utf8');
  const rewritten = source.replace(specifier, '$1$2.js$3');
  if (rewritten !== source) writeFileSync(file, rewritten);
}
