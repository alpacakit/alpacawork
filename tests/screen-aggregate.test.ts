import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { HOME_SECTIONS, homeRowAt, placeHome, type UsageTotal } from '@alpacawork/contract';
import { isFinished } from '@alpacawork/contract/branch';
import { closedPageScope } from '@alpacawork/contract/control';
import { byTaskNumber } from '@alpacawork/contract/moved';
import { aggregate, createScreenAggregate, repairScreenAggregate, updateScreenAggregate, verifyScreenAggregate,
  type AggregateFacts, type AggregateSnapshot } from '@alpacawork/backend/test-dist/receiver/screen-aggregate.js';
import { AggregateTotals } from '@alpacawork/backend/test-dist/receiver/aggregate-totals.js';
import type { AggregateContribution as Contribution } from '@alpacawork/backend/test-dist/receiver/projection-contract.js';
import { IndexPatcher, patchCandidates } from '@alpacawork/backend/test-dist/receiver/index-rows.js';
import { placeHomeRows } from '@alpacawork/contract';
import type { ProjectionVersion } from '@alpacawork/contract/control';

const zeroUsage = (): UsageTotal => ({ runs: 0, runMs: 0, tokens: null, tokensUnknown: 0 });
const task = (id: string, parentId: string | null, extra: Partial<Contribution> = {}): Contribution => ({ id, parentId, projectId: 'P1',
  kind: 'task', lifecycle: 'active', state: 'doing', baseState: 'doing', hold: false, ball: null, running: false, working: false,
  homeWorking: false, resumes: false, usage: zeroUsage(), openRuns: [], movedAt: 0, userWordsAt: 0, createdAt: 0, ...extra });
const stateCounts = () => ({ todo: 0, doing: 0, error: 0, waiting: 0, held: 0, done: 0, stopped: 0 });
const homeCounts = () => ({ doing: 0, error: 0, review: 0, awaited: 0, held: 0, todo: 0 });
const closedCounts = () => ({ finished: 0, shelved: 0 });

/** The reference deliberately walks each complete ancestor chain. It never calls the incremental implementation. */
function full(input: ReadonlyMap<string, Contribution>, facts: ReadonlyMap<string, AggregateFacts>) {
  const all = [...input.values()];
  const ancestors = (id: string, active = false): string[] => {
    const out: string[] = []; let t = input.get(id);
    while (t && (!active || t.lifecycle === 'active') && t.parentId !== null) { out.push(t.parentId); t = input.get(t.parentId); }
    return out;
  };
  const children = Object.fromEntries(all.map(t => [t.id, all.filter(c => c.parentId === t.id && c.lifecycle === 'active')]));
  const counted = Object.fromEntries(all.map(t => {
    const states = stateCounts(); let live = 0, finished = 0;
    for (const c of children[t.id]!) { states[c.state]++; if (isFinished(c.state)) finished++; else live++; }
    const below = all.filter(c => ancestors(c.id, true).includes(t.id));
    return [t.id, live + finished ? { live, finished, states, below: below.length, runningBelow: below.filter(c => c.running).length } : undefined];
  }));
  const below = (id: string) => all.filter(t => ancestors(t.id).includes(id));
  const moved = new Map(all.map(t => [t.id, Math.max(t.movedAt, ...below(t.id).map(c => c.movedAt))]));
  const placed = placeHome(all.map(t => ({ ...t, summary: { done: counted[t.id]?.states.done ?? 0,
    total: (counted[t.id]?.live ?? 0) + (counted[t.id]?.states.done ?? 0) } })),
    Object.fromEntries(all.filter(t => t.ball).map(t => [t.id, t.ball!])), new Set(all.filter(t => t.homeWorking).map(t => t.id)));
  const home = placed.flatMap(each => each.row ? [each.row] : []);
  const byMoved = (a: string, b: string) => moved.get(b)! - moved.get(a)! || byTaskNumber({ id: a }, { id: b });
  const asked = (t: Contribution) => Math.max(t.userWordsAt, ...below(t.id).map(c => c.userWordsAt)) || t.createdAt;
  const rowAt = (h: typeof home[number]) => homeRowAt(h.section, input.get(h.taskId)!.ball, moved.get(h.taskId)!, asked(input.get(h.taskId)!));
  const order = home.filter(h => h.section !== 'done' && facts.get(h.taskId)?.listed !== false).sort((a, b) => HOME_SECTIONS.indexOf(a.section) - HOME_SECTIONS.indexOf(b.section) || rowAt(b) - rowAt(a) || byTaskNumber({ id: a.taskId }, { id: b.taskId })).map(h => h.taskId);
  const scopes = (t: Contribution) => facts.get(t.id)?.scopes ?? (() => {
    let node = input.get(t.kind === 'project' && t.lifecycle !== 'active' ? t.parentId ?? '' : t.projectId); const out: string[] = [];
    while (node) { if (node.kind === 'project') { if (node.lifecycle !== 'active') break; out.unshift(node.id); } node = node.parentId === null ? undefined : input.get(node.parentId); }
    return ['root', ...out];
  })();
  const pages: Record<string, string[]> = {};
  const addPage = (scope: string, id: string) => { (pages[scope] ??= []).push(id); };
  const scopeIds = new Set(['root', ...all.filter(t => t.kind === 'project' && t.lifecycle === 'active').map(t => t.id), ...all.flatMap(scopes)]);
  const counts = { home: Object.fromEntries([...scopeIds].map(id => [id, homeCounts()])), tasks: Object.fromEntries([...scopeIds].map(id => [id, 0])),
    closed: Object.fromEntries([...scopeIds].map(id => [id, closedCounts()])), all: { turn: 0, running: 0 } };
  const menu = Object.fromEntries([...scopeIds].map(id => [id, { turn: 0, running: 0 }]));
  for (const t of all) {
    const h = home.find(h => h.taskId === t.id), kind = t.lifecycle === 'archived' ? t.parentId === null || scopes(t).length > 1 ? 'shelved' : null : t.lifecycle === 'active' && isFinished(t.state) ? 'finished' : null;
    if (kind === 'finished' && t.parentId !== null && t.parentId !== t.projectId) addPage(closedPageScope(kind, t.parentId, null), t.id);
    for (const scope of scopes(t)) {
      if (h && h.section !== 'done') counts.home[scope]![h.section]++;
      if (t.kind === 'task' && t.lifecycle !== 'deleted') counts.tasks[scope]!++;
      if (facts.get(t.id)?.menuRunning ?? t.openRuns.length > 0) menu[scope]!.running++;
      if (kind && (kind === 'shelved' || h?.section === 'done')) {
        addPage(closedPageScope(kind, null, scope === 'root' ? null : scope), t.id);
        counts.closed[scope]![kind]++;
      }
    }
  }
  for (const scope of scopeIds) menu[scope]!.turn = counts.home[scope]!.review;
  counts.all = menu.root!;
  for (const ids of Object.values(pages)) ids.sort(byMoved);
  const usage = (values: Contribution[]): UsageTotal => {
    const out = zeroUsage();
    for (const t of values) {
      out.runs += t.usage.runs; out.runMs += t.usage.runMs; out.tokensUnknown += t.usage.tokensUnknown;
      if (t.usage.tokens) {
        out.tokens ??= { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
        for (const key of ['input', 'cacheRead', 'cacheWrite', 'output'] as const) out.tokens[key] += t.usage.tokens[key];
      }
    }
    return out;
  };
  return { counts, menu, pages, order, tasks: Object.fromEntries(all.map(t => {
    const descendants = below(t.id), runs = descendants.flatMap(c => c.openRuns).sort((a, b) => byTaskNumber({ id: a[0] }, { id: b[0] }));
    return [t.id, { children: counted[t.id], childCounts: { live: counted[t.id]?.live ?? 0, finished: counted[t.id]?.finished ?? 0 },
      movedAt: moved.get(t.id), usageBelow: usage(descendants), runsBelow: runs, runningRuns: runs.length + t.openRuns.length,
      workingBelow: all.filter(c => c.working && ancestors(c.id, true).includes(t.id)).length,
      live: [t, ...descendants].some(c => c.lifecycle === 'active' && !isFinished(c.state)),
      home: home.find(h => h.taskId === t.id), position: placed.find(each => each.taskId === t.id)?.position ?? null, homeAfter: order.includes(t.id) ? order[order.indexOf(t.id) - 1] ?? null : undefined }];
  })) };
}
function observed(frame: AggregateSnapshot, ids: Iterable<string>, pageNames: Iterable<string>) {
  return { counts: frame.counts(), menu: Object.fromEntries(Object.keys(frame.counts().home).map(id => [id, frame.menu(id)])),
    order: [...frame.homeIds()], pages: Object.fromEntries([...pageNames].map(scope => [scope, frame.page(scope)])),
    tasks: Object.fromEntries([...ids].map(id => [id, { children: frame.children(id), childCounts: frame.childCounts(id), movedAt: frame.movedAt(id),
      usageBelow: frame.usageBelow(id), runsBelow: frame.runsBelow(id), runningRuns: frame.runningRuns(id), workingBelow: frame.workingBelow(id),
      live: frame.live(id), home: frame.home(id), position: frame.position(id), homeAfter: frame.homeAfter(id) }])) };
}
function check(frame: AggregateSnapshot, input: ReadonlyMap<string, Contribution>, facts = new Map<string, AggregateFacts>()) {
  const reference = full(input, facts);
  assert.deepEqual(observed(frame, input.keys(), Object.keys(reference.pages)), reference);
}
function replace(frame: AggregateSnapshot, before: Contribution, after: Contribution): AggregateSnapshot {
  return aggregate(frame, new Map([[before.id, { before, after }]])).next as AggregateSnapshot;
}

test('active nesting stops at an inactive parent while logical usage, open runs, movement and live ancestry cross it', () => {
  const values = [task('P1', null, { kind: 'project' }), task('T1', 'P1'), task('T2', 'T1', { lifecycle: 'archived' }),
    task('T3', 'T2', { running: true, working: true, homeWorking: true, movedAt: 20, openRuns: [['R10', 20], ['R2', 10]],
      usage: { runs: 1, runMs: 10, tokensUnknown: 0, tokens: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 } } })];
  const input = new Map(values.map(t => [t.id, t])), frame = createScreenAggregate(values);
  check(frame, input);
  assert.equal(frame.children('T2')?.runningBelow, 1);
  assert.equal(frame.children('T1'), undefined);
  assert.equal(frame.workingBelow('T1'), 0);
  assert.equal(frame.movedAt('P1'), 20);
  assert.deepEqual(frame.runsBelow('P1'), [['R2', 10], ['R10', 20]]);
  const changed = { ...values[3]!, usage: zeroUsage(), movedAt: 1, openRuns: [] };
  input.set(changed.id, changed); const next = replace(frame, values[3]!, changed); check(next, input);
  assert.equal(next.usageBelow('P1').tokens, null);
  assert.equal(next.movedAt('P1'), 1);
  assert.equal(frame.movedAt('P1'), 20);
  assert.deepEqual(frame.usageBelow('P1').tokens, { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 });
});

