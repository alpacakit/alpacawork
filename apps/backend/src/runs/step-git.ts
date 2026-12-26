/**
 * What a Run did in Git, read from Git while the Run goes on and kept in its step journal. What a command prints does not
 * tell: a quiet commit, a merge by `gh` and a commit inside `$(…)` print nothing. A commit leaves a line in its work
 * copy's own log, and a merge shows in the remote's branches once something fetches them. Nothing here writes to a
 * repository, takes its lock or reaches a remote.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { RUN_STEP_TEXT_LIMIT, clipRunText, type StepGit, type StepJournalEntry } from '@alpacawork/contract/run';
import { platform } from '@alpacawork/core';
import { hostedAt, loggedCommits, pullRequestNumber } from '../changes/git.js';
import { realPath, workCopyOf, type WorkCopy } from '../changes/places.js';
import { githubRepository } from '../git-references.js';

export type Shell = { script: string | null; cwd: string | null };

/** Git keeps whole seconds, and what the agent says of a step comes a little before or after it. */
const EARLY = 2_000, LATE = 1_000;
/** The remote dates a merge by its own clock. */
const REMOTE_CLOCK = 10_000;
/** How long a merge is looked for after its step: the Run fetches when it next needs the main branch. */
const MERGE_WAIT = 30 * 60_000;
const PLACES = 100;

/** Whether a script can make a commit; one that was cut may. */
export const mayCommit = (script: string | null) => script === null || /\bgit\b/.test(script) && /\b(?:commit|cherry-pick|revert)\b/.test(script);
const mayMerge = (script: string | null): script is string => script !== null && /\bgh\b[^\n]*\bmerge\b/.test(script);

