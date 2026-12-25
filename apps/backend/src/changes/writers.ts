/**
 * Who changed a file: the running agent whose output says it was writing there at that moment. Output that only names
 * the place proves nothing, so a change no output accounts for has no writer.
 */
import { faultReason } from '@alpacawork/core';
import { isTaskRun, runFolder, type RuntimeRunRecord } from '@alpacawork/contract/run';
import { runtimeAdapter } from '../agents/registry.js';
import { RunStepIndex } from '../runs/run-steps.js';
import { readUnfinishedRunRecords } from '../runs/view.js';
import { realPath, slashed, within } from './places.js';

export type Writer = { actor: 'run' | 'coordinator' | 'automation' | 'deploy'; task: string | null };
/** When a change happened: between two looks, or at the time the file itself keeps. */
export type Span = { from: number; to: number };

type Write = Span & { paths: string[]; commit: { dir: string | null; shas: string[] } | null };
type Held = { index: RunStepIndex; writer: Writer; writes: Write[]; seen: number };

/** Output and the file system note one write at slightly different times. */
const EARLY = 1_000, LATE = 3_000;
/** An ended agent's output still accounts for what is found shortly after. */
const KEPT = 10 * 60_000;

function writerOf(run: RuntimeRunRecord): Writer {
  if (isTaskRun(run)) return { actor: 'run', task: run.task };
  return { actor: run.role === 'coordinator' ? 'coordinator' : 'automation', task: null };
}

export class RunWriters {
  private readonly held = new Map<string, Held>();
  constructor(private readonly root: string) {}

  private reading: Promise<void> | undefined;
  /** Read on what every running agent has written out since the last look. Looks at the same moment share one read. */
  refresh(): Promise<void> { return this.reading ??= this.read(Date.now()).finally(() => { this.reading = undefined; }); }

  private async read(now: number): Promise<void> {
    for (const run of readUnfinishedRunRecords(this.root)) {
      const known = this.held.get(run.id);
      if (known) { known.seen = now; continue; }
      const adapter = runtimeAdapter(run.launch.adapter);
      if (adapter) this.held.set(run.id, { index: new RunStepIndex(runFolder(this.root, run.id), adapter, run.cwd, false),
        writer: writerOf(run), writes: [], seen: now });
    }
    for (const [id, held] of this.held) {
      if (now - held.seen > KEPT) { this.held.delete(id); continue; }
      try {
        await held.index.update();
        held.writes = writesOf(held.index);
      } catch (error) { console.error('Run output could not be read for the change history', id, faultReason(error)); }
    }
  }

  private latest(matches: (write: Write) => boolean, { from, to }: Span): Writer | null {
    let found: { writer: Writer; from: number } | null = null;
    for (const { writer, writes } of this.held.values()) for (const write of writes)
      if (write.from - EARLY <= to && write.to + LATE >= from && (!found || write.from > found.from) && matches(write))
        found = { writer, from: write.from };
    return found?.writer ?? null;
  }

  wrote(path: string, span: Span): Writer | null {
    return this.latest(write => write.paths.some(target => within(path, target)), span);
  }

  committed(top: string, sha: string, at: number): Writer | null {
    // Git keeps whole seconds.
    const span = { from: at, to: at + 1_000 };
    return this.latest(({ commit }) => !!commit?.shas.some(short => sha.startsWith(short)), span)
      ?? this.latest(({ commit }) => !!commit && !commit.shas.length && commit.dir !== null && within(slashed(realPath(commit.dir)), slashed(top)), span);
  }
}

function writesOf(index: RunStepIndex): Write[] {
  const writes: Write[] = [];
  for (const { entry, evidence } of index.observations()) {
    const paths = [...evidence?.writes ?? [], ...evidence?.targets ?? []];
    const committed = evidence?.production?.actions.has('commit') ? evidence.production : null;
    if (!entry.startedAt || entry.state === 'failed' && !evidence?.targets || !paths.length && !committed) continue;
    writes.push({
      from: Date.parse(entry.startedAt), to: entry.endedAt ? Date.parse(entry.endedAt) : entry.state === 'running' ? Infinity : Date.parse(entry.startedAt),
      paths: [...new Set(paths)].map(path => slashed(realPath(path))),
      commit: committed && { dir: committed.dir, shas: evidence?.produced?.commits.map(({ sha }) => sha) ?? [] },
    });
  }
  return writes;
}
