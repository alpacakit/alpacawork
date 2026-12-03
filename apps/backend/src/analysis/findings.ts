/**
 * Findings: places in a task's timeline worth a look, each found by one fixed rule with its threshold and the records it
 * stands on. The rule set is experimental: rule IDs are kept (a changed rule gets a new ID), thresholds may move once
 * real tasks have shown how often each rule is wrong.
 */
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import type { AnalysisEvidence, AnalysisFindingRule } from '@alpacawork/contract/analysis';
import { analysisFindingRules, analysisRunFindingRules } from '@alpacawork/contract/analysis';
import { isRequestLog, needsCause, type TakenReason } from '@alpacawork/raw';
import { questionsOf } from '@alpacawork/raw/questions';
import { decisionEntries } from '../control/recorded-verdicts.js';
import { median, prLinks, questionKind, taskOutcome, userQuestions } from './rules.js';
import { callContext, splitRunOf, stepContent, stepMayWrite, stepTime, type SplitRun } from './work-split.js';
import { iso, queueInterval, segments, unionMs, type Interval, type TraceRecords, type TraceRun, type TraceStep } from './timeline.js';

export type Threshold = { value: number; unit: 'minutes' | 'count' | 'chars' | 'tokens' | 'percent' };
/** The default threshold of each rule; null for a rule that finds every case. */
export const DEFAULT_THRESHOLDS: Readonly<Record<AnalysisFindingRule, Threshold | null>> = {
  'long-wait': { value: 30, unit: 'minutes' },
  'repeated-question': { value: 3, unit: 'count' },
  'long-step': { value: 5, unit: 'minutes' },
  'limit-hit': null,
  'repeated-failure': { value: 3, unit: 'count' },
  'same-result': { value: 2, unit: 'count' },
  'fan-out': { value: 20, unit: 'count' },
  'queue-wait': { value: 5, unit: 'minutes' },
  'failed-run': null,
  rework: null,
  'large-output': { value: 40_000, unit: 'chars' },
  'same-test-same-commit': { value: 2, unit: 'count' },
  idle: { value: 15, unit: 'minutes' },
  'context-heavy': { value: 20_000_000, unit: 'tokens' },
  'read-heavy': { value: 60, unit: 'percent' },
};
/** Rules that read step times: with no Run of the scope holding them, they cannot find anything and say so. */
export const STEP_RULES: ReadonlySet<AnalysisFindingRule> = new Set(['long-step', 'repeated-failure', 'same-result', 'fan-out', 'read-heavy']);
/** A finding of many steps names the first few; `count` says how many there were. */
const EVIDENCE_STEPS = 10;

/** A long step is also one this many times its fingerprint's median, and at least LONG_STEP_FLOOR_MS. */
const LONG_STEP_FACTOR = 3, LONG_STEP_FLOOR_MS = 30_000;
const MINUTE = 60_000;
/** A Run is judged read-heavy only on at least this much step time. */
const READ_HEAVY_FLOOR_MS = 10 * MINUTE;

export type Found = { rule: AnalysisFindingRule; anchor: string; at: number; durationMs: number; lane: string | null;
  count: number | null; source: 'recorded' | 'inferred'; evidence: AnalysisEvidence[]; taken?: TakenReason };

const taskLane = (task: string) => `task:${task}`;
const agentLane = (run: Pick<TraceRun, 'placement'>) => `agent:${run.placement}`;
const limitOf = (threshold: Threshold | null) => threshold === null ? 0 : threshold.unit === 'minutes' ? threshold.value * MINUTE : threshold.value;

/** `rule=value` options over the defaults; a rule without a threshold refuses one. */
export function thresholdsOf(options: readonly string[] = []): Record<AnalysisFindingRule, Threshold | null> {
  const result = { ...DEFAULT_THRESHOLDS };
  for (const option of options) {
    const [rule, value] = option.split('=') as [AnalysisFindingRule, string];
    const base = DEFAULT_THRESHOLDS[rule];
    if (!base) throw new Problem(PROBLEM_CODE.invalidInput, `Rule ${rule} finds every case and takes no threshold`);
    result[rule] = { value: Number(value), unit: base.unit };
  }
  return result;
}

