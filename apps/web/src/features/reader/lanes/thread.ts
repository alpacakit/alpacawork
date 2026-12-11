/**
 * Which lines each row of a list draws, from what its rows handed to whom. A list of History draws only the rows near
 * the screen (content-visibility), so no line is drawn across rows: each row draws, inside its own box, the lines that
 * pass it, the line that reaches its dot and the one that leaves it. This works those out once, as data, for the whole
 * list; nothing here reads the layout.
 */

/** One thing in a list, oldest first: a row, or what only lets lines pass (a turn's divider, a note). */
export type LaneAct<Ink extends string = string> = {
  /** The lane its dot stands on (whoever said it). `null`: it has no dot. */
  lane: number | null;
  /** The lane of whoever it was handed to, when that is another's. */
  to?: number;
  /**
   * The later act (its place in the list) that took it up: the receiver's answer, the work begun on a request, or, with
   * no `to`, its own party's next act while it still held the work. The line runs on to that act's dot.
   */
  taken?: number;
  /**
   * Its own party's next act (its place in the list) that it goes on to on its own lane, besides what it handed over:
   * the Coordinator answers you and then passes your words on.
   */
  next?: number;
  /** Handed to someone who never took it up (a question not waited for, an answer not received): dashed, ending in a ring. */
  open?: boolean;
  /** The sender's colour: its dot's and the arrow it hands over across lanes. */
  ink: Ink;
  /** A colour its line along a lane has in place of that lane's own (work asked for again after a send-back). */
  line?: Ink;
};
/** A stretch of one lane with a ground behind it: a member's work from its request (`from`) to its report (`to`), once judged. */
export type LaneBand<Tone extends string = string> = { lane: number; from: number; to: number; tone: Tone };

export type LaneLine<Ink extends string = string> = { lane: number; ink: Ink };
export type LaneOut<Ink extends string = string> =
  /** It stays on its own lane, on to its party's next act. */
  | { kind: "stay"; lane: number; ink: Ink }
  /**
   * It crosses to another's lane, its head at that lane. `end`: somebody took it up, so the receiver's line runs on from
   * there to them (`line`); nobody did (`head`); or it is still open, dashed and ending in a ring (`ring`). `carries`:
   * the line that runs on is its own, not one the lane carried already, in `line`'s colour.
   */
  | { kind: "hand"; from: number; to: number; ink: Ink; line: Ink; end: "line" | "head" | "ring"; carries: boolean };
/** What one row draws. "Earlier" and "later" are sides of the row along the time: which is its top, the list's order says. */
export type RowLanes<Ink extends string = string, Tone extends string = string> = {
  /** The lane its dot stands on. */
  dot: number | null;
  /** Lines that pass it whole, from its earlier edge to its later one. */
  through: LaneLine<Ink>[];
  /** Lines that end at its dot, from its earlier edge. */
  into: LaneLine<Ink>[];
  /** What leaves its dot: on along its own lane toward its later edge, or across to another's. */
  out: LaneOut<Ink> | null;
  /** The line that goes on from its dot on its own lane besides `out` (LaneAct's `next`). */
  stay: LaneLine<Ink> | null;
  /** Grounds behind a lane: over the whole row, from its earlier edge to its dot (`into`), or from its dot on (`out`). */
  bands: { lane: number; part: "all" | "into" | "out"; tone: Tone }[];
};

/**
 * Each row's lines. A lane carries one line at a time: a hand-over into a lane that already carries one joins it (its
 * arrow is drawn, and the line already there is the one that runs on). A line has the colour of whose it is: a line
 * along a lane its lane's (`inkOf`, unless the act names another, `line`), whoever handed over what runs on it; only the
 * arrow across lanes has the sender's colour, as its dot has.
 */
export function threadLanes<Ink extends string, Tone extends string = string>(acts: readonly LaneAct<Ink>[], inkOf: (lane: number) => Ink, bands: readonly LaneBand<Tone>[] = []): RowLanes<Ink, Tone>[] {
  const rows: RowLanes<Ink, Tone>[] = acts.map(act => ({ dot: act.lane, through: [], into: [], out: null, stay: null, bands: [] }));
  const carried = (lines: readonly LaneLine<Ink>[], lane: number) => lines.some(line => line.lane === lane);
  /**
   * A line from `at` along `lane` to the dot of `end`: the rows between let it pass, unless the lane carries one there
   * already.
   */
  const run = (at: number, end: number, lane: number, ink: Ink) => {
    for (let between = at + 1; between < end; between++) if (!carried(rows[between]!.through, lane)) rows[between]!.through.push({ lane, ink });
    const last = rows[end]!;
    if (!carried(last.into, lane) && !carried(last.through, lane)) last.into.push({ lane, ink });
  };
  const later = (at: number, end: number | undefined) => end !== undefined && end > at && end < acts.length ? end : null;
  acts.forEach((act, at) => {
    const row = rows[at]!, taken = later(at, act.taken), next = later(at, act.next);
    const along = (lane: number) => act.line ?? inkOf(lane);
    if (act.lane !== null && next !== null && !carried(row.through, act.lane)) { row.stay = { lane: act.lane, ink: along(act.lane) }; run(at, next, act.lane, along(act.lane)); }
    const hands = act.lane !== null && act.to !== undefined && act.to !== act.lane;
    const lane = hands ? act.to! : act.lane;
    if (lane === null) return;
    const ink = along(lane);
    if (hands) row.out = { kind: "hand", from: act.lane!, to: lane, ink: act.ink, line: ink, end: taken !== null ? "line" : act.open ? "ring" : "head", carries: taken !== null && !carried(row.through, lane) };
    else if (taken !== null && !carried(row.through, lane)) row.out = { kind: "stay", lane, ink };
    if (taken !== null) run(at, taken, lane, ink);
  });
  for (const band of bands) {
    if (!(band.from < band.to) || !rows[band.from] || !rows[band.to]) continue;
    rows[band.from]!.bands.push({ lane: band.lane, part: "out", tone: band.tone });
    for (let between = band.from + 1; between < band.to; between++) rows[between]!.bands.push({ lane: band.lane, part: "all", tone: band.tone });
    rows[band.to]!.bands.push({ lane: band.lane, part: "into", tone: band.tone });
  }
  return rows;
}

/** Whether two rows draw the same lines: a row drawn from it is drawn again only when this says no. */
export const sameLanes = (a: RowLanes, b: RowLanes) => a === b || JSON.stringify(a) === JSON.stringify(b);
