/** What the change history asks a local repository. Nothing here writes to it, takes its lock or reaches a remote. */
import { execFile, execFileSync } from 'node:child_process';
import { closeSync, fstatSync, openSync, readFileSync, readSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { faultReason, platform } from '@alpacawork/core';
import { githubRepository } from '../git-references.js';
import { realPath, SHOWN_TEXT, type WorkCopy } from './places.js';

const TIMEOUT = 20_000;
const planned = (dir: string, args: readonly string[], literal = true) => platform.commands.plan('git', ['--no-optional-locks', '--no-pager',
  ...literal ? ['--literal-pathspecs'] : [], '-c', 'core.fsmonitor=false', '-c', 'core.quotepath=false', '-C', dir, ...args]);
function git(dir: string, args: readonly string[], input?: string | Buffer, literal = true): Promise<Buffer> {
  const plan = planned(dir, args, literal);
  return new Promise((done, failed) => {
    const child = execFile(plan.command, plan.args, { ...plan, encoding: 'buffer', timeout: TIMEOUT, killSignal: 'SIGKILL',
      maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => error ? failed(error) : done(stdout));
    child.stdin?.on('error', () => { /* Git may end before it reads everything; its exit says how it went. */ });
    child.stdin?.end(input);
  });
}
/** For a Run's step, which is written down before the next one is read and so cannot wait; null when Git fails. */
function gitNow(dir: string, args: readonly string[]): string | null {
  const plan = planned(dir, args);
  try {
    return execFileSync(plan.command, plan.args, { ...plan, timeout: 5_000, killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'] }).toString('utf8');
  } catch { return null; }
}
const list = (output: Buffer) => output.toString('utf8').split('\0').filter(Boolean);

/** Every work copy that shares `common`, from the files Git keeps for them. */
export function workCopies(main: string, common: string): WorkCopy[] {
  const copies: WorkCopy[] = main === common ? [] : [{ top: main, gitDir: common, common, main }];
  let names: string[];
  try { names = readdirSync(join(common, 'worktrees')); } catch { return copies; }
  for (const name of names) {
    const gitDir = join(common, 'worktrees', name);
    try {
      const top = realPath(dirname(resolve(gitDir, readFileSync(join(gitDir, 'gitdir'), 'utf8').trim())));
      if (statSync(top).isDirectory()) copies.push({ top, gitDir, common, main });
    } catch { /* A copy that is gone, or not whole yet, holds nothing. */ }
  }
  return copies;
}

/**
 * Which of `paths`, relative to the copy, Git ignores. check-ignore refuses --literal-pathspecs and takes wildcards as
 * they are; "./" keeps a leading ":" from being read as anything else.
 */
export async function ignoredPaths(copy: WorkCopy, paths: readonly string[]): Promise<Set<string>> {
  try { return new Set(list(await git(copy.top, ['check-ignore', '-z', '--stdin'], paths.map(path => `./${path}`).join('\0'), false)).map(path => path.slice(2))); }
  catch (error) {
    // 1 says that none is.
    if ((error as { code?: unknown }).code !== 1) console.error('Git could not say which watched places it ignores', copy.top, faultReason(error));
    return new Set();
  }
}

/** The folders Git ignores in `places`, relative to the copy. */
export async function ignoredFolders(copy: WorkCopy, places: readonly string[]): Promise<Set<string>> {
  const output = await git(copy.top, ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory', '--', ...places]);
  return new Set(list(output).filter(path => path.endsWith('/')).map(path => path.slice(0, -1)));
}

/** The files in `places` that differ from the last commit, relative to the copy, and whether each is there now. */
export async function uncommitted(copy: WorkCopy, places: readonly string[]): Promise<{ path: string; removed: boolean }[]> {
  const output = await git(copy.top, ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all', '--', ...places]);
  return list(output).map(entry => ({ path: entry.slice(3), removed: entry[1] === 'D' || entry[0] === 'D' && entry[1] === ' ' }));
}

export type LoggedCommit = { sha: string; previous: string; at: number; amended: boolean; subject: string; /** The branch the copy later left it on, when it did. */ left: string | null };
const LOG_LINE = /^([a-f0-9]{40,64}) ([a-f0-9]{40,64}) .* (\d+) [+-]\d{4}\t(commit|revert|cherry-pick)(?: \(([a-z]+)\))?: ?(.*)$/;

const TAIL = 256 * 1024;
/** The end of a work copy's log, back to the line `after` or to a line from before `from`: a log only grows, and is read often. */
function logSince(path: string, from: number, after: string | null): string {
  const fd = openSync(path, 'r');
  try {
    const { size } = fstatSync(fd);
    for (let length = TAIL; ; length *= 4) {
      const start = Math.max(0, size - length), bytes = Buffer.alloc(size - start);
      const text = bytes.toString('utf8', 0, readSync(fd, bytes, 0, bytes.length, start));
      if (!start) return text;
      const whole = text.slice(text.indexOf('\n') + 1), first = / (\d+) [+-]\d{4}\t/.exec(whole);
      if (first && Number(first[1]) * 1000 < from || after !== null && whole.includes(after)) return whole;
    }
  } finally { closeSync(fd); }
}

/**
 * The commits made in a work copy since `after`, the last line read from its log. Checkouts, merges and rebases have
 * lines of their own, so what others committed is not among them. A log that no longer has the line is read by time.
 */
export function loggedCommits(copy: WorkCopy, after: string | null, since: number): { commits: LoggedCommit[]; last: string | null } {
  // Git keeps whole seconds.
  const from = Math.trunc(since / 1000) * 1000;
  let text: string;
  try { text = logSince(join(copy.gitDir, 'logs', 'HEAD'), from, after); } catch { return { commits: [], last: after }; }
  const lines = text.split('\n').filter(Boolean), found = after === null ? -1 : lines.lastIndexOf(after);
  const commits: LoggedCommit[] = [];
  // From the end, so that the checkout after a commit, which names the branch it was made on, is known by then.
  let left: string | null = null;
  for (const line of lines.slice(found + 1).reverse()) {
    left = /\tcheckout: moving from (\S+) to /.exec(line)?.[1] ?? left;
    const match = LOG_LINE.exec(line);
    if (!match || match[5] === 'merge') continue;
    const at = Number(match[3]) * 1000;
    if (at >= from) commits.push({ previous: match[1]!, sha: match[2]!, at, amended: match[5] === 'amend', subject: match[6]!.trim(), left });
  }
  commits.reverse();
  return { commits, last: lines.at(-1) ?? after };
}

export type CommitFacts = { sha: string; files: string[]; patchId: string | null };
/** What each commit changed, relative to the copy, and the ID its difference has wherever it is applied. */
export async function commitFacts(dir: string, shas: readonly string[]): Promise<Map<string, CommitFacts>> {
  const facts = new Map<string, CommitFacts>();
  if (!shas.length) return facts;
  const names = await git(dir, ['log', '--no-walk=unsorted', '--stdin', '-z', '--first-parent', '-m', '--no-renames', '--name-only', '--format=%x01%H'],
    shas.join('\n') + '\n');
  for (const block of names.toString('utf8').split('\x01').slice(1)) {
    const [sha, ...files] = block.split(/\0|\n/).filter(Boolean);
    facts.set(sha!, { sha: sha!, files, patchId: null });
  }
  try {
    const patches = await git(dir, ['log', '--no-walk=unsorted', '--stdin', '-p', '--no-ext-diff', '--no-textconv', '--format=commit %H'], shas.join('\n') + '\n');
    for (const line of (await git(dir, ['patch-id', '--stable'], patches)).toString('utf8').split('\n')) {
      const [patch, sha] = line.split(' ');
      if (sha && facts.has(sha)) facts.get(sha)!.patchId = patch!;
    }
  } catch { /* A difference too large to identify keeps its commit by its SHA alone. */ }
  return facts;
}

/** The whole SHA of each recorded one that this repository has. */
export async function knownCommits(dir: string, refs: readonly string[]): Promise<Map<string, string>> {
  const known = new Map<string, string>();
  if (!refs.length) return known;
  const lines = (await git(dir, ['cat-file', '--batch-check=%(objecttype) %(objectname)'], refs.join('\n') + '\n')).toString('utf8').split('\n');
  refs.forEach((ref, at) => { const [type, sha] = lines[at]?.split(' ') ?? []; if (type === 'commit') known.set(ref, sha!); });
  return known;
}

/** Where a repository is hosted, without a login its address may hold; null for one that has no remote. */
export const hostedAt = (address: string) => address.trim().replace(/^(https?:\/\/)[^/]*@/i, '$1') || null;
const REMOTE = ['remote', 'get-url', 'origin'] as const;
export const remoteOf = (dir: string): Promise<string | null> => git(dir, REMOTE).then(address => hostedAt(address.toString('utf8')), () => null);
export const remoteNow = (dir: string): string | null => hostedAt(gitNow(dir, REMOTE) ?? '');

/** `title` is what GitHub wrote before the number; a merge commit's subject has none. */
export type PullRequestMerge = { number: string; url: string; sha: string; at: number; title?: string };
/** A merge is a commit GitHub itself made on a branch of the remote: anyone may write a pull request's number in a subject. */
const mergeLog = (since: number) =>
  ['log', '--remotes=origin', '--committer=<noreply@github.com>', `--since=${new Date(since).toISOString()}`, '--format=%H %ct %s'];
/** Each pull request by the first commit that says it merged it. */
function mergesIn(log: string, remote: string | null): PullRequestMerge[] {
  const repository = githubRepository(remote), merges = new Map<string, PullRequestMerge>();
  if (repository) for (const line of log.split('\n')) {
    const [, sha, seconds, subject = ''] = /^([a-f0-9]+) (\d+) (.*)$/.exec(line) ?? [];
    const [, title, squashed] = /^(.*?) ?\(#([1-9]\d*)\)$/.exec(subject) ?? [], number = squashed ?? /^Merge pull request #([1-9]\d*) /.exec(subject)?.[1];
    if (!number) continue;
    const at = Number(seconds) * 1000, held = merges.get(number);
    if (!held || at < held.at) merges.set(number, { number, url: `https://github.com/${repository}/pull/${number}`, sha: sha!, at, ...(title && { title }) });
  }
  return [...merges.values()];
}
/** When something was last fetched into a repository, by any of its work copies, or one of them was added or removed. */
export function lastFetch(common: string): number {
  const changed = (path: string) => { try { return statSync(path).mtimeMs; } catch { return 0; } }, copies = join(common, 'worktrees');
  let names: string[] = [];
  try { names = readdirSync(copies); } catch { /* It has no other work copy. */ }
  return Math.max(changed(copies), ...[common, ...names.map(name => join(copies, name))].map(dir => changed(join(dir, 'FETCH_HEAD'))));
}
/** The pull requests merged into the remote's branches, as last fetched. */
export const pullRequestMerges = (dir: string, since: number): Promise<PullRequestMerge[]> =>
  git(dir, mergeLog(since)).then(async log => log.length ? mergesIn(log.toString('utf8'), await remoteOf(dir)) : [], () => []);
/** The same at once; null when Git fails. */
export function pullRequestMergesNow(dir: string, since: number): PullRequestMerge[] | null {
  const log = gitNow(dir, mergeLog(since)), remote = log && remoteNow(dir);
  return log === '' ? [] : log && remote ? mergesIn(log, remote) : null;
}

/** The bytes each `<commit>:<path>` holds; null where it holds no file, and undefined where it is too large to show. */
export async function blobs(dir: string, names: readonly string[]): Promise<(Buffer | null | undefined)[]> {
  if (!names.length) return [];
  // A path with a line end cannot be asked for by name in a batch.
  const asked = names.map(name => name.includes('\n') ? '' : name);
  const sizes = (await git(dir, ['cat-file', '--batch-check=%(objecttype) %(objectsize) %(objectname)'], asked.join('\n') + '\n'))
    .toString('utf8').split('\n').map(line => line.split(' '));
  const read = names.map((_, at) => sizes[at]?.[0] === 'blob' && Number(sizes[at]![1]) <= SHOWN_TEXT ? sizes[at]![2]! : null);
  const output = read.some(Boolean) ? await git(dir, ['cat-file', '--batch'], read.filter(Boolean).join('\n') + '\n') : Buffer.alloc(0);
  let offset = 0;
  return names.map((_, at) => {
    if (!read[at]) return sizes[at]?.[0] === 'blob' ? undefined : null;
    const start = output.indexOf(10, offset) + 1, size = Number(sizes[at]![1]);
    offset = start + size + 1;
    return output.subarray(start, start + size);
  });
}
