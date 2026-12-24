/**
 * The one rule by which a change of a setting is counted, whatever the kind of setting: which edits make one change, how
 * long the sides before and after it are, which count each subject falls in, whether the two shares differ, and which
 * other settings changed in the same time. It reads no database or file; `change-result-sources.ts` supplies each kind's edits,
 * versions and subjects.
 */
import type { ChangeComparison, ChangeMeasureId, ChangeResult, ChangeSide, ChangeSubject, ChangeWindow, SettingEdit,
  SettingKind } from '@alpacawork/contract/change-results';
import { iso, SHARE_MINIMUM, shareOf } from './rules.js';

const HOUR = 3_600_000;
/** Edits of one setting within this time of the first make one change. */
const GROUP_MS = 12 * HOUR;
/** The longest a side grows. */
const WINDOW_MS = 7 * 24 * HOUR;
const ALPHA = 0.05;

export type SettingKindRules = {
  kind: SettingKind;
  measure: ChangeMeasureId;
  basis: ChangeResult['basis'];
  /** Whether subjects exist while the setting does not. If not, a first version has nothing to compare with. */
  countsWithoutVersion: boolean;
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
  target: ChangeResult['target'];
  /** Settings of one kind with the same identity are one setting seen in two places (a skill in two folders). */
  identity: string;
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
  ref: ChangeSubject['ref'];
  runs: string[];
  began: number;
  /** When the result came out; null with no result. */
  settled: number | null;
  /** Finished, with or without a result. */
  ended: boolean;
  positive: boolean | null;
  /** The version it ran under: one version, two, none that can be told, or another choice that took precedence. */
  version: { state: 'known'; id: string | null } | { state: 'mixed' | 'unreadable' | 'bypassed' };
};

/** One change: the rows of the list. `frame` is what its sides can be, whatever the time and the subjects. */
export type ChangeRecord = ChangeEdits & { frame: ReturnType<typeof limitOf> & ReturnType<typeof sidesOf> };
/** A change as its edits make it. */
type ChangeEdits = {
  rules: SettingKindRules;
  timeline: SettingTimeline;
  /** The first edit that changed the version in effect. */
  id: string;
  row: 'changed' | 'not-live' | 'unsupported';
  /** When the version in effect first and last changed. */
  h1: number; h2: number;
  points: (SettingPoint & { effective: boolean })[];
};

/** The longest the sides of a change can be, and what ends them there. */
function limitOf({ timeline, h1, h2 }: ChangeEdits): Pick<ChangeWindow, 'maxMs' | 'limitedBy'> {
  const previous = timeline.spans.filter(span => span.from < h1).at(-1), next = timeline.spans.find(span => span.from > h2);
  const limits: [number, ChangeWindow['limitedBy']][] = [[WINDOW_MS, 'seven-days']];
  if (previous) limits.push([h1 - previous.from, 'previous-version']);
  else if (timeline.recordedFrom !== null) limits.push([h1 - timeline.recordedFrom, 'record-start']);
  if (next) limits.push([next.from - h2, next.cause.by === 'edit' ? 'next-edit' : next.cause.by]);
  const [maxMs, limitedBy] = limits.reduce((shortest, limit) => limit[0] < shortest[0] ? limit : shortest);
  return { maxMs, limitedBy };
}

/** The versions a change went between, why nothing is compared, and which of its two sides count subjects. */
function sidesOf({ rules, timeline, row, h1, h2 }: ChangeEdits) {
  const earlier = versionAt(timeline, h1, true), later = versionAt(timeline, h2);
  const undone = row !== 'changed' ? row : earlier.content === later.content ? 'reverted' as const : null;
  // Where subjects exist only while the setting does, a first or removed version has one side and nothing to compare.
  const lone = undone || rules.countsWithoutVersion ? null
    : earlier.version === null ? 'new' as const : later.version === null ? 'removed' as const : null;
  return { earlier, later, undone, lone, before: !undone && lone !== 'new', after: !undone && lone !== 'removed' };
}