test('doing rows stay in the order the user last spoke to them, whatever moves below them', () => {
  const work = (id: string, parentId: string, extra: Partial<Contribution>) => task(id, parentId, { homeWorking: true, ...extra });
  const values = [task('P1', null, { kind: 'project' }), work('T1', 'P1', { userWordsAt: 30, createdAt: 1 }),
    work('T2', 'P1', { userWordsAt: 20, createdAt: 2 }), work('T3', 'P1', { createdAt: 25 })];
  const rows = (frame: AggregateSnapshot) => [...frame.homeIds()];
  let frame: AggregateSnapshot = createScreenAggregate(values);
  assert.deepEqual(rows(frame), ['T1', 'T3', 'T2'], 'a Task the user sent nothing stands where it was made');
  frame = replace(frame, values[2]!, { ...values[2]!, movedAt: 90 });
  assert.deepEqual(rows(frame), ['T1', 'T3', 'T2'], 'a Run starting or ending does not move its row');
  const child = work('T4', 'T2', { userWordsAt: 40, createdAt: 3 });
  frame = aggregate(frame, new Map([[child.id, { before: undefined, after: child }]])).next as AggregateSnapshot;
  assert.equal(rows(frame).filter(id => id !== 'T4')[0], 'T2', "the user's words to a child bring the row above it forward");
});

