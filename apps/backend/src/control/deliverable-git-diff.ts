/**
 * Resolves a saved commit reference to a diff against its parent, using only Git repositories this PC already
 * registers for the Task (its project code locations and their checkouts). The API never supplies a command, path or
 * revision: the repository is resolved from registered roots, the commit is a fixed full OID, and every Git process
 * runs with inherited configuration, external diff drivers, textconv and network transports disabled.
 *
 * A commit with parents is compared with its first parent (also for a merge commit). A root commit is compared with
 * the repository's empty tree, so it shows every file it introduced. A missing repository or object, an oversized
 * output or a timeout returns null.
 */
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SpawnOptions } from 'node:child_process';
import { acceptsDiffInput, DIFF_LIMITS, REPORT_DIFF_SECONDS } from '@alpacawork/contract/report-diff';
import { platform } from '@alpacawork/core';
import { externalGroupEntry } from '../app-paths.js';
import { githubRepository } from '../git-references.js';
import { codeRoots } from './code-files.js';

// Git for Windows maps this spelling to NUL, and the same fixed path disables order files on every host.
const gitNull = '/dev/null';
const fullSha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const GIT_HEADER_BYTES = 64 * 1024;

/** Git has no inherited routing, execution, trace or configuration environment. In particular no lazy-fetch transport. */
function gitEnvironment(): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !platform.commands.environmentKey(key).startsWith('GIT_')));
  return { ...env, GIT_CONFIG_GLOBAL: gitNull, GIT_CONFIG_SYSTEM: gitNull, GIT_ATTR_NOSYSTEM: '1',
    GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '',
    GIT_NO_REPLACE_OBJECTS: '1', LC_ALL: 'C' };
}

const gitPrefix = ['--no-optional-locks', '--no-pager', '-c', 'protocol.allow=never', '-c', 'core.fsmonitor=false',
  '-c', `core.hooksPath=${gitNull}`, '-c', `core.attributesFile=${gitNull}`, '-c', 'core.quotePath=true',
  '-c', 'diff.noprefix=false', '-c', 'diff.mnemonicPrefix=false', '-c', 'diff.suppressBlankEmpty=false',
  '-c', 'color.ui=false'];

const diffOptions = ['--no-ext-diff', '--no-textconv', '--no-color', '--src-prefix=a/', '--dst-prefix=b/', '--no-relative',
  '--inter-hunk-context=0', `-O${gitNull}`, '--find-renames', '--find-copies', '--submodule=short',
  '--ignore-submodules=dirty', '--histogram', '--no-indent-heuristic'];

type GitResult = { text: string; bytes: Buffer; truncated: boolean; code: number | null };

/** Bounded output and one deadline for all children. close (not exit) settles every killed child's pipes. */
function git(cwd: string, args: string[], deadline: number, max: number, allowTruncation = false,
  acceptedExitCodes: readonly number[] = [0]): Promise<GitResult> {
  return new Promise((done, reject) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) { reject(new Error('Git command timed out')); return; }
    let launched: ReturnType<typeof platform.run.spawnGroup>;
    const options: SpawnOptions = { cwd, env: gitEnvironment(), shell: false, stdio: ['ignore', 'pipe', 'pipe'] };
    try {
      launched = platform.run.spawnGroup('git', [...gitPrefix, ...args], options, externalGroupEntry(import.meta.url));
    } catch (error) { reject(error); return; }
    const { child, group } = launched;
    const stop = () => { if (group) platform.run.forceStop(group); };
    const chunks: Buffer[] = [];
    let size = 0, stderr = '', truncated = false, timedOut = false;
    const timer = setTimeout(() => { timedOut = true; stop(); }, remaining);
    child.stdout!.on('data', (chunk: Buffer) => {
      if (truncated) return;
      const keep = chunk.subarray(0, Math.max(0, max + 1 - size));
      chunks.push(keep); size += keep.length;
      if (size > max) { truncated = true; stop(); }
    });
    child.stderr!.on('data', (chunk: Buffer) => { if (stderr.length < 2048) stderr += chunk.toString('utf8').slice(0, 2048 - stderr.length); });
    child.once('error', error => { clearTimeout(timer); reject(error); });
    // A descendant must not retain a pipe or survive after the direct Git has ended, even on normal exit.
    child.once('exit', stop);
    child.once('close', code => {
      clearTimeout(timer);
      if (timedOut) { reject(new Error('Git command timed out')); return; }
      if (truncated && !allowTruncation) { reject(new Error('Git output exceeds the limit')); return; }
      if ((code === null || !acceptedExitCodes.includes(code)) && !truncated) {
        reject(new Error(stderr.trim().split('\n')[0] || 'git failed')); return;
      }
      const bytes = Buffer.concat(chunks).subarray(0, max);
      let text: string;
      try { text = allowTruncation ? bytes.toString('latin1') : new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
      catch (error) { reject(error); return; }
      done({ text, bytes, truncated, code });
    });
  });
}

function pathIdentity(path: string) {
  let real = path;
  try { real = realpathSync(path); }
  catch { try { real = resolve(path); } catch { return null; } }
  return 'path:' + (platform.paths.caseInsensitiveNames ? real.toLowerCase() : real);
}

