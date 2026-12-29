import type { TurnWork } from "@alpacawork/contract";
import type { ConversationMark, WorkRow } from "./work-rows";

type Range = readonly [number, number];
export type RowPosition = { top: number; y: number; bottom: number; panel?: Range };
type Span = TurnWork["working"][number];

export const flowSizes = {
  wide: { pitch: 16, bar: 4, inset: 12, clear: 14, cap: 10, roundGap: 14, arrowGap: 9, pinch: 1.5,
    chevron: 3, chevronHeight: 3, gutter: 1.5, dotStep: 6, resultRadius: 7 },
  dense: { pitch: 12, bar: 3, inset: 12, clear: 12, cap: 8, roundGap: 12, arrowGap: 8, pinch: 1.25,
    chevron: 2.5, chevronHeight: 2.5, gutter: 1, dotStep: 6, resultRadius: 5.5 },
  tight: { pitch: 10, bar: 3, inset: 12, clear: 12, cap: 7, roundGap: 11, arrowGap: 8, pinch: 1.25,
    chevron: 1.5, chevronHeight: 2.5, gutter: 0.25, dotStep: 5, resultRadius: 4.5 },
} as const;
export type FlowSize = typeof flowSizes[keyof typeof flowSizes];

export type PlacedMark = { y: number; events: ConversationMark[]; row?: string };
type ColumnGeometry = {
  /** `live`: someone is at work on the bar now. Overlapping work is drawn as one bar, live while any of it is. */
  bars: { from: number; to: number; cap: boolean; live: boolean; pinches: PlacedMark[] }[];
  /** The first and last dot of each wait (`waitDots`). */
  waits: Range[];
  caps: PlacedMark[];
  live: boolean;
};

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
const chronological = (a: { at: string }, b: { at: string }) => Date.parse(a.at) - Date.parse(b.at);
const PINCH_STEP = 12;
const PINCH_END_CLEARANCE = 12;
export const PINCH_HALF = 4;
export const LIVE_DOT_RADIUS = 3;
export const LIVE_DOT_STROKE = 2;
const LIVE_DOT_CLEARANCE = PINCH_END_CLEARANCE + LIVE_DOT_RADIUS + LIVE_DOT_STROKE / 2;
export const LIVE_COMPACTION_SPACE = PINCH_END_CLEARANCE + LIVE_DOT_CLEARANCE;
const LIVE_END_GAP = LIVE_DOT_RADIUS + LIVE_DOT_STROKE / 2 + 4;

/** Keep marks out of the row's ink and the expanded panel. The last mark in each available space holds any overflow. */
export function placePinches(events: readonly ConversationMark[], from: number, to: number, later: 1 | -1,
  blocks: readonly Range[], yAt: (at: string) => number): PlacedMark[] {
  const start = Math.min(from, to) + PINCH_END_CLEARANCE, end = Math.max(from, to) - PINCH_END_CLEARANCE;
  if (!events.length || start > end) return [];
  let spaces: Range[] = [[start, end]];
  for (const [a, b] of blocks) {
    spaces = spaces.flatMap(([low, high]) => {
      if (b <= low || a >= high) return [[low, high]];
      const remaining: Range[] = [];
      if (low <= a) remaining.push([low, a]);
      if (b <= high) remaining.push([b, high]);
      return remaining;
    });
  }
  if (!spaces.length) return [];
  const groups = spaces.map(bounds => ({ bounds, events: [] as { event: ConversationMark; ideal: number }[] }));
  for (const event of [...events].sort(chronological)) {
    const ideal = yAt(event.at);
    const distance = ([a, b]: Range) => Math.abs(ideal - clamp(ideal, a, b));
    const nearest = groups.reduce((best, group) => distance(group.bounds) < distance(best.bounds) ? group : best);
    nearest.events.push({ event, ideal });
  }
  return groups.flatMap(({ bounds: [low, high], events: group }) => {
    if (!group.length) return [];
    const count = Math.min(group.length, Math.floor((high - low) / PINCH_STEP) + 1);
    const mean = group.reduce((sum, item) => sum + item.ideal, 0) / group.length;
    const length = (count - 1) * PINCH_STEP;
    const first = clamp(mean - length / 2, low, high - length) + (later === 1 ? 0 : length);
    return Array.from({ length: count }, (_, i) => ({
      y: first + later * i * PINCH_STEP,
      events: group.slice(i, i === count - 1 ? undefined : i + 1).map(item => item.event),
    }));
  });
}