function random(seed: number) { return (max: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % max; }; }
test('random batches match a full calculation after each update, including reparenting, personal facts and deleted leaves', () => {
  for (const seed of [7, 39, 812]) {
    const rand = random(seed), input = new Map<string, Contribution>(), facts = new Map<string, AggregateFacts>();
    input.set('P1', task('P1', null, { kind: 'project' }));
    input.set('P2', task('P2', 'P1', { kind: 'project', projectId: 'P2' }));
    for (let i = 1; i <= 24; i++) input.set(`T${i}`, task(`T${i}`, i > 1 && rand(2) ? `T${1 + rand(i - 1)}` : 'P2', { projectId: 'P2' }));
    let frame = createScreenAggregate(input.values()), pages = new Set<string>();
    for (let step = 0; step < 240; step++) {
      const beforeFrame = frame, beforeInput = new Map(input), beforeFacts = new Map(facts);
      const changes = new Map<string, { before: Contribution | undefined; after: Contribution | undefined }>();
      const factChanges = new Map<string, AggregateFacts | undefined>();
      for (let batch = 0; batch < 1 + rand(3); batch++) {
        const index = 1 + rand(24), id = `T${index}`, before = input.get(id);
        if (before && rand(14) === 0 && ![...input.values()].some(t => t.parentId === id)) {
          input.delete(id); facts.delete(id); factChanges.set(id, undefined); changes.set(id, { before: beforeInput.get(id), after: undefined }); continue;
        }
        const state = ['doing', 'todo', 'done', 'stopped', 'waiting', 'held', 'error'][rand(7)]! as Contribution['state'];
        const known = rand(3) === 0, running = rand(3) === 0;
        const after = task(id, index > 1 && rand(2) ? `T${1 + rand(index - 1)}` : 'P2', {
          ...before, parentId: index > 1 && rand(2) ? `T${1 + rand(index - 1)}` : 'P2', projectId: 'P2',
          lifecycle: rand(5) ? 'active' : 'archived', state, baseState: state === 'held' ? 'doing' : state, hold: state === 'held',
          running, working: running || rand(3) === 0, homeWorking: rand(3) === 0, movedAt: rand(100),
          userWordsAt: rand(3) ? 0 : rand(100), createdAt: rand(100),
          // A user's turn above working Tasks moves their rows, so balls change with the rest.
          ball: rand(4) === 0 ? { holder: 'user', reason: 'question', at: `2026-11-17T00:00:${10 + rand(50)}Z`, key: `L${step}`, questionId: `L${step}`,
            aboutRunId: null, count: null, code: null, failure: null } : null,
          openRuns: running ? [[`R${index * 2}`, rand(100)], [`R${index * 2 + 1}`, rand(100)]] : [],
          usage: { runs: 1 + rand(3), runMs: rand(100), tokensUnknown: known ? 0 : 1,
            tokens: known ? { input: rand(3), cacheRead: 0, cacheWrite: 0, output: rand(3) } : null } });
        input.set(id, after); changes.set(id, { before: beforeInput.get(id), after });
        if (rand(5) === 0) { const value = { scopes: ['root', 'P1', 'P2'], listed: rand(4) > 0, menuRunning: !!rand(2) };
          facts.set(id, value); factChanges.set(id, value); }
      }
      const result = updateScreenAggregate(frame, changes, factChanges); frame = result.next;
      const reference = full(input, facts); Object.keys(reference.pages).forEach(scope => pages.add(scope));
      const actual = observed(frame, input.keys(), Object.keys(reference.pages));
      assert.deepEqual(actual, reference, `seed ${seed}, step ${step}`);
      // Old published readers must remain unchanged throughout construction of their successor.
      const oldReference = full(beforeInput, beforeFacts);
      assert.deepEqual(observed(beforeFrame, beforeInput.keys(), Object.keys(oldReference.pages)), oldReference);
      const allIds = new Set([...beforeInput.keys(), ...input.keys()]);
      for (const id of allIds) {
        const old = observed(beforeFrame, [id], []).tasks[id], next = observed(frame, [id], []).tasks[id];
        if (JSON.stringify(old) !== JSON.stringify(next)) assert.ok(result.changed.tasks.has(id), `missing changed task ${id}, seed ${seed}, step ${step}`);
      }
      for (const scope of pages) if (JSON.stringify(beforeFrame.page(scope)) !== JSON.stringify(frame.page(scope)))
        assert.ok(result.changed.pages.has(scope), `missing changed page ${scope}`);
      if (JSON.stringify(beforeFrame.counts()) !== JSON.stringify(frame.counts())) assert.equal(result.changed.counts, true);
    }
  }
});

test('the home list a screen keeps from patches is the whole list after section moves and project listing changes', () => {
  const sections = [{ state: 'doing', homeWorking: true }, { state: 'waiting', baseState: 'waiting' },
    { state: 'waiting', baseState: 'waiting', ball: { holder: 'user', reason: 'question' } }, { state: 'todo', baseState: 'todo' },
    { state: 'error', baseState: 'error' }, { state: 'held', baseState: 'doing', hold: true }, { state: 'done', baseState: 'done' }] as Partial<Contribution>[];
  for (const seed of [3, 908, 4401]) {
    const rand = random(seed), input = new Map<string, Contribution>();
    input.set('P1', task('P1', null, { kind: 'project' }));
    for (const project of ['P2', 'P3']) input.set(project, task(project, 'P1', { kind: 'project', projectId: project }));
    const projectOf = (i: number) => i % 3 === 0 ? 'P3' : 'P2';
    for (let i = 1; i <= 20; i++) input.set(`T${i}`, task(`T${i}`, projectOf(i), { projectId: projectOf(i), ...sections[rand(sections.length)], movedAt: i }));
    let p3Listed = false;
    const factsOf = (id: string): AggregateFacts => ({ scopes: ['root'], listed: input.get(id)!.projectId !== 'P3' || p3Listed,
      menuRunning: false });
    let frame = createScreenAggregate(input.values(), new Map([...input.keys()].map(id => [id, factsOf(id)]))), clock = 100;
    // What the index sends of a row and the whole list it serves, as projection-owner's source.home and index() do.
    const visible = (id: string) => input.get(id)!.projectId !== 'P3' || p3Listed;
    const listed = (id: string) => { const row = frame.home(id), after = frame.homeAfter(id);
      return row && row.section !== 'done' && after !== undefined && visible(id) ? { row, after } : undefined; };
    const whole = () => [...frame.homeIds()].filter(id => listed(id));
    const patcher = new IndexPatcher(), empty = () => ({ upsert: {}, remove: [] });
    const patch = (rev: number, candidates: Iterable<string>) => patcher.patch({ rev, generation: 'g', pv: rev as ProjectionVersion, candidates,
      row: () => undefined, placements: () => [], runs: () => [], children: () => undefined, home: listed, liveTurnStart: () => undefined,
      counts: null, requiredPv: { view: empty(), history: empty(), page: empty(), search: empty() }, meta: {} as never });
    patch(0, input.keys());
    let shown = whole().map(id => listed(id)!.row);
    for (let step = 1; step <= 200; step++) {
      const changes = new Map<string, { before: Contribution | undefined; after: Contribution }>();
      const factChanges = new Map<string, AggregateFacts>();
      if (rand(8) === 0) {
        // The project is taken off the list or put back: every Task in it gets new facts in the same batch.
        p3Listed = !p3Listed;
        for (const [id, value] of input) if (value.projectId === 'P3' && value.kind === 'task') factChanges.set(id, factsOf(id));
      }
      // Several Tasks change section in one batch, as when two finish their turns between two publications.
      for (let n = 0; n < 1 + rand(3); n++) {
        const id = `T${1 + rand(20)}`, before = input.get(id)!;
        const after = task(id, before.parentId, { projectId: before.projectId, ...sections[rand(sections.length)], movedAt: ++clock });
        input.set(id, after); changes.set(id, { before: changes.get(id)?.before ?? before, after });
      }
      const result = updateScreenAggregate(frame, changes, factChanges); frame = result.next;
      const candidates = [...patchCandidates({ tasks: new Map([...changes.keys(), ...factChanges.keys()].map(id => [id, new Set()])) } as never, result.changed)];
      const home = patch(step, rand(2) ? candidates : candidates.reverse())?.home ?? { upsert: [], remove: [] };
      const next = placeHomeRows(shown, home);
      assert.ok(next, `seed ${seed}, step ${step}: every placed row follows a row the screen holds`);
      assert.deepEqual(next.map(row => row.taskId), whole(), `seed ${seed}, step ${step}`);
      shown = next;
    }
  }
});

