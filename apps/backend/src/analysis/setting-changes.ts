/**
 * The one rule by which a change of a setting is counted, whatever the kind of setting: which edits make one change, how
 * long the sides before and after it are, which count each subject falls in, whether the two shares differ, and which
 * other settings changed in the same time. It reads no database or file; `setting-sources.ts` supplies each kind's edits,
 * versions and subjects.
 */
import type { SettingChange, SettingComparison, SettingEdit, SettingKind, SettingSide, SettingSubject,
  SettingWindow } from '@alpacawork/contract/setting-changes';
import { iso, shareOf } from './rules.js';

const HOUR = 3_600_000;
/** Edits of one setting within this time of the first make one change. */
const GROUP_MS = 12 * HOUR;
/** The longest a side grows. */
const WINDOW_MS = 7 * 24 * HOUR;
/** Under this many counted subjects a side has no share and the two are not compared. */
const ENOUGH = 10;
const ALPHA = 0.05;

export type SettingKindRules = {
  kind: SettingKind;
  measure: SettingChange['measure'];
  basis: SettingChange['basis'];
  /** Whether subjects exist while the setting does not. If not, a first version has nothing to compare with. */
  countsWithoutVersion: boolean;
  /** Whether a subject runs as Runs, whose conditions record can be missing. */
  hasRuns: boolean;
};

/** One edit, before this calculation decides whether it changed the version in effect. */
export type SettingPoint = Omit<SettingEdit, 'at' | 'lastSeenBefore' | 'effective' | 'reason' | 'task'> & {
  at: number; lastSeenBefore: number | null; task: string | null; reasonId: number | null;
  /** False where no record tells which version a subject ran under, so nothing is counted. */
  supported: boolean;
};
/** From `from` on, `version` is in effect for subjects that begin. */
export type SettingSpan = {
  from: number;
  version: string | null;
  /** A mark of what the version holds: equal marks mean the change was undone. */
  content: string | null;
  cause: { by: 'edit'; edit: string } | { by: 'expiry' | 'inherited' };
};
export type SettingTimeline = {
  target: SettingChange['target'];
  /** Since when the versions of this setting are known; null when they are known from its beginning. */
  recordedFrom: number | null;
  /** What is in effect before the first span. */
  initial: { version: string | null; content: string | null };
  /** Oldest first. */
  edits: SettingPoint[];
  /** Oldest first, a coming expiry included. */
  spans: SettingSpan[];
};

export type Subject = {
  /** The `target.id` of the setting this subject is counted for. */
  target: string;
  ref: SettingSubject['ref'];
  runs: string[];
  began: number;
  /** When the result came out; null with no result. */
  settled: number | null;
  /** Finished, with or without a result. */
  ended: boolean;
  positive: boolean | null;
  /** The version it ran under: one version, two, none that can be told, or another choice that took precedence. */
  version: { state: 'known'; id: string | null } | { state: 'mixed' | 'unreadable' | 'bypassed' };
  /** Whether a Run of it lacks its conditions record; asked only of counted subjects. Null without Runs. */
  unconfirmed: (() => boolean) | null;
};

/** One change: the rows of the list. */
export type SettingRecord = {
  rules: SettingKindRules;
  timeline: SettingTimeline;
  /** The first edit that changed the version in effect. */
  id: string;
  row: 'changed' | 'not-live' | 'unsupported';
  /** When the version in effect first and last changed. */
  h1: number; h2: number;
  points: (SettingPoint & { effective: boolean })[];
};

/** Splits one setting's edits into its changes. */
export function settingRecords(rules: SettingKindRules, timeline: SettingTimeline): SettingRecord[] {
  const boundaries = new Set(timeline.spans.flatMap(span => span.cause.by === 'edit' ? [span.cause.edit] : []));
  const points = [...timeline.edits].sort((a, b) => a.at - b.at).map(point => ({ ...point, effective: boundaries.has(point.id) }));
  const single = (point: (typeof points)[number], row: SettingRecord['row']): SettingRecord =>
    ({ rules, timeline, id: point.id, row, h1: point.at, h2: point.at, points: [point] });
  const records: SettingRecord[] = [];
  let group: SettingRecord | null = null, pending: typeof points = [];
  for (const point of points) {
    if (!point.supported) records.push(single(point, 'unsupported'));
    else if (!point.effective) pending.push(point);
    else {
      if (group && point.at - group.h1 <= GROUP_MS) {
        group.points.push(...pending, point);
        group.h2 = point.at;
      } else records.push(group = { rules, timeline, id: point.id, row: 'changed', h1: point.at, h2: point.at, points: [...pending, point] });
      pending = [];
    }
  }
  return [...records, ...pending.map(point => single(point, 'not-live'))];
}

