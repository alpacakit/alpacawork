import { Fragment, memo, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { TurnSeat, TurnWork } from "@alpacawork/contract";
import { onFoldFrame, onFoldSettled } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import type { ConversationMark, WorkRow } from "@/domain/work-rows";
import { layoutTurnFlow, workingAmong, LIVE_COMPACTION_SPACE, LIVE_DOT_RADIUS, LIVE_DOT_STROKE, PINCH_HALF, type FlowSize, type RowPosition } from "@/domain/turn-flow-layout";
import { useClockValue } from "@/state/clock";
import { useStagedCount } from "../staged-count";
import { ConversationHit, type ConversationGroup } from "./TurnConversation";
import { resultIcon, seatModel } from "./turn-words";

export type FlowColumn = { seat: TurnSeat; label: string; number?: number; since?: string; last?: string };
export type GraphFocus = { rows: ReadonlySet<string>; seats: ReadonlySet<string> };

type Measurement = { rows: readonly WorkRow[]; positions: ReadonlyMap<string, RowPosition>; now: number | null; height: number };
const NOW_LINE_HEIGHT = 30;
/** Diameter of a wait dot. */
const WAIT_DOT = 2;
/** Progressive mounting window for a turn's work rows: paint the first screen immediately and append across frames until all rows exist. */
const INITIAL_ROWS = 10;
const CHUNK_ROWS = 8;
/** Sub-pixel tolerance for getBoundingClientRect() relative differences (absorbs float32 transform rounding during compositor folds). */
const SAME_PX = 0.25;
const samePx = (a: number, b: number) => Math.abs(a - b) < SAME_PX;
const sameRange = (a: readonly [number, number] | undefined, b: readonly [number, number] | undefined) =>
  a === b || (!!a && !!b && samePx(a[0], b[0]) && samePx(a[1], b[1]));
const equal = (a: RowPosition | undefined, b: RowPosition) =>
  !!a && samePx(a.y, b.y) && samePx(a.top, b.top) && samePx(a.bottom, b.bottom) && sameRange(a.panel, b.panel);

function useMeasuredRows(listRef: RefObject<HTMLOListElement | null>, rows: readonly WorkRow[], direction: number, live: boolean) {
  const [measured, setMeasured] = useState<Measurement>({ rows: [], positions: new Map(), now: null, height: 0 });
  const last = useRef(measured);
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const entries = [...list.querySelectorAll<HTMLElement>(":scope > [data-flow-row]")].map(el => {
      const first = el.querySelector("[data-flow-first]");
      return { el, key: el.dataset.flowRow!, note: el.hasAttribute("data-turn-note"), first, clock: first?.querySelector("time") ?? null };
    });
    const now = list.querySelector("[data-flow-now] > span");
    const measure = () => {
      const { top, height } = list.getBoundingClientRect();
      if (!height) return;
      const bounds = (el: Element) => {
        const rect = el.getBoundingClientRect();
        return { top: rect.top - top, bottom: rect.bottom - top, height: rect.height };
      };
      const positions = new Map(entries.map(({ el, key, note, first, clock }) => {
        const row = bounds(el);
        const lastChild = el.lastElementChild;
        const body = lastChild?.hasAttribute("data-disclosure-body") ? lastChild : null;
        const panel = body && (body.getAttribute("data-open") === "true" || (body.firstElementChild?.childElementCount ?? 0) > 0) ? body : null;
        const detail = panel && bounds(panel);
        // A folding panel is laid out at one height throughout; its edge is drawn where its clip has got.
        if (detail && panel.firstElementChild) detail.bottom = Math.min(detail.bottom, bounds(panel.firstElementChild).bottom);
        const mark = clock ? bounds(clock) : first && bounds(first);
        const y = mark?.height ? mark.top + mark.height / 2 : row.top + (note ? 12 : 20);
        return [key, { top: row.top, bottom: row.bottom, y,
          ...(detail && detail.bottom - detail.top > 0.5 && { panel: [detail.top, detail.bottom] as const }) }];
      }));
      const nowPosition = now ? bounds(now) : null;
      const current = nowPosition ? nowPosition.top + nowPosition.height / 2 : null;
      const before = last.current;
      const sameNow = before.now === current || (before.now !== null && current !== null && samePx(before.now, current));
      if (before.rows === rows && samePx(before.height, height) && sameNow && before.positions.size === positions.size
        && [...positions].every(([key, p]) => equal(before.positions.get(key), p))) return;
      const next = { rows, positions, height, now: current };
      last.current = next;
      setMeasured(next);
    };
    measure();
    // A fold moves the rows without resizing them: drawn again in each of its frames, committed within that frame, and
    // once more where it ends.
    const stopFrames = onFoldFrame(list, () => flushSync(measure));
    const stopSettled = onFoldSettled(list, measure);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(list);
    for (const { el } of entries) observer?.observe(el);
    return () => { stopFrames(); stopSettled(); observer?.disconnect(); };
  }, [listRef, rows, direction, live]);
  return measured;
}

