/**
 * Which files a group is about, as paths that name one file once. A path is followed to the file it stands for, and a
 * path in a Git work copy is named by where the repository's main work copy holds it, so the same file in every copy
 * has one name. Only the file system is read; stored paths use "/".
 */
import { lstatSync, readFileSync, readdirSync, realpathSync, type BigIntStats, type Stats } from 'node:fs';
import { opendir } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { hasCode } from '@alpacawork/core';
import { PERSONAL_INSTRUCTIONS, PROJECT_INSTRUCTIONS, type ChangeGroupRecord } from '@alpacawork/contract';
import { PERSONAL_SKILL_FOLDERS } from '../installation/agent-skill-links.js';
import { PROJECT_SKILL_FOLDERS } from '../runs/conditions.js';

export const slashed = (path: string) => process.platform === 'win32' ? path.replaceAll('\\', '/') : path;
/** Whether `path` is `place` or lies in it. */
export const within = (path: string, place: string) => path === place || path.startsWith(place.endsWith('/') ? place : `${place}/`);

/** A path as its links lead, up to the part that does not exist. */
export function realPath(path: string): string {
  const missing: string[] = [];
  for (let at = resolve(path); ; at = dirname(at)) {
    try { return join(realpathSync(at), ...missing); }
    catch { if (dirname(at) === at) return resolve(path); missing.unshift(basename(at)); }
  }
}

/** A work copy: its top folder, its own Git folder, and the Git folder and main work copy all copies share. */
export type WorkCopy = { top: string; gitDir: string; common: string; main: string };

/** What stands at a path itself, not where a link leads; undefined for nothing, and for what may not be looked at. */
export function entryAt(path: string): Stats | undefined;
export function entryAt(path: string, exact: { bigint: true }): BigIntStats | undefined;
export function entryAt(path: string, exact?: { bigint: true }): Stats | BigIntStats | undefined {
  try { return exact ? lstatSync(path, exact) : lstatSync(path); } catch { return undefined; }
}
/** Whether nothing stands at a path; one that may not be looked at is not known to be gone. */
export function isGone(path: string): boolean {
  try { lstatSync(path); return false; } catch (error) { return hasCode(error, 'ENOENT') || hasCode(error, 'ENOTDIR'); }
}

/** The work copy a real path lies in, read from the files Git keeps; null outside one. */
export function workCopyOf(path: string): WorkCopy | null {
  for (let top = path; ; top = dirname(top)) {
    const entry = join(top, '.git');
    const stat = entryAt(entry);
    if (stat?.isDirectory()) return { top, gitDir: entry, common: entry, main: top };
    if (stat?.isFile()) {
      let link: string | undefined;
      try { link = /^gitdir: (.+)$/m.exec(readFileSync(entry, 'utf8'))?.[1]; } catch { return null; }
      if (!link) return null;
      const gitDir = resolve(top, link);
      let common = gitDir;
      try { common = realPath(resolve(gitDir, readFileSync(join(gitDir, 'commondir'), 'utf8').trim())); }
      catch { return { top, gitDir, common, main: top }; }
      return { top, gitDir, common, main: basename(common) === '.git' ? dirname(common) : common };
    }
    if (dirname(top) === top) return null;
  }
}

/** The one name of the file or folder `path` stands for. */
export function canonicalPath(path: string): string {
  const real = realPath(path), copy = workCopyOf(real);
  return slashed(copy && copy.main !== copy.top ? join(copy.main, relative(copy.top, real)) : real);
}

/** What a place holds: skills, each its own folder in it; one skill; or files someone named. `title` is what the history calls it where its own name says too little. */
export type Place = { path: string; holds: 'skills' | 'skill' | 'files'; title?: string };
export type PlaceEnvironment = { home: string; projects: readonly string[] };

/** A skills folder, and each skill in it that a link leads to elsewhere. */
function skillPlaces(folder: string): Place[] {
  const root = canonicalPath(folder), places: Place[] = [{ path: root, holds: 'skills' }];
  let entries;
  try { entries = readdirSync(folder, { withFileTypes: true }); } catch { return places; }
  for (const entry of entries) {
    if (!entry.isSymbolicLink() || entry.name.startsWith('.')) continue;
    const target = canonicalPath(join(folder, entry.name));
    if (!within(target, root)) places.push({ path: target, holds: 'skill' });
  }
  return places;
}