type Version = { version: string | null; content: string | null };
/** What is in effect at `at`; with `before`, what was in effect just before it. */
export function versionAt(timeline: SettingTimeline, at: number, before = false): Version {
  let found: Version = timeline.initial;
  for (const span of timeline.spans) {
    if (before ? span.from >= at : span.from > at) break;
    found = span;
  }
  return found;
}

/** How long the two sides are now, and how long they can grow. */
function windowOf({ timeline, h1, h2 }: SettingRecord, now: number): { window: SettingWindow; length: number } {
  const previous = timeline.spans.filter(span => span.from < h1).at(-1), next = timeline.spans.find(span => span.from > h2);
  const limits: [number, SettingWindow['limitedBy']][] = [[WINDOW_MS, 'seven-days']];
  if (previous) limits.push([h1 - previous.from, 'previous-version']);
  else if (timeline.recordedFrom !== null) limits.push([h1 - timeline.recordedFrom, 'record-start']);
  if (next) limits.push([next.from - h2, next.cause.by === 'edit' ? 'next-edit' : next.cause.by]);
  const [maxMs, limitedBy] = limits.reduce((shortest, limit) => limit[0] < shortest[0] ? limit : shortest);
  const length = Math.max(0, Math.min(maxMs, now - h2));
  return { window: { maxMs, limitedBy, closed: length === maxMs && now - h1 >= GROUP_MS }, length };
}

type Bin = NonNullable<SettingSubject['bin']>;
/** The count a subject falls in, on a side that ends at `to` and ran under `expected`. */
function binOf(subject: Subject, expected: string | null, to: number, now: number): Bin {
  if (subject.version.state === 'bypassed') return 'bypassed';
  if (subject.version.state === 'mixed') return 'straddled';
  if (subject.version.state !== 'known' || subject.version.id !== expected) return 'unresolved';
  if (subject.settled !== null && subject.positive !== null && subject.settled <= now)
    return subject.settled <= to ? 'counted' : 'straddled';
  return subject.ended ? 'noResult' : 'open';
}

/** The two-sided p of Fisher's exact test for `a` of `n` against `b` of `m`. */
export function fisherP(a: number, n: number, b: number, m: number): number {
  const factorials = [0];
  for (let i = 1; i <= n + m; i++) factorials.push(factorials[i - 1]! + Math.log(i));
  const choose = (of: number, k: number) => factorials[of]! - factorials[k]! - factorials[of - k]!;
  const good = a + b, chance = (x: number) => Math.exp(choose(n, x) + choose(m, good - x) - choose(n + m, good));
  const observed = chance(a) * (1 + 1e-7);
  let p = 0;
  for (let x = Math.max(0, good - m); x <= Math.min(n, good); x++) if (chance(x) <= observed) p += chance(x);
  return Math.min(1, p);
}

export type Placed = { subject: Subject; side: SettingSubject['side']; bin: Bin | null };
export type Measured = { during: number; comparison: SettingComparison; placed: Placed[] };

