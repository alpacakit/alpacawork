import { addTokenCounters, requestHeading } from '@alpacawork/contract';
import { analysisRunFindingRules, analysisTokenParts, analysisWorkContents, type AnalysisHead,
  type AnalysisScopeFindingsInput, type AnalysisScopeFindingsView, type AnalysisUsageBreakdownView } from '@alpacawork/contract/analysis';
import { calendar, inDays } from './calendar.js';
import { compareFindings, isContextHeavy, isReadHeavy, runFindings, thresholdsOf, type Found } from './findings.js';
import { iso, sceneUrl } from './timeline.js';
import { requestContexts, scopeWork, zeroTokens, type Content, type WorkLaunch } from './work-measures.js';
import type { TurnIndex } from './turns.js';
import type { Slices } from './slices.js';

type Row = AnalysisUsageBreakdownView['breakdown']['rows'][number];
type RequestGroup<L> = { launches: L[]; key: string; attribution: NonNullable<Row['attribution']>; id: string | null;
  calls: number; measuredCalls: number; tokens: number; observedRuns: number };
const REQUEST_ROWS = 50;

export function topRequestRows<L>(groups: Iterable<RequestGroup<L>>, useCounts: (items: readonly L[]) => Row['counts'],
  identity: (group: RequestGroup<L>) => Pick<Row, 'label' | 'request' | 'task'>): Row[] {
  const ordered = [...groups].sort((a, b) => b.tokens - a.tokens || a.key.localeCompare(b.key));
  const diagnose = (group: RequestGroup<L>) => group.attribution === 'assigned' && isContextHeavy(group);
  const statistics = ({ launches, calls, measuredCalls, tokens, observedRuns }: RequestGroup<L>) => ({
    counts: useCounts(launches), calls: observedRuns ? calls : null,
    context: { calls, measuredCalls, tokens, observedRuns, meanTokens: measuredCalls ? tokens / measuredCalls : null },
  });
  const rows: Row[] = ordered.slice(0, REQUEST_ROWS).map(group => ({
    key: group.key, attribution: group.attribution, ...identity(group), ...statistics(group),
    diagnosis: diagnose(group) ? 'context-heavy' : null,
  }));
  const omitted = ordered.slice(REQUEST_ROWS);
  if (omitted.length) {
    const rest: RequestGroup<L> = { key: 'request:remaining', attribution: 'unknown', id: null, launches: [],
      calls: 0, measuredCalls: 0, tokens: 0, observedRuns: 0 };
    let contextHeavy = 0;
    for (const group of omitted) {
      for (const launch of group.launches) rest.launches.push(launch);
      rest.calls += group.calls; rest.measuredCalls += group.measuredCalls;
      rest.tokens += group.tokens; rest.observedRuns += group.observedRuns;
      if (diagnose(group)) contextHeavy++;
    }
    rows.push({ key: rest.key, label: 'Other requests', ...statistics(rest), diagnosis: null,
      remainder: { rows: omitted.length, contextHeavy } });
  }
  return rows;
}

export async function requestUsageRows<L extends WorkLaunch>(root: string, launches: readonly L[], index: TurnIndex,
  useCounts: (items: readonly L[]) => Row['counts'], slices: Slices): Promise<Row[]> {
  const links = new Map(index.runs.map(item => [item.run.id as string, item.link]));
  const groups = new Map<string, RequestGroup<L>>();
  const contexts = await requestContexts(root, launches, slices);
  for (const [i, launch] of launches.entries()) {
    const link = links.get(launch.run.id);
    const attribution = (link?.jobs.length ?? 0) > 1 ? 'merged' : !link || link.jobsIncomplete || link.jobs.length !== 1 ? 'unknown' : 'assigned';
    const id = attribution === 'assigned' ? link!.jobs[0]! : null;
    const key = JSON.stringify([attribution, id]);
    let group = groups.get(key);
    if (!group) groups.set(key, group = { key, attribution, id, launches: [], calls: 0, measuredCalls: 0, tokens: 0, observedRuns: 0 });
    const { calls, measuredCalls, tokens } = contexts[i]!;
    group.launches.push(launch);
    group.calls += calls; group.measuredCalls += measuredCalls; group.tokens += tokens;
    if (calls > 0) group.observedRuns++;
    if (slices.due) await slices.pause();
  }
  return topRequestRows(groups.values(), useCounts, ({ id, attribution }) => {
    const request = id === null ? undefined : index.requests.get(id);
    const origin = id === null ? undefined : index.turns.get(id)?.origin;
    const label = request ? requestHeading(request.body).words.slice(0, 200) : origin?.text?.split('\n', 1)[0]?.slice(0, 200);
    return { label: label || (id ?? (attribution === 'merged' ? 'Shared' : 'Not recorded')),
      ...(id && { request: id }), ...(request && { task: request.taskId }) };
  });
}

