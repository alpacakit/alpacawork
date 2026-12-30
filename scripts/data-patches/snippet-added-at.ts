import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { snippetListSchema } from '@alpacawork/contract';
import { META_DIRECTORY } from '@alpacawork/raw';

/** When the snippets saved before the time was kept were added is not known: long ago, so none of them is new. */
const LONG_AGO = '1970-01-01T00:00:00.000Z';

export function planSnippetAddedAt(source: string) {
  const stored = JSON.parse(source) as { version: 1; revision: string; value: { id: string; addedAt?: string }[] };
  const dated = stored.value.filter(each => each.addedAt === undefined).map(each => each.id);
  const value = snippetListSchema.parse(stored.value.map(each => ({ ...each, addedAt: each.addedAt ?? LONG_AGO })));
  return { json: JSON.stringify({ ...stored, revision: randomUUID(), value }), snippets: value.length, dated };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [root, apply, ...extra] = process.argv.slice(2);
  if (!root || !isAbsolute(root) || apply !== undefined && apply !== '--apply' || extra.length)
    throw new Error('Usage: node scripts/data-patches/snippet-added-at.ts /absolute/workspace [--apply]');
  const file = join(root, META_DIRECTORY, 'snippets.json');
  const original = readFileSync(file, 'utf8');
  const { json, snippets, dated } = planSnippetAddedAt(original);
  if (apply && dated.length) {
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporary, json, { flag: 'wx', mode: statSync(file).mode & 0o777 });
      if (readFileSync(file, 'utf8') !== original) throw new Error('snippets.json changed during the patch');
      renameSync(temporary, file);
    } finally { rmSync(temporary, { force: true }); }
  }
  console.log(JSON.stringify({ workspace: root, applied: !!apply, snippets, dated: dated.length }, null, 2));
}
