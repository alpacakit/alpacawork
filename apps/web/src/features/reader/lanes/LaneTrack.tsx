import { memo, type CSSProperties, type ReactNode } from "react";
import { LANE, headPath, type Flow, type Toward } from "./geometry";
import { sameLanes, type RowLanes } from "./thread";

/**
 * The colours of the lines: whose a line is says it (threadLanes). You and the Coordinator have their own; the open
 * Task's owner, its members and other Tasks share one grey and are told apart by their lane; work asked for again after
 * a send-back has the sent-back colour, and work going on the working colour.
 */
export const LANE_TINT = { you: "var(--party-you)", coordinator: "var(--party-coordinator)", task: "var(--muted)", redo: "var(--sent-back)", live: "var(--working)" } as const;
export type LaneInk = keyof typeof LANE_TINT;

/**
 * A line's colour: its party's, a little faint, mixed opaque over the ground it stands on so lines that meet never
 * darken where they touch. The ground is `--lane-ground`, set by whatever holds the rows. How much of the party's colour
 * is the theme's `--lane-strength`: a part that sets `--lane-mix` to 100% on itself has the colour full.
 */
const INK = "color-mix(in srgb, var(--lane-tint) var(--lane-mix, var(--lane-strength)), var(--lane-ground, var(--lit)))";
const tinted = (ink: LaneInk): CSSProperties => ({ "--lane-tint": LANE_TINT[ink] } as CSSProperties);
/** The middle of a lane, from the left edge of the track: `--lane-inset` to the first lane, `--lane-pitch` between two. */
const x = (lane: number, shift = 0) => `calc(var(--lane-inset, 0px) + var(--lane-pitch) * ${lane} + ${shift}px)`;
/** From the row's edge on the side time comes from (`earlier`) or goes to, to its dot (`--lane-dot`, from the row's top). */
const span = (flow: Flow, side: "earlier" | "later"): CSSProperties =>
  (side === "later") === (flow === "up") ? { top: 0, height: "var(--lane-dot)" } : { top: "var(--lane-dot)", bottom: 0 };
/** Level with the dot, `size` px across it. */
const level = (size: number) => `calc(var(--lane-dot) - ${size / 2}px)`;

/**
 * A hand-over, level with the dot from the sender's lane to the receiver's: its head touches the receiver's line, or,
 * still open, it is dashed and ends in a ring on that lane.
 */
function Across({ from, to, ink, open, className }: { from: number; to: number; ink: LaneInk; open: boolean; className: string }) {
  const toward: Toward = to > from ? "right" : "left", lanes = Math.abs(to - from);
  // Short of the receiver's lane by the head and half the line it touches, or by half the ring.
  const short = open ? LANE.ring / 2 : LANE.head.length + LANE.line / 2;
  const shaft: CSSProperties = toward === "right" ? { left: x(from) } : { left: x(to, short) };
  const ground = open ? `repeating-linear-gradient(to ${toward}, ${INK} 0 2px, transparent 2px 5px)` : INK;
  return <>
    <span aria-hidden data-lane-across className={`pointer-events-none absolute ${className}`}
      style={{ ...shaft, width: `calc(var(--lane-pitch) * ${lanes} - ${short}px)`, top: level(LANE.line), height: LANE.line, background: ground, ...tinted(ink) }} />
    {open ? <span aria-hidden data-lane-ring className={`pointer-events-none absolute -translate-x-1/2 rounded-full border-[1.5px] bg-[var(--lane-ground,var(--lit))] ${className}`}
      style={{ left: x(to), width: LANE.ring, height: LANE.ring, top: level(LANE.ring), borderColor: INK, ...tinted(ink) }} />
      : <svg aria-hidden data-lane-head viewBox={`${toward === "right" ? -LANE.head.length - 0.5 : -0.5} ${-LANE.head.width / 2 - 0.5} ${LANE.head.length + 1} ${LANE.head.width + 1}`}
        className={`pointer-events-none absolute overflow-visible ${className}`}
        style={{ left: x(to, toward === "right" ? -LANE.line / 2 - LANE.head.length - 0.5 : LANE.line / 2 - 0.5), width: LANE.head.length + 1, height: LANE.head.width + 1, top: level(LANE.head.width + 1), ...tinted(ink) }}>
        <path d={headPath({ x: 0, y: 0 }, toward)} fill={INK} stroke={INK} strokeWidth={1} strokeLinejoin="round" /></svg>}
  </>;
}