export function TurnFlowTrack({ rows, columns, spans, marks, size, later, focus, narrow, width, pitch, nowLabel, seatMarks, all = false, requiredCount = 0, resetKey = "", renderRow, onAttention }: {
  rows: readonly WorkRow[]; columns: readonly FlowColumn[];
  spans: TurnWork["working"]; marks: ReadonlyMap<string, ConversationMark[]>; size: FlowSize; later: 1 | -1;
  focus: GraphFocus | null; narrow: boolean; width: number; pitch: number;
  nowLabel: string | null; seatMarks: boolean; all?: boolean; requiredCount?: number; resetKey?: string;
  renderRow: (row: WorkRow, index: number) => ReactNode; onAttention: (row: string | null) => void;
}) {
  const list = useRef<HTMLOListElement>(null);
  const { limit } = useStagedCount({
    total: rows.length,
    initial: INITIAL_ROWS,
    chunk: CHUNK_ROWS,
    all,
    minimum: requiredCount,
    resetKey,
  });
  const mountedCount = Math.min(rows.length, limit);
  const hasMore = mountedCount < rows.length;
  const shownRows = useMemo(() => hasMore ? rows.slice(0, mountedCount) : rows, [hasMore, mountedCount, rows]);

  const showNow = nowLabel !== null && (later === -1 || !hasMore);
  const { rows: measuredRows, positions, height, now } = useMeasuredRows(list, shownRows, later, showNow);
  const measuredSpans = useMemo(() => measuredRows === rows ? spans : workingAmong(spans, measuredRows), [measuredRows, rows, spans]);
  const minute = useClockValue(time => Math.floor(time / 60000));
  const geometry = useMemo(() => layoutTurnFlow(measuredRows, positions, columns.map(({ seat }) => seat.key), measuredSpans, marks, later, size,
    now === null ? null : { at: Math.max(minute * 60000, ...measuredRows.map(row => Date.parse(row.at) + 1),
      ...measuredSpans.map(span => Date.parse(span.to ?? span.from) + 1)), y: now }, height), [measuredRows, positions, columns, measuredSpans, marks, later, size, now, minute, height]);
  const coords = useMemo(() => new Map(columns.map(({ seat }, index) => [seat.key, size.inset + index * pitch])), [columns, size.inset, pitch]);
  const hasLiveCompaction = spans.some(span => span.to === null && coords.has(span.seat)
    && marks.get(span.seat)?.some(mark => mark.run === span.run && mark.change.change === "compacted"));
  // Keep the space for a short live bar on the past side of the Now line.
  const nowPadding = hasLiveCompaction ? LIVE_COMPACTION_SPACE + 1 - NOW_LINE_HEIGHT / 2 : 0;
  const nowRow = showNow && <li data-flow-now className="flow-now text-xs" style={{
    minHeight: NOW_LINE_HEIGHT + nowPadding, paddingBlockStart: later === 1 ? nowPadding : 0, paddingBlockEnd: later === -1 ? nowPadding : 0,
  }}><span>{nowLabel}</span></li>;
  const hits = useMemo(() => {
    const buttons = columns.flatMap(column => {
      const lane = geometry.get(column.seat.key)!;
      const placed = [...lane.caps, ...lane.bars.flatMap(bar => bar.pinches)].sort((a, b) => a.y - b.y);
      return placed.map((mark, index) => ({
        mark, column, x: coords.get(column.seat.key)!,
        hitHeight: Math.min(24, mark.y - (placed[index - 1]?.y ?? -Infinity), (placed[index + 1]?.y ?? Infinity) - mark.y),
      }));
    }).sort((a, b) => a.mark.y - b.mark.y || a.x - b.x);
    const intervals = new Map<string, ReactNode[]>();
    let rowIndex = 0;
    for (const hit of buttons) {
      while (rowIndex < measuredRows.length && (positions.get(measuredRows[rowIndex]!.key)?.y ?? Infinity) <= hit.mark.y) rowIndex++;
      const key = measuredRows[rowIndex]?.key ?? "";
      const items = intervals.get(key) ?? [];
      const group = (column: FlowColumn): ConversationGroup => ({ label: column.label, model: seatModel(column.seat), events: [] });
      const nearest = new Map<string, ConversationGroup>();
      if (narrow) for (const other of buttons) {
        const seat = other.column.seat.key;
        if (seat === hit.column.seat.key || Math.hypot(other.x - hit.x, other.mark.y - hit.mark.y) > 22) continue;
        const entry = nearest.get(seat) ?? group(other.column);
        entry.events.push(...other.mark.events);
        nearest.set(seat, entry);
      }
      const { column, ...markProps } = hit;
      items.push(<ConversationHit key={hit.mark.events[0]?.id} {...markProps} label={column.label}
        model={seatModel(column.seat)} narrow={narrow} nearby={[...nearest.values()]} />);
      intervals.set(key, items);
    }
    return intervals;
  }, [columns, coords, geometry, narrow, positions, measuredRows]);
  const marksBefore = (key: string) => {
    const items = hits.get(key);
    return items && <li role="presentation">{items}</li>;
  };
  const attention = (target: EventTarget) => (target as Element).closest<HTMLElement>("[data-flow-row]")?.dataset.flowRow ?? null;
  return <div className="relative isolate">
    <ol ref={list} className="m-0 list-none p-0" onPointerOver={event => {
      if (event.pointerType === "touch" || (event.target as Element).closest("[data-flow-conversation]")) return;
      onAttention(attention(event.target));
    }} onFocus={event => {
      const row = attention(event.target);
      if (row) onAttention(row);
    }} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) onAttention(null); }}>
      {later === -1 && nowRow}
      {/* Keep the conversation buttons in timeline order for keyboard navigation. */}
      {shownRows.map((row, index) => <Fragment key={row.key}>{marksBefore(row.key)}{renderRow(row, index)}</Fragment>)}
      {later === 1 && nowRow}
      {marksBefore("")}
    </ol>
    {!!width && !!height && <TurnFlowGraph {...{ columns, geometry, coords, positions, size, later, focus, width, pitch, height, now, narrow }} rows={measuredRows}
      fromHead={seatMarks && later === -1} />}
  </div>;
}

