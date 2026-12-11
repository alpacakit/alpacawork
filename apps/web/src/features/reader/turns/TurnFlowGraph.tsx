import { createPortal, flushSync } from "react-dom";
import { memo, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { TurnSeat, TurnWork } from "@alpacawork/contract";
import { Icon } from "@/components/ui/icon";
import type { ConversationMark, WorkRow } from "@/domain/work-rows";
import { layoutTurnFlow, LIVE_DOT_RADIUS, LIVE_DOT_STROKE, PINCH_HALF, type FlowSize, type RowPosition } from "@/domain/turn-flow-layout";
import { useClockValue } from "@/state/clock";
import { ConversationHit } from "./TurnConversation";
import { resultIcon, seatModel } from "./turn-words";

export type FlowColumn = { seat: TurnSeat; label: string; number?: number; since?: string; last?: string };
export type GraphFocus = { rows: ReadonlySet<string>; seats: ReadonlySet<string> };

type Measurement = { positions: ReadonlyMap<string, RowPosition>; now: number | null; height: number };
const equal = (a: RowPosition | undefined, b: RowPosition) => a && a.y === b.y && a.top === b.top && a.bottom === b.bottom
  && a.panel?.[0] === b.panel?.[0] && a.panel?.[1] === b.panel?.[1];

function useMeasuredRows(host: HTMLDivElement | null, rows: readonly WorkRow[], direction: number) {
  const [measured, setMeasured] = useState<Measurement>({ positions: new Map(), now: null, height: 0 });
  const last = useRef(measured);
  useLayoutEffect(() => {
    const list = host?.querySelector("ol");
    if (!list) return;
    const elements = [...list.querySelectorAll<HTMLElement>(":scope > [data-flow-row]")];
    const now = list.querySelector("[data-flow-now]");
    const measure = (sync: boolean) => {
      const { top, height } = list.getBoundingClientRect();
      if (!height) return;
      const bounds = (el: Element) => {
        const rect = el.getBoundingClientRect();
        return { top: rect.top - top, bottom: rect.bottom - top, height: rect.height };
      };
      const positions = new Map(elements.map(el => {
        const row = bounds(el);
        const first = el.querySelector("[data-flow-first]");
        const clock = first?.querySelector("time");
        const panel = el.querySelector("[data-disclosure-body]");
        const detail = panel && bounds(panel);
        const mark = clock ? bounds(clock) : first && bounds(first);
        const y = mark?.height ? mark.top + mark.height / 2 : row.top + (el.hasAttribute("data-turn-note") ? 12 : 20);
        return [el.dataset.flowRow!, { top: row.top, bottom: row.bottom, y,
          ...(detail && detail.height > 0.5 && { panel: [detail.top, detail.bottom] as const }) }];
      }));
      const nowPosition = now ? bounds(now) : null;
      const current = nowPosition ? nowPosition.top + nowPosition.height / 2 : null;
      const before = last.current;
      if (before.height === height && before.now === current && before.positions.size === positions.size
        && [...positions].every(([key, p]) => equal(before.positions.get(key), p))) return;
      const next = { positions, height, now: current };
      last.current = next;
      if (sync) flushSync(() => setMeasured(next));
      else setMeasured(next);
    };
    measure(false);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => measure(true));
    observer.observe(list);
    for (const el of elements) observer.observe(el);
    return () => observer.disconnect();
  }, [host, rows, direction]);
  return measured;
}