/** The sides of one change. `subjects` are those of its setting, from 7 days before it at least. */
export function measureChange(record: SettingRecord, subjects: readonly Subject[], now: number): Measured {
  const { rules, timeline, h1, h2 } = record;
  const begun = subjects.filter(subject => subject.began < now).sort((a, b) => a.began - b.began);
  const during: Placed[] = begun.filter(subject => subject.began >= h1 && subject.began < h2)
    .map(subject => ({ subject, side: 'during', bin: null }));
  const none = (cause: Extract<SettingComparison, { state: 'none' }>['cause']): Measured =>
    ({ during: during.length, comparison: { state: 'none', cause }, placed: during });
  if (record.row !== 'changed') return none(record.row);
  const earlier = versionAt(timeline, h1, true), later = versionAt(timeline, h2);
  if (earlier.content === later.content) return none('reverted');
  if (!rules.countsWithoutVersion && earlier.version === null) return none('new');
  if (!rules.countsWithoutVersion && later.version === null) return none('removed');

  const { window, length } = windowOf(record, now);
  const placed: Placed[] = [...during];
  const side = (name: 'before' | 'after', from: number, to: number, expected: string | null): SettingSide => {
    const counts: Record<Bin, number> = { counted: 0, open: 0, straddled: 0, unresolved: 0, noResult: 0, bypassed: 0 };
    let positive = 0, unconfirmed = 0;
    for (const subject of begun) {
      if (subject.began < from || subject.began >= to) continue;
      const bin = binOf(subject, expected, to, now);
      counts[bin]++;
      placed.push({ subject, side: name, bin });
      if (bin !== 'counted') continue;
      if (subject.positive) positive++;
      if (subject.unconfirmed?.()) unconfirmed++;
    }
    return { from: iso(from), to: iso(to), ...counts, positive, share: shareOf(positive, counts.counted),
      unconfirmed: rules.hasRuns ? unconfirmed : null };
  };
  const before = side('before', h1 - length, h1, earlier.version);
  const after = side('after', h2, h2 + length, later.version);
  const measured = (comparison: SettingComparison): Measured => ({ during: during.length, comparison, placed });
  const sides = { window, before, after };

  if (before.counted >= ENOUGH && after.counted >= ENOUGH) {
    const differs = fisherP(before.positive, before.counted, after.positive, after.counted) < ALPHA;
    const rise = after.positive / after.counted - before.positive / before.counted;
    return measured({ state: 'compared', difference: !differs ? 'unclear' : rise > 0 ? 'higher' : 'lower', ...sides });
  }
  // The counted subjects the side before would hold at its longest, newest first.
  const reachable = begun.filter(subject => subject.began >= h1 - window.maxMs && subject.began < h1 &&
    binOf(subject, earlier.version, h1, now) === 'counted').map(subject => subject.began).reverse();
  if (reachable.length < ENOUGH) return measured({ state: 'few', cause: 'before-short', ...sides });
  if (length >= window.maxMs) return measured({ state: 'few', cause: 'after-short', ...sides });
  // The length at which each side holds enough: before from its records, after at the pace so far.
  const needed = Math.max(h1 - reachable[ENOUGH - 1]!, ENOUGH * length / (after.counted || before.counted));
  // With nothing counted on either side there is no pace, and `needed` is not a number or has no end.
  return measured(needed <= window.maxMs
    ? { state: 'few', cause: 'waiting', readyInMs: Math.max(0, Math.round(needed - length)), ...sides }
    : { state: 'few', cause: 'slow', ...sides });
}

export type OtherChange = { record: SettingRecord; at: number; when: 'before' | 'during' | 'after' };
/**
 * The changes of other settings with an edit in the time the sides cover (the change's own edits when nothing is
 * compared) that could reach the same subjects. `reaches` tells whether two settings' projects can.
 */
export function otherChanges(record: SettingRecord, comparison: SettingComparison, records: readonly SettingRecord[],
  reaches: (a: string | null, b: string | null) => boolean): OtherChange[] {
  const { h1, h2, rules: { kind }, timeline: { target } } = record;
  const [from, to] = comparison.state === 'none' ? [h1, h2] : [Date.parse(comparison.before.from), Date.parse(comparison.after.to)];
  return records.flatMap(other => {
    // The same skill in another folder is mostly the same edit seen again.
    if (other.rules.kind === kind && (other.timeline.target.id === target.id ||
        kind === 'skill' && other.timeline.target.title === target.title)) return [];
    if (!reaches(target.project, other.timeline.target.project)) return [];
    const at = other.points.find(point => point.at >= from && point.at < to)?.at;
    return at === undefined ? [] : [{ record: other, at, when: at < h1 ? 'before' as const : at > h2 ? 'after' as const : 'during' as const }];
  }).sort((a, b) => a.at - b.at);
}
