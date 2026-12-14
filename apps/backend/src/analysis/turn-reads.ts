import { createHash } from 'node:crypto';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { addTokenCounters, requestHeading, sumRunUsage, type RunContribution } from '@alpacawork/contract';
import { compareRunIds } from '@alpacawork/contract/run';
import type { AnalysisTurnCounts, AnalysisTurnDetail, AnalysisTurnInput, AnalysisTurnListInput, AnalysisTurnRole,
  AnalysisTurnRow, AnalysisTurnsInput, AnalysisTurnsList, AnalysisTurnsView, AnalysisTurnUsage } from '@alpacawork/contract/analysis';
import type { Decision } from '../control/recorded-verdicts.js';
import type { Tally } from '../agents/adapters/tally.js';
import { tokenTotal } from '../receiver/history-turn-work.js';
import { excerpt, reportWords } from '../receiver/history-turn-words.js';
import type { PublishedFrame, RecordsReader } from '../receiver/projection-contract.js';
import { DatabaseWorkspaceRecords } from '../receiver/workspace-records.js';
import { calendar, inDays, makeHead } from './calendar.js';
import { pageBytes, pageOf } from './paging.js';
import { median } from './rules.js';
import { analysisProject, matchingProject } from './scope.js';
import { Slices } from './slices.js';
import { attribution, turnIndex, turnMaterial, type LinkedRun, type Turn, type TurnIndex, type TurnMaterial } from './turns.js';
import { matchesUsage, modelKeyOf, tallyGroups, usageGroup, usageIdentity } from './usage-axes.js';

const takenCounts = (): AnalysisTurnCounts['taken'] =>
  ({ adopted: 0, fix: 0, redo: 0, dropped: 0, continue: 0, later: 0, none: 0, unknown: 0 });
const roleOf = (run: LinkedRun['run']): AnalysisTurnRole => run.role === 'worker' ? 'member' : run.role;
const modelOf = (run: LinkedRun['run'], models: ReadonlyMap<string, string>) => {
  const { name, effort } = usageIdentity(run, models);
  return { agent: run.agent, model: name, effort };
};

const contribution = ({ run }: LinkedRun) => run.usage;
function usageOf(runs: Iterable<RunContribution | null>, now: number): AnalysisTurnUsage {
  const { runs: launches, ...usage } = sumRunUsage(runs, now);
  return { launches, ...usage };
}
function addUsage(sum: AnalysisTurnUsage, usage: AnalysisTurnUsage) {
  sum.launches += usage.launches;
  sum.runMs += usage.runMs;
  sum.live += usage.live;
  sum.tokensUnknown += usage.tokensUnknown;
  if (usage.tokens) sum.tokens = addTokenCounters(sum.tokens, usage.tokens);
}

function repliesOf(turn: Turn, includes: (task: string) => boolean) {
  const replies = turn.replies.filter(reply => includes(reply.task))
    .sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
  const first = new Map<string, string>();
  for (const reply of replies) if (reply.kind !== 'message' && !first.has(reply.task)) first.set(reply.task, reply.at);
  const direct = [...turn.direct].filter(includes);
  const resultAt = direct.length
    ? direct.every(task => first.has(task)) ? direct.map(task => first.get(task)!).sort().at(-1)! : null
    : replies.find(reply => reply.kind === 'message')?.at ?? null;
  return { replies, resultAt, wall: resultAt === null ? null : Math.max(0, Date.parse(resultAt) - Date.parse(turn.origin.at)) };
}

function reasonKeys(turn: Turn, decisions: Iterable<Pick<Decision, 'taken'>>, includes: (task: string) => boolean) {
  const reasons = new Set<string>();
  for (const request of turn.requests) if (includes(request.taskId) && request.placed)
    reasons.add(`placed:${request.placed.code}`);
  for (const { task, trigger, placed } of turn.notes) {
    if (!includes(task)) continue;
    if (trigger) reasons.add(`trigger:${trigger}`);
    if (placed) reasons.add(`placed:${placed}`);
  }
  for (const { taken } of decisions) if (taken.cause) reasons.add(`decision:${taken.cause}`);
  return [...reasons].sort();
}

