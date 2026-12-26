import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changeState, type ChangeResult } from '@alpacawork/contract/change-results';
import { fisherP, measureChange, otherChanges, changeRecords, type SettingKindRules, type ChangeRecord, type SettingSpan,
  type SettingTimeline, type Case } from '@alpacawork/backend/test-dist/analysis/change-results.js';

const HOUR = 3_600_000, DAY = 24 * HOUR;
const T0 = Date.parse('2026-12-01T00:00:00Z');
const day = (days: number) => T0 + days * DAY;

const check: SettingKindRules = { kind: 'check', measure: 'first-check-ok', accuracy: 'exact', countsWithoutVersion: false };

type Step = { at: number; version: string | null; content?: string | null; by?: 'edit' | 'expiry' | 'inherited' };
/** A setting whose first version was in effect from `day(0)`, then changed as `steps` say. */
function timeline(steps: Step[], { id = 'K1', project = 'P1' as string | null, saved = [] as number[] } = {}): SettingTimeline {
  const spans: SettingSpan[] = [{ from: day(0), version: 'v0', content: 'v0', cause: { by: 'edit', edit: 'e0' } },
    ...steps.map((step, index): SettingSpan => ({ from: step.at, version: step.version,
      content: step.content === undefined ? step.version : step.content,
      cause: step.by === 'expiry' || step.by === 'inherited' ? { by: step.by } : { by: 'edit', edit: `e${index + 1}` } }))];
  const edits = [{ id: 'e0', at: day(0) }, ...steps.flatMap((step, index) => !step.by || step.by === 'edit' ? [{ id: `e${index + 1}`, at: step.at }] : []),
    ...saved.map((at, index) => ({ id: `s${index}`, at }))];
  return { target: { id, title: id, project }, identity: id, recordedFrom: null, initial: { version: null, content: null }, spans,
    edits: edits.map(edit => ({ ...edit, atBasis: 'recorded' as const, previousSeenAt: null, action: 'updated' as const, actor: null,
      task: null, historySeq: null, reasonId: null, supported: true })) };
}

/** `count` cases spread over [from, from + span), the first `good` of them with a good result an hour after they began. */
function cases(version: string, from: number, count: number, good = count, { span = DAY, took = HOUR } = {}): Case[] {
  return Array.from({ length: count }, (_, index) => {
    const began = from + Math.floor(span * index / count);
    return { target: 'K1', ref: { kind: 'task' as const, task: `T${index + 1}` }, runs: [], began, settled: began + took, ended: true,
      positive: index < good, version: { state: 'known' as const, id: version } };
  });
}

/** `measureChange` where every Run has its conditions record, unless `unrecorded` says otherwise. */
const measureAt = (record: ChangeRecord, all: readonly Case[], now: number, unrecorded: (run: string) => boolean = () => false) =>
  measureChange(record, all, now).confirm(unrecorded);

const change = (value: SettingTimeline, id = 'e1') => changeRecords(check, value).find(record => record.points.some(point => point.id === id))!;
const sides = (measured: ReturnType<typeof measureAt>) => {
  const comparison = measured.comparison;
  assert.ok(comparison.state !== 'not-comparable');
  return comparison;
};

test('edits within 12 hours are one change, and work begun between them counts on neither side', () => {
  const value = timeline([{ at: day(5), version: 'v1' }, { at: day(5) + 3 * HOUR, version: 'v2' }]);
  const records = changeRecords(check, value);
  assert.equal(records.length, 2);
  assert.deepEqual(change(value, 'e1'), records.find(record => record.id === 'e1'));
  assert.deepEqual(change(value, 'e2').points.map(point => point.id), ['e1', 'e2']);
  assert.equal(change(value, 'e2').id, 'e1');

  const measured = measureAt(change(value), cases('v1', day(5) + HOUR, 3, 3, { span: HOUR }), day(20));
  assert.equal(measured.casesDuring, 3);
  assert.deepEqual(measured.placed.map(placed => [placed.side, placed.bin]), Array(3).fill(['during', null]));
});

test('both sides are as long as the shorter of them can be', () => {
  // The previous version was made two days before the change, so the side after stops at two days too.
  const value = timeline([{ at: day(2), version: 'v1' }]);
  const { window, before, after } = sides(measureAt(change(value), [], day(30)));
  assert.deepEqual(window, { maxMs: 2 * DAY, limitedBy: 'previous-version', closed: true });
  assert.equal(Date.parse(before.to) - Date.parse(before.from), 2 * DAY);
  assert.equal(Date.parse(after.to) - Date.parse(after.from), 2 * DAY);
});