export type LaneTrackProps = {
  /** What this row draws (threadLanes). */
  row: RowLanes<LaneInk>;
  /** How many lanes stand here: each has its faint line whether or not anything runs on it. */
  count: number;
  /** Which way time runs down the list this row is in. */
  flow: Flow;
  /** A mark that stands as the row's dot (a verdict's, the work going on); the plain dot otherwise. Centred on the dot's place. `false`: the row draws its mark itself, elsewhere. */
  mark?: ReactNode | false;
  /** The dot's own colour, when it is not its lane's line's (its party's, full). */
  dotInk?: LaneInk;
  /**
   * Classes the row's own parts that leave its dot take besides their own (its arrow, and the line on from it): the
   * full colour while the row is pointed at, set on each part itself by a sibling rule (`--lane-mix`). Lines of other
   * rows that pass it or end at its dot never take them.
   */
  lineClass?: string;
};

/**
 * One row's lanes, drawn inside the row's own box: put it in an element that is `relative`, as tall as the row, and
 * sets `--lane-pitch`, `--lane-dot` (and `--lane-inset`, `--lane-ground` where they differ). It reads no layout and
 * nothing in it changes on hover by a rule from an ancestor.
 */
export const LaneTrack = memo(function LaneTrack({ row, count, flow, mark, dotInk, lineClass = "" }: LaneTrackProps) {
  const line = "pointer-events-none absolute w-0.5 -translate-x-1/2 bg-[color-mix(in_srgb,var(--lane-tint)_var(--lane-mix,var(--lane-strength)),var(--lane-ground,var(--lit)))]", own = `${line} ${lineClass}`;
  const { out } = row;
  return <>
    {count > 0 && <span aria-hidden data-lane-guide className="pointer-events-none absolute inset-y-0"
      style={{ left: x(0, -LANE.guide / 2), width: `calc(var(--lane-pitch) * ${count - 1} + ${LANE.guide}px)`,
        backgroundImage: `linear-gradient(to right, var(--lane-guide, var(--rule)) ${LANE.guide}px, transparent ${LANE.guide}px)`, backgroundSize: "var(--lane-pitch) 100%" }} />}
    {row.bands.map((band, at) => <span key={`b${at}`} aria-hidden data-lane-band={band.part} className="pointer-events-none absolute -translate-x-1/2"
      style={{ left: x(band.lane), width: LANE.band, background: `color-mix(in srgb, ${band.tone} 60%, transparent)`, ...band.part === "all" ? { top: 0, bottom: 0 } : span(flow, band.part === "into" ? "earlier" : "later") }} />)}
    {row.through.map(each => <span key={`t${each.lane}`} aria-hidden data-lane-line="through" className={`${line} inset-y-0`} style={{ left: x(each.lane), ...tinted(each.ink) }} />)}
    {row.into.map(each => <span key={`i${each.lane}`} aria-hidden data-lane-line="into" className={line} style={{ left: x(each.lane), ...span(flow, "earlier"), ...tinted(each.ink) }} />)}
    {[out?.kind === "stay" ? out : null, row.stay].map((each, at) => each && <span key={`s${at}`} aria-hidden data-lane-line="stay" className={own} style={{ left: x(each.lane), ...span(flow, "later"), ...tinted(each.ink) }} />)}
    {out?.kind === "hand" && <>
      <Across from={out.from} to={out.to} ink={out.ink} open={out.end === "ring"} className={lineClass} />
      {out.carries && <span aria-hidden data-lane-line="carry" className={own} style={{ left: x(out.to), ...span(flow, "later"), ...tinted(out.line) }} />}
    </>}
    {row.dot !== null && mark !== false && (mark ? <span data-lane-mark className="pointer-events-none absolute z-1 flex -translate-1/2 items-center justify-center" style={{ left: x(row.dot), top: "var(--lane-dot)" }}>{mark}</span>
      : <span aria-hidden data-lane-dot className="pointer-events-none absolute z-1 -translate-1/2 rounded-full bg-(--lane-tint)" style={{ left: x(row.dot), top: "var(--lane-dot)", width: LANE.dot, height: LANE.dot, ...tinted(dotInk ?? "task") }} />)}
  </>;
}, (a, b) => sameLanes(a.row, b.row) && a.count === b.count && a.flow === b.flow && a.mark === b.mark && a.dotInk === b.dotInk && a.lineClass === b.lineClass);