function detail(index: TurnIndex, turn: Turn, input: AnalysisTurnInput, includes: (task: string) => boolean,
  models: ReadonlyMap<string, string>, now: number, records: RecordsReader): AnalysisTurnsView {
  const { origin } = turn;
  const requests = turn.requests.filter(request => includes(request.taskId));
  if (input.job) {
    const request = requests.find(request => request.id === input.job);
    if (request) return { source: request.author.kind === 'human' ? 'user' : 'request', text: records.requestBodies([request.id]).get(request.id)! };
    if (origin.id === input.job) return { source: 'user', text: origin.text };
    throw new Problem(PROBLEM_CODE.notFound, 'Request does not exist on this turn');
  }
  const bodies = records.requestBodies(requests.map(request => request.id));

  type Entry = AnalysisTurnDetail['records'][number];
  const work: { at: string; id: string; entry: Entry }[] = [];
  const { replies, resultAt, wall } = repliesOf(turn, includes);
  const runs = turn.runs.filter(({ run }) => run.task === null || includes(run.task));
  const assigned = runs.filter(({ link }) => attribution(link) === 'assigned');
  for (const item of runs) {
    const { run, link } = item;
    work.push({ at: run.created_at, id: run.id, entry: { type: 'run', run: {
      id: run.id, task: run.task, request: run.requestId, role: roleOf(run), ...modelOf(run, models), state: run.state,
      startedAt: run.started_at, endedAt: run.ended_at, usage: usageOf([contribution(item)], now), attribution: attribution(link),
      link: link.basis, includesEarlier: run.includesEarlier,
      returns: (index.returns.get(run.requestId) ?? []).map(row => row.id),
    } } });
  }
  for (const request of requests) {
    const heading = requestHeading(bodies.get(request.id)!);
    work.push({ at: request.submittedAt, id: request.id, entry: { type: 'request', request: {
      id: request.id, task: request.taskId, at: request.submittedAt, ...excerpt(heading.words, 200, heading.more),
      ...(request.placed && { placed: request.placed }),
    } } });
  }
  for (const { text, ...reply } of replies) {
    const words = reportWords(text);
    work.push({ at: reply.at, id: reply.id, entry: { type: 'reply', reply: { ...reply, ...excerpt(words.words, 200, words.more) } } });
  }
  for (const { entry, fact, taken, task, run, attribution } of turn.decisions.values()) {
    if (!includes(task)) continue;
    work.push({ at: entry.at, id: fact.id, entry: { type: 'decision', id: fact.id, at: entry.at, taken, origin: fact.origin,
      run, attribution } });
  }
  work.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id) || a.entry.type.localeCompare(b.entry.type));
  const version = createHash('sha256').update(JSON.stringify(work.map(({ entry }) => entry.type === 'run'
    ? [entry.run.id, entry.run.state, entry.run.endedAt, entry.run.attribution, entry.run.link, entry.run.model] : entry))).digest('base64url');
  const page = pageOf(work, ['turn', origin.id, input.task, input.scope, version], input.cursor, input.limit ?? 50,
    { fits: pageBytes(item => item.entry), invalidCursor: 'The turn has changed or the cursor belongs to another selection. Start again without a cursor.' });
  return { turn: origin.id, from: origin.at, origin: origin.kind, text: origin.text, resultAt, wall,
    usage: usageOf(assigned.map(contribution), now), records: page.rows.map(item => item.entry), total: page.total, cursor: page.cursor };
}

type Group = { key: string; label: string };
type Taken = keyof AnalysisTurnCounts['taken'];
const alone = (key: string, label = key): Group[] => [{ key, label }];

function groupKeys(input: AnalysisTurnListInput, row: AnalysisTurnRow, roles: Set<AnalysisTurnRole>,
  codes: Set<Taken>, tallies: ReadonlyMap<string, Tally>, runs: readonly LinkedRun[], records: Pick<RecordsReader, 'summary'>): Group[] {
  const { owner } = row;
  switch (input.by) {
    case 'model': {
      if (!owner) return alone('owner:none', 'No owner Run');
      const { key, label } = modelKeyOf(owner.model, owner.effort);
      return [{ key, label }];
    }
    case 'agent': return owner ? alone(owner.agent) : alone('owner:none', 'No owner Run');
    case 'effort': {
      const { key, label } = usageGroup('effort', owner?.effort ?? null);
      return [{ key, label }];
    }
    case 'role': return [...roles].map(role => ({ key: role, label: role }));
    case 'project': return alone(row.project, records.summary(row.project)?.title ?? row.project);
    case 'decision': return [...codes].map(code => ({ key: code, label: code }));
    case 'skill': case 'mcp': return [...toolGroups(runs, input.by, tallies).values()];
    default: return [];
  }
}