const unquoted = (word: string) => word.replace(/^(["'])(.*)\1$/, '$2');
const moves = (script: string) => [...script.matchAll(/(?:\bcd|\s-C)\s+(?:--\s+)?("[^"\n]+"|'[^'\n]+'|[^\s;|&)]+)/g)].map(([, word]) => unquoted(word!));
/** A path only the shell can work out. */
const worked = (path: string) => /[$`]/.test(path);
/** The folders a script moves to or names for Git, in order, each from the one before it. */
function foldersEntered(script: string, from: string): string[] {
  let at = from;
  return moves(script).filter(path => !worked(path)).map(path =>
    at = path === '~' || path.startsWith('~/') ? join(platform.user.home(), path.slice(1)) : resolve(at, path));
}

/**
 * Every place a script may work in: where it runs and where it goes. One that goes where only the shell can say, or does
 * not say where it works, may be in any whole path it names.
 */
export function shellPlaces(cwd: string, shell: Shell, last?: string): string[] {
  const start = shell.cwd ? resolve(cwd, shell.cwd) : cwd, script = shell.script ?? '';
  const goes = moves(script), named = goes.length && !goes.some(worked) ? [] : [...script.matchAll(/(["'])((?:~\/|\/)[^"'\n]+)\1|(?<![\w.~/$}-])((?:~\/|\/)[^\s"';|&()<>$`]+)/g)]
    .map(([, , quoted, bare]) => quoted ?? bare!).map(path => path.startsWith('~/') ? join(platform.user.home(), path.slice(2)) : path);
  return [...new Set([start, ...last === undefined ? [] : [last, ...foldersEntered(script, last)], ...foldersEntered(script, start), ...named])].slice(0, PLACES);
}

/** The work copies the places lie in, each once. */
export function copiesAt(places: readonly string[]): WorkCopy[] {
  const copies = new Map<string, WorkCopy>();
  for (const place of places) { const copy = workCopyOf(realPath(place)); if (copy) copies.set(copy.top, copy); }
  return [...copies.values()];
}

function git(dir: string, args: readonly string[]): string | null {
  const plan = platform.commands.plan('git', ['--no-optional-locks', '--no-pager', '-C', dir, ...args]);
  try {
    return execFileSync(plan.command, plan.args, { ...plan, timeout: 5_000, killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'] }).toString('utf8');
  } catch { return null; }
}
const remoteOf = (dir: string) => hostedAt(git(dir, ['remote', 'get-url', 'origin']) ?? '');

function branchOf(copy: WorkCopy): string | null {
  try { return /^ref: refs\/heads\/(.+)$/m.exec(readFileSync(join(copy.gitDir, 'HEAD'), 'utf8'))?.[1] ?? null; } catch { return null; }
}

type Merge = {
  from: number; until: number; expires: number; copies: WorkCopy[];
  /** The pull requests the command names, else the numbers its script holds: a variable may name one. */
  named: Set<string>; mentioned: Set<string>;
  failed: boolean;
};
const numbers = (text: string, pattern: RegExp) => new Set([...text.matchAll(pattern)].map(match => match[1]!));

export class StepGitReader {
  /** The shell steps running now: what each runs, where, and since when. */
  private readonly running = new Map<string, { shell: Shell; places: string[]; from: number }>();
  /** Where the last script went, which some agents keep for the next one. */
  private last: string | undefined;
  private readonly known = new Set<string>();
  private merges: Merge[] = [];

  /** `kept`: what the journal holds already, from a manager before this one. */
  constructor(private readonly cwd: string, kept: Iterable<StepJournalEntry>) {
    for (const entry of kept) if (entry.event === 'end') this.note(entry.git);
  }

  private note(found: StepGit | undefined): void {
    for (const { sha } of found?.commits ?? []) this.known.add(sha);
    for (const { url } of found?.merged ?? []) this.known.add(url);
  }

  started(step: string, shell: Shell, from: number): void {
    this.running.set(step, { shell, places: shellPlaces(this.cwd, shell, this.last), from });
    const start = shell.cwd ? resolve(this.cwd, shell.cwd) : this.last ?? this.cwd;
    this.last = foldersEntered(shell.script ?? '', start).at(-1) ?? this.last;
  }

  /** What Git shows at the end of a step that the Run had not been seen to do before. */
  ended(step: string, to: number, failed: boolean): StepGit | undefined {
    const ran = this.running.get(step);
    if (!ran) return;
    this.running.delete(step);
    const { shell: { script }, places, from } = ran;
    const commits = mayCommit(script) ? copiesAt(places).flatMap(copy => this.commits(copy, from, to)) : [];
    if (mayMerge(script)) {
      this.merges.push({
        from: from - REMOTE_CLOCK, until: /--auto\b/.test(script) && !failed ? Infinity : to + REMOTE_CLOCK, expires: to + MERGE_WAIT, copies: copiesAt(places), failed,
        named: numbers(script, /(?:\bpr\s+merge\s+(?:[^\n;|&]*?\s)??["']?#?|\/pull\/|\bpulls\/)(\d+)(?![\w>])/g), mentioned: numbers(script, /(?<![\w.])(\d+)(?![\w.])/g),
      });
    }
    const merged = this.merged(to);
    const found = commits.length || merged.length ? { commits, merged } : undefined;
    this.note(found);
    return found;
  }

  private commits(copy: WorkCopy, from: number, to: number): StepGit['commits'] {
    const made = loggedCommits(copy, null, from - EARLY).commits.filter(({ sha, at }) => at <= to + LATE && !this.known.has(sha));
    if (!made.length) return [];
    const remote = remoteOf(copy.top), branch = branchOf(copy);
    return made.map(({ sha, previous, amended, at, subject, left }) => ({ sha, ...(amended && { previous }), at: new Date(at).toISOString(),
      branch: left ?? branch, subject: clipRunText(subject, RUN_STEP_TEXT_LIMIT), remote }));
  }

  private merged(now: number): StepGit['merged'] {
    this.merges = this.merges.filter(({ expires }) => expires >= now);
    const found = new Map<string, StepGit['merged'][number]>(), read = new Map<string, ReturnType<typeof fetchedMerges>>();
    this.merges = this.merges.filter(merge => {
      const shown = merge.copies.flatMap(({ common }) => {
        // The oldest merge waited for sets how far back each repository is read, once.
        if (!read.has(common)) read.set(common, fetchedMerges(common, Math.min(...this.merges.map(({ from }) => from))));
        return read.get(common)!;
      }).filter(({ at }) => at >= merge.from && at <= merge.until);
      const mine = merge.named.size ? shown.filter(({ number }) => merge.named.has(number)) : shown.filter(({ number }) => merge.mentioned.has(number));
      // A command that names no pull request merged the only one there is to see.
      const all = !merge.named.size && !mine.length && !merge.failed && new Set(shown.map(({ url }) => url)).size === 1 ? shown : mine;
      for (const { url, sha, at } of all) if (!this.known.has(url)) found.set(url, { url, sha, at: new Date(at).toISOString() });
      const seen = new Set(all.map(({ number }) => number));
      return merge.named.size ? [...merge.named].some(number => !seen.has(number)) : !seen.size;
    });
    return [...found.values()];
  }
}

/** The pull requests the remote's branches hold as last fetched, each by the first commit that says so. */
function fetchedMerges(common: string, since: number): { number: string; url: string; sha: string; at: number }[] {
  const log = git(common, ['log', '--remotes=origin', `--since=${new Date(since).toISOString()}`, '--format=%H %ct %s']);
  const repository = log && githubRepository(remoteOf(common));
  if (!repository) return [];
  const merges = new Map<string, { number: string; url: string; sha: string; at: number }>();
  for (const line of log.split('\n')) {
    const [, sha, seconds, subject] = /^([a-f0-9]+) (\d+) (.*)$/.exec(line) ?? [], number = subject && pullRequestNumber(subject);
    if (!number) continue;
    const at = Number(seconds) * 1000, held = merges.get(number);
    if (!held || at < held.at) merges.set(number, { number, url: `https://github.com/${repository}/pull/${number}`, sha: sha!, at });
  }
  return [...merges.values()];
}
