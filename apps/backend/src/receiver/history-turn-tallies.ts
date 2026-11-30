import type { RunId } from '@alpacawork/contract';
import { isRunEnded, runFolder } from '@alpacawork/contract/run';
import { readRunTally } from '../analysis/tally-file.js';
import type { Tally } from '../agents/adapters/tally.js';
import type { TurnRun } from './history-turn-records.js';
import type { RecordsReader } from './projection-contract.js';

type UseCounts = { skills: Tally['skills']; mcp: Tally['mcp'] };
type Cached = { ready: boolean; value: Promise<UseCounts | null> };
export type Uses = { skills: string[]; mcp: { name: string; calls: number }[] };

export function addUses(sum: Map<string, number>, counts: Record<string, number>, nameOf = (name: string) => name) {
  for (const [key, calls] of Object.entries(counts)) {
    const name = nameOf(key);
    sum.set(name, (sum.get(name) ?? 0) + calls);
  }
}
/** A skill counts once for each Run that used it, as the analysis counts it, however many times it was read. */
export function addSkills(sum: Map<string, number>, skills: Tally['skills']) {
  for (const name of Object.keys(skills)) sum.set(name, (sum.get(name) ?? 0) + 1);
}
export const mcpServer = (name: string) => name.split(':', 1)[0]!;
export const rankedUses = (counts: Map<string, number>) =>
  [...counts].map(([name, calls]) => ({ name, calls })).sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name));

const usesOf = (tally: Tally | null): UseCounts | null =>
  tally && tally.state !== 'unsupported' ? { skills: tally.skills, mcp: tally.mcp } : null;

/** Only ended Runs are tallied. A miss is cached until the worker publishes a new file for that Run. */
export class RunTallyCache {
  private readonly entries = new Map<RunId, Cached>();
  constructor(private readonly root: string, private readonly readFile = readRunTally) {}

  private one(id: RunId, ready: boolean): Promise<UseCounts | null> {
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
    const found = new Map<RunId, UseCounts | null>(), batch: Promise<unknown>[] = [];
    for (const run of runs) {
      if (run.pids.agent === null || !isRunEnded(run.state) || run.state === 'joined') continue;
      batch.push(this.one(run.id, records.tallyReady?.(run.id) ?? false).then(uses => found.set(run.id, uses)));
      if (batch.length >= 8) { await Promise.all(batch); batch.length = 0; }
    }
    await Promise.all(batch);
    return found;
  }

  combine(runs: Iterable<TurnRun>, uses: ReadonlyMap<RunId, UseCounts | null>): Uses {
    const skills = new Map<string, number>(), mcp = new Map<string, number>();
    for (const run of runs) {
      const tally = uses.get(run.id);
      if (tally) { addSkills(skills, tally.skills); addUses(mcp, tally.mcp, mcpServer); }
    }
    return { skills: rankedUses(skills).map(row => row.name), mcp: rankedUses(mcp) };
  }
}