const TurnFlowGraph = memo(function TurnFlowGraph({ rows, columns, geometry, coords, positions, size, later, focus, width, pitch, height, now, narrow, fromHead }: {
  rows: readonly WorkRow[]; columns: readonly FlowColumn[]; geometry: ReturnType<typeof layoutTurnFlow>;
  coords: ReadonlyMap<string, number>; positions: ReadonlyMap<string, RowPosition>; size: FlowSize; later: 1 | -1;
  focus: GraphFocus | null; width: number; pitch: number; height: number; now: number | null;
  narrow: boolean;
  /** The heading's working marks sit right above the track's top edge, with Now as the first line. */
  fromHead: boolean;
}) {
  const clip = useId(), dots = useId(), trackClip = useId();
  // The phone panel spans the track. Cut out its measured area while keeping the same lane on either side.
  const panels = narrow ? [...positions.values()].flatMap(({ panel }) => panel ? [panel] : []) : [];
  const trackOutline = panels.length ? [[0, height] as const, ...panels]
    .map(([top, bottom]) => `M0 ${top}H${width}V${bottom}H0Z`).join(" ") : null;
  const waits = new Map(columns.map(({ seat }) => [seat.key, seat.role === "user" ? [] : geometry.get(seat.key)!.waits]));
  const visibleY = focus ? [...focus.rows].flatMap(key => positions.get(key)?.y ?? []) : [];
  const from = visibleY.length ? Math.min(...visibleY) - size.roundGap : 0;
  const to = visibleY.length ? Math.max(...visibleY) + size.roundGap : height;
  const focusLane = (column: FlowColumn) => !focus || focus.seats.has(column.seat.key) || column.seat.role === "owner";
  return <svg aria-hidden data-flow-graph className="pointer-events-none absolute top-0 left-0 z-2" width={width} height={height}
    clipPath={trackOutline ? `url(#${trackClip})` : undefined}>
      <defs>
        {trackOutline && <clipPath id={trackClip}><path d={trackOutline} clipRule="evenodd" /></clipPath>}
        {focus && <clipPath id={clip}><rect x={0} y={from} width={width} height={Math.max(0, to - from)} /></clipPath>}
        {/* One dot per tile, centred on each multiple of dotStep (the grid of `waitDots`) and on x 0; a lane's waits move
            there with a translate, as the pattern takes the coordinates of whatever it fills. */}
        <pattern id={dots} patternUnits="userSpaceOnUse" x={-WAIT_DOT / 2} y={-size.dotStep / 2} width={WAIT_DOT} height={size.dotStep}>
          <circle cx={WAIT_DOT / 2} cy={size.dotStep / 2} r={WAIT_DOT / 2} fill="var(--flow-idle)" />
        </pattern>
      </defs>
      {columns.map(column => {
        const { seat } = column, lane = geometry.get(seat.key)!, x = coords.get(seat.key)!;
        const lit = focusLane(column);
        const limit = !!focus && lit && seat.role !== "owner";
        // The same group stays whether or not a focus limits the lane, and only its class changes; the lit copy inside
        // the focused rows is the one part that comes and goes. A pointer moving over the rows changes the focus at
        // every row, and the lane's strokes are not rebuilt each time.
        const paths = (stroke: ReactNode) => <>
          <g className={limit ? "flow-dim" : undefined}>{stroke}</g>
          {limit && <g clipPath={`url(#${clip})`}>{stroke}</g>}
        </>;
        return <g key={seat.key} data-flow-lane={seat.key} className={!lit ? "flow-dim" : undefined}>
          {/* A dot pattern, not a dashed stroke: phone GPUs draw a long zero-length dash pattern unevenly and drop dots. */}
          {waits.get(seat.key)!.length > 0 && paths(<g transform={`translate(${x} 0)`}>
            {waits.get(seat.key)!.map(([first, last]) => <rect key={first} data-flow-wait x={-WAIT_DOT / 2} y={first - size.dotStep / 2}
              width={WAIT_DOT} height={last - first + size.dotStep} fill={`url(#${dots})`} />)}
          </g>)}
          {lane.bars.map((bar, index) => {
            const pinches = [...bar.pinches].sort((a, b) => later * (a.y - b.y));
            const points = [bar.from, ...pinches.flatMap(mark => [mark.y - later * PINCH_HALF, mark.y + later * PINCH_HALF]), bar.to];
            const stroke = points.flatMap((y, index) => index % 2 === 0 ? `M${x} ${y}V${points[index + 1]}` : []).join(" ");
            return <g key={index} style={{ color: "var(--flow-working)" }}>
              {paths(<>
                <path data-flow-bar d={stroke} fill="none" stroke="currentColor" strokeWidth={size.bar} />
                {!bar.cap && <circle cx={x} cy={bar.from} r={size.bar / 2} fill="currentColor" />}
                <circle cx={x} cy={bar.to} r={size.bar / 2} fill="currentColor" />
              </>)}
              {pinches.map(({ y, events }) => {
                const inner = size.bar / 2 + size.gutter, outer = inner + size.chevron, h = size.chevronHeight;
                return <g data-flow-pinch key={events[0]?.id} className={limit && (y < from || y > to) ? "flow-dim" : undefined}>
                  <path d={`M${x} ${y - PINCH_HALF}v${2 * PINCH_HALF}`} stroke="currentColor" strokeWidth={size.pinch} />
                  <path d={`M${x - outer} ${y - h}L${x - inner} ${y}l${-size.chevron} ${h}M${x + outer} ${y - h}L${x + inner} ${y}l${size.chevron} ${h}`}
                    fill="none" stroke="currentColor" strokeWidth={size.pinch} strokeLinecap="round" strokeLinejoin="round" />
                </g>;
              })}
            </g>;
          })}
          {lane.caps.map(({ y, row, events }) => <line key={events[0]?.id} data-flow-cap x1={x - (size.cap - 2) / 2} x2={x + (size.cap - 2) / 2}
            y1={y} y2={y} stroke="var(--flow-working)" strokeWidth={2} strokeLinecap="round" className={focus && seat.role !== "owner" && (row ? !focus.rows.has(row) : y < from || y > to) ? "flow-dim" : undefined} />)}
          {/* A live lane continues from its working mark in the heading down to its dot on the Now line. */}
          {fromHead && lane.live && now !== null && <line data-flow-head-link x1={x} x2={x} y1={0} y2={now} stroke="var(--flow-working)" strokeWidth={size.bar} />}
          {lane.live && now !== null && <circle data-flow-live cx={x} cy={now} r={LIVE_DOT_RADIUS} fill="var(--surface)" stroke="var(--flow-working)"
            strokeWidth={LIVE_DOT_STROKE} className="motion-safe:animate-pulse" />}
        </g>;
      })}
      {rows.map(row => {
        const y = positions.get(row.key)?.y;
        if (y === undefined || row.kind === "note" && row.note.of !== "ending") return null;
        const sender = row.seat ? coords.get(row.seat) : undefined, recipient = row.to ? coords.get(row.to) : undefined;
        return <g key={row.key} data-flow-transfer={row.key} className={focus && !focus.rows.has(row.key) ? "flow-dim" : undefined}>
          <Transfer {...{ row, y, sender, recipient, size, pitch }} crossings={[...coords.entries()].flatMap(([seat, x]) => {
            const lane = geometry.get(seat)!;
            return [...lane.bars.map(bar => [bar.from, bar.to] as const), ...waits.get(seat)!].some(([a, b]) => y >= Math.min(a, b) && y <= Math.max(a, b)) ? [x] : [];
          })} />
        </g>;
      })}
  </svg>;
});

