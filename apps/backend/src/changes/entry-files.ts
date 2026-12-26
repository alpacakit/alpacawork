/** What the files of one history row held before the change and after it, read when someone opens the row. */
import type { DatabaseSync } from 'node:sqlite';
import { inflateRawSync } from 'node:zlib';
import { lstat, readFile, readlink } from 'node:fs/promises';
import { basename, join, relative } from 'node:path';
import type { HistoryEntry, HistoryFiles } from '@alpacawork/contract';
import { excludedFiles } from '../control/change-exclusions.js';
import { blobs } from './git.js';
import { isSecretDigest } from './file-reader.js';
import { holdsSecret, secretText, SHOWN_TEXT, shownText, slashed, within, workCopyOf } from './places.js';

/** The most files one read gives, and the most text; the rest is counted. */
const FILES = 100, TEXT = 4 * 1024 * 1024;

/** null: no file there; undefined: too large or not text; SECRET: left out for the secret in it. */
const SECRET = Symbol('secret');
type Text = string | null | undefined | typeof SECRET;
type KeptFile = { path: string; before: Text; after: Text };

type Source =
  | { kind: 'kept'; files: KeptFile[] }
  | { kind: 'uncommitted'; main: string; copy: string }
  | { kind: 'commit'; main: string; sha: string }
  | { kind: 'none' };
export type EntryFiles = { source: Source; paths: string[]; total: number; excluded: number; times: HistoryFiles['times']; base: string; unread: HistoryFiles['unread'] };

/** What the control database knows of the row's files; `places` narrows them to what a group shows, and the rules of the history to what they leave in. */
export function entryFiles(db: DatabaseSync, entry: HistoryEntry, places: readonly string[] | null): EntryFiles {
  const isExcluded = excludedFiles(db);
  let excluded = 0;
  const shown = (path: string) => {
    if (places !== null && !places.some(place => within(path, place))) return false;
    if (!isExcluded?.(path)) return true;
    excluded++;
    return false;
  };
  const { unread } = entry, times = db.prepare('SELECT at,actor,task FROM change_times WHERE seq=? ORDER BY started_at').all(entry.seq)
    .map(row => ({ at: Number(row.at), actor: row.actor as string | null, task: row.task as string | null }));
  const own = db.prepare('SELECT path,before_digest,after_digest FROM change_files WHERE seq=? ORDER BY path').all(entry.seq)
    .filter(row => shown(String(row.path)));
  if (entry.target.kind === 'skill' || entry.target.kind === 'file') {
    const content = db.prepare('SELECT body FROM change_contents WHERE digest=?');
    const text = (digest: unknown): Text => {
      if (digest === null) return null;
      if (isSecretDigest(digest)) return SECRET;
      const body = content.get(digest as string)?.body;
      return body === undefined ? undefined : inflateRawSync(body as Uint8Array).toString('utf8');
    };
    const files = own.slice(0, FILES).map((row): KeptFile => ({ path: String(row.path), before: text(row.before_digest), after: text(row.after_digest) }));
    return { source: { kind: 'kept', files }, paths: files.map(file => file.path), total: own.length, excluded, times, unread, base: entry.target.id };
  }
  if (entry.action === 'uncommitted') {
    const paths = own.map(row => String(row.path)), main = workCopyOf(entry.workCopy!)?.main;
    return { source: main === undefined ? { kind: 'none' } : { kind: 'uncommitted', main: slashed(main), copy: entry.workCopy! },
      paths: paths.slice(0, FILES), total: paths.length, excluded, times, unread, base: main ?? '' };
  }
  const ref = entry.target.id, found = db.prepare('SELECT repo,coalesce(merge_sha,ref) AS sha FROM git_refs WHERE ref=? AND repo IS NOT NULL').get(ref);
  if (!found) return { source: { kind: 'none' }, paths: [], total: 0, excluded, times, unread, base: '' };
  const paths = db.prepare('SELECT path FROM git_ref_files WHERE ref=? ORDER BY path').all(ref).map(row => String(row.path)).filter(shown);
  const main = String(found.repo);
  return { source: { kind: 'commit', main, sha: String(found.sha) }, paths: paths.slice(0, FILES), total: paths.length, excluded, times, unread, base: main };
}

export async function readEntryFiles({ source, paths, total, excluded, times, unread, base }: EntryFiles): Promise<HistoryFiles> {
  let texts: Text[][];
  if (source.kind === 'none') return { files: [], more: 0, excluded, times, unread };
  if (source.kind === 'kept') texts = source.files.map(({ before, after }) => [before, after]);
  else {
    const inside = paths.map(path => slashed(relative(source.main, path)));
    const text = (bytes: Buffer | null | undefined) => bytes ? shownText(bytes) ?? undefined : bytes;
    const dir = source.kind === 'uncommitted' ? source.copy : source.main, open = inside.map(path => !holdsSecret(path));
    const asked = inside.filter((_, at) => open[at]);
    const [before, after] = source.kind === 'uncommitted'
      ? [await blobs(dir, asked.map(path => `HEAD:${path}`)), await Promise.all(asked.map(path => workingFile(join(dir, path))))]
      : [await blobs(dir, asked.map(path => `${source.sha}^:${path}`)), await blobs(dir, asked.map(path => `${source.sha}:${path}`))];
    let at = 0;
    texts = open.map(shown => { if (!shown) return [undefined, undefined]; const pair = [text(before[at]), text(after[at])]; at++; return pair; });
  }
  let left = TEXT;
  const files = paths.map((path, at): HistoryFiles['files'][number] => {
    const [before, after] = texts[at]!, name = path === base ? basename(path) : slashed(relative(base, path));
    if (holdsSecret(path) || [before, after].some(text => text === SECRET || typeof text === 'string' && secretText(text)))
      return { path, name, before: null, after: null, withheld: 'secret' };
    if (typeof before === 'string') left -= before.length;
    if (typeof after === 'string') left -= after.length;
    if (typeof before === 'symbol' || typeof after === 'symbol' || before === undefined || after === undefined || left < 0) return { path, name, before: null, after: null, withheld: 'size' };
    return { path, name, before, after };
  });
  return { files, more: total - paths.length, excluded, times, unread };
}

/** What Git would keep of a file: a link is the path it holds, so nothing outside the copy is read. */
async function workingFile(path: string): Promise<Buffer | null | undefined> {
  try { const held = await lstat(path); return held.isSymbolicLink() ? Buffer.from(await readlink(path)) : !held.isFile() ? null : held.size > SHOWN_TEXT ? undefined : await readFile(path); }
  catch { return null; }
}
