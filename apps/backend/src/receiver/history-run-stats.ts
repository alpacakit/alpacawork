import { createHash } from 'node:crypto';
import { addTokenCounters, requestHeading, RESULT_HEAD_LENGTH, runTokenShares, runUsage, runUsageSource, totalTokenCounters, type FiguresVersions, type RunId,
  type TaskRunStats, type ReadRunRecord, type TokenCounters } from '@alpacawork/contract';
import { isRunEnded } from '@alpacawork/contract/run';
import type { RecordsReader, TaskBundle } from './projection-contract.js';
import { listedTurnBundle, turnFamily } from './history-turn-causes.js';
import { resultHeadOf } from './workspace-records.js';
import { countUses, rankedUses, type RunTallyCache } from './history-turn-tallies.js';
import { excerpt, historyRequestLength, reportWords } from './history-turn-words.js';
import { runEffort, runMark, runModel, sumRuns, tokenTotal } from './history-turn-work.js';

/** What an ended Run brings to the figures is fixed, but for when its tally is here. */
const counted = (run: ReadRunRecord) => isRunEnded(run.state) && !!runUsage(runUsageSource(run));
const endedOf = new WeakMap<TaskBundle, { mark: string; runs: RunId[] }>();
function endedRuns(bundle: TaskBundle) {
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
  const version = (family: readonly TaskBundle[]) => {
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
  type Group = { model: Omit<TaskRunStats['models'][number], 'runs' | 'ms' | 'output' | 'tokens' | 'words' | 'called'>;
    runs: ReadRunRecord[]; called: Map<string, TokenCounters>; words: { at: string; text: string }[] };
  const groups = new Map<string, Group>(), ended: ReadRunRecord[] = [];
  for (const bundle of family) {
    const requests = new Map(bundle.requests.map(request => [request.id, request]));
    for (const run of bundle.runs) {
      if (!counted(run)) continue;
      ended.push(run);
      const role = run.task === task ? run.role === 'owner' ? 'owner' : 'member' : run.role === 'owner' ? 'child' : 'childMember';
      const model = { role, agent: run.agent, modelId: runModel(run), effort: runEffort(run) } as const;
      const key = JSON.stringify(model);
      const group: Group = groups.get(key) ?? { model, runs: [], called: new Map(), words: [] };
      group.runs.push(run);
      for (const { model: called, tokens } of runTokenShares(run.usage).called)
        group.called.set(called, addTokenCounters(group.called.get(called) ?? null, tokens));
      const head = resultHeadOf(run), request = requests.get(run.requestId);
      const words = run.role === 'owner' && head !== null ? reportWords(head, head.length === RESULT_HEAD_LENGTH).words
        : request ? excerpt(requestHeading(request.body).words, historyRequestLength).words : '';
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
    models: [...groups.values()].map(({ model, runs, called, words }) => {
      const group = sumRuns(runs);
      return { ...model, runs: group.runs, ms: group.runMs, output: group.tokens?.output ?? 0, tokens: tokenTotal(group) ?? 0,
        called: [...called].map(([modelId, tokens]) => ({ modelId, tokens: totalTokenCounters(tokens) })).sort((a, b) => b.tokens - a.tokens),
        words: [...new Set(words.sort((a, b) => b.at.localeCompare(a.at)).map(word => word.text))] };
    }).sort((a, b) => b.runs - a.runs || a.agent.localeCompare(b.agent)) };
}