/**
 * Where a wait's dots go: the first and last of them on one grid of `step` shared by every lane, so neighbouring dots
 * line up and none is cut in half. A wait with no grid point inside draws no dots.
 */
export function waitDots(waits: readonly Range[], step: number): Range[] {
  return waits.flatMap(([a, b]): Range[] => {
    const first = Math.ceil(Math.min(a, b) / step) * step, last = Math.floor(Math.max(a, b) / step) * step;
    return first <= last ? [[first, last]] : [];
  });
}

export const capAt = (start: number, later: 1 | -1, gap: number) => start - later * gap;

/** Time stands still alongside a row and its panel. Only the gaps between rows interpolate. */
function timelineTime(rows: readonly { at: number; position: RowPosition }[], later: 1 | -1, now: { at: number; y: number } | null) {
  const anchors = rows.map(({ at, position: { y, top, bottom } }) => ({ at, y, before: later === 1 ? top : bottom, after: later === 1 ? bottom : top }));
  if (now) anchors.push({ ...now, before: now.y, after: now.y });
  return (value: string) => {
    const at = Date.parse(value);
    let left = 0, right = anchors.length;
    while (left < right) {
      const middle = Math.floor((left + right) / 2);
      if (anchors[middle]!.at < at) left = middle + 1;
      else right = middle;
    }
    const next = anchors[left], prev = anchors[left - 1];
    if (next?.at === at) return next.y;
    if (!prev) return next?.before ?? 0;
    if (!next) return prev.after;
    return prev.after + (next.before - prev.after) * (at - prev.at) / (next.at - prev.at);
  };
}

const rangeFrom = (range: Span) => Date.parse(range.from);
const rangeTo = (range: Span) => range.to ? Date.parse(range.to) : Infinity;

function rowRuns(row: WorkRow): (string | undefined)[] {
  switch (row.kind) {
    case "request": return [row.starts?.run, row.request.askerRun];
    case "report": return [row.job.report?.run];
    case "record": return [row.row.report.wroteIn];
    case "note": return row.note.of === "ending" ? [row.note.job.ending?.run] : row.note.of === "used" ? row.note.job.runs : [];
    default: return [];
  }
}

const inSpan = (at: number, span: Span) => at >= rangeFrom(span) && at <= rangeTo(span);
const touchesSeat = (row: WorkRow, seat: string) => row.seat === seat || row.to === seat;

/** A filtered view keeps ongoing work and the executions that participated in the remaining rows. */
export function workingAmong(working: TurnWork["working"], rows: readonly WorkRow[]): TurnWork["working"] {
  const runs = new Set(rows.flatMap(rowRuns));
  const exchanges = rows.map(row => ({ row, at: Date.parse(row.at) }));
  return working.filter(span => span.to === null || runs.has(span.run)
    || exchanges.some(({ row, at }) => touchesSeat(row, span.seat) && inSpan(at, span)));
}