function toolGroups(runs: readonly LinkedRun[], by: 'skill' | 'mcp', tallies: ReadonlyMap<string, Tally>) {
  const groups = new Map<string, Group>();
  for (const { run } of runs) {
    const tally = tallies.get(run.id);
    if (tally && tally.state !== 'unsupported')
      for (const { key, label } of tallyGroups(tally, by)) groups.set(key, { key, label });
  }
  return groups;
}

const orderValue = (row: AnalysisTurnRow, value: AnalysisTurnListInput['value'], usage: AnalysisTurnUsage) => {
  switch (value) {
    case 'tokens': return row.tokens;
    case 'output': return usage.tokens?.output ?? null;
    case 'runMs': return row.runMs;
    case 'wall': return row.wall;
    case 'launches': return row.launches;
    default: return null;
  }
};

async function list(index: TurnIndex, input: AnalysisTurnListInput, includes: (task: string) => boolean,
  project: string | null, ownProject: string | null, zone: string, records: RecordsReader, now: number,
  models: ReadonlyMap<string, string>, tallies: ReadonlyMap<string, Tally>, slices: Slices): Promise<AnalysisTurnsList> {
  const date = calendar(zone), today = date(now), candidates: { turn: Turn; task: string; at: number }[] = [];
  let first = Infinity;
  for (const turn of index.turns.values()) {
    const task = [...turn.direct].find(includes) ?? [...turn.tasks].find(includes);
    if (task) {
      const at = Date.parse(turn.origin.at);
      first = Math.min(first, at); candidates.push({ turn, task, at });
    }
    if (slices.due) await slices.pause();
  }
  const inScope = ({ run, link }: LinkedRun) => run.task !== null ? includes(run.task)
    : !input.task || link.origins.some(id => [...index.turns.get(id)!.tasks].some(includes));
  for (const item of index.runs) {
    if (!inScope(item)) continue;
    const usage = contribution(item);
    if (usage) first = Math.min(first, usage.started);
    if (slices.due) await slices.pause();
  }
  const range = input.period || input.from ? input : { ...input, period: input.task ? 'all' as const : '28d' as const };
  const head = makeHead(project, zone, today, Number.isFinite(first) ? date(Math.min(now, first)) : null, range);
  const { limit, cursor, ...filters } = input;
  const selection = ['turns', project, ownProject, zone, head.period, Object.entries(filters).sort()];
  const roleKey = input.by === 'role' ? input.key : undefined;
  const turnOnly = input.decision !== undefined || input.reason !== undefined || input.minTokens !== undefined ||
    input.key !== undefined && roleKey === undefined;
  const otherUsage = turnOnly ? null : { merged: usageOf([], now), unknown: usageOf([], now) };
  const counts: AnalysisTurnCounts = { turns: 0, unanswered: 0, oneRun: 0, wallMedianMs: null, tokensMedian: null,
    taken: takenCounts(), usage: usageOf([], now), merged: otherUsage?.merged ?? null, unknown: otherUsage?.unknown ?? null };
  const launchFilters = !!(input.role || input.model || input.effort || input.effortMissing || input.skill || input.mcp || roleKey);
  const runMatches = (item: LinkedRun) => {
    const { run } = item, role = roleOf(run);
    return (!input.role || role === input.role) && (!roleKey || role === roleKey) &&
      matchesUsage(usageIdentity(run, models), input) &&
      (!input.skill || toolGroups([item], 'skill', tallies).has(input.skill)) &&
      (!input.mcp || toolGroups([item], 'mcp', tallies).has(input.mcp));
  };
  const entries: { row: AnalysisTurnRow; value: number | null }[] = [], tokens: number[] = [], wall: number[] = [];
  const grouped = new Map<string, Group & { turns: number; oneRun: number; tokens: number | null; samples: number[]; taken: ReturnType<typeof takenCounts> }>();
  const missingTallies = input.by === 'skill' || input.by === 'mcp' ? new Set<string>() : undefined;
  for (const { turn, task, at } of candidates) {
    if (slices.due) await slices.pause();
    if (!inDays(date(at), head.period)) continue;
    const runs = turn.runs.filter(({ run }) => run.task === null || includes(run.task));
    const launched = runs.filter(item => contribution(item) !== null);
    const assigned = launched.filter(({ link }) => attribution(link) === 'assigned');
    const considered = launchFilters ? assigned.filter(runMatches) : assigned;
    if (launchFilters && !considered.length) continue;
    const usage = usageOf(assigned.map(contribution), now), sum = tokenTotal(usage);
    if (input.minTokens !== undefined && (sum ?? -1) < input.minTokens) continue;
    const ownerRun = assigned.map(({ run }) => run)
      .filter(run => run.role === 'owner' && run.task !== null && turn.direct.has(run.task))
      .sort((a, b) => Date.parse(a.started_at!) - Date.parse(b.started_at!) || compareRunIds(a, b))[0];
    const owner = ownerRun ? modelOf(ownerRun, models) : null;
    const decisions = [...turn.decisions.values()].filter(decision => includes(decision.task)).sort((a, b) => a.entry.at.localeCompare(b.entry.at));
    const known = decisions.filter(decision => decision.attribution === 'assigned');
    const verdicts = known.map(({ taken: { code, cause } }) => ({ code, cause }));
    const codes = new Set<Taken>(verdicts.map(v => v.code));
    if (known.length !== decisions.length) codes.add('unknown');
    if (!codes.size) codes.add('none');
    if (input.decision && !codes.has(input.decision)) continue;
    const reasons = reasonKeys(turn, known, includes);
    if (input.reason && !reasons.includes(input.reason)) continue;
    const reply = repliesOf(turn, includes), heading = requestHeading(turn.origin.text ?? '');
    const row = { task, project: records.projectOf(task), title: records.summary(task)!.title, turn: turn.origin.id,
      from: turn.origin.at, resultAt: reply.resultAt, origin: turn.origin.kind, ...excerpt(heading.words, 120, heading.more),
      owner, launches: usage.launches, runMs: usage.runMs, wall: reply.wall, tokens: sum, tokenParts: usage.tokens, tokensUnknown: usage.tokensUnknown,
      live: usage.live, verdicts, reasons };
    const roles = new Set(considered.map(item => roleOf(item.run)));
    const keys = groupKeys(input, row, roles, codes, tallies, considered, records);
    if (input.key && !keys.some(key => key.key === input.key)) continue;
    counts.turns++;
    counts.unanswered += Number(reply.resultAt === null);
    const oneRun = Number(launched.length === 1 && assigned.length === 1);
    counts.oneRun += oneRun;
    for (const code of codes) counts.taken[code]++;
    addUsage(counts.usage, usage);
    if (sum !== null) tokens.push(sum);
    if (reply.wall !== null) wall.push(reply.wall);
    if (input.by && !input.key) {
      if (missingTallies) for (const { run } of considered) {
        const tally = tallies.get(run.id);
        if (run.ended_at && (!tally || tally.state === 'unsupported')) missingTallies.add(run.id);
      }
      for (const key of keys) {
        const group = grouped.get(key.key) ?? { ...key, turns: 0, oneRun: 0, tokens: null, samples: [], taken: takenCounts() };
        const amount = input.by === 'role' ? tokenTotal(usageOf(considered.filter(item => roleOf(item.run) === key.key).map(contribution), now)) : sum;
        group.turns++;
        group.oneRun += oneRun;
        if (amount !== null) { group.tokens = (group.tokens ?? 0) + amount; group.samples.push(amount); }
        for (const code of codes) group.taken[code]++;
        grouped.set(key.key, group);
      }
    } else entries.push({ row, value: orderValue(row, input.value, usage) });
  }
  // A Run without one proved origin belongs here once, using its own start day instead of any candidate turn's day.
  if (otherUsage) for (const item of index.runs) {
    if (slices.due) await slices.pause();
    const status = attribution(item.link);
    if (status === 'assigned' || !inScope(item) || !runMatches(item)) continue;
    const usage = contribution(item);
    if (usage && inDays(date(usage.started), head.period)) addUsage(otherUsage[status], usageOf([usage], now));
  }
  counts.tokensMedian = median(tokens);
  counts.wallMedianMs = median(wall);
  if (input.by && !input.key) {
    const rows = [...grouped.values()].sort((a, b) => b.turns - a.turns || a.label.localeCompare(b.label) || a.key.localeCompare(b.key))
      .map(({ samples, ...group }) => ({ ...group, tokensMedian: median(samples) }));
    const page = pageOf(rows, [...selection, signature(rows.map(row => row.key))], cursor, limit ?? 20, { fits: pageBytes(row => row) });
    return { head, counts, rows: null, breakdown: { by: input.by, rows: page.rows,
      ...(missingTallies && { usesUnknown: missingTallies.size }) }, total: page.total, cursor: page.cursor };
  }
  entries.sort((a, b) => (b.value ?? -1) - (a.value ?? -1) || b.row.from.localeCompare(a.row.from) || b.row.turn.localeCompare(a.row.turn));
  const rows = entries.map(({ row }) => row);
  return { head, counts, ...pageOf(rows, [...selection, signature(rows.map(row => row.turn))], cursor, limit ?? 20,
    { fits: pageBytes(row => row) }), breakdown: null };
}