/** The folders whose links decide where skills are. */
const skillFolders = ({ home, projects }: PlaceEnvironment) => [
  ...PERSONAL_SKILL_FOLDERS.map(folder => join(home, folder)),
  ...projects.flatMap(project => PROJECT_SKILL_FOLDERS.map(folder => join(project, folder))),
];

/** Every one of them is called CLAUDE.md or AGENTS.md, so its title says whose it is. */
const instructionPlaces = ({ home, projects }: PlaceEnvironment) => [
  ...PERSONAL_INSTRUCTIONS.map((path): Place => ({ path: canonicalPath(join(home, path)), holds: 'files', title: `~/${path}` })),
  ...projects.flatMap(project => PROJECT_INSTRUCTIONS.map((path): Place => ({ path: canonicalPath(join(project, path)), holds: 'files', title: `${basename(project)}/${path}` }))),
];

const enteredPath = (path: string, home: string) => /^~[/\\]/.test(path) ? join(home, path.slice(2)) : path;

/** Where the files a group shows are. The first place that names a path stands for it. */
export function groupPlaces(group: { records: readonly ChangeGroupRecord[]; paths: readonly string[] }, environment: PlaceEnvironment): Place[] {
  const places = [
    ...group.records.includes('skill') ? skillFolders(environment).flatMap(skillPlaces) : [],
    ...group.records.includes('instructions') ? instructionPlaces(environment) : [],
    ...group.paths.map((path): Place => ({ path: canonicalPath(enteredPath(path, environment.home)), holds: 'files' })),
  ];
  const named = new Map<string, Place>();
  for (const place of places) if (!named.has(place.path)) named.set(place.path, place);
  return [...named.values()];
}

/** Places without those another one already covers: each file is watched once. */
export const outermost = (paths: Iterable<string>): string[] => {
  const kept: string[] = [];
  for (const path of [...new Set(paths)].sort((a, b) => a.length - b.length))
    if (!kept.some(place => within(path, place))) kept.push(path);
  return kept;
};

/**
 * What a changed file outside Git is a change of: the skill it belongs to, else the named file or folder it lies in. The
 * nearest one stands, so a folder added around another leaves the other's rows as they are.
 */
export type Subject = { kind: 'skill' | 'file'; path: string };
export function subjectOf(path: string, places: readonly Place[]): Subject | null {
  let named: string | undefined;
  for (const place of places) {
    if (!within(path, place.path)) continue;
    if (place.holds === 'skill') return { kind: 'skill', path: place.path };
    if (place.holds === 'skills') {
      const [skill, ...rest] = path.slice(place.path.length + 1).split('/');
      if (skill && rest.length && !skill.startsWith('.')) return { kind: 'skill', path: `${place.path}/${skill}` };
    } else if (named === undefined || place.path.length > named.length) named = place.path;
  }
  return named === undefined ? null : { kind: 'file', path: named };
}

/** Folders that are never watched or read; alpacawork's own records move with every change recorded. */
export const skippedFolder = (name: string) => name === '.git' || name === 'node_modules' || name === '.alpacawork';
/** Whether a path is no place to watch: a folder that holds the whole home folder or system, or one never read. */
export function isUnwatchable(path: string, home: string): boolean {
  const real = slashed(realPath(enteredPath(path, home)));
  return within(slashed(realPath(home)), real) || real.split('/').some(skippedFolder);
}
/** A place with more folders than this is watched only in part, and one with more files is read only in part. */
export const PLACE_FOLDERS = 2_000;
export const PLACE_FILES = 10_000;

/** Whether a place has more than is watched. */
export async function isLargePlace(path: string): Promise<boolean> {
  let folders = 0, files = 0;
  const pending = [path];
  while (pending.length) {
    if (++folders > PLACE_FOLDERS) return true;
    const folder = pending.pop()!;
    let entries;
    try { entries = await opendir(folder); } catch { continue; }
    for await (const entry of entries) {
      if (entry.isDirectory()) { if (!skippedFolder(entry.name)) pending.push(join(folder, entry.name)); }
      else if (++files > PLACE_FILES) return true;
    }
  }
  return false;
}

