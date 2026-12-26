/**
 * Which files the rules of the change history leave out. They read as in a .gitignore at the top of the file system,
 * with two differences: ~/ is the home folder, and a rule with a folder in it that starts with neither / nor ~/ holds
 * wherever that folder is, as there is no one folder the rules belong to.
 */
import ignore from 'ignore';
import { basename, dirname, join } from 'node:path';
import { canonicalPath, entryAt, realPath, slashed, workCopyOf } from './places.js';

const FULL = /^(?:\/|[A-Za-z]:\/)/, SPECIAL = /[\\*?[\]]/g;
const escaped = (path: string) => path.replace(SPECIAL, '\\$&');
/** Links are followed again after this long, and what is remembered of each path is dropped after so many. */
const STANDS_MS = 60_000, PATHS = 100_000;

/**
 * A full path as the history names what stands there: by where links lead. A link kept in Git has changes of its own
 * under its own name, so a rule for the link itself leaves what it leads to alone; one for what is in it does not.
 */
function recorded(path: string, inside: boolean): string {
  const folder = dirname(path);
  return !inside && entryAt(path)?.isSymbolicLink() && workCopyOf(realPath(folder))
    ? slashed(join(canonicalPath(folder), basename(path))) : canonicalPath(path);
}

/** A rule for a full path, with the part before its first wildcard as the history names it. */
function resolved(path: string): string {
  const parts = path.split('/'), wild = parts.findIndex(part => /[\\*?[\]]/.test(part));
  const plain = parts.slice(0, wild < 0 ? undefined : wild).join('/');
  const real = escaped(recorded(plain.replace(/\/$/, '') || '/', wild >= 0 || path.endsWith('/'))).replace(/\/$/, '');
  const rest = wild < 0 ? (path.endsWith('/') ? '/' : '') : `/${parts.slice(wild).join('/')}`;
  return `${real.startsWith('/') ? '' : '/'}${real}${rest}`;
}

function placed(line: string, home: string): string {
  if (!line.trim() || line.startsWith('#')) return line;
  const not = line.startsWith('!') ? '!' : '', written = line.slice(not.length).replace(/(?<!\\)[ \t]+$/, '');
  const rule = written.startsWith('~/') ? escaped(slashed(home)) + written.slice(1) : written;
  if (FULL.test(rule)) return not + resolved(rule);
  return not + (/\/./.test(rule) && !rule.startsWith('**/') ? `**/${rule}` : rule);
}

/** Whether the rules leave a file out, by the full path the history knows it by. */
export function exclusionTest(rules: string, home: string): (path: string) => boolean {
  const matcher = ignore({ allowRelativePaths: true, ignorecase: false }).add(rules.split('\n').map(line => placed(line, home)));
  return path => matcher.ignores(path.replace(/^\//, ''));
}

let held: { rules: string; home: string; until: number; left: number; test: (path: string) => boolean } | undefined;
/** The same, remembered between reads: a list asks about the same files again each time it is read. */
export function isExcluded(rules: string, home: string, path: string): boolean {
  if (!held || held.rules !== rules || held.home !== home || held.left <= 0 || Date.now() >= held.until)
    held = { rules, home, until: Date.now() + STANDS_MS, left: PATHS, test: exclusionTest(rules, home) };
  held.left--;
  return held.test(path);
}
