/** The files of the watched places outside Git: what each holds, compared with what it held when last looked at. */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, type BigIntStats } from 'node:fs';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { entryAt, holdsSecret, isGone, PLACE_FILES, PLACE_FOLDERS, secretText, SHOWN_TEXT, shownText, skippedFolder, within } from './places.js';
import type { Span } from './writers.js';

/** A stand-in for bytes that are not kept: by size and time, so nothing about them is stored. */
const stamp = (stat: BigIntStats) => `~${stat.size}:${stat.mtimeNs}`;
/** Marks the stand-in for a text left out for the secret in it, which its name does not tell. */
const SECRET_MARK = '!';
export const isSecretDigest = (digest: unknown) => typeof digest === 'string' && digest.startsWith(SECRET_MARK);
const stands = (stat: BigIntStats) => `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;

/** A file's text as it is kept, compressed. */
export type FileContent = { digest: string; body: Uint8Array };
export type FileChange = { path: string; before: string | null; after: string | null; span: Span };

export class FileReader {
  /** What each file held when last recorded. */
  readonly known: Map<string, string>;
  private readonly stats = new Map<string, string>();
  private looked = 0;
  constructor(known: Iterable<readonly [string, string]>) { this.known = new Map(known); }

  /** A file's digest now, with its text where that is kept; undefined when it stands as it did at the last look. */
  private read(path: string, stat: BigIntStats): { digest: string; text: string | null } | undefined {
    const now = stands(stat);
    if (this.stats.get(path) === now) return undefined;
    if (stat.size > BigInt(SHOWN_TEXT) || holdsSecret(path)) { this.stats.set(path, now); return { digest: stamp(stat), text: null }; }
    let bytes: Buffer;
    try { bytes = readFileSync(path); } catch { return undefined; }
    this.stats.set(path, now);
    const text = shownText(bytes);
    return text !== null && secretText(text) ? { digest: SECRET_MARK + stamp(stat), text: null }
      : { digest: createHash('sha256').update(bytes).digest('base64url'), text };
  }

  /** Every file at or below `path`, by its own stat; links are not followed. */
  private *files(path: string): Generator<[string, BigIntStats]> {
    let folders = 0, files = 0;
    const pending = [path];
    while (pending.length) {
      const at = pending.pop()!, stat = entryAt(at, { bigint: true });
      if (stat?.isFile()) { if (++files > PLACE_FILES) return; yield [at, stat]; continue; }
      if (!stat?.isDirectory() || ++folders > PLACE_FOLDERS) continue;
      let entries;
      try { entries = readdirSync(at, { withFileTypes: true }); } catch { continue; }
      for (const entry of entries)
        if (entry.isFile() || entry.isDirectory() && !skippedFolder(entry.name)) pending.push(join(at, entry.name).replaceAll('\\', '/'));
    }
  }

  /** What changed at or below `paths`. The caller records it, then takes it in with `accept`. */
  look(paths: readonly string[], now = Date.now()): { changes: FileChange[]; contents: FileContent[] } {
    const changes: FileChange[] = [], contents: FileContent[] = [], met = new Set<string>();
    const since = this.looked || now;
    for (const path of paths) for (const [file, stat] of this.files(path)) {
      if (met.has(file)) continue;
      met.add(file);
      const read = this.read(file, stat), before = this.known.get(file) ?? null;
      if (!read || read.digest === before) continue;
      const at = Math.min(now, Number(stat.ctimeMs));
      changes.push({ path: file, before, after: read.digest, span: { from: at, to: at } });
      if (read.text !== null) contents.push({ digest: read.digest, body: new Uint8Array(deflateRawSync(read.text)) });
    }
    for (const [file, before] of this.known) if (!met.has(file) && paths.some(path => within(file, path)) && (isGone(file) || entryAt(file)?.isFile() === false))
      changes.push({ path: file, before, after: null, span: { from: Math.min(since, now - 10_000), to: now } });
    this.looked = now;
    return { changes, contents };
  }

  accept(changes: readonly FileChange[]): void {
    for (const { path, after } of changes) {
      if (after === null) { this.known.delete(path); this.stats.delete(path); } else this.known.set(path, after);
    }
  }
  /** Lets the next look read these again, after what it found could not be recorded. */
  forget(changes: readonly FileChange[]): void { for (const { path } of changes) this.stats.delete(path); }
  /** Forgets a place, but for its files that lie in one of `kept`, which are given back. */
  drop(place: string, kept: readonly string[]): { path: string; digest: string }[] {
    const stay: { path: string; digest: string }[] = [];
    for (const [path, digest] of [...this.known]) {
      if (!within(path, place)) continue;
      if (kept.some(other => within(path, other))) stay.push({ path, digest });
      else { this.known.delete(path); this.stats.delete(path); }
    }
    return stay;
  }
}
