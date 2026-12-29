import { isAbsolute, resolve } from 'node:path';
import { RUN_SUMMARY_LIMITS as limits, type RunOutputSummary, type RunProduced, type RunSummary, type RunTest } from '@alpacawork/contract/run-summary';
import { inlineLinks } from '@alpacawork/contract/report-media';
import { runOutputSize, type RunStepEntry, type StepFingerprint, type StepGit } from '@alpacawork/contract/run';
import { object } from '../agents/adapters/output.js';
import { stepEventFingerprint } from './step-journal.js';
import { evidenceDigest, rawInputDigest, isTestCommand, shellInput, shellTargets } from './shell-evidence.js';
import { literalInvocation } from './shell-command.js';
import { mayCommit, shellPlaces } from './step-git.js';
import type { ActivityEvent } from './activity-events.js';

import { prLinks } from '../references.js';

/** A command that opens a pull request, where a command can stand: also in `$(…)`, a condition or a loop. */
const CREATES_PR = /(?:^|[\n;&|({`]|\b(?:then|do|else)\b)\s*(?:\w+=\S*\s+)*(?:timeout\s+\S+\s+)?gh\s+pr\s+create\b/g;
/** The title such a command gives, up to where its next command may begin. */
const PR_TITLE = /^(?:"(?:\\[\s\S]|[^"\\])*"|'[^']*'|\\[\s\S]|[^"'\\;&|\n])*?\s(?:--title|-t)(?:\s+|=)((?:"(?:\\[\s\S]|[^"\\])*"|'[^']*'|\\[\s\S]|[^\s"'\\;&|])+)/;
const editTools = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const bounded = (ref: string) => ref.length > 0 && ref.length <= 300 && !/[\x00-\x1f]/.test(ref);

type Evidence = {
  input?: { digest?: string; fingerprint: StepFingerprint };
  test?: { digest: string };
  /** Where a step that may commit works. */
  commitsIn?: string[];
  /** It opens a pull request, under this title where the command says one. */
  createsPr?: { title?: string };
  /** The pull requests a completed step says it opened. */
  created?: string[];
  writes?: string[];
  /** Where a command says it writes: what an edit tool names is `writes`. */
  targets?: string[];
  chars?: number;
};

/** References are detected on completed writes, with no content from the files kept. */
function fileWrites(event: ActivityEvent, cwd: string): string[] | undefined {
  if (event.dropped || !event.call) return;
  const { tool, input } = event.call;
  const data = object(input);
  const paths = tool === 'codex:file_change' && Array.isArray(data.changes)
    ? data.changes.slice(-limits.files).map(change => object(change).path)
    : editTools.has(tool) ? [data.file_path ?? data.notebook_path] : [];
  const files = [...new Set(paths.flatMap(path => typeof path === 'string' && bounded(path)
    ? [resolve(cwd, path)].filter(bounded) : []))];
  return files.length ? files : undefined;
}

export function stepEvidence(evidence: Evidence | undefined, event: ActivityEvent, cwd: string, readTests: boolean): Evidence | undefined {
  const shell = event.dropped ? undefined : shellInput(event.call, String(event.stepTool ?? event.toolName), event.input);
  const script = shell?.script;
  const known = evidence ?? {};
  if (shell && readTests && !known.input) {
    const fingerprint = stepEventFingerprint(event, script);
    const digest = rawInputDigest(event, cwd);
    if (fingerprint) known.input = { fingerprint, ...(digest && { digest }) };
  }
  if (script && readTests && !known.test && isTestCommand(script)) known.test = { digest: evidenceDigest(script) };
  const creates = script ? prCreation(script) : undefined;
  if (creates) known.createsPr = creates;
  if (shell && !known.commitsIn && mayCommit(shell.script)) known.commitsIn = shellPlaces(cwd, shell);
  if (shell && script && !known.targets) {
    const targets = shellTargets(cwd, shell as { script: string; cwd: string | null });
    if (targets.length) known.targets = targets;
  }
  const writes = fileWrites(event, cwd);
  if (writes) known.writes = writes;

  const outcome = event.outcome;
  if (event.kind === 'tool_end' && outcome) {
    const output = outcome.output, text = output?.text ?? outcome.result.text;
    known.chars = runOutputSize(text, output?.omitted);
    if (!outcome.failed && !outcome.unknown) {
      if (known.createsPr) known.created = createdIn(text);
    } else {
      delete known.created;
      delete known.writes;
    }
  }
  return Object.keys(known).length ? known : undefined;
}

/** Whether a script opens a pull request. A title only the shell can work out, or one of several, is left out. */
function prCreation(script: string): Evidence['createsPr'] {
  const [found, ...others] = script.matchAll(CREATES_PR);
  if (!found) return;
  const word = others.length ? undefined : PR_TITLE.exec(script.slice(found.index + found[0].length))?.[1];
  const title = word && literalInvocation(word)?.[0]?.trim();
  return title && bounded(title) ? { title } : {};
}

/** `gh pr create` ends with the address on a line of its own; a script may print it within other words. */
function createdIn(text: string): string[] {
  const alone = prLinks(text.split('\n').map(line => line.trim()).filter(line => /^https:\/\/github\.com\/\S+$/i.test(line)));
  const all = alone.size ? alone : prLinks([text]);
  return alone.size || all.size === 1 ? [...all].filter(bounded) : [];
}

/** `git`: what Git showed by the step's end (step-git.ts). */
export type ObservedStep = { entry: RunStepEntry; evidence?: Evidence; git?: StepGit; completed: boolean };
export const noProduced = (): RunProduced => ({ commits: [], prs: [], files: [] });
export const noOutputs = (): RunOutputSummary => ({ chars: 0, largest: [] });
export function stepTotals(steps: Iterable<ObservedStep>) {
  const outputs = noOutputs(), produced = noProduced(), files = new Map<string, number>();
  let truncated = false;
  const keep = <T>(target: T[], values: readonly T[], max: number) => {
    const available = max - target.length;
    if (values.length > available) truncated = true;
    target.push(...values.slice(0, available));
  };
  for (const { entry, evidence, git, completed } of steps) {
    const chars = entry.output?.chars ?? evidence?.chars ?? 0;
    outputs.chars += chars;
    if (chars > 0) {
      outputs.largest.push({ step: entry.n, chars });
      outputs.largest.sort((a, b) => b.chars - a.chars || a.step - b.step);
      if (outputs.largest.length > limits.largest) outputs.largest.pop();
    }
    const done = completed && entry.state === 'done';
    keep(produced.commits, (git?.commits ?? []).map(({ sha, branch }) => ({ step: entry.n, sha, branch: branch !== null && bounded(branch) ? branch : null })), limits.commits);
    keep(produced.prs, [...(done && evidence?.created || []).map(url => ({ step: entry.n, url, action: 'created' as const })),
      ...(git?.merged ?? []).map(({ url }) => ({ step: entry.n, url, action: 'merged' as const }))], limits.prs);
    if (done) {
      for (const path of evidence?.writes ?? []) {
        files.delete(path);
        files.set(path, entry.n);
        if (files.size > limits.files) files.delete(files.keys().next().value!);
      }
    }
  }
  produced.files = [...files].map(([path, step]) => ({ path, step }));
  return { outputs, produced, truncated };
}

export type TestObservation = { test: RunTest; digest: string; at: number | null };
/** Classify on the read of the step index; the journal stores a checkout for all shell steps. */
export function testObservations(steps: Iterable<ObservedStep>): TestObservation[] {
  const tests: TestObservation[] = [];
  for (const { entry, evidence, completed } of steps) {
    const candidate = evidence?.test;
    if (candidate && tests.length < limits.tests) {
      const head = entry.head;
      tests.push({ test: { step: entry.n, line: entry.fingerprint?.line ?? entry.text,
        state: completed ? entry.state === 'done' || entry.state === 'failed' ? entry.state : 'unknown' : 'unknown',
        commit: head?.commit ?? null, dirty: head?.dirty ?? null,
        ...(head && { dir: head.dir, dirSource: head.dirSource }), ...(head?.diffDigest && { diffDigest: head.diffDigest }),
        commitSource: head ? 'observed' : null },
      digest: candidate.digest, at: entry.startedAt ? Date.parse(entry.startedAt) : null });
    }
  }
  return tests;
}

export function stepRepeats(steps: Iterable<ObservedStep>): RunSummary['repeats'] {
  type Group = RunSummary['repeats']['exact'][number] & { output?: string };
  const exact = new Map<string, Group>(), approximate = new Map<string, Group>();
  for (const { entry, evidence } of steps) {
    const fingerprint = evidence?.input?.fingerprint ?? entry.fingerprint;
    const rawDigest = entry.rawDigest ?? evidence?.input?.digest;
    const { output } = entry;
    if (entry.kind !== 'command' || !fingerprint) continue;
    const add = (groups: Map<string, Group>, key: string, exactDigest?: string) => {
      const digest = output?.whole ? output.digest : undefined;
      const group = groups.get(key) ?? { fingerprint, ...(exactDigest && { rawDigest: exactDigest }),
        count: 0, steps: [], sameOutput: digest !== undefined, output: digest };
      if (group.steps.length < limits.repeats) group.steps.push(entry.n);
      group.count++;
      group.sameOutput &&= digest !== undefined && digest === group.output;
      groups.set(key, group);
    };
    if (rawDigest) add(exact, rawDigest, rawDigest);
    add(approximate, JSON.stringify(fingerprint));
  }
  const top = (groups: Map<string, Group>) => [...groups.values()].filter(group => group.count > 1)
    .sort((a, b) => b.count - a.count || a.steps[0]! - b.steps[0]!).slice(0, limits.repeats)
    .map(({ output: _output, ...group }) => group);
  return { exact: top(exact), approximate: top(approximate) };
}

export function memberBasis(tail: string): string[] {
  const line = tail.trimEnd().split(/\r?\n/).at(-1)?.trimStart();
  if (!line?.startsWith('Based on:')) return [];
  const refs = line.slice('Based on:'.length).split(';').map(value => {
    const ref = value.trim();
    const link = inlineLinks(ref).find(item => !item.image && item.at === 0);
    return link?.href.trim() ?? ref;
  });
  const valid = (ref: string) => bounded(ref) && (isAbsolute(ref) || /^R\d+$/.test(ref) ||
    /^(?:\.\.?\/|~\/|[\p{L}\p{N}_.-]+\/|https?:\/\/\S+$)/u.test(ref) || /^[^\/<>:]+\.[\p{L}\p{N}]+$/u.test(ref));
  return [...new Set(refs.filter(valid))].slice(0, limits.basis);
}