/** How a path someone entered stands now; `large` says whether a folder has more than is watched. */
export async function describePath(path: string, home: string, large: (folder: string) => Promise<boolean>) {
  const real = realPath(enteredPath(path, home)), entry = entryAt(real);
  return { path, state: !entry ? 'missing' as const : workCopyOf(real) ? 'git' as const : 'files' as const,
    large: !!entry?.isDirectory() && await large(real) };
}

/** Files that agent CLIs, Git, gh, package managers and other tools keep keys in, by name. */
const SECRET_FILE = new RegExp(`^(?:${[
  String.raw`\.env(?:rc|(?![a-z]).*)`, String.raw`\.envrc.*`, String.raw`\.dev\.vars.*`, String.raw`.+\.env`, String.raw`[._]netrc`, String.raw`\.(?:npmrc|pypirc|pgpass|my\.cnf|htpasswd|dockercfg|dockerconfigjson|boto|s3cfg)`,
  String.raw`\.yarnrc(?:\.yml)?`, String.raw`hosts\.ya?ml`, String.raw`auth\.(?:json|toml|ya?ml)`, String.raw`(?:\.claude|\.?mcp)\.json`,
  String.raw`(?:service[-_]?account|oauth|gha-creds).*\.json`, 'kubeconfig', String.raw`id_(?:rsa|dsa|ecdsa|ed25519)(?!.*\.pub$).*`, String.raw`(?:.+[-_])(?:rsa|dsa|ecdsa|ed25519|key)`, String.raw`.+\.(?:pem|key|p12|pfx|p8|ppk|jks|keystore|asc|gpg|kdbx)`,
].join('|')})$`, 'i');
/** A name that says it holds keys, on a file of values: code and prose about them are not keys. */
const SECRET_NAME = /credential|(?<!design[-_.]?)token|secret|passw(?:or)?d|api[-_]?key|private[-_]?key/i, VALUES = /(?:^\.?[^.]+|\.(?:json[c5l]?|ya?ml|toml|ini|cfg|conf|config|env|txt|xml|properties|db|bak|old))$/i;
const SECRET_SAMPLE = /^\.(?:env(?:rc)?|dev\.vars)(?:\..+)?\.(?:example|sample|template|dist)$/i;
/** Folders kept for keys and logins, whatever their files are called. */
const SECRET_FOLDER = /(?:^|\/)(?:\.(?:ssh|gnupg|kube|aws|azure)\/|\.config\/gcloud\/|\.docker\/config\.json$)/i;
/** A file whose text is neither kept nor shown, by its path alone. */
export const holdsSecret = (path: string) => {
  const name = basename(path);
  return SECRET_FOLDER.test(slashed(path)) || !SECRET_SAMPLE.test(name) && (SECRET_FILE.test(name) || SECRET_NAME.test(name) && VALUES.test(name));
};
/** A private key, or a token whose form says what it is, wherever it is written. */
const SECRET_TEXT = new RegExp([
  String.raw`-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----`, '^PuTTY-User-Key-File', String.raw`\b(?:${[
    String.raw`gh[opusr]_\w{36}`, String.raw`github_pat_\w{40}`, String.raw`glpat-[\w-]{20}`, String.raw`xox[abeprs]-[\w-]{20}`, 'A(?:KI|SI)A[A-Z0-9]{16}',
    String.raw`AIza[\w-]{35}`, String.raw`npm_[A-Za-z0-9]{36}`, String.raw`[rs]k_live_[A-Za-z0-9]{20}`, String.raw`sk-(?=[\w-]{0,31}\d)[\w-]{32}`,
  ].join('|')})`,
].join('|'), 'm');
/** Whether a text is neither kept nor shown, whatever its file is called. */
export const secretText = (text: string) => SECRET_TEXT.test(text);
/** The largest text that is kept and shown. */
export const SHOWN_TEXT = 256 * 1024;
/** A file's bytes as text, or null for one too large to show or not text. */
export function shownText(bytes: Buffer): string | null {
  if (bytes.length > SHOWN_TEXT || bytes.includes(0)) return null;
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); } catch { return null; }
}
