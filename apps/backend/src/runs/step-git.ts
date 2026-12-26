/**
 * What a Run did in Git, read from Git while the Run goes on and kept in its step journal. What a command prints does not
 * tell: a quiet commit, a merge by `gh` and a commit inside `$(…)` print nothing. A commit leaves a line in its work
 * copy's own log, and a merge shows in the remote's branches once something fetches them. Nothing here writes to a
 * repository, takes its lock or reaches a remote.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { RUN_STEP_TEXT_LIMIT, clipRunText, type StepGit, type StepJournalEntry } from '@alpacawork/contract/run';
import { platform } from '@alpacawork/core';
import { loggedCommits, pullRequestMergesNow, remoteNow, type PullRequestMerge } from '../changes/git.js';
import { realPath, workCopyOf, type WorkCopy } from '../changes/places.js';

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
/** Whether a script can bring what the remote holds; one that was cut may. */
const mayFetch = (script: string | null) => script === null || /\b(?:git|gh)\b/.test(script);
const mayMerge = (script: string | null): script is string => script !== null && /\bgh\b[^\n]*\bmerge\b/.test(script);

const unquoted = (word: string) => word.replace(/^(["'])(.*)\1$/, '$2');
/** Where a script goes with `cd`, and what it names for one command alone with `-C`. */
const moves = (script: string) => [...script.matchAll(/(\bcd|\s-C)\s+(?:--\s+)?("[^"\n]+"|'[^'\n]+'|[^\s;|&)]+)/g)]
  .map(([, how, word]) => ({ stays: how !== 'cd', path: unquoted(word!) }));
/** A path only the shell can work out. */
const worked = (path: string) => /[$`]/.test(path);
const homed = (path: string) => path === '~' || path.startsWith('~/') ? join(platform.user.home(), path.slice(1)) : path;
/**
 * The folders a script goes to or names, and where it is at its end. One may be named from where the script is by then or,
 * after a subshell, from where it began.
 */
function foldersEntered(script: string, from: string): { folders: string[]; end: string } {
  let end = from;
  const folders = moves(script).filter(({ path }) => !worked(path)).flatMap(({ stays, path }) => {
    const folder = resolve(end, homed(path));
    if (!stays) end = folder;
    return [folder, resolve(from, homed(path))];
  });
  return { folders, end };
}

/**
 * Every place a script may work in: where it runs and where it goes. One that goes where only the shell can say, or does
 * not say where it works, may be in any whole path it names.
 */
export function shellPlaces(cwd: string, shell: Shell, last?: string): string[] {
  const start = shell.cwd ? resolve(cwd, shell.cwd) : cwd, script = shell.script ?? '';
  const goes = moves(script), named = goes.length && !goes.some(({ path }) => worked(path)) ? [] : [...script.matchAll(/(["'])((?:~\/|\/)[^"'\n]+)\1|(?<![\w.~/$}-])((?:~\/|\/)[^\s"';|&()<>$`]+)/g)]
    .map(([, , quoted, bare]) => homed(quoted ?? bare!));
  return [...new Set([start, ...last === undefined ? [] : [last, ...foldersEntered(script, last).folders], ...foldersEntered(script, start).folders, ...named])].slice(0, PLACES);
}

/** The work copies the places lie in, each once. */
export function copiesAt(places: readonly string[]): WorkCopy[] {
  const copies = new Map<string, WorkCopy>();
  for (const place of places) { const copy = workCopyOf(realPath(place)); if (copy) copies.set(copy.top, copy); }
  return [...copies.values()];
}

function branchOf(copy: WorkCopy): string | null {
  try { return /^ref: refs\/heads\/(.+)$/m.exec(readFileSync(join(copy.gitDir, 'HEAD'), 'utf8'))?.[1] ?? null; } catch { return null; }
}

type Merge = {
  from: number; until: number; expires: number; copies: WorkCopy[];
  /** The pull requests the command names, else the numbers its script holds: a variable may name one. */
  named: Set<string>; mentioned: Set<string>;
  /** The repositories it names, when it does not mean the one it runs in. */
  repositories: Set<string>;
  failed: boolean;
};
const found = (text: string, pattern: RegExp) => new Set([...text.matchAll(pattern)].map(match => (match[1] ?? match[2]!).toLowerCase()));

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

  private note(shown: StepGit | undefined): void {
    for (const { sha } of shown?.commits ?? []) this.known.add(sha);
    for (const { url } of shown?.merged ?? []) this.known.add(url);
  }

  started(step: string, shell: Shell, from: number): void {
    this.running.set(step, { shell, places: shellPlaces(this.cwd, shell, this.last), from });
    const start = shell.cwd ? resolve(this.cwd, shell.cwd) : this.last ?? this.cwd, { end } = foldersEntered(shell.script ?? '', start);
    if (end !== start) this.last = end;
  }

  /** The step that ends now; a merge it asked for is waited for from here on. */
  private take(step: string, to: number, failed: boolean) {
    const ran = this.running.get(step);
    this.running.delete(step);
    if (ran && mayMerge(ran.shell.script)) {
      const { shell: { script }, places, from } = ran;
      this.merges.push({
        from: from - REMOTE_CLOCK, until: /--auto\b/.test(script) && !failed ? Infinity : to + REMOTE_CLOCK, expires: to + MERGE_WAIT, copies: copiesAt(places), failed,
        named: found(script, /(?:\bpr\s+merge\s+(?:[^\n;|&]*?\s)??["']?#?|\/pull\/|\bpulls\/)(\d+)(?![\w>])/g), mentioned: found(script, /(?<![\w.])(\d+)(?![\w.])/g),
        repositories: found(script, /(?:\bgh\b[^\n;|&]*?\s(?:-R|--repo)[\s=]+["']?(?:https:\/\/)?(?:github\.com\/)?|\bgh\s+api\b[^\n;|&]*?\brepos\/)([\w.-]+\/[\w.-]+)|\bgithub\.com\/([\w.-]+\/[\w.-]+)\/pull\/\d/g),
      });
    }
    return ran;
  }

  /** A step whose end the journal already holds, read again by a manager after the one that wrote it. */
  endedBefore(step: string, to: number, failed: boolean): void { this.take(step, to, failed); }

  /** What Git shows at the end of a step that the Run had not been seen to do before. */
  ended(step: string, to: number, failed: boolean): StepGit | undefined {
    const ran = this.take(step, to, failed);
    if (!ran) return;
    const { shell: { script }, places, from } = ran;
    const commits = mayCommit(script) ? copiesAt(places).flatMap(copy => this.commits(copy, from, to)) : [];
    const merged = mayFetch(script) ? this.merged(to) : [];
    const shown = commits.length || merged.length ? { commits, merged } : undefined;
    this.note(shown);
    return shown;
  }

  private commits(copy: WorkCopy, from: number, to: number): StepGit['commits'] {
    const made = loggedCommits(copy, null, from - EARLY).commits.filter(({ sha, at }) => at <= to + LATE && !this.known.has(sha));
    if (!made.length) return [];
    const remote = remoteNow(copy.top), branch = branchOf(copy);
    return made.map(({ sha, previous, amended, at, subject, left }) => ({ sha, ...(amended && { previous }), at: new Date(at).toISOString(),
      branch: left ?? branch, subject: clipRunText(subject, RUN_STEP_TEXT_LIMIT), remote }));
  }

  private merged(now: number): StepGit['merged'] {
    this.merges = this.merges.filter(({ expires }) => expires >= now);
    const fresh = new Map<string, StepGit['merged'][number]>(), read = new Map<string, PullRequestMerge[]>();
    this.merges = this.merges.filter(merge => {
      const shown = merge.copies.flatMap(({ common }) => {
        // The oldest merge waited for sets how far back each repository is read, once.
        if (!read.has(common)) read.set(common, pullRequestMergesNow(common, Math.min(...this.merges.map(({ from }) => from))));
        return read.get(common)!;
      }).filter(({ at, url }) => at >= merge.from && at <= merge.until && (!merge.repositories.size || merge.repositories.has(url.split('/').slice(3, 5).join('/'))));
      const mine = merge.named.size ? shown.filter(({ number }) => merge.named.has(number)) : shown.filter(({ number }) => merge.mentioned.has(number));
      // A command that names no pull request merged the only one there is to see.
      const all = !merge.named.size && !mine.length && !merge.failed && new Set(shown.map(({ url }) => url)).size === 1 ? shown : mine;
      for (const { url, sha, at } of all) if (!this.known.has(url)) fresh.set(url, { url, sha, at: new Date(at).toISOString() });
      const seen = new Set(all.map(({ number }) => number));
      return merge.named.size ? [...merge.named].some(number => !seen.has(number)) : !seen.size;
    });
    return [...fresh.values()];
  }
}
