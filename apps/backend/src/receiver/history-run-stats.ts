import { launchModelAndEffort } from '@alpacawork/contract/agent-adapters';
import { createHash } from 'node:crypto';
import { requestHeading, RESULT_HEAD_LENGTH, runningSinceOf, runUsage, runUsageSource, sumRunUsage, type FiguresVersions, type RunContribution, type RunId, type TaskRunStats, type ReadRunRecord } from '@alpacawork/contract';
import type { RecordsReader, TaskBundle } from './projection-contract.js';
import { subtreeOf } from './task-tree.js';
import { finishRecordsAsync, type RecordWork } from './record-work.js';
import { resultHeadOf } from './workspace-records.js';
import { countUses, rankedUses, type RunTallyCache } from './history-turn-tallies.js';
import { excerpt, historyRequestLength, reportWords } from './history-turn-words.js';
import { runMark, tokenTotal } from './history-turn-work.js';

const versionParts = new Set(['runs'] as const);
const statsParts = new Set(['runs', 'requests'] as const);
const readStats = (records: RecordsReader, id: string) => records.recordParts(id, statsParts);

/** Canonical launched-Run membership shared with task usage totals and analysis views. */
const contributionOf = (run: ReadRunRecord) => runUsage(runUsageSource(run));
const countedOf = new WeakMap<TaskBundle['runs'], { mark: string; tallyRuns: RunId[] }>();
function countedRuns(records: TaskBundle['runs']) {
  let held = countedOf.get(records);
  if (!held) {
    const runs: ReadRunRecord[] = [];
    const tallyRuns: RunId[] = [];
    for (const run of records) {
      const usage = contributionOf(run);
      if (!usage) continue;
      runs.push(run);
      if (!usage.live) tallyRuns.push(run.id);
    }
    held = { mark: createHash('sha256').update(runs.map(runMark).join('\n')).digest('base64url'), tallyRuns };
    countedOf.set(records, held);
  }
  return held;
}

/** Yield through every Task in the canonical subtree (`subtreeOf`) so figures match tree aggregates. */
function* statsSubtreeSteps<T>(records: RecordsReader, task: string, read: (records: RecordsReader, id: string) => T | undefined): RecordWork<T[]> {
  const family: T[] = [];
  for (const id of subtreeOf(id => records.summary(id), id => records.children(id), task)) {
    yield;
    const item = read(records, id);
    if (item !== undefined) family.push(item);
  }
  return family;
}

/** Changes whenever what `task/run-stats` answers may have, for the Task alone and with every Task under it. */
export function* runStatsVersionSteps(records: RecordsReader, task: string, generation: string): RecordWork<FiguresVersions> {
  const family = yield* statsSubtreeSteps(records, task, (reader, id) => {
    const bundle = reader.recordParts(id, versionParts);
    return bundle && { id, ...countedRuns(bundle.runs) };
  });
  const hash = createHash('sha256').update(generation);
  let self = hash.copy().digest('base64url');
  for (const { id, mark, tallyRuns } of family) {
    yield;
    hash.update(`\n${id} ${mark} ${tallyRuns.filter(run => records.tallyReady?.(run)).join()}`);
    if (id === task) self = hash.copy().digest('base64url');
  }
  return { self, subtree: hash.digest('base64url') };
}

export async function historyRunStats(records: RecordsReader, task: string, scope: 'self' | 'subtree', cache: RunTallyCache): Promise<TaskRunStats> {
  const own = scope === 'self' ? readStats(records, task) : undefined;
  const family = scope === 'subtree' ? await finishRecordsAsync(statsSubtreeSteps(records, task, readStats)) : own ? [own] : [];
  type Group = {
    model: Omit<TaskRunStats['models'][number], 'runs' | 'ms' | 'runningSince' | 'output' | 'tokens' | 'words'>;
    contributions: RunContribution[];
    words: { at: string; text: string }[];
  };
  const groups = new Map<string, Group>();
  const contributions: RunContribution[] = [];
  const tallyTarget: ReadRunRecord[] = [];
  type ActiveRun = {
    run: ReadRunRecord;
    usage: RunContribution;
    head: string | null;
    hasRequest: boolean;
  };
  const active: ActiveRun[] = [];
  const needBodies = new Set<string>();
  for (const bundle of family) {
    const requestIds = new Set(bundle.requests.map(request => request.id));
    for (const run of bundle.runs) {
      const usage = contributionOf(run);
      if (!usage) continue;
      const head = resultHeadOf(run);
      const hasRequest = requestIds.has(run.requestId);
      if (!(run.role === 'owner' && head !== null) && hasRequest) needBodies.add(run.requestId);
      active.push({ run, usage, head, hasRequest });
    }
  }
  const bodies = needBodies.size > 0 ? records.requestBodies([...needBodies]) : new Map<string, string>();
  for (const { run, usage, head, hasRequest } of active) {
    contributions.push(usage);
    if (!usage.live) tallyTarget.push(run);
    const role = run.task === task ? run.role === 'owner' ? 'owner' : 'member' : run.role === 'owner' ? 'child' : 'childMember';
    const model = { role, agent: run.agent, ...launchModelAndEffort(run.launch) } as const;
    const key = JSON.stringify(model);
    const group: Group = groups.get(key) ?? { model, contributions: [], words: [] };
    group.contributions.push(usage);
    const words = run.role === 'owner' && head !== null ? reportWords(head, head.length === RESULT_HEAD_LENGTH).words
      : hasRequest ? excerpt(requestHeading(bodies.get(run.requestId)!).words, historyRequestLength).words : '';
    if (words) group.words.push({ text: words, at: run.ended_at ?? run.started_at ?? run.created_at });
    groups.set(key, group);
  }
  const uses = await cache.read(tallyTarget, records);
  const skills = new Map<string, number>(), mcp = new Map<string, number>();
  let usesUnknown = 0;
  for (const run of tallyTarget) {
    const tally = uses.get(run.id);
    if (!tally) usesUnknown++;
    else countUses(tally, skills, mcp, true);
  }
  const total = sumRunUsage(contributions, null);
  return {
    runs: total.runs,
    ms: total.runMs,
    runningSince: runningSinceOf(contributions),
    tokens: total.tokens,
    tokensUnknown: total.tokensUnknown,
    usesUnknown,
    skills: rankedUses(skills),
    mcp: rankedUses(mcp),
    models: [...groups.values()].map(({ model, contributions: groupContributions, words }) => {
      const group = sumRunUsage(groupContributions, null);
      return {
        ...model,
        runs: group.runs,
        ms: group.runMs,
        runningSince: runningSinceOf(groupContributions),
        output: group.tokens?.output ?? null,
        tokens: tokenTotal(group),
        words: [...new Set(words.sort((a, b) => b.at.localeCompare(a.at)).map(word => word.text))],
      };
    }).sort((a, b) => (b.tokens ?? -1) - (a.tokens ?? -1) || b.runs - a.runs || a.agent.localeCompare(b.agent)),
  };
}