/**
 * What a question asks about, so asking it again reads as the same question whatever its wording (design: the same pull
 * request, or the same set of choices): the pull requests it names, with their repository when a link gives one, else
 * the first word (label) of each choice. A question naming no pull request and offering no choices has no topic.
 */
export function questionTopic(decide: readonly Record<string, unknown>[]): string[] {
  const text = JSON.stringify(decide);
  const prs = new Set([...prLinks([text])].map(link => link.replace(/^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\//, '$1/$2#')));
  // A bare `#5` names a pull request only when no link says which repository: it joins only other bare ones.
  if (!prs.size) for (const match of text.matchAll(/\bPR\s*#(\d+)/gi)) prs.add(`#${match[1]}`);
  if (prs.size) return [...prs].sort().map(pr => `pr:${pr}`);
  const choices = decide.flatMap(item => Array.isArray(item.decide_choices) ? item.decide_choices : [])
    .map(choice => String((choice as Record<string, unknown>).decide_choice ?? '').trim().split(/\s+/)[0] ?? '').filter(Boolean);
  return choices.length ? [`choices:${JSON.stringify(choices.sort())}`] : [];
}

/** Questions on one topic: those sharing a topic key (directly or through another); one without a topic stands alone. */
export function sameTopics<T>(items: readonly T[], topic: (item: T) => string[]): T[][] {
  const owner = items.map((_, index) => index);
  const find = (index: number): number => owner[index] === index ? index : owner[index] = find(owner[index]!);
  const first = new Map<string, number>();
  items.forEach((item, index) => {
    for (const key of topic(item)) {
      const seen = first.get(key);
      if (seen === undefined) first.set(key, index); else owner[find(index)] = find(seen);
    }
  });
  const groups = new Map<number, T[]>();
  items.forEach((item, index) => { const root = find(index); groups.set(root, [...groups.get(root) ?? [], item]); });
  return [...groups.values()];
}

/** A log record as evidence, with its first line: an instruction's words, or the record's title. */
function logEvidence(records: TraceRecords, task: string, id: string): AnalysisEvidence {
  const entry = records.tasks.find(item => item.id === task)?.log.find(record => record.id === id);
  return { log: id, task, firstLine: records.requests.get(id)?.firstLine ?? entry?.title ?? null };
}
const stepEvidence = (run: TraceRun, steps: readonly TraceStep[]) => steps.slice(0, EVIDENCE_STEPS).map(step => ({ run: run.id, step: step.n }));

const stepMs = (step: TraceStep, run: TraceRun, end: number) => (step.to ?? run.ended ?? end) - step.from!;
const timedTopSteps = (run: TraceRun) => (run.steps ?? []).filter(step => step.inside === null && step.from !== null);

type Rule = (records: TraceRecords, window: Interval, threshold: Threshold | null) => Found[];

const rules: Record<AnalysisFindingRule, Rule> = {
  /** A question open while no AI of the scope ran: the time it waited with nothing else going on. */
  'long-wait': (records, window, threshold) => {
    const busy = records.runs.flatMap(run => run.started === null || run.state === 'joined' ? [] : [{ from: run.started, to: run.ended ?? window.to }]);
    return records.tasks.flatMap(task => questionsOf(task.log).flatMap(({ asked, closing }) => {
      const open = { from: Date.parse(asked.at), to: closing ? Date.parse(closing.at) : window.to };
      const length = unionMs([open], window);
      const still = length - unionMs(busy.flatMap(run => { const from = Math.max(run.from, open.from), to = Math.min(run.to, open.to); return from < to ? [{ from, to }] : []; }), window);
      return still >= limitOf(threshold) && still > 0 ? [{ rule: 'long-wait', anchor: asked.id, at: open.from, durationMs: still,
        lane: taskLane(task.id), count: null, source: 'recorded', evidence: [{ question: asked.id, task: task.id }] } satisfies Found] : [];
    }));
  },
  /** The same decision asked again and again in one task (questionTopic). */
  'repeated-question': (records, window, threshold) => records.tasks.flatMap(task => {
    const groups = sameTopics(questionsOf(task.log), ({ asked }) => questionTopic(asked.decide as Record<string, unknown>[]));
    return groups.filter(group => group.length >= limitOf(threshold)).map(group => ({
      rule: 'repeated-question' as const, anchor: group[0]!.asked.id, at: Date.parse(group[0]!.asked.at),
      durationMs: unionMs(group.map(({ asked, closing }) => ({ from: Date.parse(asked.at), to: closing ? Date.parse(closing.at) : window.to })), window),
      lane: taskLane(task.id), count: group.length, source: 'recorded' as const,
      evidence: group.map(({ asked }) => ({ question: asked.id, task: task.id })) }));
  }),
  /**
   * A step at least the threshold long, or LONG_STEP_FACTOR times the median of the steps with its fingerprint (at
   * least LONG_STEP_FLOOR_MS). A step that ran a sub-agent is judged by the sub-agent's own steps.
   */
  'long-step': (records, window, threshold) => {
    const timed = records.runs.flatMap(run => (run.steps ?? []).filter(step => step.from !== null && step.subagentSteps === 0)
      .map(step => ({ run, step, ms: stepMs(step, run, window.to) })));
    const byPrint = new Map<string, number[]>();
    for (const { step, ms } of timed) if (step.fingerprint) byPrint.set(step.fingerprint, [...byPrint.get(step.fingerprint) ?? [], ms]);
    return timed.filter(({ step, ms }) => {
      const same = step.fingerprint ? byPrint.get(step.fingerprint)! : [];
      return ms >= limitOf(threshold) || same.length >= 3 && ms >= LONG_STEP_FLOOR_MS && ms >= LONG_STEP_FACTOR * median(same)!;
    }).map(({ run, step, ms }) => ({ rule: 'long-step', anchor: `${run.id}.${step.n}`, at: step.from!, durationMs: ms,
      lane: agentLane(run), count: null, source: 'recorded', evidence: [{ run: run.id, step: step.n }] }));
  },
  /** A command the Run's manager stopped at the command time limit, with the step it stopped when the journal has it. */
  'limit-hit': records => records.runs.flatMap(run => run.stopped.map((stop, index) => {
    const step = timedTopSteps(run).find(item => item.from! <= stop.at && stop.at <= (item.to ?? Infinity));
    return { rule: 'limit-hit' as const, anchor: `${run.id}.${index}`, at: stop.at - stop.seconds * 1000, durationMs: stop.seconds * 1000,
      lane: agentLane(run), count: null, source: 'recorded' as const,
      evidence: [step ? { run: run.id, step: step.n } : { run: run.id }] };
  })),
  /**
   * The same failure again and again: a command of one fingerprint failing with the same whole output at least the
   * threshold times in a row (writes between allowed; a success ends the row; a cut output compares with nothing). A command repeated successfully with the same output
   * is same-result; one whose output changes (a status check, tests after a fix) is no finding.
   */
  'repeated-failure': (records, window, threshold) => records.runs.flatMap(run => {
    const found: Found[] = [], rows = new Map<string, TraceStep[]>();
    const flush = (row: TraceStep[] | undefined) => {
      if (!row || row.length < limitOf(threshold)) return;
      found.push({ rule: 'repeated-failure', anchor: `${run.id}.${row[0]!.n}`, at: row[0]!.from!,
        durationMs: row.reduce((sum, step) => sum + stepMs(step, run, window.to), 0), lane: agentLane(run), count: row.length,
        source: 'recorded', evidence: stepEvidence(run, row) });
    };
    for (const step of timedTopSteps(run)) {
      if (step.kind !== 'command' || !step.fingerprint) continue;
      const row = rows.get(step.fingerprint);
      if (step.state !== 'failed') { flush(row); rows.delete(step.fingerprint); continue; }
      if (row && step.output !== null && row.at(-1)!.output === step.output) row.push(step);
      else { flush(row); rows.set(step.fingerprint, [step]); }
    }
    for (const row of rows.values()) flush(row);
    return found;
  }),
  /**
   * The same read again with the same answer (design: the redundant re-read): a step known to have succeeded, shell
   * commands included, with one fingerprint and the same whole output at least the threshold times in one Run, and no
   * write between (writes). The later reads learned nothing.
   */
  'same-result': (records, window, threshold) => records.runs.flatMap(run => {
    const groups = new Map<string, TraceStep[]>(), found: Found[] = [];
    const flush = () => {
      for (const group of groups.values()) if (group.length >= limitOf(threshold))
        found.push({ rule: 'same-result', anchor: `${run.id}.${group[0]!.n}`, at: group[0]!.from!,
          durationMs: group.reduce((sum, step) => sum + stepMs(step, run, window.to), 0), lane: agentLane(run), count: group.length,
          source: 'recorded', evidence: stepEvidence(run, group) });
      groups.clear();
    };
    for (const step of timedTopSteps(run)) {
      if (stepMayWrite(step)) { flush(); continue; }
      // Only a step known to have succeeded, with the whole of its output kept, compares.
      if (step.state !== 'done' || !step.fingerprint || step.output === null) continue;
      const key = `${step.fingerprint}\u0000${step.output}`;
      groups.set(key, [...groups.get(key) ?? [], step]);
    }
    flush();
    return found;
  }),
  /**
   * One by one where one read could do: steps of one fingerprint (the same command or read with its paths, IDs and
   * numbers replaced) with differing arguments, at least the threshold times in one Run. A sign the reader lacks a filter.
   */
  'fan-out': (records, window, threshold) => records.runs.flatMap(run => {
    const groups = new Map<string, TraceStep[]>();
    for (const step of timedTopSteps(run))
      if (step.kind !== 'edit' && step.fingerprint) groups.set(step.fingerprint, [...groups.get(step.fingerprint) ?? [], step]);
    return [...groups.values()].filter(group => group.length >= limitOf(threshold) && new Set(group.map(step => step.line)).size > 1)
      .map(group => ({ rule: 'fan-out' as const, anchor: `${run.id}.${group[0]!.n}`, at: group[0]!.from!,
        durationMs: group.reduce((sum, step) => sum + stepMs(step, run, window.to), 0), lane: agentLane(run), count: group.length,
        source: 'recorded' as const, evidence: stepEvidence(run, group) }));
  }),
  /** A Run that waited in the queue at least the threshold before it started. */
  'queue-wait': (records, window, threshold) => records.runs.flatMap(run => {
    const interval = queueInterval(run, window.to);
    const ms = interval ? interval.to - interval.from : 0;
    return ms >= limitOf(threshold) && ms > 0 ? [{ rule: 'queue-wait' as const, anchor: run.id, at: run.created, durationMs: ms,
      lane: agentLane(run), count: null, source: 'recorded' as const, evidence: [{ run: run.id }] }] : [];
  }),
  /** A Run that failed or was stopped, with the Run that took its place when there is one. */
  'failed-run': (records, window) => records.runs.filter(run => run.state === 'failed' || run.state === 'cancelled').map(run => ({
    rule: 'failed-run' as const, anchor: run.id, at: run.started ?? run.created,
    durationMs: (run.ended ?? window.to) - (run.started ?? run.created), lane: agentLane(run), count: null, source: 'recorded' as const,
    evidence: [{ run: run.id }, ...run.supersededBy ? [{ run: run.supersededBy }] : []] })),
  /**
   * Work done again, by the counts' rule (rules.ts taskOutcome, as `analysis task` counts sendBacks,
   * instructionsAtReview and instructionsAfterAccept): a result sent back, an instruction at review or after acceptance,
   * and an instruction given in place of answering a question asking to take a result. Its time runs until the task the
   * record is on next puts a result to the user (waits for review, or asks to take it) or is done.
   */
  'large-output': (records, _window, threshold) => records.runs.flatMap(run => largeOutput(run, threshold)),
  'same-test-same-commit': (records, _window, threshold) => {
    const groups = new Map<string, Map<string, { run: TraceRun; step: number; at: number; timed: boolean }>>();
    for (const run of records.runs) {
      if (run.started === null) continue;
      for (const { test, at, digest } of run.summary.tests) {
        const knownDirectory = test.dirSource === 'tool' || test.dirSource === 'command';
        if (!knownDirectory || test.commitSource !== 'observed' || !test.commit || test.state === 'unknown' ||
            test.dirty === null || (test.dirty && !test.diffDigest)) continue;
        const key = JSON.stringify([digest, test.commit, test.diffDigest ?? null]);
        const group = groups.get(key) ?? new Map();
        if (!group.has(run.id)) group.set(run.id, { run, step: test.step, at: at ?? run.started, timed: at !== null });
        groups.set(key, group);
      }
    }
    return [...groups.values()].filter(group => group.size >= Math.max(2, limitOf(threshold))).map(group => {
      const matches = [...group.values()].sort((a, b) => a.at - b.at), first = matches[0]!;
      return { rule: 'same-test-same-commit', anchor: `${first.run.id}.${first.step}`, at: first.at, durationMs: 0,
        lane: agentLane(first.run), count: group.size, source: first.timed ? 'recorded' : 'inferred',
        evidence: matches.slice(0, EVIDENCE_STEPS).map(({ run, step }) => ({ run: run.id, step })) };
    });
  },
  rework: (records, window) => {
    const [root, ...below] = records.tasks, own = userQuestions(root!.log);
    const questions = [...own, ...below.flatMap(task => userQuestions(task.log))];
    const outcome = taskOutcome(root!.log, records.rootState, iso(root!.created), questions);
    const replaced = new Map(records.tasks.flatMap(task => userQuestions(task.log)
      .filter(question => question.accept && question.replacedBy !== null).map(question => [question.replacedBy!, { question: question.id, task: task.id }])));
    const explicit = new Map(records.tasks.flatMap(task => {
      return decisionEntries(task.log).map(decision => [decision.entry.id, { task, ...decision }] as const);
    }));
    const runById = new Map(records.runs.map(run => [run.id, run]));
    const runByRequest = new Map(records.runs.filter(run => !run.supersededBy && run.state !== 'joined').map(run => [run.request, run]));
    const classified = [...explicit].flatMap(([id, { task, entry, fact, taken, answer }]): Found[] => {
      if (!needsCause(taken.code)) return [];
      const { subjectRequest } = fact;
      const witness = fact.subjectRun ?? (subjectRequest === null ? null : records.requests.get(subjectRequest)?.resultRun);
      const judged = witness ? runById.get(witness) : subjectRequest === null ? undefined : runByRequest.get(subjectRequest);
      const resumed = records.answerRuns?.get(entry.id);
      const followUp = answer ? resumed && runById.get(resumed) : isRequestLog(entry.kind) ? runByRequest.get(entry.id) : undefined;
      const instruction = isRequestLog(entry.kind) ? records.requests.get(entry.id) : undefined;
      const at = Date.parse(entry.at);
      return [{ rule: 'rework', anchor: id, at, durationMs: followUp ? Math.max(0, (followUp.ended ?? window.to) - at) : 0,
        lane: taskLane(task.id), count: null, source: 'recorded', taken,
        evidence: [{ log: entry.id, task: task.id, firstLine: instruction?.firstLine ?? answer?.question.title ?? entry.title },
          ...(judged ? [{ run: judged.id }] : [])] }];
    });
    return [...classified, ...outcome.rework.flatMap(({ id }) => {
      if (explicit.has(id)) return [];
      const task = records.tasks.find(item => item.log.some(entry => entry.id === id));
      if (!task) return [];
      const index = task.log.findIndex(entry => entry.id === id), at = Date.parse(task.log[index]!.at), question = replaced.get(id);
      // It runs until the task next puts a result to the user (a submit for review, or a question asking to take it) or is done.
      const next = task.log.slice(index + 1).find(later => later.toState === 'waiting' || later.toState === 'done' ||
        later.stage?.baseState === 'waiting' || later.stage?.baseState === 'done' ||
        later.kind === 'asked' && later.askedTo === null && questionKind(later.decide ?? []).accept);
      return [{ rule: 'rework' as const, anchor: id, at, durationMs: Math.max(0, (next ? Date.parse(next.at) : window.to) - at),
        lane: taskLane(task.id), count: null, source: 'recorded' as const,
        evidence: [logEvidence(records, task.id, id), ...question ? [question] : []] }];
    })];
  },
  'context-heavy': (records, _window, threshold) => records.runs.flatMap(run => contextHeavy(run, threshold, callContext(run.usage?.evidence ?? null))),
  'read-heavy': (records, _window, threshold) => records.runs.flatMap(run => readHeavy(run, threshold)),
  /** A stretch at least the threshold long when nothing ran, nothing waited in the queue and no question or review was open. */
  idle: (records, window, threshold) => segments(records, window).filter(part => part.key === 'idle' && part.to - part.from >= limitOf(threshold))
    .map(part => ({ rule: 'idle' as const, anchor: iso(part.from), at: part.from, durationMs: part.to - part.from,
      lane: taskLane(records.root), count: null, source: 'recorded' as const, evidence: [idleEvidence(records, part.from)] })),
};

function outputFacts(run: TraceRun) {
  if (run.started === null || !['complete', 'partial'].includes(run.summary.state)) return [];
  const entries = run.steps?.map(step => ({ step: step.n, at: step.to ?? step.from, chars: step.outputChars ?? 0 })) ??
    run.summary.outputs.largest.map(item => ({ ...item, at: null }));
  return entries.map(item => ({ ...item, inferred: item.at === null, at: item.at ?? run.started! }));
}

function outputFinding(run: RunLocation, item: ReturnType<typeof outputFacts>[number]): Found {
  return { rule: 'large-output', anchor: `${run.id}.${item.step}`, at: item.at, durationMs: 0,
    lane: agentLane(run), count: item.chars, source: item.inferred ? 'inferred' : 'recorded',
    evidence: [{ run: run.id, step: item.step }] };
}

function largeOutput(run: TraceRun, threshold: Threshold | null): Found[] {
  return outputFacts(run).filter(item => item.chars >= limitOf(threshold)).map(item => outputFinding(run, item));
}

export function isContextHeavy({ measuredCalls, tokens }: ReturnType<typeof callContext>,
  threshold = DEFAULT_THRESHOLDS['context-heavy']) {
  return measuredCalls > 0 && tokens >= limitOf(threshold);
}

export function isReadHeavy({ total, read }: ReturnType<typeof stepTime>, threshold = DEFAULT_THRESHOLDS['read-heavy']) {
  return total >= READ_HEAVY_FLOOR_MS && read * 100 >= total * limitOf(threshold);
}

type RunLocation = Pick<TraceRun, 'id' | 'placement'>;
type ContextRun = RunLocation & Pick<TraceRun, 'workSpan'>;

function contextHeavy(run: ContextRun, threshold: Threshold | null, context: ReturnType<typeof callContext>): Found[] {
  if (!run.workSpan) return [];
  const { from, to } = run.workSpan;
  return isContextHeavy(context, threshold) ? [{ rule: 'context-heavy', anchor: run.id,
    at: from, durationMs: to - from, lane: agentLane(run), count: context.calls, source: 'recorded', evidence: [{ run: run.id }] }] : [];
}

function readHeavy(run: TraceRun, threshold: Threshold | null): Found[] {
  const split = splitRunOf(run, []);
  if (!split?.steps) return [];
  const time = stepTime(split);
  if (!isReadHeavy(time, threshold)) return [];
  return [readingFinding(run, split, time.read)];
}

function readingFinding(run: TraceRun, split: SplitRun, read: number): Found {
  const tests = new Set(run.summary.tests.map(({ test }) => test.step));
  const steps = timedTopSteps(run).filter(step => stepContent(step, tests) === 'read');
  return { rule: 'read-heavy', anchor: run.id, at: split.from, durationMs: read, lane: agentLane(run),
    count: null, source: 'recorded', evidence: steps.length ? stepEvidence(run, steps) : [{ run: run.id }] };
}

/** Measurements independent of the thresholds on a particular scope read. */
export function measureRunFindings(run: TraceRun, split: SplitRun | null,
  time: ReturnType<typeof stepTime>, context: ReturnType<typeof callContext>) {
  const lines = new Map(run.stepRecords?.map(step => [step.n, step.line]));
  const preview = (step: number | undefined) => step === undefined ? null : lines.get(step) ?? null;
  const reading = split?.steps && isReadHeavy(time, null) ? readingFinding(run, split, time.read) : null;
  const first = reading?.evidence[0];
  return { id: run.id, placement: run.placement, workSpan: run.workSpan, timed: run.steps !== null, context, time,
    reading: reading && { finding: reading, line: first && 'run' in first ? preview(first.step) : null },
    outputs: outputFacts(run).map(item => ({ ...item, line: preview(item.step) })) };
}

export function runFindings(run: ReturnType<typeof measureRunFindings>, chosen: readonly (typeof analysisRunFindingRules)[number][],
  thresholds: ReturnType<typeof thresholdsOf>): { finding: Found; line: string | null }[] {
  return chosen.flatMap(rule => {
    switch (rule) {
      case 'large-output': return run.outputs.filter(item => item.chars >= limitOf(thresholds[rule]))
        .map(item => ({ finding: outputFinding(run, item), line: item.line }));
      case 'context-heavy': return contextHeavy(run, thresholds[rule], run.context).map(finding => ({ finding, line: null }));
      case 'read-heavy': return run.reading && isReadHeavy(run.time, thresholds[rule]) ? [run.reading] : [];
    }
  });
}

export const compareFindings = (a: Found, b: Found) =>
  b.durationMs - a.durationMs || a.at - b.at || a.anchor.localeCompare(b.anchor);

/** The last record before an idle stretch: what the task or those under it did just before nothing went on. */
function idleEvidence(records: TraceRecords, at: number): AnalysisEvidence {
  let last: { task: string; id: string } | null = null, time = -Infinity;
  for (const task of records.tasks) for (const entry of task.log) {
    const when = Date.parse(entry.at);
    if (when <= at && when >= time) { time = when; last = { task: task.id, id: entry.id }; }
  }
  return last ? logEvidence(records, last.task, last.id) : { log: `created:${records.root}`, task: records.root, firstLine: null };
}

/** The findings of the chosen rules inside the window (those that started there), the longest first. */
export function findFindings(records: TraceRecords, window: Interval, chosen: readonly AnalysisFindingRule[],
  thresholds: Record<AnalysisFindingRule, Threshold | null>): Found[] {
  return chosen.flatMap(rule => rules[rule](records, window, thresholds[rule]))
    .filter(found => found.at >= window.from && found.at <= window.to)
    .sort(compareFindings);
}

export const allRules = analysisFindingRules;
