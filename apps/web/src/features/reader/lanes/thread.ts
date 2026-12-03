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
  /** Whose colour its line has: the sender's. */
  ink: Ink;
};
/** A stretch of one lane with a ground behind it: a member's work from its request (`from`) to its report (`to`), once judged. */
export type LaneBand<Tone extends string = string> = { lane: number; from: number; to: number; tone: Tone };

export type LaneLine<Ink extends string = string> = { lane: number; ink: Ink };
export type LaneOut<Ink extends string = string> =
  /** It stays on its own lane, on to its party's next act. */
  | { kind: "stay"; lane: number; ink: Ink }
  /**
   * It bends into another's lane. `end`: somebody took it up, so a line runs on to them and its head stands at their
   * dot (`line`); nobody did, and it ends here in a head, or, still open, in a ring. `carries`: the line that runs on is
   * its own, not one the lane carried already.
   */
  | { kind: "bend"; from: number; to: number; ink: Ink; end: "line" | "head" | "ring"; carries: boolean };
/** What one row draws. "Earlier" and "later" are sides of the row along the time: which is its top, the list's order says. */
export type RowLanes<Ink extends string = string, Tone extends string = string> = {
  /** The lane its dot stands on. */
  dot: number | null;
  /** Lines that pass it whole, from its earlier edge to its later one. */
  through: LaneLine<Ink>[];
  /** Lines that end at its dot, from its earlier edge. */
  into: LaneLine<Ink>[];
  /** What was handed over and this row took up: its head stands before the dot, on the line that brought it. */
  arrives: LaneLine<Ink> | null;
  /** The line that leaves its dot toward its later edge. */
  out: LaneOut<Ink> | null;
  /** The line that goes on from its dot on its own lane besides `out` (LaneAct's `next`). */
  stay: LaneLine<Ink> | null;
  /** Grounds behind a lane: over the whole row, from its earlier edge to its dot (`into`), or from its bend's end on (`out`). */
  bands: { lane: number; part: "all" | "into" | "out"; tone: Tone }[];
};

/**
 * Each row's lines. A lane carries one line at a time: a hand-over into a lane that already carries one joins it (its
 * bend and head are drawn, and the line already there is the one that runs on).
 */
export function threadLanes<Ink extends string, Tone extends string = string>(acts: readonly LaneAct<Ink>[], bands: readonly LaneBand<Tone>[] = []): RowLanes<Ink, Tone>[] {
  const rows: RowLanes<Ink, Tone>[] = acts.map(act => ({ dot: act.lane, through: [], into: [], arrives: null, out: null, stay: null, bands: [] }));
  const carried = (lines: readonly LaneLine<Ink>[], lane: number) => lines.some(line => line.lane === lane);
  /**
   * A line from `at` along `lane` to the dot of `end`: the rows between let it pass, unless the lane carries one there
   * already. `handed`: it brings what another party handed over, so `end` has the head, in the colour of the line that
   * reaches it.
   */
  const run = (at: number, end: number, lane: number, ink: Ink, handed = false) => {
    for (let between = at + 1; between < end; between++) if (!carried(rows[between]!.through, lane)) rows[between]!.through.push({ lane, ink });
    const last = rows[end]!;
    if (!carried(last.into, lane) && !carried(last.through, lane)) last.into.push({ lane, ink });
    if (handed) last.arrives ??= [...last.into, ...last.through].find(line => line.lane === lane)!;
  };
  const later = (at: number, end: number | undefined) => end !== undefined && end > at && end < acts.length ? end : null;
  acts.forEach((act, at) => {
    const row = rows[at]!, taken = later(at, act.taken), next = later(at, act.next);
    if (act.lane !== null && next !== null && !carried(row.through, act.lane)) { row.stay = { lane: act.lane, ink: act.ink }; run(at, next, act.lane, act.ink); }
    const hands = act.lane !== null && act.to !== undefined && act.to !== act.lane;
    const lane = hands ? act.to! : act.lane;
    if (lane === null) return;
    if (hands) row.out = { kind: "bend", from: act.lane!, to: lane, ink: act.ink, end: taken !== null ? "line" : act.open ? "ring" : "head", carries: taken !== null && !carried(row.through, lane) };
    else if (taken !== null && !carried(row.through, lane)) row.out = { kind: "stay", lane, ink: act.ink };
    if (taken !== null) run(at, taken, lane, act.ink, hands);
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
/** The row handed over what nobody took up: its line ends in a head past its bend, and its row has to have the room for it (REACH.last.room). */
export const untaken = (row: RowLanes) => row.out?.kind === "bend" && row.out.end === "head";