export const TurnFlowGraph = memo(function TurnFlowGraph({ host, rows, columns, spans, marks, size, later, focus, narrow, width, pitch }: {
  host: HTMLDivElement | null; rows: readonly WorkRow[]; columns: readonly FlowColumn[];
  spans: TurnWork["working"]; marks: ReadonlyMap<string, ConversationMark[]>; size: FlowSize; later: 1 | -1;
  focus: GraphFocus | null; narrow: boolean; width: number; pitch: number;
}) {
  const { positions, height, now } = useMeasuredRows(host, rows, later);
  const clip = useId();
  const minute = useClockValue(time => Math.floor(time / 60000));
  const geometry = useMemo(() => layoutTurnFlow(rows, positions, columns.map(({ seat }) => seat.key), spans, marks, later, size,
    now === null ? null : { at: Math.max(minute * 60000, ...rows.map(row => Date.parse(row.at) + 1),
      ...spans.map(span => Date.parse(span.from))), y: now }, height), [rows, positions, columns, spans, marks, later, size, now, minute, height]);
  const coords = new Map(columns.map(({ seat }, index) => [seat.key, size.inset + index * pitch]));
  const waits = new Map(columns.map(({ seat }) => [seat.key, seat.role === "user" ? [] : geometry.get(seat.key)!.waits]));
  const visibleY = focus ? [...focus.rows].flatMap(key => positions.get(key)?.y ?? []) : [];
  const from = visibleY.length ? Math.min(...visibleY) - size.roundGap : 0;
  const to = visibleY.length ? Math.max(...visibleY) + size.roundGap : height;
  const hits = columns.flatMap(column => {
    const lane = geometry.get(column.seat.key)!;
    const marks = [...lane.caps, ...lane.bars.flatMap(bar => bar.pinches)].sort((a, b) => a.y - b.y);
    return marks.map((mark, index) => {
      const above = mark.y - (marks[index - 1]?.y ?? -Infinity);
      const below = (marks[index + 1]?.y ?? Infinity) - mark.y;
      return { mark, column, x: coords.get(column.seat.key)!, hitHeight: Math.min(24, above, below) };
    });
  }).sort((a, b) => a.mark.y - b.mark.y || a.x - b.x);
  if (!width || !height) return null;
  const slots = [...host?.querySelectorAll<HTMLElement>("[data-flow-hit-slot]") ?? []];
  const focusLane = (column: FlowColumn) => !focus || focus.seats.has(column.seat.key) || column.seat.role === "owner";
  return <>
    <svg aria-hidden data-flow-graph className="pointer-events-none absolute top-0 left-0 z-2" width={width} height={height}>
      {focus && <defs>
        <clipPath id={clip}><rect x={0} y={from} width={width} height={Math.max(0, to - from)} /></clipPath>
      </defs>}
      {columns.map(column => {
        const { seat } = column, lane = geometry.get(seat.key)!, x = coords.get(seat.key)!;
        const lit = focusLane(column);
        const limit = !!focus && lit && seat.role !== "owner";
        const paths = (stroke: ReactNode) => limit
          ? <><g className="flow-dim">{stroke}</g><g clipPath={`url(#${clip})`}>{stroke}</g></>
          : stroke;
        return <g key={seat.key} data-flow-lane={seat.key} className={!lit ? "flow-dim" : undefined}>
          {paths(waits.get(seat.key)!.map(([a, b], index) => <line key={index} data-flow-wait x1={x} x2={x} y1={a} y2={b}
            stroke="var(--flow-idle)" strokeDasharray={`0 ${size.pitch === 10 ? 5 : 6}`} strokeWidth={2} strokeLinecap="round" />))}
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
                const inner = size.bar / 2 + size.gutter, outer = inner + size.chevron, h = size.pitch === 16 ? 3 : 2.5;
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
          {lane.live && now !== null && <circle data-flow-live cx={x} cy={now} r={LIVE_DOT_RADIUS} fill="var(--lit)" stroke="var(--flow-working)"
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
    </svg>
    {hits.map(({ mark, x, column, hitHeight }) => {
      const slot = slots.find(el => (positions.get(el.dataset.flowHitSlot ?? "")?.y ?? Infinity) > mark.y);
      return slot && createPortal(<ConversationHit {...{ mark, x, narrow, hitHeight }} label={column.label} model={seatModel(column.seat)} />, slot, mark.events[0]?.id);
    })}
  </>;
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
  const radius = Math.min(pitch * 0.43, size.pitch === 16 ? 7 : size.pitch === 12 ? 5.5 : 4.5);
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
      ? <circle cx={x} cy={y} r={head ? radius - .75 : tail - .25} fill="var(--lit)" stroke="var(--ink)" strokeWidth={1.5} />
      : <path d={`M${end} ${y}l${-sign * arrow} -2.5v5Z`} fill="var(--flow-handover)" />}
  </>;
}