test('a temporary version ends the sides where it expires', () => {
  const value = timeline([{ at: day(10), version: 'v1' }, { at: day(12), version: 'v0', by: 'expiry' }, { at: day(13), version: 'v3' }]);
  const temporary = measureAt(change(value, 'e1'), [...cases('v1', day(10), 4), ...cases('v0', day(12), 5)], day(30));
  assert.deepEqual([sides(temporary).window.limitedBy, sides(temporary).window.maxMs], ['expiry', 2 * DAY]);
  assert.equal(temporary.placed.filter(placed => placed.side === 'after').length, 4);
  // The next change reaches back only to the expiry, though the edit before it was three days earlier.
  const next = sides(measureAt(change(value, 'e3'), [], day(30)));
  assert.deepEqual([next.window.limitedBy, Date.parse(next.before.from)], ['previous-version', day(12)]);
});

test('every case falls in exactly one count, and a result after the side is not in the share', () => {
  const value = timeline([{ at: day(5), version: 'v1' }]);
  const one = (began: number, over: Partial<Case>): Case => ({ ...cases('v1', began, 1)[0]!, ...over });
  const all = [
    one(day(6), {}), one(day(6), { settled: day(13) }), one(day(6), { settled: null, positive: null, ended: false }),
    one(day(6), { settled: null, positive: null }), one(day(6), { version: { state: 'mixed' } }),
    one(day(6), { version: { state: 'unreadable' } }), one(day(6), { version: { state: 'known', id: 'v0' } }),
    one(day(6), { version: { state: 'bypassed' } }),
  ];
  const measured = measureAt(change(value), all, day(30));
  assert.deepEqual(measured.placed.map(placed => placed.bin),
    ['counted', 'straddled', 'open', 'noResult', 'straddled', 'unknownVersion', 'unknownVersion', 'bypassed']);
  const { after } = sides(measured);
  assert.equal(after.counted, 1);
  assert.equal(after.counted + after.open + after.straddled + after.unknownVersion + after.noResult + after.bypassed, all.length);
});

test('a difference is stated only where 10 on each side bear it out', () => {
  const value = timeline([{ at: day(10), version: 'v1' }]);
  const measure = (before: [number, number], after: [number, number]) => sides(measureAt(change(value),
    [...cases('v0', day(8), before[0], before[1]), ...cases('v1', day(11), after[0], after[1])], day(30)));
  const lower = measure([25, 16], [46, 15]);
  assert.equal(lower.state === 'compared' && lower.difference, 'lower');
  const unclear = measure([16, 16], [34, 34]);
  assert.equal(unclear.state === 'compared' && unclear.difference, 'unclear');
  const few = measure([9, 9], [20, 20]);
  assert.equal(few.state, 'too-few');
  assert.equal(few.before.share, null);
  // A change is listed as different only on a clear difference, and as waiting before it is told to make none.
  const state = (...comparisons: typeof lower[]) => changeState({ measures: comparisons.map(comparison => ({ comparison })) as ChangeResult['measures'] });
  assert.equal(state(unclear, lower), 'different');
  assert.equal(state(unclear), 'unclear');
  assert.equal(state(unclear, { ...few, cause: 'waiting', readyInMs: DAY } as typeof few), 'waiting');
  assert.equal(state(unclear, few), 'unclear');
  assert.equal(state(few), 'too-few');
  assert.ok(Math.abs(fisherP(16, 25, 15, 46) - 0.014) < 0.001);
});