/** Splits one setting's edits into its changes. */
export function changeRecords(rules: SettingKindRules, timeline: SettingTimeline): ChangeRecord[] {
  const boundaries = new Set(timeline.spans.flatMap(span => span.cause.by === 'edit' ? [span.cause.edit] : []));
  const points = [...timeline.edits].sort((a, b) => a.at - b.at).map(point => ({ ...point, effective: boundaries.has(point.id) }));
  const single = (point: (typeof points)[number], row: ChangeEdits['row']): ChangeEdits =>
    ({ rules, timeline, id: point.id, row, h1: point.at, h2: point.at, points: [point] });
  const records: ChangeEdits[] = [];
  let group: ChangeEdits | null = null, pending: typeof points = [];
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
  return [...records, ...pending.map(point => single(point, 'not-live'))]
    .map(record => ({ ...record, frame: { ...limitOf(record), ...sidesOf(record) } }));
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

export type Period = { from: number; to: number };
/** The subjects asked of a source: for each setting named (by `target.id`), the periods they may have begun in. */
export type Wanted = ReadonlyMap<string, readonly Period[]>;

/** The same time as periods that do not overlap, oldest first. */
export function mergePeriods(periods: readonly Period[]): Period[] {
  const merged: Period[] = [];
  for (const { from, to } of [...periods].sort((a, b) => a.from - b.from)) {
    const last = merged.at(-1);
    if (last && from <= last.to) last.to = Math.max(last.to, to);
    else merged.push({ from, to });
  }
  return merged;
}

/** When the subjects these changes can count began, on a side that counts or during the change. */
export function wantedBy(records: readonly ChangeRecord[]): Wanted {
  const periods = new Map<string, Period[]>();
  for (const record of records) {
    // A save not yet in effect and one that tells no version count no subject.
    if (record.row !== 'changed') continue;
    const { maxMs, before, after } = record.frame;
    const period = { from: record.h1 - (before ? maxMs : 0), to: record.h2 + (after ? maxMs : 0) };
    if (period.from === period.to) continue;
    const list = periods.get(record.timeline.target.id);
    if (list) list.push(period);
    else periods.set(record.timeline.target.id, [period]);
  }
  return new Map([...periods].map(([target, each]) => [target, mergePeriods(each)]));
}

/** How long the two sides are now, and how long they can grow. */
function windowOf(record: ChangeRecord, now: number): { window: ChangeWindow; length: number } {
  const { maxMs, limitedBy } = record.frame;
  const length = Math.max(0, Math.min(maxMs, now - record.h2));
  return { window: { maxMs, limitedBy, closed: length === maxMs && now - record.h1 >= GROUP_MS }, length };
}

type Bin = NonNullable<ChangeSubject['measures'][number]['bin']>;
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

export type Placed = { subject: Subject; side: ChangeSubject['side']; bin: Bin | null };
export type Measured = { subjectsDuring: number; comparison: ChangeComparison; placed: Placed[] };

/** One change's subjects placed and counted, before what its counted ones ran under is confirmed. */
export type Counting = {
  /** The comparison of these subjects, its sides' `unconfirmed` still to be filled. */
  comparison: ChangeComparison;
  /** The Runs behind the counted subjects: what `confirm` asks about. */
  runs: readonly string[];
  /** Fills each side's `unconfirmed`; `unrecorded` tells whether a Run lacks its conditions record. */
  confirm(unrecorded: (run: string) => boolean): Measured;
};

/** The sides of one change. `subjects` are those of its setting that began in the periods `wantedBy` names, at least. */
export function measureChange(record: ChangeRecord, subjects: readonly Subject[], now: number): Counting {
  const { h1, h2 } = record;
  const begun = subjects.filter(subject => subject.began < now).sort((a, b) => a.began - b.began);
  const during: Placed[] = begun.filter(subject => subject.began >= h1 && subject.began < h2)
    .map(subject => ({ subject, side: 'during', bin: null }));
  const { earlier, later, undone, lone } = record.frame;
  const placed: Placed[] = [...during];
  /** Each side with the Runs of its counted subjects, those without any left out. */
  const toConfirm: { side: ChangeSide; runsOf: string[][] }[] = [];
  const counting = (comparison: ChangeComparison): Counting => ({
    comparison,
    runs: toConfirm.flatMap(each => each.runsOf.flat()),
    confirm(unrecorded) {
      for (const { side, runsOf } of toConfirm)
        side.unconfirmed = runsOf.length ? runsOf.filter(runs => runs.some(unrecorded)).length : null;
      return { subjectsDuring: during.length, comparison, placed };
    },
  });
  if (undone) return counting({ state: 'not-comparable', cause: undone });
  const { window, length } = windowOf(record, now);
  const side = (name: 'before' | 'after', from: number, to: number, expected: string | null): ChangeSide => {
    const counts: Record<Bin, number> = { counted: 0, open: 0, straddled: 0, unresolved: 0, noResult: 0, bypassed: 0 };
    let positive = 0;
    const runsOf: string[][] = [];
    for (const subject of begun) {
      if (subject.began < from || subject.began >= to) continue;
      const bin = binOf(subject, expected, to, now);
      counts[bin]++;
      placed.push({ subject, side: name, bin });
      if (bin !== 'counted') continue;
      if (subject.positive) positive++;
      if (subject.runs.length) runsOf.push(subject.runs);
    }
    const counted: ChangeSide = { from: iso(from), to: iso(to), ...counts, positive, share: shareOf(positive, counts.counted),
      unconfirmed: null };
    toConfirm.push({ side: counted, runsOf });
    return counted;
  };
  const sideBefore = () => side('before', h1 - length, h1, earlier.version);
  const sideAfter = () => side('after', h2, h2 + length, later.version);
  if (lone === 'new') return counting({ state: 'not-comparable', cause: lone, window, before: null, after: sideAfter() });
  if (lone === 'removed') return counting({ state: 'not-comparable', cause: lone, window, before: sideBefore(), after: null });
  const before = sideBefore(), after = sideAfter(), sides = { window, before, after };

  if (before.counted >= SHARE_MINIMUM && after.counted >= SHARE_MINIMUM) {
    const differs = fisherP(before.positive, before.counted, after.positive, after.counted) < ALPHA;
    const rise = after.positive / after.counted - before.positive / before.counted;
    return counting({ state: 'compared', difference: !differs ? 'unclear' : rise > 0 ? 'higher' : 'lower', ...sides });
  }
  // The counted subjects the side before would hold at its longest, newest first.
  const reachable = begun.filter(subject => subject.began >= h1 - window.maxMs && subject.began < h1 &&
    binOf(subject, earlier.version, h1, now) === 'counted').map(subject => subject.began).reverse();
  if (reachable.length < SHARE_MINIMUM) return counting({ state: 'too-few', cause: 'before-short', ...sides });
  if (length >= window.maxMs) return counting({ state: 'too-few', cause: 'after-short', ...sides });
  // How often one is counted: after at its pace so far; until it counts one, at the pace of the side before at its longest.
  const every = after.counted ? length / after.counted : window.maxMs / reachable.length;
  // The length at which each side holds enough: before from its records, after at that pace.
  const needed = Math.max(h1 - reachable[SHARE_MINIMUM - 1]!, SHARE_MINIMUM * every);
  // Nothing counted after, though the pace before would have filled that side by now: that pace does not hold.
  const missed = !after.counted && length >= SHARE_MINIMUM * every;
  return counting(needed <= window.maxMs && !missed
    ? { state: 'too-few', cause: 'waiting', readyInMs: Math.max(0, Math.round(needed - length)), ...sides }
    : { state: 'too-few', cause: 'slow', ...sides });
}

export type OtherChange = { record: ChangeRecord; at: number; when: 'before' | 'during' | 'after' };
/**
 * The changes of other settings whose version in effect changed in the time the sides cover (the change's own edits when
 * nothing is compared) and that could reach the same subjects. `reaches` tells whether two settings' projects can.
 */
export function otherChanges(record: ChangeRecord, comparison: ChangeComparison, records: readonly ChangeRecord[],
  reaches: (a: string | null, b: string | null) => boolean): OtherChange[] {
  const { h1, h2, rules: { kind }, timeline: { identity, target } } = record;
  const [from, to] = comparison.state === 'not-comparable' ? [h1, h2] : [Date.parse(comparison.before.from), Date.parse(comparison.after.to)];
  return records.flatMap(other => {
    if (other.rules.kind === kind && other.timeline.identity === identity) return [];
    if (!reaches(target.project, other.timeline.target.project)) return [];
    const at = other.points.find(point => point.effective && point.at >= from && point.at < to)?.at;
    return at === undefined ? [] : [{ record: other, at, when: at < h1 ? 'before' as const : at >= h2 ? 'after' as const : 'during' as const }];
  }).sort((a, b) => a.at - b.at);
}