test('project boundaries stop home work, and changed project ancestry updates default scope counts and closed ordering', () => {
  const values = [task('P1', null, { kind: 'project' }), task('P2', 'P1', { kind: 'project', projectId: 'P2' }),
    task('T1', 'P1'), task('T2', 'T1', { kind: 'project', projectId: 'T2' }), task('T3', 'T2', { projectId: 'T2', homeWorking: true }),
    task('T4', 'P2', { projectId: 'P2', state: 'done', baseState: 'done', movedAt: 50 })];
  const input = new Map(values.map(t => [t.id, t])); let frame = createScreenAggregate(values); check(frame, input);
  assert.equal(frame.home('T1')?.section, 'awaited');
  const after = { ...input.get('P2')!, parentId: null }; input.set(after.id, after); frame = replace(frame, values[1]!, after); check(frame, input);
  assert.equal(frame.counts().closed.P1?.finished, 0); assert.equal(frame.counts().closed.P2?.finished, 1);
});

test('repair rebuilds corrupt totals and membership from current contributions, even with no contribution delta', () => {
  for (const kind of ['aggregate', 'membership', 'order'] as const) {
    const values = [task('P1', null, { kind: 'project' }), task('T1', 'P1', { state: 'done', baseState: 'done', movedAt: 8 }),
      task('T2', 'T1', { movedAt: 30, running: true, working: true, usage: { runs: 2, runMs: 10, tokensUnknown: 2, tokens: null } })];
    const input = new Map(values.map(t => [t.id, t])), frame = createScreenAggregate(values);
    // Inject a cache-value fault, without altering the authoritative contributions or database.
    const internals = frame as unknown as { nodes: { get(id: string): Record<string, unknown> }; scopes: { get(id: string): { root: { total: number[] } } } };
    const node = internals.nodes.get('T1'); Object.assign(node, { belowActive: 991, belowWorking: 992, moved: 999, usage: { runs: 993, runMs: 0, tokens: null, tokensUnknown: 993, knownGroups: 0 } });
    internals.scopes.get('root').root.total[6] = 700;
    if (kind === 'membership') {
      const member = (frame as unknown as { members: { get(id: string): { home: { section: string; summary: { done: number } } } } }).members.get('T1');
      member.home.section = 'todo'; member.home.summary.done = 999;
    }
    if (kind === 'order') {
      // Corrupt a page entry's value while preserving its key and the correct contribution.
      type PageIndex = { set(key: { id: string; at: number; section: number }, value: string): PageIndex };
      type Pages = { get(scope: string): PageIndex; set(scope: string, page: PageIndex): Pages };
      const damaged = frame as unknown as { pages: Pages };
      damaged.pages = damaged.pages.set('finished:root', damaged.pages.get('finished:root').set({ id: 'T1', at: 30, section: 0 }, 'T999'));
      assert.ok(frame.page('finished:root').includes('T999'));
    }
    assert.notEqual(frame.workingBelow('T1'), 1);
    const result = repairScreenAggregate(frame, [{ task: 'T1', kind }]); check(result.next, input);
    assert.ok(result.changed.tasks.has('T1')); assert.ok(result.changed.tasks.has('P1'));
  }
});

test('cycles fail without mutating the published snapshot and no-op updates have no changes', () => {
  const a = task('T1', null), b = task('T2', 'T1'), input = new Map([[a.id, a], [b.id, b]]), frame = createScreenAggregate(input.values());
  assert.throws(() => replace(frame, a, { ...a, parentId: b.id }), /Cyclic aggregate tree/); check(frame, input);
  const noop = aggregate(frame, new Map([[a.id, { before: a, after: { ...a } }]]));
  assert.deepEqual([...noop.changed.tasks], []); assert.deepEqual([...noop.changed.pages], []); assert.equal(noop.changed.counts, false);
});

test('section changes, closed child counts, and running facts follow the same incremental memberships', () => {
  const userBall = { holder: 'user' as const, reason: 'review' as const, at: '2026-11-16T00:00:00Z', key: 'review-1',
    questionId: null, aboutRunId: null, count: null, code: null, failure: null };
  const values = [task('P1', null, { kind: 'project' }), task('T1', 'P1', { state: 'done', baseState: 'done' }),
    task('T2', 'T1', { state: 'done', baseState: 'done' }), task('T3', 'P1', { hold: true, state: 'held', ball: userBall })];
  const input = new Map(values.map(t => [t.id, t])), facts = new Map<string, AggregateFacts>();
  let frame = createScreenAggregate(values); check(frame, input, facts);
  assert.equal(frame.home('T3')?.section, 'held');
  const child = input.get('T2')!, review = { ...child, hold: true, state: 'held' as const, baseState: 'doing' as const, ball: userBall };
  input.set(child.id, review); let result = updateScreenAggregate(frame, new Map([[child.id, { before: child, after: review }]])); frame = result.next;
  check(frame, input, facts); assert.equal(frame.home('T2')?.section, 'held');
  assert.ok(result.changed.pages.has('finished:root')); assert.deepEqual(frame.childCounts('T1'), { live: 1, finished: 0 });
  // Taking the hold off a child awaiting the user's review moves its row and count back to review.
  const reviewCount = (now: typeof frame) => now.counts().home.root?.review ?? 0, heldReview = reviewCount(frame);
  const unheld = { ...review, hold: false, state: 'doing' as const };
  input.set(child.id, unheld); frame = replace(frame, review, unheld); check(frame, input, facts);
  assert.equal(frame.home('T2')?.section, 'review'); assert.equal(reviewCount(frame), heldReview + 1);
  input.set(child.id, review); frame = replace(frame, unheld, review); check(frame, input, facts);
  assert.equal(frame.home('T2')?.section, 'held'); assert.equal(reviewCount(frame), heldReview);
  const fact = { scopes: ['root', 'P1'], listed: true, menuRunning: true }; facts.set('T1', fact);
  result = updateScreenAggregate(frame, new Map(), new Map([['T1', fact]])); frame = result.next; check(frame, input, facts);
  assert.equal(frame.menu('P1').running, 1);
  assert.equal(frame.movedAt('T1'), 0);
  const removed = { ...review, lifecycle: 'deleted' as const }; input.set(removed.id, removed); frame = replace(frame, review, removed);
  check(frame, input, facts); assert.equal(frame.children('T1'), undefined); assert.deepEqual(frame.childCounts('T1'), { live: 0, finished: 0 });
});