function stripGitSuffix(path: string) {
  return path.replace(/\/+$/, '').replace(/\.git$/i, '');
}

/**
 * How a repository is named in a URL or local path. GitHub names are canonicalized through git-references; other
 * remote spellings keep host and path without credentials or query, and local paths are compared by real path.
 */
function repositoryIdentity(value: string | null | undefined): string | null {
  if (!value) return null;
  const text = value.trim();
  if (!text) return null;
  const github = githubRepository(text);
  if (github) return 'github:' + github;
  if (platform.paths.isAbsolute(text)) return pathIdentity(text);
  if (/^file:/i.test(text)) {
    try {
      const url = new URL(text);
      if (url.protocol !== 'file:' || (url.hostname !== '' && url.hostname !== 'localhost')) return null;
      return pathIdentity(fileURLToPath(url));
    } catch { return null; }
  }
  let host = '', path = '';
  if (!text.includes('://')) {
    const scp = /^(?:[^@\s/]+@)?([^:/\s]+):(.+)$/.exec(text);
    if (scp) { host = scp[1]!.toLowerCase(); path = scp[2]!; }
  }
  if (!host) {
    try {
      const url = new URL(text);
      if (!['http:', 'https:', 'ssh:', 'git:'].includes(url.protocol)) return null;
      host = url.hostname.toLowerCase();
      path = url.pathname.replace(/^\/+/, '');
    } catch { return null; }
  }
  const normalized = stripGitSuffix(path);
  return host && normalized ? `remote:${host}/${normalized}` : null;
}

async function remoteUrls(repo: string, deadline: number): Promise<string[]> {
  try {
    const result = await git(repo, ['config', '--null', '--get-regexp', '^remote\\..*\\.url$'], deadline, GIT_HEADER_BYTES, false, [0, 1]);
    if (result.code === 1) return [];
    const urls: string[] = [];
    for (const record of result.text.split('\0')) {
      const line = record.replace(/^\n/, '');
      const at = line.indexOf('\n');
      if (at >= 0) urls.push(line.slice(at + 1));
    }
    return urls;
  } catch { return []; }
}

async function isGitTop(repo: string, deadline: number): Promise<boolean> {
  try {
    const result = await git(repo, ['rev-parse', '--show-toplevel'], deadline, 8192);
    const top = result.text.trim();
    if (!top) return false;
    let real = top;
    try { real = realpathSync(top); } catch { return false; }
    return platform.paths.same(real, repo);
  } catch { return false; }
}

async function commitParents(repo: string, sha: string, deadline: number): Promise<string[] | null> {
  try {
    const result = await git(repo, ['cat-file', 'commit', sha], deadline, GIT_HEADER_BYTES, true);
    const parents: string[] = [];
    let tree = false;
    for (const line of result.text.split('\n')) {
      if (!line || line === '\r') break;
      if (line.startsWith('tree ')) tree = true;
      else if (line.startsWith('parent ')) {
        const parent = line.slice(7).trim();
        if (!fullSha.test(parent)) return null;
        parents.push(parent);
      }
    }
    return tree ? parents : null;
  } catch { return null; }
}

async function emptyTree(repo: string, deadline: number): Promise<string | null> {
  try {
    const result = await git(repo, ['hash-object', '-t', 'tree', gitNull], deadline, 256);
    const oid = result.text.trim();
    return fullSha.test(oid) ? oid : null;
  } catch { return null; }
}

async function diffForCommit(repo: string, sha: string, deadline: number): Promise<string | null> {
  const parents = await commitParents(repo, sha, deadline);
  if (!parents) return null;
  const base = parents[0] ?? await emptyTree(repo, deadline);
  if (!base) return null;
  try {
    const result = await git(repo, ['diff', '--patch', '-U3', ...diffOptions, base, sha, '--'], deadline, DIFF_LIMITS.inputBytes);
    if (!acceptsDiffInput(result.text)) return null;
    return result.text;
  } catch { return null; }
}

/** The commit's diff in the first registered repository containing it; repository identity selects first when known. */
export async function commitDiffInRegisteredRepositories(root: string, taskId: string, ref: string,
  repo: string | null): Promise<string | null> {
  const sha = ref.toLowerCase();
  if (!fullSha.test(sha)) return null;
  const deadline = Date.now() + REPORT_DIFF_SECONDS * 1000;
  let roots: string[];
  try { roots = codeRoots(root, taskId); } catch { return null; }
  const wanted = repositoryIdentity(repo);
  const candidates: { repo: string; matched: boolean }[] = [];
  for (const candidate of [...new Set(roots)]) {
    if (!(await isGitTop(candidate, deadline))) continue;
    let matched = false;
    if (wanted) {
      const identities = new Set<string>();
      const candidatePath = pathIdentity(candidate);
      if (candidatePath) identities.add(candidatePath);
      for (const remote of await remoteUrls(candidate, deadline)) {
        const identity = repositoryIdentity(remote);
        if (identity) identities.add(identity);
      }
      matched = identities.has(wanted);
    }
    candidates.push({ repo: candidate, matched });
  }
  const matched = candidates.filter(candidate => candidate.matched);
  for (const candidate of matched.length ? matched : candidates) {
    const diff = await diffForCommit(candidate.repo, sha, deadline);
    if (diff !== null) return diff;
  }
  return null;
}