test('too few says why, and how long to wait when waiting helps', () => {
  const value = timeline([{ at: day(10), version: 'v1' }]);
  const few = (all: Case[], now: number) => {
    const comparison = measureAt(change(value), all, now).comparison;
    assert.ok(comparison.state === 'too-few');
    return comparison;
  };
  // Before cannot reach 10 even at its longest.
  assert.equal(few(cases('v0', day(8), 9), day(11)).cause, 'before-few');
  // Seven days have passed and after holds too few.
  assert.equal(few([...cases('v0', day(8), 12), ...cases('v1', day(11), 3)], day(20)).cause, 'after-few');
  // One day in, with 5 after: 10 more are due in another day. Before reaches 10 within two days.
  const waiting = few([...cases('v0', day(8), 20), ...cases('v1', day(10), 5, 5, { span: 12 * HOUR })], day(11));
  assert.ok(waiting.cause === 'waiting');
  assert.ok(waiting.readyInMs > 0 && waiting.readyInMs <= DAY);
  // A prediction of exactly the longest side still waits.
  const exactly = few([...cases('v0', day(9), 20), ...cases('v1', day(10), 5, 5, { span: HOUR })], day(13.5));
  assert.ok(exactly.cause === 'waiting');
  assert.equal(exactly.readyInMs, 3.5 * DAY);
  // Just after the change nothing is counted after it: 12 in the 7 days before give the pace.
  const early = few(cases('v0', day(5), 12), day(10) + HOUR);
  assert.ok(early.cause === 'waiting');
  assert.equal(early.readyInMs, Math.round(10 * 7 * DAY / 12 - HOUR));
  // With nothing after, it waits until the pace before would have given 10 (a day here); from then on it is too slow.
  const steady = (days: number) => few(cases('v0', day(3), 70, 70, { span: 7 * DAY }), day(10) + days * DAY);
  assert.deepEqual([0, 2, 6, 7].map(days => steady(days).cause), ['waiting', 'slow', 'slow', 'after-few']);
  // One after in a day is too slow a pace to reach 10 within the 7 days.
  assert.equal(few([...cases('v0', day(8), 12), ...cases('v1', day(10), 1)], day(11)).cause, 'slow');
});

test('a first version and a removal give the counts of the side they have, compared with nothing', () => {
  const none = (value: SettingTimeline, id: string, all: Case[]) => {
    const comparison = measureAt(change(value, id), all, day(30)).comparison;
    assert.ok(comparison.state === 'not-comparable' && (comparison.cause === 'new' || comparison.cause === 'removed'));
    return comparison;
  };
  const first = none(timeline([]), 'e0', cases('v0', day(1), 5, 4));
  assert.equal(first.before, null);
  assert.deepEqual([first.after?.counted, first.after?.positive], [5, 4]);
  const removed = none(timeline([{ at: day(10), version: null }]), 'e1', cases('v0', day(8), 3, 1));
  assert.equal(removed.after, null);
  assert.deepEqual([removed.before?.counted, removed.before?.positive], [3, 1]);
  // Nothing before a change that has both versions still counts what is after it.
  const alone = sides(measureAt(change(timeline([{ at: day(10), version: 'v1' }])), cases('v1', day(11), 4), day(30)));
  assert.deepEqual([alone.before.counted, alone.after.counted], [0, 4]);
});

test('an undone change, a first version and a save not yet in effect are not compared', () => {
  const undone = timeline([{ at: day(5), version: 'v1' }, { at: day(5) + HOUR, version: 'v2', content: 'v0' }]);
  assert.deepEqual(measureAt(change(undone), [], day(30)).comparison, { state: 'not-comparable', cause: 'reverted' });
  const first = timeline([]);
  assert.equal(measureAt(change(first, 'e0'), [], day(30)).comparison.state, 'not-comparable');
  const saved = timeline([], { saved: [day(3)] });
  assert.deepEqual(measureAt(change(saved, 's0'), [], day(30)).comparison, { state: 'not-comparable', cause: 'not-in-effect' });
});

test('the Runs without a conditions record are counted only where a counted case rests on a Run', () => {
  const value = timeline([{ at: day(5), version: 'v1' }]);
  const rest = (runs: string[][]) => runs.map((each, index): Case => ({ ...cases('v1', day(6) + index, 1)[0]!, runs: each }));
  const after = (runs: string[][]) => sides(measureAt(change(value), rest(runs), day(30), run => run === 'R2')).after.countedWithoutConditions;
  assert.equal(after([[], []]), null);
  assert.equal(after([[], ['R1']]), 0);
  assert.equal(after([[], ['R1', 'R2'], ['R3']]), 1);
});

test('other changes are those in the time compared that could reach the same cases', () => {
  const of = (id: string, project: string | null, at: number) => changeRecords(check, timeline([{ at, version: 'v1' }], { id, project }));
  const records = [...of('K1', 'P1', day(10)), ...of('K2', 'P1', day(8)), ...of('K3', null, day(11)), ...of('K4', 'P2', day(11))];
  const record = records.find(each => each.id === 'e1' && each.timeline.target.id === 'K1')!;
  // A change at the same moment is after it, and a save that changed no version in effect is not counted.
  records.push(...of('K5', 'P1', day(10)),
    ...changeRecords(check, timeline([], { id: 'K6', saved: [day(11)] })));
  const found = otherChanges(record, measureAt(record, [], day(30)).comparison, records, (a, b) => a === null || b === null || a === b);
  assert.deepEqual(found.map(other => [other.record.timeline.target.id, other.side]),
    [['K2', 'before'], ['K5', 'after'], ['K3', 'after']]);
});
