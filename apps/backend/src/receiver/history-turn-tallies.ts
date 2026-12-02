import type { RunId } from '@alpacawork/contract';
import { isRunEnded, runFolder } from '@alpacawork/contract/run';
import { readRunTally } from '../analysis/tally-file.js';
import type { Tally } from '../agents/adapters/tally.js';
import type { TurnRun } from './history-turn-records.js';
import type { RecordsReader } from './projection-contract.js';
import { tallyGroups } from '../analysis/usage-axes.js';

type Cached = { ready: boolean; value: Promise<Tally | null> };

export function countUses(tally: Tally, skills: Map<string, number>, mcp: Map<string, number>, screen: boolean) {
  for (const { key, calls } of tallyGroups(tally, 'skill')) skills.set(key, (skills.get(key) ?? 0) + calls);
  for (const { key, name, calls } of tallyGroups(tally, 'mcp')) {
    const group = screen ? name.split(':', 1)[0]! : key;
    mcp.set(group, (mcp.get(group) ?? 0) + calls);
  }
}
export const rankedUses = (counts: Map<string, number>) =>
  [...counts].map(([name, calls]) => ({ name, calls })).sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name));

const usesOf = (tally: Tally | null): Tally | null => tally?.state === 'unsupported' ? null : tally;

/** Only ended Runs are tallied. A miss is cached until the worker publishes a new file for that Run. */
export class RunTallyCache {
  private readonly entries = new Map<RunId, Cached>();
  constructor(private readonly root: string, private readonly readFile = readRunTally) {}

  private one(id: RunId, ready: boolean): Promise<Tally | null> {
    const entry = this.entries.get(id);
    if (entry && (entry.ready || !ready)) return entry.value;
    const value = (entry?.value ?? Promise.resolve(null)).then(previous =>
      previous ?? this.readFile(runFolder(this.root, id), 'async').then(usesOf));
    const saved = { ready, value };
    this.entries.set(id, saved);
    void value.catch(() => { if (this.entries.get(id) === saved) this.entries.delete(id); });
    return value;
  }

  async read(runs: Iterable<TurnRun>, records: RecordsReader) {
    const found = new Map<RunId, Tally | null>(), batch: Promise<unknown>[] = [];
    for (const run of runs) {
      if (run.pids.agent === null || !isRunEnded(run.state) || run.state === 'joined') continue;
      batch.push(this.one(run.id, records.tallyReady?.(run.id) ?? false).then(uses => found.set(run.id, uses)));
      if (batch.length >= 8) { await Promise.all(batch); batch.length = 0; }
    }
    await Promise.all(batch);
    return found;
  }

  combine(runs: Iterable<TurnRun>, uses: ReadonlyMap<RunId, Tally | null>, screen: boolean) {
    const skills = new Map<string, number>(), mcp = new Map<string, number>();
    for (const run of runs) {
      const tally = uses.get(run.id);
      if (tally) countUses(tally, skills, mcp, screen);
    }
    return { skills: rankedUses(skills), mcp: rankedUses(mcp) };
  }
}