test('archiving or relocating an ancestor updates nested projects and leaves archived descendants logically attached', () => {
  const values = [task('P1', null, { kind: 'project' }), task('P2', null, { kind: 'project', projectId: 'P2' }),
    task('T1', 'P1'), task('P3', 'T1', { kind: 'project', projectId: 'P3' }),
    task('T2', 'P3', { projectId: 'P3', state: 'done', baseState: 'done' })];
  const input = new Map(values.map(t => [t.id, t])); let frame = createScreenAggregate(values); check(frame, input);
  for (const [id, patch] of [['T1', { parentId: 'P2', projectId: 'P2' }], ['P2', { lifecycle: 'archived' }], ['P2', { lifecycle: 'active' }]] as const) {
    const before = input.get(id)!, after = { ...before, ...patch }; input.set(id, after); frame = replace(frame, before, after); check(frame, input);
  }
});

test('moving an open Run between a Task and its child marks the changed runsBelow even if the total Run set stays the same', () => {
  const a = task('T1', null, { openRuns: [['R1', 1]] }), b = task('T2', a.id), frame = createScreenAggregate([a, b]);
  const afterA = { ...a, openRuns: [] }, afterB = { ...b, openRuns: a.openRuns };
  const result = updateScreenAggregate(frame, new Map([[a.id, { before: a, after: afterA }], [b.id, { before: b, after: afterB }]]));
  check(result.next, new Map([[a.id, afterA], [b.id, afterB]]));
  assert.ok(result.changed.tasks.has(a.id)); assert.deepEqual(result.next.runsBelow(a.id), [['R1', 1]]);
});