const contentLabels = { read: 'Read', write: 'Write', test: 'Test', delegate: 'Delegate', between: 'Between steps', unallocated: 'Unallocated' };

/** The same per-Run split as a task trace, grouped by activity. Unknown and unplaced usage stay visible. */
export async function contentUsageRows(root: string, launches: readonly WorkLaunch[], now: number, first: ReadonlySet<string>, slices: Slices): Promise<Row[]> {
  const groups = new Map([...analysisWorkContents, 'unallocated' as const].map(key => [key,
    { ms: 0, launches: 0, tokens: zeroTokens(), unknown: 0, live: 0, newConversations: 0, tasks: new Set<string>() }]));
  for await (const { launch, work } of scopeWork(root, launches, now, slices)) {
    groups.get('unallocated')!.unknown += work.unknown;
    for (const [key, { ms, tokens }] of work.cells) {
      const group = groups.get(key)!;
      group.ms += ms;
      addTokenCounters(group.tokens, tokens);
      group.launches++;
      if (first.has(launch.run.id)) group.newConversations++;
      if (work.live) group.live++;
      group.tasks.add(launch.root);
    }
  }
  const time = (key: Content) => groups.get(key)!.ms;
  const read = time('read'), total = read + time('write') + time('test') + time('delegate');
  return [...groups].map(([key, group]) => ({ key, label: contentLabels[key], calls: null,
    diagnosis: key === 'read' && isReadHeavy({ read, total }) ? 'read-heavy' : null,
    counts: { runMs: group.ms, tokens: analysisTokenParts(group.tokens), launches: group.launches,
      live: group.live, tokensUnknown: group.unknown, newConversations: group.newConversations, tasks: group.tasks.size } }));
}

export async function scopeFindings(root: string, launches: readonly WorkLaunch[], head: AnalysisHead,
  input: AnalysisScopeFindingsInput, now: number, slices: Slices): Promise<AnalysisScopeFindingsView> {
  const chosen = analysisRunFindingRules.filter(rule => !input.rules || input.rules.includes(rule));
  const thresholds = thresholdsOf(input.threshold);
  const day = calendar(head.timeZone), limit = input.limit ?? 20;
  const found: { finding: Found; task: string; line: string | null }[] = [];
  let total = 0, timed = false;
  for await (const { work } of scopeWork(root, launches, now, slices)) {
    timed ||= work.findingFacts.timed;
    for (const { finding, line } of runFindings(work.findingFacts, chosen, thresholds)) {
      if (!inDays(day(finding.at), head.period)) continue;
      found.push({ finding, task: work.task, line });
      total++;
    }
    if (found.length > limit) {
      found.sort((a, b) => compareFindings(a.finding, b.finding));
      found.length = limit;
    }
  }
  return { head, total, rules: { set: 'experimental', used: chosen.map(rule => ({ rule, threshold: thresholds[rule] })),
    skipped: !timed && chosen.includes('read-heavy') ? [{ rule: 'read-heavy', reason: 'no-step-times' }] : [] },
  findings: found.sort((a, b) => compareFindings(a.finding, b.finding)).map(({ finding, task, line }) => {
    const { anchor, at, ...fields } = finding, id = `${finding.rule}:${anchor}`;
    return { ...fields, id, task, at: iso(at), threshold: thresholds[finding.rule], line,
      url: sceneUrl(task, 'self', { at, finding: id }) };
  }) };
}
