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
import { lastFetch, loggedCommits, pullRequestMergesNow, remoteNow, type PullRequestMerge } from '../changes/git.js';
import { realPath, workCopyOf, type WorkCopy } from '../changes/places.js';

export type Shell = { script: string | null; cwd: string | null };

/** Git keeps whole seconds, and what the agent says of a step comes a little before or after it. */
const EARLY = 2_000, LATE = 1_000;
/** The remote dates a merge by its own clock. */
const REMOTE_CLOCK = 10_000;
/** How long a merge is looked for after its step: the Run fetches when it next needs the main branch. */
const MERGE_WAIT = 30 * 60_000;
/** Git marks a fetch before it has moved every branch. */
const FETCH_SETTLES = 2_000;
/** A fetch may be slower than that, or leave no mark. */
const READ_AGAIN = 60_000;
const PLACES = 100;

/** Whether a script can make a commit; one that was cut may. */
export const mayCommit = (script: string | null) => script === null || /\bgit\b/.test(script) && /\b(?:commit|cherry-pick|revert)\b/.test(script);

const unquoted = (word: string) => word.replace(/^(["'])(.*)\1$/, '$2');
/** Where a script goes with `cd`, and what it names for one command alone with `-C`, where each goes on from the one before. */
function moves(script: string): { how: 'cd' | '-C' | 'then -C'; path: string }[] {
  let end = 0, last = '';
  return [...script.matchAll(/(\bcd|\s-C)\s+(?:--\s+)?("[^"\n]+"|'[^'\n]+'|[^\s;|&)]+)/g)].map(({ 0: all, 1: how, 2: word, index }) => {
    const sameCommand = last === '-C' && !/[;|&\n]/.test(script.slice(end, index).replace(/\\\n|"[^"]*"|'[^']*'/g, ' '));
    last = how === 'cd' ? 'cd' : '-C'; end = index + all.length;
    return { how: last === 'cd' ? 'cd' : sameCommand ? 'then -C' : '-C', path: unquoted(word!) };
  });
}
/** A path only the shell can work out. */
const worked = (path: string) => /[$`]/.test(path);
const homed = (path: string) => path === '~' || path.startsWith('~/') ? join(platform.user.home(), path.slice(1)) : path;
/**
 * The folders a script goes to or names, and where it is at its end. One may be named from where the script is by then or,
 * after a subshell, from where it began.
 */
function foldersEntered(script: string, from: string): { folders: string[]; end: string } {
  let end = from, named = from;
  const folders = moves(script).filter(({ path }) => !worked(path)).flatMap(({ how, path }) => {
    const folder = resolve(how === 'then -C' ? named : end, homed(path));
    if (how === 'cd') end = folder;
    named = folder;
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

/** A step that asked GitHub to merge, and the repositories it worked in. */
type Merge = { script: string; from: number; to: number; until: number; expires: number; repositories: string[]; unnamed: boolean; several: boolean };
const command = (script: string) => script.replace(/\\\r?\n/g, ' ');
/** Its commands that ask GitHub for a merge, by `gh pr merge` or the API. */
const mergeCommands = (script: string) => (command(script).match(/\bgh\b[^\n;|&]*\bmerge\b[^\n;|&]*/g) ?? [])
  .filter(text => /^gh\s+api\s/.test(text) ? /PUT/.test(text) : /\spr(?:\s+-\S+(?:\s+[^\s-]\S*)?)*\s+merge\b/.test(text));
/** Whether a text holds a number by itself: not an option's, a redirection's, or a part of a version or a name. */
const holds = (text: string, number: string) => new RegExp(`(?<![\\w&<>-]|\\d\\.)${number}(?!\\.?\\w|[<>-])`).test(text);
/**
 * Which of the merges seen the step made. A pull request is merged once, so one merged in those seconds whose number the
 * script holds is the one it asked for, however the command is written. Where the command names none, it is the only one.
 */
function madeBy({ script, from, to, until, unnamed }: Merge, seen: PullRequestMerge[]): PullRequestMerge[] {
  const then = seen.filter(({ at }) => at >= from && at <= until), held = then.filter(({ number }) => holds(script, number));
  if (held.length || !unnamed) return held;
  const only = then.filter(({ at }) => at <= to);
  return only.length === 1 ? only : [];
}

export class StepGitReader {
  /** The shell steps running now: what each runs, where, and since when. */
  private readonly running = new Map<string, { shell: Shell; places: string[]; from: number }>();
  /** Where the last script went, which some agents keep for the next one. */
  private last: string | undefined;
  private readonly known = new Set<string>();
  private merges: Merge[] = [];
  /** When each repository was last read for the merges waited for. */
  private readonly read = new Map<string, number>();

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
    const script = ran?.shell.script ?? '', asked = mergeCommands(script);
    if (ran && asked.length) {
      const end = to + REMOTE_CLOCK, unnamed = !failed && !/\bGH_REPO=/.test(script) && asked.some(text => !holds(text, '\\d+') && !/\s(?:-\w*R|--repo)/.test(text));
      this.merges.push({ script: command(script), from: ran.from - REMOTE_CLOCK, to: end, until: !failed && asked.some(text => /\s--auto\b/.test(text)) ? Infinity : end,
        expires: to + MERGE_WAIT, repositories: [...new Set(copiesAt(ran.places).map(({ common }) => common))], unnamed,
        several: asked.length > 1 || asked.some(text => /[$`]/.test(text)) });
      this.read.clear();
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
    const merged = this.merged(to);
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
    if (!this.merges.length) return [];
    const since = Math.min(...this.merges.map(({ from }) => from)), fresh = new Map<string, StepGit['merged'][number]>();
    const seen = new Map([...new Set(this.merges.flatMap(({ repositories }) => repositories))].map(common => [common, this.fetchedMerges(common, since)]));
    this.merges = this.merges.filter(merge => {
      const made = madeBy(merge, merge.repositories.flatMap(common => seen.get(common)!));
      for (const { url, sha, at, title } of made) if (!this.known.has(url)) fresh.set(url, { url, sha, at: new Date(at).toISOString(),
        ...(title && { title: clipRunText(title, RUN_STEP_TEXT_LIMIT) }) });
      return merge.several || !made.length;
    });
    return [...fresh.values()];
  }

  /** A repository's merges, where a fetch may have brought some since it was last read. One Git fails to read is read again. */
  private fetchedMerges(common: string, since: number): PullRequestMerge[] {
    const now = Date.now(), read = this.read.get(common) ?? 0;
    if (now - read < READ_AGAIN && lastFetch(common) + FETCH_SETTLES < read) return [];
    const merges = pullRequestMergesNow(common, since);
    if (merges) this.read.set(common, now);
    return merges ?? [];
  }
}
