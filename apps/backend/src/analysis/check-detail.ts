import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { perAcceptedTask, type AnalysisTasksCheckView, type AnalysisTasksInput, type AnalysisHead } from '@alpacawork/contract/analysis';
import type { Tally } from '../agents/adapters/tally.js';
import { activeCheck, countedVerdicts, subjectComparisons, summarizeChecks, type AcceptedCheck } from './check-metrics.js';
import { accumulatorAt, fraction } from './daily-metrics.js';
import type { FactLaunch } from './facts.js';
import { pageBytes, pageOf } from './paging.js';
import type { Slices } from './slices.js';
import { attribution, type TurnIndex } from './turns.js';
import { canonicalUsageIdentity, tallyGroups } from './usage-axes.js';
import { launchTotals } from './operation-metrics.js';

type Detail = AnalysisTasksCheckView;
type Verdict = ReturnType<typeof countedVerdicts>[number];
type Model = Detail['initialModels'][number]['identity'];
type Step = Detail['topModelSequences'][number]['sequence'][number];
type Comparison = Detail['comparisons']['rows'][number];

function convergenceOf(groups: Iterable<Verdict[]>) {
  const counts = { firstOk: 0, oneNgThenOk: 0, multipleNgThenOk: 0, endedNg: 0 };
  for (const group of groups) {
    if (group.at(-1)!.event.kind === 'ng') counts.endedNg++;
    else {
      const ngs = group.filter(({ event }) => event.kind === 'ng').length;
      counts[ngs === 0 ? 'firstOk' : ngs === 1 ? 'oneNgThenOk' : 'multipleNgThenOk']++;
    }
  }
  return counts;
}

export async function checkDetail(head: AnalysisHead, input: AnalysisTasksInput, items: readonly AcceptedCheck[],
  index: TurnIndex, models: ReadonlyMap<string, string>, tallies: ReadonlyMap<string, Tally>, slices: Slices): Promise<Detail> {
  const { rows: checks } = await summarizeChecks(items, 'firstNg', slices);
  const check = checks[0];
  if (!check) throw new Problem(PROBLEM_CODE.notFound, 'Check does not exist in the selected first-acceptance cohort');
  const wantedRuns = new Set<string>();
  for (const item of items) {
    for (const { event } of item.verdicts) if (event.run) wantedRuns.add(event.run);
    if (slices.due) await slices.pause();
  }
  const byRun = new Map<string, TurnIndex['runs'][number]>();
  for (const linked of index.runs) {
    if (wantedRuns.has(linked.run.id)) byRun.set(linked.run.id, linked);
    if (slices.due) await slices.pause();
  }
  const modelOf = (verdict: Verdict): Model => {
    const run = verdict.event.run && byRun.get(verdict.event.run)?.run;
    if (!run) return null;
    const { name: model, effort } = canonicalUsageIdentity(run, models);
    return { model, effort };
  };
  const initial = new Map<string, { identity: Model; judged: number; ok: number }>();
  const sequences = new Map<string, { sequence: Step[]; items: number }>();
  const skills = new Map<string, number>();
  const runIds = new Set<string>(), tasks = new Set<string>(), comparisons: Comparison[] = [];
  const costRuns = new Map<string, FactLaunch>(), overlapping = new Set<string>(), involvedTurns = new Set<string>();
  const counts = { assigned: 0, merged: 0, unknown: 0 };
  const convergenceGroups: Verdict[][] = [];
  let calls = 0, intervals = 0, recordedRuns = 0;

  for (const item of items) {
    if (slices.due) await slices.pause();
    if (!activeCheck(item)) continue;
    const verdicts = countedVerdicts(item);
    if (!verdicts.length) continue;
    tasks.add(item.task);
    calls += verdicts.length;
    const identity = modelOf(verdicts[0]!);
    const first = accumulatorAt(initial, JSON.stringify(identity), () => ({ identity, judged: 0, ok: 0 }));
    first.judged++;
    first.ok += Number(verdicts[0]!.event.kind === 'ok');
    const sequence = verdicts.map((verdict): Step => ({ identity: modelOf(verdict), verdict: verdict.event.kind }));
    accumulatorAt(sequences, JSON.stringify(sequence), () => ({ sequence, items: 0 })).items++;
    const turns = new Map<string, Verdict[]>();
    for (let i = 0; i < verdicts.length; i++) {
      const verdict = verdicts[i]!, { event } = verdict;
      const link = event.run ? byRun.get(event.run)?.link : undefined;
      const status = link ? attribution(link) : 'unknown';
      counts[status]++;
      if (status === 'assigned') {
        const origin = link!.origins[0]!;
        involvedTurns.add(origin);
        accumulatorAt(turns, origin, () => []).push(verdict);
      }
      if (event.run && !runIds.has(event.run)) {
        runIds.add(event.run);
        const tally = tallies.get(event.run);
        if (tally && tally.state !== 'unsupported') {
          recordedRuns++;
          for (const { name } of tallyGroups(tally, 'skill')) skills.set(name, (skills.get(name) ?? 0) + 1);
        }
      }
      const next = verdicts[i + 1]?.event;
      if (event.kind === 'ng' && next) {
        const from = Date.parse(event.at), to = Date.parse(next.at);
        intervals++;
        for (const run of item.unit.launches) {
          if (run.task === item.task) {
            if (run.started > from && run.started <= to) costRuns.set(run.id, run);
            if (run.started <= from && (run.ended ?? Infinity) > from) overlapping.add(run.id);
          }
          if (slices.due) await slices.pause();
        }
      }
    }
    for (const group of turns.values()) convergenceGroups.push(group);
    comparisons.push(...subjectComparisons(item));
  }
  const usage = launchTotals(costRuns.values(), 0);
  const initialModels = [...initial.values()].map(row => ({ ...row, okRate: perAcceptedTask(row.ok, row.judged) }))
    .sort((a, b) => b.judged - a.judged || JSON.stringify(a.identity).localeCompare(JSON.stringify(b.identity)));
  const topModelSequences = [...sequences].sort(([keyA, a], [keyB, b]) => b.items - a.items || keyA.localeCompare(keyB))
    .slice(0, 10).map(([, value]) => value);
  const skillRows = [...skills].map(([name, runs]) => ({ name, runs }))
    .sort((a, b) => b.runs - a.runs || a.name.localeCompare(b.name)).slice(0, 10);
  comparisons.sort((a, b) => b.event - a.event);
  const page = pageOf(comparisons, ['check', head.project, head.timeZone, head.period, check.key, comparisons.map(row => row.event)],
    input.cursor, input.limit ?? 10, { fits: pageBytes(row => row) });
  return { head, check,
    calls: { perTurn: fraction(counts.assigned, involvedTurns.size), perTask: fraction(calls, tasks.size), attribution: counts },
    convergence: convergenceOf(convergenceGroups),
    followUp: { intervals, runMs: fraction(usage.runMs, intervals), tokens: fraction(usage.tokens, intervals),
      overlappingRuns: overlapping.size,
      parallelWorkIncluded: true, measuredRuns: usage.measured, tokensUnknownRuns: usage.tokensUnknown + usage.live,
      timeUnknownRuns: [...costRuns.values()].filter(run => run.ended === null).length },
    initialModels, topModelSequences, skills: { runs: runIds.size, recordedRuns, rows: skillRows },
    comparisons: page,
  };
}
