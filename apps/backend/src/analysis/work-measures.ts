/** Compact per-Run facts used by the workspace content and findings reads. */
import { addTokenCounters } from '@alpacawork/contract';
import { TOKEN_COUNTER_KEYS, type TokenCounters } from '@alpacawork/contract/run';
import { ControlStore } from '@alpacawork/db';
import { RunStore } from '@alpacawork/runs';
import { runUsageOf } from './check-reads.js';
import type { FactLaunch } from './facts.js';
import { measureRunFindings } from './findings.js';
import type { Slices } from './slices.js';
import { traceFiles, traceRun } from './timeline-reads.js';
import type { TraceRun } from './timeline.js';
import { readTallyScope } from './tally-scope.js';
import { callContext, classifiedStepTime, splitRunOf, splitWork, type WorkContent } from './work-split.js';

export type Content = WorkContent | 'unallocated';
export type WorkLaunch = { root: string; run: FactLaunch };
export const zeroTokens = (): TokenCounters => ({ input: 0, cacheRead: 0, cacheWrite: 0, output: 0 });

function withUsageStore<T>(control: ControlStore, read: (store: RunStore) => T) {
  return control.read(db => {
    const store = new RunStore(control.root, { busyTimeoutMs: 10_000 }, true, db);
    try { return read(store); }
    finally { store.close(); }
  });
}

type Context = ReturnType<typeof callContext>;
const endedContexts = new WeakMap<FactLaunch, Context>();
function rememberContext(run: FactLaunch, context: Context) {
  if (run.ended !== null) endedContexts.set(run, context);
  return context;
}

const READ_BATCH = 64;

export async function requestContexts(root: string, launches: readonly WorkLaunch[], slices: Slices): Promise<Context[]> {
  const contexts: Context[] = [];
  let control: ControlStore | undefined;
  try {
    for (let at = 0; at < launches.length; at += READ_BATCH) {
      const runs = launches.slice(at, at + READ_BATCH).map(({ run }) => run);
      const kept = runs.map(run => endedContexts.get(run));
      if (kept.includes(undefined)) {
        control ??= new ControlStore(root, { busyTimeoutMs: 10_000 }, true);
        contexts.push(...withUsageStore(control, store => runs.map((run, i) =>
          kept[i] ?? rememberContext(run, callContext(store.usageEvidence(run.id))))));
      } else contexts.push(...kept as Context[]);
      if (slices.due) await slices.pause();
    }
    return contexts;
  } finally { control?.close(); }
}

function measureWork(trace: TraceRun, context: Context) {
  const run = splitRunOf(trace, []);
  const split = run ? splitWork([run], () => []) : null;
  const cells = new Map<Content, { ms: number; tokens: TokenCounters }>();
  for (const cell of split?.cells ?? []) {
    const key = cell.content ?? 'unallocated';
    const part = cells.get(key) ?? { ms: 0, tokens: zeroTokens() };
    part.ms += cell.ms;
    addTokenCounters(part.tokens, cell.tokens);
    cells.set(key, part);
  }
  const unknown = split?.totals.unknownRuns ?? 0;
  if (split && (unknown || TOKEN_COUNTER_KEYS.some(key =>
    split.totals.tokens[key].unallocated || split.totals.tokens[key].unknownUnallocated))) {
    const missing = cells.get('unallocated') ?? { ms: 0, tokens: zeroTokens() };
    for (const key of TOKEN_COUNTER_KEYS)
      missing.tokens[key] += split.totals.tokens[key].unallocated + split.totals.tokens[key].unknownUnallocated;
    cells.set('unallocated', missing);
  }
  return { task: trace.task, live: trace.state === 'running', cells, unknown,
    findingFacts: measureRunFindings(trace, run, classifiedStepTime(split?.cells ?? []), context) };
}

export type RunWork = ReturnType<typeof measureWork>;
type FileSnapshot = ReturnType<typeof traceFiles>;
type WorkVersion = { files: string; since: number | null };

function sameVersion(a: WorkVersion, b: WorkVersion) {
  return a.files === b.files && a.since === b.since;
}

/** Like the finished clocks, entries live only as long as the facts that own them. A Run write replaces its launch. */
export class EndedRunWork {
  private readonly runs = new WeakMap<FactLaunch, { version: WorkVersion; result: Promise<RunWork | null> }>();
  get(run: FactLaunch, version: WorkVersion) {
    const cached = this.runs.get(run);
    return cached && sameVersion(cached.version, version) ? cached.result : undefined;
  }
  read(run: FactLaunch, version: WorkVersion, build: () => Promise<RunWork | null>) {
    if (run.ended === null) return build();
    const cached = this.get(run, version);
    if (cached) return cached;
    const result = build().catch(error => {
      if (this.runs.get(run)?.result === result) this.runs.delete(run);
      throw error;
    });
    this.runs.set(run, { version, result });
    return result;
  }
}

const endedWork = new EndedRunWork();

function readRunEvidence(store: RunStore, id: string) {
  const record = store.runtimeGet(id);
  return record && record.role !== 'coordinator' ? { record, usage: runUsageOf(store, record) } : null;
}

export async function* scopeWork<L extends WorkLaunch>(root: string, launches: readonly L[], now: number, slices: Slices) {
  const since = readTallyScope(root);
  let control: ControlStore | undefined;
  try {
    for (let at = 0; at < launches.length; at += READ_BATCH) {
      const batch = launches.slice(at, at + READ_BATCH).map(launch => {
        const files: FileSnapshot = traceFiles(root, launch.run.id);
        const version = { files: files.version, since };
        return { launch, files, version, cached: endedWork.get(launch.run, version) };
      });
      let evidence: ReturnType<typeof readRunEvidence>[] = [];
      if (batch.some(item => !item.cached)) {
        control ??= new ControlStore(root, { busyTimeoutMs: 10_000 }, true);
        evidence = withUsageStore(control, store => batch.map(({ launch, cached }) => cached ? null : readRunEvidence(store, launch.run.id)));
      }
      for (const [i, { launch, files, version, cached }] of batch.entries()) {
        const work = await (cached ?? endedWork.read(launch.run, version, async () => {
          const observed = evidence[i];
          if (!observed) return null;
          const { record, usage } = observed;
          const context = rememberContext(launch.run, callContext(usage.evidence));
          return measureWork(await traceRun(root, record, since, now, usage, files), context);
        }));
        if (work) yield { launch, work };
        if (slices.due) await slices.pause();
      }
    }
  } finally { control?.close(); }
}