test('verifyScreenAggregate soundness under seeded multi-point corruptions (15 fault classes, 60 steps)', () => {
  type TrieEntry = { own?: readonly number[]; zero?: TrieEntry; one?: TrieEntry; total: readonly number[] };
  type OrderKey = { id: string; at: number; section: number };
  type MemberShape = {
    order?: OrderKey;
    pageOrder: OrderKey;
    pages: readonly string[];
    scopes: readonly string[];
    task: boolean;
    running: boolean;
    closed: 'finished' | 'shelved' | null;
    listsWork: boolean;
    home?: { section: string };
  };
  type NodeShape = {
    own?: Contribution;
    children: { get(id: string): unknown; delete(id: string): NodeShape['children']; entries(): Iterable<[string, unknown]> };
    runs: { set(k: { id: string; at: number }, v: number): NodeShape['runs']; delete(k: { id: string; at: number }): NodeShape['runs']; entries(): Iterable<[{ id: string; at: number }, number]> };
    direct: { live: number; finished: number; states: Record<string, number> };
    belowActive: number; belowRunning: number; belowWorking: number;
    childLive: number; childHome: number;
    belowUsage: { runs: number; runMs: number; tokens: unknown; tokensUnknown: number; knownGroups: number };
    active: number; running: number; working: number; live: number; homeWork: boolean; moved: number;
    [key: string]: unknown;
  };
  type OrderIdx = {
    compare: unknown;
    constructor: new (compare: unknown) => OrderIdx;
    get(k: OrderKey): string | undefined;
    set(k: OrderKey, v: string): OrderIdx;
    delete(k: OrderKey): OrderIdx;
  };
  type FrameMap<V> = { get(k: string): V | undefined; set(k: string, v: V): FrameMap<V>; delete(k: string): FrameMap<V> };
  type Internals = {
    nodes: FrameMap<NodeShape>;
    facts: FrameMap<AggregateFacts>;
    members: FrameMap<MemberShape>;
    homeOrder: OrderIdx;
    pages: FrameMap<OrderIdx>;
    scopes: FrameMap<AggregateTotals>;
  };
  const STATES = ['todo', 'doing', 'error', 'waiting', 'held', 'done', 'stopped'] as const;
  let s = 7 >>> 0;
  const rnd = () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(list: readonly T[]): T => list[Math.floor(rnd() * list.length)]!;
  const cloneFrame = (base: AggregateSnapshot, patch: Partial<Internals>): AggregateSnapshot =>
    Object.assign(Object.create(Object.getPrototypeOf(base)), base, patch) as AggregateSnapshot;
  const trieOwn = (totals: AggregateTotals | undefined, key: string): readonly number[] | undefined => {
    let entry = (totals as unknown as { root?: TrieEntry })?.root;
    for (let bit = 0; entry && bit < key.length * 16; bit++) {
      entry = ((key.charCodeAt(bit >>> 4) >>> (15 - (bit & 15))) & 1) ? entry.one : entry.zero;
    }
    return entry?.own;
  };
  const moveMember = (
    st: Internals, id: string, from: MemberShape | undefined, to: MemberShape | undefined,
    sourceScopes: FrameMap<AggregateTotals>,
  ): Internals => {
    let { homeOrder, pages, scopes, members } = st;
    if (from?.order && homeOrder.get(from.order) === id) homeOrder = homeOrder.delete(from.order);
    for (const sc of from?.pages ?? []) { const pg = pages.get(sc); if (pg) pages = pages.set(sc, pg.delete(from.pageOrder)); }
    for (const sc of from?.scopes ?? []) { const t = scopes.get(sc); if (t) scopes = scopes.set(sc, t.set(id, undefined)); }
    if (to?.order) homeOrder = homeOrder.set(to.order, id);
    for (const sc of to?.pages ?? []) {
      const base = pages.get(sc) ?? new homeOrder.constructor(homeOrder.compare);
      pages = pages.set(sc, base.set(to.pageOrder, id));
    }
    for (const sc of to?.scopes ?? []) {
      const own = trieOwn(sourceScopes.get(sc), id);
      scopes = scopes.set(sc, (scopes.get(sc) ?? new AggregateTotals()).set(id, own));
    }
    members = to ? members.set(id, to) : members.delete(id);
    return { ...st, homeOrder, pages, scopes, members };
  };

  const truth = new Map<string, Contribution>(), facts = new Map<string, AggregateFacts>();
  let nextId = 100, clock = 1000, runNo = 1;
  const makeUsage = (): UsageTotal => rnd() < 0.5
    ? { runs: 1 + Math.floor(rnd() * 3), runMs: 100, tokens: { input: 1, cacheRead: 2, cacheWrite: 3, output: 4 }, tokensUnknown: 0 }
    : { runs: 1, runMs: 50, tokens: null, tokensUnknown: 1 };
  const scopesOf = (c: Contribution) => c.projectId === 'P2' ? ['root', 'P1', 'P2'] : ['root', 'P1'];
  const put = (c: Contribution) => {
    truth.set(c.id, c);
    if (c.kind === 'task') facts.set(c.id, { scopes: scopesOf(c), listed: true, menuRunning: c.openRuns.length > 0 });
  };
  put(task('P1', null, { kind: 'project', state: 'todo', baseState: 'todo', movedAt: clock++ }));
  put(task('P2', 'P1', { kind: 'project', projectId: 'P2', state: 'todo', baseState: 'todo', movedAt: clock++ }));
  const allTasks = () => [...truth.values()].filter(c => c.kind === 'task');
  for (let i = 0; i < 60; i++) {
    const parent = pick(['P1', 'P2', 'P2', ...allTasks().map(c => c.id)]);
    const pc = truth.get(parent)!;
    put(task(`T${nextId++}`, parent, {
      projectId: pc.kind === 'project' ? parent : pc.projectId,
      state: pick(STATES), baseState: 'todo', usage: makeUsage(), movedAt: clock++,
    }));
  }
  let frame = createScreenAggregate(truth.values(), facts);
  const chain = (id: string) => {
    const out: string[] = [];
    for (let p = truth.get(id)?.parentId ?? null; p !== null; p = truth.get(p)?.parentId ?? null) out.push(p);
    return out;
  };
  const descendants = (id: string) => {
    const out: string[] = [], stack = [id];
    while (stack.length) {
      const x = stack.pop()!;
      for (const c of truth.values()) if (c.parentId === x) { out.push(c.id); stack.push(c.id); }
    }
    return out;
  };
  const totals = (a: AggregateSnapshot, id: string) => ({
    children: a.children(id), usage: a.usageBelow(id), runs: a.runsBelow(id),
    running: a.runningRuns(id), working: a.workingBelow(id), moved: a.movedAt(id),
  });
  const currentFinds = (agg: AggregateSnapshot, targets: readonly string[]): boolean => {
    const changes = new Map(targets.map(id => [id, { before: truth.get(id), after: truth.get(id) }]));
    const f = new Map(targets.map(id => [id, facts.get(id)]));
    let rebuilt: AggregateSnapshot;
    try { rebuilt = repairScreenAggregate(agg, targets.map(id => ({ task: id, kind: 'aggregate' })), changes, f).next; }
    catch { return true; }
    for (const id of targets) for (const t of [id, ...chain(id)]) {
      if (!isDeepStrictEqual(totals(agg, t), totals(rebuilt, t))) return true;
      const b = agg.pageScopes(t), a = rebuilt.pageScopes(t);
      if (!isDeepStrictEqual([agg.live(t), agg.home(t), b], [rebuilt.live(t), rebuilt.home(t), a])) return true;
      if (agg.homeAfter(t) !== rebuilt.homeAfter(t)
        || [...new Set([...b, ...a])].some(sc => agg.pageAfter(sc, t) !== rebuilt.pageAfter(sc, t))) return true;
      for (const sc of facts.get(t)?.scopes ?? []) {
        if (!isDeepStrictEqual(agg.scopeCounts(sc), rebuilt.scopeCounts(sc))) return true;
      }
    }
    return false;
  };

  let prevFrame = frame, changedIds: string[] = [];
  let checkedCorruptions = 0, rejectedCorruptions = 0;
  for (let step = 0; step < 60; step++) {
    prevFrame = frame;
    const changes = new Map<string, { before: Contribution | undefined; after: Contribution | undefined }>();
    const fchanges = new Map<string, AggregateFacts | undefined>();
    const change = (before: Contribution | undefined, after: Contribution | undefined) => {
      const id = (after ?? before)!.id;
      changes.set(id, { before, after });
      if (after) put(after); else { truth.delete(id); facts.delete(id); }
      if ((after ?? before)!.kind === 'task') fchanges.set(id, after ? facts.get(id) : undefined);
    };
    const n = 1 + Math.floor(rnd() * 3);
    for (let i = 0; i < n; i++) {
      const list = allTasks(), c = pick(list), r = rnd();
      if (r < 0.22) {
        const work = !c.homeWorking;
        change(c, { ...c, homeWorking: work, working: work, running: work && rnd() < 0.5, state: work ? 'doing' : pick(STATES), movedAt: clock++ });
      } else if (r < 0.35) change(c, { ...c, state: pick(STATES), baseState: pick(['todo', 'doing', 'done']), movedAt: clock++ });
      else if (r < 0.47) {
        const open = c.openRuns.length && rnd() < 0.5 ? [] : [...c.openRuns, [`R${runNo++}`, clock++] as const];
        change(c, { ...c, openRuns: open, running: open.length > 0, working: open.length > 0 || c.working });
      } else if (r < 0.57) {
        const banned = new Set([c.id, ...descendants(c.id)]);
        const parent = pick(['P1', 'P2', ...list.map(x => x.id).filter(x => !banned.has(x))]);
        const pc = truth.get(parent)!, project = pc.kind === 'project' ? parent : pc.projectId;
        change(c, { ...c, parentId: parent, projectId: project, movedAt: clock++ });
        for (const d of descendants(c.id)) {
          const dc = truth.get(d)!;
          if (dc.projectId !== project) change(dc, { ...dc, projectId: project });
        }
      } else if (r < 0.65) {
        const parent = pick(['P2', ...list.map(x => x.id)]), pc = truth.get(parent)!;
        change(undefined, task(`T${nextId++}`, parent, { projectId: pc.kind === 'project' ? parent : pc.projectId, state: pick(STATES), movedAt: clock++ }));
      } else if (r < 0.70) { if (!descendants(c.id).length) change(c, undefined); }
      else if (r < 0.76) change(c, { ...c, lifecycle: c.lifecycle === 'active' ? 'archived' : 'active', movedAt: clock++ });
      else if (r < 0.84) change(c, { ...c, usage: makeUsage() });
      else if (r < 0.92) {
        const f = { ...facts.get(c.id)!, listed: rnd() < 0.85 };
        facts.set(c.id, f); fchanges.set(c.id, f);
      } else change(c, { ...c, ball: rnd() < 0.5 ? null : { kind: 'user', questionId: 'Q1', at: '2026-11-16T00:00:00.000Z' }, hold: rnd() < 0.3 });
    }
    const out = updateScreenAggregate(frame, changes, fchanges);
    frame = out.next;
    changedIds = [...new Set([...out.changed.tasks, ...changes.keys()])];

    const taskIds = allTasks().map(c => c.id);
    const healthyTargets = [...new Set(Array.from({ length: 12 }, () => pick(taskIds)))];
    assert.equal(verifyScreenAggregate(frame, healthyTargets, truth, facts), true, `healthy verify failed at step ${step}`);
    assert.equal(currentFinds(frame, healthyTargets), false, `current compare found mismatch on healthy frame at step ${step}`);

    for (let trial = 0; trial < 3; trial++) {
      const prevInt = prevFrame as unknown as Internals;
      let st: Internals = { ...(frame as unknown as Internals) };
      const touched: string[] = [], roots: string[] = [];
      const k = 1 + Math.floor(rnd() * 4);
      for (let i = 0; i < k; i++) {
        const ids = [...truth.keys()], id = pick(ids), n = st.nodes.get(id), mem = st.members.get(id);
        touched.push(id);
        const kind = Math.floor(rnd() * 15);
        if (kind === 12) {
          for (const cid of changedIds) if (rnd() < 0.5) {
            const before = prevInt.members.get(cid), now = st.members.get(cid);
            if (!isDeepStrictEqual(before, now)) { st = moveMember(st, cid, now, before, prevInt.scopes); touched.push(cid); }
          }
          continue;
        }
        if (kind === 13) {
          const leaves = allTasks().filter(c => !descendants(c.id).length && truth.get(c.parentId ?? '')?.kind === 'task');
          if (!leaves.length) continue;
          const leaf = pick(leaves); touched.push(leaf.id, leaf.parentId!);
          const detached = updateScreenAggregate(cloneFrame(frame, st), new Map([[leaf.id, { before: leaf, after: undefined }]])).next as unknown as Internals;
          const keptNode = st.nodes.get(leaf.id)!, keptMem = st.members.get(leaf.id);
          const srcScopes = st.scopes;
          st = { nodes: detached.nodes.set(leaf.id, keptNode), facts: st.facts, members: detached.members, homeOrder: detached.homeOrder, pages: detached.pages, scopes: detached.scopes };
          st = moveMember(st, leaf.id, undefined, keptMem, srcScopes);
          continue;
        }
        if (kind === 14) {
          const flipped = changedIds.filter(cid => (prevInt.members.get(cid)?.listsWork ?? false) !== (st.members.get(cid)?.listsWork ?? false));
          roots.push(...flipped.filter(cid => truth.get(cid)?.kind === 'task'));
          const stale = new Set(flipped);
          for (const cid of flipped) for (const c of truth.values()) if (c.parentId === cid && st.nodes.get(c.id)?.homeWork) stale.add(c.id);
          for (const cid of stale) {
            const before = prevInt.members.get(cid), now = st.members.get(cid);
            if (!isDeepStrictEqual(before, now)) { st = moveMember(st, cid, now, before, prevInt.scopes); touched.push(cid); }
          }
          continue;
        }
        if (!n?.own) continue;
        if (kind === 0) {
          const field = pick(['belowActive', 'belowRunning', 'belowWorking', 'childLive', 'childHome', 'active', 'running', 'working', 'live', 'moved'] as const);
          st = { ...st, nodes: st.nodes.set(id, { ...n, [field]: Number(n[field]) + (rnd() < 0.5 ? 1 : -1) }) };
        } else if (kind === 1) st = { ...st, nodes: st.nodes.set(id, { ...n, homeWork: !n.homeWork }) };
        else if (kind === 2) st = { ...st, nodes: st.nodes.set(id, { ...n, direct: { ...n.direct, states: { ...n.direct.states, [pick(STATES)]: 1 + n.direct.states.todo! } } }) };
        else if (kind === 3) st = { ...st, nodes: st.nodes.set(id, { ...n, belowUsage: { ...n.belowUsage, runs: n.belowUsage.runs + 1 } }) };
        else if (kind === 4 && n.own.parentId) {
          const pn = st.nodes.get(n.own.parentId);
          if (pn) { st = { ...st, nodes: st.nodes.set(n.own.parentId, { ...pn, children: pn.children.delete(id) }) }; touched.push(n.own.parentId); }
        } else if (kind === 5) {
          const first = [...n.runs.entries()][0] ?? [{ id: `R${runNo++}`, at: 1 }, 0] as const;
          const r2 = rnd();
          st = {
            ...st,
            nodes: st.nodes.set(id, {
              ...n,
              runs: r2 < 0.4 ? n.runs.set(first[0], first[1] + 1)
                : r2 < 0.7 && first[1] ? n.runs.delete(first[0])
                  : n.runs.set({ id: 'R9999', at: 2 }, 1),
            }),
          };
        } else if (kind === 6 && mem) {
          const r2 = rnd();
          st = {
            ...st,
            members: st.members.set(id, r2 < 0.4 ? { ...mem, listsWork: !mem.listsWork }
              : r2 < 0.6 ? { ...mem, order: undefined }
                : r2 < 0.8 ? { ...mem, scopes: [...mem.scopes, 'P9'] }
                  : { ...mem, running: !mem.running }),
          };
        } else if (kind === 7 && mem?.order) {
          st = { ...st, homeOrder: rnd() < 0.5 ? st.homeOrder.delete(mem.order) : st.homeOrder.set(mem.order, pick(ids)) };
        } else if (kind === 8 && mem?.pages.length) {
          const sc = pick(mem.pages), pg = st.pages.get(sc);
          if (pg) st = { ...st, pages: st.pages.set(sc, pg.delete(mem.pageOrder)) };
        } else if (kind === 9 && mem?.scopes.length) {
          const sc = pick(mem.scopes), t = st.scopes.get(sc);
          const root = (t as unknown as { root?: TrieEntry })?.root;
          if (t && root) {
            const nextTotals = rnd() < 0.5
              ? t.set(id, (trieOwn(t, id) ?? [0, 0, 0, 0, 0, 0, 0]).map((v, j) => j === 6 ? v + 1 : v))
              : new AggregateTotals({ ...root, total: root.total.map((v, j) => j === 6 ? v + 1 : v) } as never);
            st = { ...st, scopes: st.scopes.set(sc, nextTotals) };
          }
        } else if (kind === 10 && st.facts.get(id)) {
          const cur = st.facts.get(id)!;
          st = { ...st, facts: st.facts.set(id, { ...cur, listed: !cur.listed, menuRunning: !cur.menuRunning }) };
        } else if (kind === 11) {
          st = {
            ...st,
            nodes: st.nodes.set(id, {
              ...n,
              own: rnd() < 0.5 ? { ...n.own, state: pick(STATES) } : { ...n.own, parentId: rnd() < 0.5 ? 'P1' : n.own.parentId, homeWorking: !n.own.homeWorking },
            }),
          };
        }
      }
      const bad = cloneFrame(frame, st);
      const near = touched.flatMap(id => [id, ...descendants(id).slice(0, 4)]).filter(id => truth.get(id)?.kind === 'task');
      const targets = roots.length && rnd() < 0.5
        ? [...new Set(roots)]
        : [...new Set([...near.slice(0, 8), ...Array.from({ length: 12 }, () => pick(taskIds))])].slice(0, 16);
      checkedCorruptions++;
      let ok = false;
      try { ok = verifyScreenAggregate(bad, targets, truth, facts); } catch { ok = false; }
      if (!ok) rejectedCorruptions++;
      else assert.equal(currentFinds(bad, targets), false, `soundness hole at step ${step}, trial ${trial}`);
    }
  }
  assert.ok(checkedCorruptions > 100 && rejectedCorruptions > 50, `expected corruptions to exercise rejection (${rejectedCorruptions}/${checkedCorruptions})`);
});