function Transfer({ row, sender, recipient, y, size, pitch, crossings }: {
  row: WorkRow; sender?: number; recipient?: number; y: number; size: FlowSize; pitch: number; crossings: number[];
}) {
  const report = row.kind === "report";
  const question = row.kind === "record" && row.row.report.kind === "question";
  const failed = report && !!row.job.report?.failure || row.kind === "note" && row.note.of === "ending";
  const badge = report && row.result?.kind !== "held" ? row.result?.kind : undefined;
  const handover = sender !== undefined && recipient !== undefined && sender !== recipient;
  const x = handover ? recipient : sender ?? recipient;
  if (x === undefined) return null;
  const radius = Math.min(pitch * 0.43, size.resultRadius);
  const head = report || question || failed;
  const sign = handover ? Math.sign(recipient - sender) : 0;
  const tail = Math.min(pitch * .21, 3.5), arrow = Math.min(pitch * .36, 6);
  const end = x - sign * (head ? radius : size.bar / 2 + .5);
  const stops = handover ? crossings.filter(cross => (cross - sender) * (cross - recipient) < 0).sort((a, b) => (a - b) * sign) : [];
  const gap = size.bar / 2 + 2;
  const points = handover ? [sender + sign * tail, ...stops.flatMap(cross => [cross - sign * gap, cross + sign * gap]), end - (head ? 0 : sign * arrow)] : [];
  const line = points.flatMap((at, index) => index % 2 === 0 && (points[index + 1]! - at) * sign > 0 ? `M${at} ${y}H${points[index + 1]}` : []).join(" ");
  const result = failed ? "failed" : badge;
  return <>
    {handover && <>
      {line && <path d={line} stroke="var(--flow-handover)" strokeWidth={1.5} strokeDasharray={question ? "4 3" : undefined} />}
      <circle cx={sender} cy={y} r={tail} fill="var(--ink)" />
    </>}
    {result ? <g data-flow-result-dot={result} className={`flow-result-${result}`}>
      <circle cx={x} cy={y} r={radius} fill="var(--flow-result)" />
      <Icon name={failed ? "close" : resultIcon(badge!)} x={x - radius * .9} y={y - radius * .9}
        width={radius * 1.8} height={radius * 1.8} style={{ width: radius * 1.8, height: radius * 1.8, color: "var(--flow-on-fill)" }} strokeWidth={3} />
    </g> : head || !handover || row.kind === "record" && sender === undefined
      ? <circle cx={x} cy={y} r={head ? radius - .75 : tail - .25} fill="var(--surface)" stroke="var(--ink)" strokeWidth={1.5} />
      : <path d={`M${end} ${y}l${-sign * arrow} -2.5v5Z`} fill="var(--flow-handover)" />}
  </>;
}
