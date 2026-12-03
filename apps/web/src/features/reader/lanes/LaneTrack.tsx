import { memo, type CSSProperties, type ReactNode } from "react";
import { LANE, REACH, headPath, unitBend, type Flow } from "./geometry";
import { sameLanes, type RowLanes } from "./thread";

/**
 * Whose colour a line has. You and the Coordinator have their own; the open Task's owner, its members and other Tasks
 * share one grey and are told apart by their lane and the mark at its head; work going on has the working colour.
 */
export const LANE_TINT = { you: "var(--party-you)", coordinator: "var(--party-coordinator)", task: "var(--muted)", live: "var(--working)" } as const;
export type LaneInk = keyof typeof LANE_TINT;

/**
 * A line's colour: its party's, a little faint, mixed opaque over the ground it stands on so lines that meet never
 * darken where they touch. The ground is `--lane-ground`, set by whatever holds the rows (History's page by default; the
 * box of a turn's work sets its own). How much of the party's colour is the theme's `--lane-strength`: a part that sets
 * `--lane-mix` to 100% on itself has the colour full.
 */
const INK = "color-mix(in srgb, var(--lane-tint) var(--lane-mix, var(--lane-strength)), var(--lane-ground, var(--lit)))";
const tinted = (ink: LaneInk): CSSProperties => ({ "--lane-tint": LANE_TINT[ink] } as CSSProperties);
/** The middle of a lane, from the left edge of the track: `--lane-inset` to the first lane, `--lane-pitch` between two. */
const x = (lane: number, shift = 0) => `calc(var(--lane-inset, 0px) + var(--lane-pitch) * ${lane} + ${shift}px)`;
/** A length from the row's edge on the side time comes from (`earlier`) or goes to, to `by` px beyond its dot (`--lane-dot`, from the row's top). */
const span = (flow: Flow, side: "earlier" | "later", by = 0): CSSProperties =>
  (side === "later") === (flow === "up") ? { top: 0, height: `calc(var(--lane-dot) - ${by}px)` } : { top: `calc(var(--lane-dot) + ${by}px)`, bottom: 0 };
/** The top of what stands from `near` to `far` px from the dot, toward the row's later edge, or toward the one time comes from. */
const past = (flow: Flow, near: number, far: number, side: "earlier" | "later" = "later") =>
  (side === "later") === (flow === "up") ? `calc(var(--lane-dot) - ${far}px)` : `calc(var(--lane-dot) + ${near}px)`;
/**
 * A hand-over's head on `lane`, between `base` and `tip` px from the dot on `side`, pointing the way time runs. `where`:
 * past the end of a bend nobody took up (`last`), or before the dot of the row that took it up (`arrives`).
 */
