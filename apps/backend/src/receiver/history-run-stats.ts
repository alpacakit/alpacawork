import { launchModelAndEffort } from '@alpacawork/contract/agent-adapters';
import { createHash } from 'node:crypto';
import { requestHeading, RESULT_HEAD_LENGTH, runUsage, runUsageSource, type FiguresVersions, type RunId, type TaskRunStats, type ReadRunRecord } from '@alpacawork/contract';
import { isRunEnded } from '@alpacawork/contract/run';
import type { RecordsReader, TaskBundle } from './projection-contract.js';
import { turnFamilySteps } from './history-turn-causes.js';
import { finishRecordsAsync, type RecordWork } from './record-work.js';
import { resultHeadOf } from './workspace-records.js';
import { countUses, rankedUses, type RunTallyCache } from './history-turn-tallies.js';
import { excerpt, historyRequestLength, reportWords } from './history-turn-words.js';
import { runMark, sumRuns, tokenTotal } from './history-turn-work.js';

const versionParts = new Set(['runs'] as const);
const statsParts = new Set(['runs', 'requests'] as const);
const readStats = (records: RecordsReader, id: string) => records.recordParts(id, statsParts);

/** What an ended Run brings to the figures is fixed, but for when its tally is here. */
const counted = (run: ReadRunRecord) => isRunEnded(run.state) && !!runUsage(runUsageSource(run));
const endedOf = new WeakMap<TaskBundle['runs'], { mark: string; runs: RunId[] }>();
function endedRuns(records: TaskBundle['runs']) {
  let held = endedOf.get(records);
  if (!held) {
    const runs = records.filter(counted);
    held = { mark: createHash('sha256').update(runs.map(runMark).join('\n')).digest('base64url'), runs: runs.map(run => run.id) };
    endedOf.set(records, held);
  }
  return held;
}
/** Changes whenever what `task/run-stats` answers may have, for the Task alone and with every Task under it. */
export function* runStatsVersionSteps(records: RecordsReader, task: string, generation: string): RecordWork<FiguresVersions> {
  const family = yield* turnFamilySteps(records, task, (reader, id) => {
    const bundle = reader.recordParts(id, versionParts);
    return bundle && { id, ...endedRuns(bundle.runs) };
  });
  const hash = createHash('sha256').update(generation);
  let self = hash.copy().digest('base64url');
  for (const { id, mark, runs } of family) {
    yield;
    hash.update(`\n${id} ${mark} ${runs.filter(run => records.tallyReady?.(run)).join()}`);
    if (id === task) self = hash.copy().digest('base64url');
  }
  return { self, subtree: hash.digest('base64url') };
}

export async function historyRunStats(records: RecordsReader, task: string, scope: 'self' | 'subtree', cache: RunTallyCache): Promise<TaskRunStats> {
  const own = scope === 'self' ? readStats(records, task) : undefined;
  const family = scope === 'subtree' ? await finishRecordsAsync(turnFamilySteps(records, task, readStats)) : own ? [own] : [];
  type Group = { model: Omit<TaskRunStats['models'][number], 'runs' | 'ms' | 'output' | 'tokens' | 'words'>;
    runs: ReadRunRecord[]; words: { at: string; text: string }[] };
  const groups = new Map<string, Group>(), ended: ReadRunRecord[] = [];
  const bodies = records.requestBodies(family.flatMap(bundle => bundle.requests.map(request => request.id)));
  for (const bundle of family) {
    const requests = new Map(bundle.requests.map(request => [request.id, request]));
    for (const run of bundle.runs) {
      if (!counted(run)) continue;
      ended.push(run);
      const role = run.task === task ? run.role === 'owner' ? 'owner' : 'member' : run.role === 'owner' ? 'child' : 'childMember';
      const model = { role, agent: run.agent, ...launchModelAndEffort(run.launch) } as const;
      const key = JSON.stringify(model);
      const group: Group = groups.get(key) ?? { model, runs: [], words: [] };
      group.runs.push(run);
      const head = resultHeadOf(run), request = requests.get(run.requestId);
      const words = run.role === 'owner' && head !== null ? reportWords(head, head.length === RESULT_HEAD_LENGTH).words
        : request ? excerpt(requestHeading(bodies.get(request.id)!).words, historyRequestLength).words : '';
      if (words) group.words.push({ text: words, at: run.ended_at ?? run.created_at });
      groups.set(key, group);
    }
  }
  const uses = await cache.read(ended, records);
  const skills = new Map<string, number>(), mcp = new Map<string, number>();
  let usesUnknown = 0;
  for (const run of ended) {
    const tally = uses.get(run.id);
    if (!tally) usesUnknown++;
    else countUses(tally, skills, mcp, true);
  }
  const total = sumRuns(ended);
  return { runs: total.runs, ms: total.runMs, tokens: total.tokens ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    tokensUnknown: total.tokensUnknown, usesUnknown, skills: rankedUses(skills), mcp: rankedUses(mcp),
    models: [...groups.values()].map(({ model, runs, words }) => {
      const group = sumRuns(runs);
      return { ...model, runs: group.runs, ms: group.runMs, output: group.tokens?.output ?? 0, tokens: tokenTotal(group) ?? 0,
        words: [...new Set(words.sort((a, b) => b.at.localeCompare(a.at)).map(word => word.text))] };
    }).sort((a, b) => b.runs - a.runs || a.agent.localeCompare(b.agent)) };
}