const signature = (keys: readonly string[]) => createHash('sha256').update(JSON.stringify(keys)).digest('base64url');

/** Reuse the causal index across reads of one published snapshot and authorization scope. */
const analysisParts = new Set(['taskLog', 'runs', 'requests', 'returns', 'dialogues', 'answerTexts'] as const);

export class AnalysisTurnReader {
  private readonly frozenMaterials = new WeakMap<object, TurnMaterial>();
  private material(records: RecordsReader, id: string): TurnMaterial {
    const version = records instanceof DatabaseWorkspaceRecords ? records.frozenBefore(id) : undefined;
    if (version) {
      const held = this.frozenMaterials.get(version);
      if (held) return held;
    }
    const bundle = records instanceof DatabaseWorkspaceRecords ? records.recordParts(id, analysisParts) : records.bundle(id);
    const facts = turnMaterial(bundle!);
    if (version) this.frozenMaterials.set(version, facts);
    return facts;
  }

  private readonly snapshots = new WeakMap<RecordsReader, Map<string, Promise<TurnIndex>>>();

  async read(frame: PublishedFrame, input: AnalysisTurnsInput, ownProject: string | null, timeZone: string,
    models: ReadonlyMap<string, string>, tallies: ReadonlyMap<string, Tally>): Promise<AnalysisTurnsView> {
    const { records } = frame, slices = new Slices(20);
    const project = analysisProject(input.project, ownProject);
    const allows = matchingProject(id => {
      const meta = records.summary(id);
      return meta && { kind: meta.kind, lifecycle: meta.lifecycle, parent: meta.parentId };
    }, project, ownProject);
    const isTask = (id: string) => {
      const meta = records.summary(id);
      return meta?.kind === 'task' && meta.lifecycle !== 'deleted';
    };
    if (input.task && !isTask(input.task)) throw new Problem(PROBLEM_CODE.notFound, 'Task does not exist in the analysis scope');
    if (input.task && !allows(records.projectOf(input.task)))
      throw new Problem(PROBLEM_CODE.forbidden, 'Task is outside the analysis scope');
    const scope = input.task ? new Set(input.scope === 'subtree' ? [input.task, ...records.subtree(input.task)] : [input.task]) : null;
    const includes = (id: string) => scope === null || scope.has(id);
    const key = JSON.stringify([project, ownProject]);
    let cache = this.snapshots.get(records);
    if (!cache) this.snapshots.set(records, cache = new Map());
    let reading = cache.get(key);
    if (!reading) {
      reading = (async () => {
        const materials: TurnMaterial[] = [];
        for (const id of records.taskIds()) {
          if (isTask(id) && allows(records.projectOf(id))) {
            materials.push(this.material(records, id));
            if (slices.due) await slices.pause();
          }
        }
        const visibleMessage = (id: string) =>
          records.messageTasks(id).every(task => allows(records.projectOf(task)));
        return slices.finish(turnIndex(records, materials, visibleMessage));
      })();
      cache.set(key, reading);
    }
    let index: TurnIndex;
    try { index = await reading; }
    catch (error) { if (cache.get(key) === reading) cache.delete(key); throw error; }
    const now = Date.now();
    const { turn: id, job, ...selection } = input;
    if (id) {
      const turn = index.turns.get(id);
      if (!turn || ![...turn.tasks].some(includes)) throw new Problem(PROBLEM_CODE.notFound, 'Turn does not exist in the analysis scope');
      return detail(index, turn, { ...selection, turn: id, job }, includes, models, now, records);
    }
    return list(index, selection, includes, project, ownProject, input.timeZone ?? timeZone, records, now, models, tallies, slices);
  }
}