test('verifyScreenAggregate accepts every target across normal updates including parent-listed work transitions and facts-only changes', () => {
  const input = new Map<string, Contribution>([
    ['P1', task('P1', null, { kind: 'project', state: 'todo', baseState: 'todo' })],
    ['P2', task('P2', null, { kind: 'project', projectId: 'P2', state: 'todo', baseState: 'todo' })],
    ['T1', task('T1', 'P1', { state: 'todo', baseState: 'todo', movedAt: 1 })],
    ['T2', task('T2', 'T1', { state: 'todo', baseState: 'todo', movedAt: 2 })],
    ['T4', task('T4', 'T1', { state: 'todo', baseState: 'todo', movedAt: 2 })],
  ]);
  const facts = new Map<string, AggregateFacts>([
    ['P1', { scopes: ['root', 'P1'], listed: true, menuRunning: false }],
    ['P2', { scopes: ['root', 'P2'], listed: true, menuRunning: false }],
    ['T1', { scopes: ['root', 'P1'], listed: true, menuRunning: false }],
    ['T2', { scopes: ['root', 'P1'], listed: true, menuRunning: false }],
    ['T4', { scopes: ['root', 'P1'], listed: true, menuRunning: false }],
  ]);
  let frame = createScreenAggregate(input.values(), facts);
  const assertClean = (step: string) => {
    assert.equal(verifyScreenAggregate(frame, [...input.keys()], input, facts), true, `batch verify at ${step}`);
    for (const id of input.keys()) {
      assert.equal(verifyScreenAggregate(frame, [id], new Map([[id, input.get(id)]]), new Map([[id, facts.get(id)]])), true,
        `single-target verify (${id}) at ${step}`);
    }
  };
  assertClean('initial');
  // Child T2 starts work -> parent T1 starts listing work (exercises listsWork flip on T1 while sibling T4 is idle)
  const t2Working = { ...input.get('T2')!, state: 'doing' as const, baseState: 'doing' as const, running: true, working: true, homeWorking: true, openRuns: [['R1', 100]] as readonly (readonly [string, number])[], movedAt: 3 };
  const f2Working = { scopes: ['root', 'P1'], listed: true, menuRunning: true };
  frame = updateScreenAggregate(frame, new Map([['T2', { before: input.get('T2'), after: t2Working }]]), new Map([['T2', f2Working]])).next;
  input.set('T2', t2Working); facts.set('T2', f2Working);
  assertClean('child starts work and parent lists it');
  // Deliberate single-field corruptions on T1 while child T2 has homeWork=true and openRun R1:
  // (b) stale listsWork on parent with working child must be rejected
  {
    const internals = frame as unknown as {
      members: { get(k: string): Record<string, unknown> | undefined; set(k: string, v: unknown): unknown };
      nodes: { get(k: string): { runs: { entries(): Iterable<[unknown, number]>; set(k: unknown, v: number): unknown } } | undefined; set(k: string, v: unknown): unknown };
    };
    const t1Member = internals.members.get('T1')!;
    const badListsWork = Object.assign(Object.create(Object.getPrototypeOf(frame)), frame, {
      members: internals.members.set('T1', { ...t1Member, listsWork: !t1Member.listsWork }),
    }) as AggregateSnapshot;
    assert.equal(verifyScreenAggregate(badListsWork, ['T1'], input, facts), false);
    // Optional 1: mismatched open-run count (2 instead of 1) must be rejected
    const t1Node = internals.nodes.get('T1')!;
    const [runKey, runCount] = [...t1Node.runs.entries()][0]!;
    const badRunCount = Object.assign(Object.create(Object.getPrototypeOf(frame)), frame, {
      nodes: internals.nodes.set('T1', { ...t1Node, runs: t1Node.runs.set(runKey, runCount + 1) }),
    }) as AggregateSnapshot;
    assert.equal(verifyScreenAggregate(badRunCount, ['T1'], input, facts), false);
  }
  // Add child T3 under T2 with its own open Run
  const t3 = task('T3', 'T2', { movedAt: 4, running: true, working: true, homeWorking: true, openRuns: [['R2', 110]] });
  input.set('T3', t3); facts.set('T3', { scopes: ['root', 'P1'], listed: true, menuRunning: true });
  frame = updateScreenAggregate(frame, new Map([['T3', { before: undefined, after: t3 }]]), new Map([['T3', facts.get('T3')]])).next;
  assertClean('add T3 with open Run');
  // Facts-only change (listed toggles without contribution delta)
  const f4Unlisted = { scopes: ['root', 'P1'], listed: false, menuRunning: false };
  frame = updateScreenAggregate(frame, new Map(), new Map([['T4', f4Unlisted]])).next;
  facts.set('T4', f4Unlisted);
  assertClean('facts-only change on T4');
  // Child T3 stops work and finishes, then T2 stops work -> parent T1 stops listing work
  const t3Done = { ...t3, state: 'done' as const, baseState: 'done' as const, running: false, working: false, homeWorking: false, openRuns: [] as readonly (readonly [string, number])[], movedAt: 5 };
  const f3Done = { scopes: ['root', 'P1'], listed: true, menuRunning: false };
  frame = updateScreenAggregate(frame, new Map([['T3', { before: t3, after: t3Done }]]), new Map([['T3', f3Done]])).next;
  input.set('T3', t3Done); facts.set('T3', f3Done);
  assertClean('finish T3');
  const t2Stopped = { ...t2Working, state: 'todo' as const, baseState: 'todo' as const, running: false, working: false, homeWorking: false, openRuns: [] as readonly (readonly [string, number])[], movedAt: 6 };
  const f2Stopped = { scopes: ['root', 'P1'], listed: true, menuRunning: false };
  frame = updateScreenAggregate(frame, new Map([['T2', { before: t2Working, after: t2Stopped }]]), new Map([['T2', f2Stopped]])).next;
  input.set('T2', t2Stopped); facts.set('T2', f2Stopped);
  assertClean('child stops work and parent stops listing it');
  // Reparent T2 (and child T3) to P2, then delete T3
  const t2Moved = { ...t2Stopped, parentId: 'P2', projectId: 'P2', movedAt: 7 };
  const t3Moved = { ...t3Done, projectId: 'P2' };
  const f2P2 = { scopes: ['root', 'P2'], listed: true, menuRunning: false };
  const f3P2 = { scopes: ['root', 'P2'], listed: true, menuRunning: false };
  frame = updateScreenAggregate(frame,
    new Map([['T2', { before: t2Stopped, after: t2Moved }], ['T3', { before: t3Done, after: t3Moved }]]),
    new Map([['T2', f2P2], ['T3', f3P2]])).next;
  input.set('T2', t2Moved); input.set('T3', t3Moved); facts.set('T2', f2P2); facts.set('T3', f3P2);
  assertClean('reparent subtree to P2');
  frame = updateScreenAggregate(frame, new Map([['T3', { before: t3Moved, after: undefined }]]), new Map([['T3', undefined]])).next;
  input.delete('T3'); facts.delete('T3');
  assertClean('delete T3');
  assert.equal(verifyScreenAggregate(frame, ['T3'], new Map([['T3', undefined]]), new Map([['T3', undefined]])), true);
});
