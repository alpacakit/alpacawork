import { launchModelAndEffort } from '@alpacawork/contract/agent-adapters';
import { createHash } from 'node:crypto';
import { requestHeading, RESULT_HEAD_LENGTH, runUsage, runUsageSource, type FiguresVersions, type RunId, type TaskRunStats, type ReadRunRecord } from '@alpacawork/contract';
import { isRunEnded } from '@alpacawork/contract/run';
import type { RecordsReader } from './projection-contract.js';
import { listedTurnBundle, turnFamily } from './history-turn-causes.js';
import { resultHeadOf } from './workspace-records.js';
import { countUses, rankedUses, type RunTallyCache } from './history-turn-tallies.js';
import { excerpt, historyRequestLength, reportWords } from './history-turn-words.js';
import { runMark, sumRuns, tokenTotal } from './history-turn-work.js';

import type { HistoryBundle } from './workspace-records.js';

/** What an ended Run brings to the figures is fixed, but for when its tally is here. */
const counted = (run: ReadRunRecord) => isRunEnded(run.state) && !!runUsage(runUsageSource(run));
const endedOf = new WeakMap<HistoryBundle, { mark: string; runs: RunId[] }>();
function endedRuns(bundle: HistoryBundle) {
  let held = endedOf.get(bundle);
  if (!held) {
    const runs = bundle.runs.filter(counted);
    held = { mark: createHash('sha256').update(runs.map(runMark).join('\n')).digest('base64url'), runs: runs.map(run => run.id) };
    endedOf.set(bundle, held);
  }
  return held;
}
/** Changes whenever what `task/run-stats` answers may have, for the Task alone and with every Task under it. */
export function runStatsVersions(records: RecordsReader, task: string, generation: string): FiguresVersions {
  const version = (family: readonly HistoryBundle[]) => {
    const hash = createHash('sha256').update(generation);
    for (const bundle of family) {
      const { mark, runs } = endedRuns(bundle);
      hash.update(`\n${bundle.task.id} ${mark} ${runs.filter(run => records.tallyReady?.(run)).join()}`);
    }
    return hash.digest('base64url');
  };
  const family = turnFamily(records, task);
  return { self: version(family.slice(0, 1)), subtree: version(family) };
}

export async function historyRunStats(records: RecordsReader, task: string, scope: 'self' | 'subtree', cache: RunTallyCache): Promise<TaskRunStats> {
  const own = scope === 'self' ? listedTurnBundle(records, task) : undefined;
  const family = scope === 'subtree' ? turnFamily(records, task) : own ? [own] : [];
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
