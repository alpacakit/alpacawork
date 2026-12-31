/** The shapes of a turn's timeline graph. The graph and the legend that explains it both draw them, so they stay one. */
import { Icon } from "@/components/ui/icon";
import { LIVE_DOT_RADIUS, LIVE_DOT_STROKE, PINCH_HALF, type FlowSize } from "@/domain/turn-flow-layout";
import type { ResultKind } from "@/domain/work-rows";
import { resultIcon } from "./turn-words";

/** Diameter of a wait dot. */
const WAIT_DOT = 2;
/** What bars and pinches take their colour from: the graph's own blue, finished work too, so that the line of work is
 * followed by one colour. */
export const WORKING_INK = { color: "var(--flow-working)" } as const;
/** How a row's mark ends: the colour and glyph of its result, or of work that ended with none. */
export type FlowMark = Exclude<ResultKind, "held"> | "failed";

/** One dot per tile, centred on each multiple of dotStep (the grid of `waitDots`) and on x 0; a lane's waits move
 * there with a translate, as the pattern takes the coordinates of whatever it fills. */
export const WaitPattern = ({ id, size }: { id: string; size: FlowSize }) =>
  <pattern id={id} patternUnits="userSpaceOnUse" x={-WAIT_DOT / 2} y={-size.dotStep / 2} width={WAIT_DOT} height={size.dotStep}>
    <circle cx={WAIT_DOT / 2} cy={size.dotStep / 2} r={WAIT_DOT / 2} fill="var(--flow-idle)" />
  </pattern>;

/** A wait from its first dot to its last, at x 0. */
export const WaitDots = ({ first, last, size, pattern }: { first: number; last: number; size: FlowSize; pattern: string }) =>
  <rect data-flow-wait x={-WAIT_DOT / 2} y={first - size.dotStep / 2} width={WAIT_DOT} height={last - first + size.dotStep} fill={`url(#${pattern})`} />;

/** A span of work, broken where a compaction pinches it; its start is left flat under a cap (a new conversation). */
export function FlowBar({ x, from, to, cap, pinches = [], later, size }: {
  x: number; from: number; to: number; cap?: boolean; pinches?: readonly { y: number }[]; later: 1 | -1; size: FlowSize;
}) {
  const ordered = [...pinches].sort((a, b) => later * (a.y - b.y));
  const points = [from, ...ordered.flatMap(mark => [mark.y - later * PINCH_HALF, mark.y + later * PINCH_HALF]), to];
  const stroke = points.flatMap((y, index) => index % 2 === 0 ? `M${x} ${y}V${points[index + 1]}` : []).join(" ");
  return <>
    <path data-flow-bar d={stroke} fill="none" stroke="currentColor" strokeWidth={size.bar} />
    {!cap && <circle cx={x} cy={from} r={size.bar / 2} fill="currentColor" />}
    <circle cx={x} cy={to} r={size.bar / 2} fill="currentColor" />
  </>;
}

/** A compaction of the conversation, pressing its bar thin. */
export function FlowPinch({ x, y, size, className }: { x: number; y: number; size: FlowSize; className?: string }) {
  const inner = size.bar / 2 + size.gutter, outer = inner + size.chevron, h = size.chevronHeight;
  return <g data-flow-pinch className={className}>
    <path d={`M${x} ${y - PINCH_HALF}v${2 * PINCH_HALF}`} stroke="currentColor" strokeWidth={size.pinch} />
    <path d={`M${x - outer} ${y - h}L${x - inner} ${y}l${-size.chevron} ${h}M${x + outer} ${y - h}L${x + inner} ${y}l${size.chevron} ${h}`}
      fill="none" stroke="currentColor" strokeWidth={size.pinch} strokeLinecap="round" strokeLinejoin="round" />
  </g>;
}

/** Where a new conversation began. */
export const FlowCap = ({ x, y, size, className }: { x: number; y: number; size: FlowSize; className?: string }) =>
  <line data-flow-cap x1={x - (size.cap - 2) / 2} x2={x + (size.cap - 2) / 2} y1={y} y2={y} stroke="var(--flow-working)" strokeWidth={2}
    strokeLinecap="round" className={className} />;

/** Work still going on. */
export const FlowLiveDot = ({ x, y, className }: { x: number; y: number; className?: string }) =>
  <circle data-flow-live cx={x} cy={y} r={LIVE_DOT_RADIUS} fill="var(--surface)" stroke="var(--flow-working)" strokeWidth={LIVE_DOT_STROKE} className={className} />;

/**
 * What went between two lanes, or stands on one: an arrow (handed over), or with `head` a ring (a report; dashed for
 * a question), or with `result` the badge of how it ended.
 */
export function FlowTransfer({ sender, recipient, y, size, pitch, crossings = [], head, question, result }: {
  sender?: number; recipient?: number; y: number; size: FlowSize; pitch: number; crossings?: readonly number[];
  head?: boolean; question?: boolean; result?: FlowMark;
}) {
  const handover = sender !== undefined && recipient !== undefined && sender !== recipient;
  const x = handover ? recipient : sender ?? recipient;
  if (x === undefined) return null;
  const radius = Math.min(pitch * 0.43, size.resultRadius);
  const sign = handover ? Math.sign(recipient - sender) : 0;
  const tail = Math.min(pitch * .21, 3.5), arrow = Math.min(pitch * .36, 6);
  const end = x - sign * (head ? radius : size.bar / 2 + .5);
  const stops = handover ? crossings.filter(cross => (cross - sender) * (cross - recipient) < 0).sort((a, b) => (a - b) * sign) : [];
  const gap = size.bar / 2 + 2;
  const points = handover ? [sender + sign * tail, ...stops.flatMap(cross => [cross - sign * gap, cross + sign * gap]), end - (head ? 0 : sign * arrow)] : [];
  const line = points.flatMap((at, index) => index % 2 === 0 && (points[index + 1]! - at) * sign > 0 ? `M${at} ${y}H${points[index + 1]}` : []).join(" ");
  return <>
    {handover && <>
      {line && <path d={line} stroke="var(--flow-handover)" strokeWidth={1.5} strokeDasharray={question ? "4 3" : undefined} />}
      <circle cx={sender} cy={y} r={tail} fill="var(--ink)" />
    </>}
    {result ? <g data-flow-result-dot={result} className={`flow-result-${result}`}>
      <circle cx={x} cy={y} r={radius} fill="var(--flow-result)" />
      <Icon name={result === "failed" ? "close" : resultIcon(result)} x={x - radius * .9} y={y - radius * .9}
        width={radius * 1.8} height={radius * 1.8} style={{ width: radius * 1.8, height: radius * 1.8, color: "var(--flow-on-fill)" }} strokeWidth={3} />
    </g> : head || !handover
      ? <circle cx={x} cy={y} r={head ? radius - .75 : tail - .25} fill="var(--surface)" stroke="var(--ink)" strokeWidth={1.5} />
      : <path d={`M${end} ${y}l${-sign * arrow} -2.5v5Z`} fill="var(--flow-handover)" />}
  </>;
}