function Head({ where, flow, lane, base, tip, side, ink, className = "" }: { where: "last" | "arrives"; flow: Flow; lane: number; base: number; tip: number; side: "earlier" | "later"; ink: LaneInk; className?: string }) {
  return <svg aria-hidden data-lane-head={where} viewBox={`${-LANE.head.width / 2 - 0.5} ${flow === "up" ? -0.5 : -LANE.head.length - 0.5} ${LANE.head.width + 1} ${LANE.head.length + 1}`}
    className={`pointer-events-none absolute overflow-visible ${className}`}
    style={{ left: x(lane, -LANE.head.width / 2 - 0.5), width: LANE.head.width + 1, height: LANE.head.length + 1, top: past(flow, Math.min(base, tip) - 0.5, Math.max(base, tip) + 0.5, side), ...tinted(ink) }}>
    <path d={headPath({ x: 0, y: 0 }, flow)} fill={INK} stroke={INK} strokeWidth={1} strokeLinejoin="round" /></svg>;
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
   * Classes the row's own parts that leave its dot take besides their own (its bend, head or ring, and the line on from
   * them): the full colour while the row is pointed at, set on each part itself by a sibling rule (`--lane-mix`). Lines
   * of other rows that pass it or end at its dot never take them.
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
  const { out, arrives } = row;
  return <>
    {count > 0 && <span aria-hidden data-lane-guide className="pointer-events-none absolute inset-y-0"
      style={{ left: x(0, -LANE.guide / 2), width: `calc(var(--lane-pitch) * ${count - 1} + ${LANE.guide}px)`,
        backgroundImage: `linear-gradient(to right, var(--lane-guide, var(--rule)) ${LANE.guide}px, transparent ${LANE.guide}px)`, backgroundSize: "var(--lane-pitch) 100%" }} />}
    {row.bands.map((band, at) => <span key={`b${at}`} aria-hidden data-lane-band={band.part} className="pointer-events-none absolute -translate-x-1/2"
      style={{ left: x(band.lane), width: LANE.band, background: `color-mix(in srgb, ${band.tone} 30%, transparent)`, ...band.part === "all" ? { top: 0, bottom: 0 } : span(flow, band.part === "into" ? "earlier" : "later", band.part === "out" ? REACH.bend - 2 : 0) }} />)}
    {row.through.map(each => <span key={`t${each.lane}`} aria-hidden data-lane-line="through" className={`${line} inset-y-0`} style={{ left: x(each.lane), ...tinted(each.ink) }} />)}
    {row.into.map(each => <span key={`i${each.lane}`} aria-hidden data-lane-line="into" className={line} style={{ left: x(each.lane), ...span(flow, "earlier"), ...tinted(each.ink) }} />)}
    {[out?.kind === "stay" ? out : null, row.stay].map((each, at) => each && <span key={`s${at}`} aria-hidden data-lane-line="stay" className={own} style={{ left: x(each.lane), ...span(flow, "later"), ...tinted(each.ink) }} />)}
    {out?.kind === "bend" && <>
      <svg aria-hidden data-lane-bend viewBox="0 0 1 1" preserveAspectRatio="none" className={`pointer-events-none absolute overflow-visible ${lineClass}`}
        style={{ left: x(Math.min(out.from, out.to)), width: `calc(var(--lane-pitch) * ${Math.abs(out.to - out.from)})`, top: past(flow, 0, REACH.bend), height: REACH.bend, ...tinted(out.ink) }}>
        <path d={unitBend(flow, out.to > out.from, Math.abs(out.to - out.from))} fill="none" stroke={INK} strokeWidth={LANE.line} vectorEffect="non-scaling-stroke" {...out.end === "ring" ? { strokeDasharray: "2 3", strokeLinecap: "round" as const } : {}} /></svg>
      {out.end === "head" && <>
        <span aria-hidden data-lane-line="last" className={own} style={{ left: x(out.to), top: past(flow, REACH.bend - 1, REACH.last.base + 1), height: REACH.last.base - REACH.bend + 2, ...tinted(out.ink) }} />
        <Head where="last" flow={flow} lane={out.to} base={REACH.last.base} tip={REACH.last.tip} side="later" ink={out.ink} className={lineClass} />
      </>}
      {out.end === "ring" && <span aria-hidden data-lane-ring className={`pointer-events-none absolute -translate-x-1/2 rounded-full border-[1.5px] bg-[var(--lane-ground,var(--lit))] ${lineClass}`}
        style={{ left: x(out.to), width: LANE.ring, height: LANE.ring, top: past(flow, REACH.ring - LANE.ring / 2, REACH.ring + LANE.ring / 2), borderColor: INK, ...tinted(out.ink) }} />}
      {out.carries && <span aria-hidden data-lane-line="carry" className={own} style={{ left: x(out.to), ...span(flow, "later", REACH.bend - 1), ...tinted(out.ink) }} />}
    </>}
    {arrives && <Head where="arrives" flow={flow} lane={arrives.lane} base={REACH.arrive.base} tip={REACH.arrive.tip} side="earlier" ink={arrives.ink} />}
    {row.dot !== null && mark !== false && (mark ? <span data-lane-mark className="pointer-events-none absolute z-1 flex -translate-1/2 items-center justify-center" style={{ left: x(row.dot), top: "var(--lane-dot)" }}>{mark}</span>
      : <span aria-hidden data-lane-dot className="pointer-events-none absolute z-1 -translate-1/2 rounded-full bg-(--lane-tint)" style={{ left: x(row.dot), top: "var(--lane-dot)", width: LANE.dot, height: LANE.dot, ...tinted(dotInk ?? "task") }} />)}
  </>;
}, (a, b) => sameLanes(a.row, b.row) && a.count === b.count && a.flow === b.flow && a.mark === b.mark && a.dotInk === b.dotInk && a.lineClass === b.lineClass);