export function layoutTurnFlow(rows: readonly WorkRow[], positions: ReadonlyMap<string, RowPosition>, columns: readonly string[],
  working: TurnWork["working"], marks: ReadonlyMap<string, ConversationMark[]>, later: 1 | -1, size: FlowSize,
  now: { at: number; y: number } | null, height: number): Map<string, ColumnGeometry> {
  const measured = rows.flatMap(row => {
    const position = positions.get(row.key);
    return position ? [{ row, at: Date.parse(row.at), position }] : [];
  }).sort((a, b) => a.at - b.at || later * (a.position.y - b.position.y));
  const yAt = timelineTime(measured, later, now);
  const blocks: Range[] = measured.flatMap(({ position: { y, panel } }) => [
    [y - size.clear, y + size.clear],
    ...(panel ? [[panel[0] - 6, panel[1] + 6] as Range] : []),
  ]);
  const starts = new Map<string, WorkRow>(), ends = new Map<string, RowPosition>();
  for (const { row, position } of measured) {
    if (row.kind === "request" && row.starts) starts.set(row.starts.run, row);
    const run = row.kind === "report" ? row.job.report?.run
      : row.kind === "note" && row.note.of === "ending" ? row.note.job.ending?.run
      : row.kind === "record" ? row.row.report.wroteIn : undefined;
    // An explicit result or end anchors an endpoint. A record can do that only at the Run's end time.
    const span = run && working.find(span => span.run === run);
    if (run && (row.kind !== "record" || span && span.to && Date.parse(span.to) === Date.parse(row.at))) ends.set(run, position);
  }

  return new Map(columns.map(seat => {
    const touches = measured.filter(({ row }) => touchesSeat(row, seat));
    const spans = working.filter(span => span.seat === seat).sort((a, b) => rangeFrom(a) - rangeFrom(b));
    const changes = new Map<string, ConversationMark[]>();
    for (const event of marks.get(seat) ?? []) {
      const events = changes.get(event.run) ?? [];
      events.push(event);
      changes.set(event.run, events);
    }
    const caps: PlacedMark[] = [];
    const strokes: { from: number; to: number; cap: boolean; live: boolean; events: ConversationMark[] }[] = [];
    const position = (y: number) => clamp(y, 1, height - 1);
    for (const span of spans) {
      const start = starts.get(span.run), end = ends.get(span.run);
      const startMarker = start && positions.get(start.key);
      const inRun = touches.filter(({ at }) => inSpan(at, span));
      const earliest = inRun[0], latest = inRun.at(-1);
      const events = changes.get(span.run) ?? [];
      const fresh = events.find(event => event.change.change === "new");
      const compacted = events.filter(event => event.change.change === "compacted");
      const gap = fresh ? start?.seat === seat ? size.roundGap : size.arrowGap : 6;
      let from = startMarker ? capAt(startMarker.y, later, fresh ? gap : 0) : yAt(span.from);
      if (!startMarker && earliest && (earliest.position.y - from) * later < gap) from = capAt(earliest.position.y, later, gap);
      let to = span.to === null && now ? now.y : end?.y ?? yAt(span.to ?? span.from);
      if (span.to && !end && latest && (to - latest.position.y) * later < 6) to = latest.position.y + later * 6;
      if (span.to !== null && now && (now.y - to) * later < LIVE_END_GAP) to = now.y - later * LIVE_END_GAP;
      // Leave room for a compaction even when filtering packs the whole live run next to Now.
      if (span.to === null && now && compacted.length && (to - from) * later < LIVE_COMPACTION_SPACE) {
        from = capAt(to, later, LIVE_COMPACTION_SPACE);
      }
      from = position(from);
      to = position(to);
      if ((to - from) * later < 4) {
        if (span.to !== null) continue;
        from = position(to - later * 4);
      }
      const previous = strokes.at(-1);
      const overlaps = !!previous && (previous.to - from) * later >= 0;
      if (fresh) caps.push({ y: overlaps ? startMarker?.y ?? yAt(fresh.at) : from, events: [fresh], row: start?.key });
      if (overlaps) {
        if ((to - previous.to) * later > 0) previous.to = to;
        previous.live ||= span.to === null;
        previous.events.push(...compacted);
      } else strokes.push({ from, to, cap: !!fresh, live: span.to === null, events: compacted });
    }
    const live = spans.some(span => span.to === null);
    const exclusions: Range[] = [...blocks, ...caps.map(({ y }): Range => [y - PINCH_END_CLEARANCE, y + PINCH_END_CLEARANCE])];
    if (live && now) exclusions.push([now.y - LIVE_DOT_CLEARANCE, now.y + LIVE_DOT_CLEARANCE]);
    const bars = strokes.map(({ events, ...bar }) => ({
      ...bar, pinches: placePinches(events, bar.from, bar.to, later, exclusions, yAt),
    }));
    const waits: Range[] = [];
    const wait = (from: number | undefined, to: number | undefined) => {
      if (from !== undefined && to !== undefined && (to - from) * later >= 12) waits.push([from + later * 6, to - later * 6]);
    };
    let previous = touches[0]?.position.y;
    for (const bar of bars) { wait(previous, bar.from); previous = bar.to; }
    const last = touches.at(-1);
    const pending = last?.row.kind === "report" && (!last.row.result || last.row.result.kind === "held"
      || last.row.result.kind === "sentBack" && !last.row.result.next && !last.row.result.verdict.next?.later);
    wait(previous, pending && now ? now.y : last?.position.y);
    return [seat, { bars, caps, waits: waitDots(waits, size.dotStep), live }];
  }));
}
