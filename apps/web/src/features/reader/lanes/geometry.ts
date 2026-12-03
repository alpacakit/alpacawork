/**
 * The one geometry of History's lanes, outside (the rows of a Task's History) and inside (the rows of a turn's work).
 *
 * A lane is one party's upright line; a row's dot stands on the lane of whoever said it. What a row hands to another
 * party leaves its dot along its own lane and sways over into the receiver's lane, so a line is one stroke from the row
 * before to the row that takes it up. Its head stands on that line where it is straight: just before the dot of the row
 * that took it up, or, when nobody did, past the sway's end. Every length is in CSS pixels and is the same in both
 * places; only the distance between two lanes differs (PITCH).
 */
export const LANE = {
  /** A line that carries what was said, and the faint line of a lane nothing runs on. */
  line: 2, guide: 1,
  /** A row's dot (filled), the ring a hand-over nobody took up ends in (hollow), and a verdict's mark that stands as the dot. */
  dot: 6, ring: 7, badge: 14,
  /** How far along the time a bend runs from the dot it leaves. Across, it always spans the lanes' own distance. */
  bend: 16,
  /** A bend nobody took up is shorter: its head stands past its end, and both stay inside the row's own room over its dot. */
  last: 13,
  /** The head, on the receiver's lane where the line is straight. */
  head: { width: 7, length: 6 },
  /** The ground laid behind a member's line while it worked on what was then judged: the result's colour, faint. */
  band: 8,
} as const;

/** The distance between two lanes: outside three stand in the gutter of every row; inside they carry marks too. */
export const PITCH = { outside: { narrow: 12, wide: 16 }, inside: { narrow: 16, wide: 20 } } as const;
/** Inside on a phone, more lanes than this fold into one (the words say who): the rows' words keep their room. */
export const MOST_LANES_NARROW = 5;

/** Which way time runs down a list: newest on top, it rises ("up"); oldest on top, it falls ("down"). */
export type Flow = "up" | "down";
export type Point = { x: number; y: number };

/**
 * A bend's shape, along the time. It runs `stem` px on along the sender's lane, so the line is seen to pass the dot
 * before it leaves the lane; the rest is one sway. The sway's handles are parts of its length: at the sender's lane,
 * and at the receiver's (longer, so it is upright well before its end). Each lane more it crosses adds `wider`, up to
 * the whole length, so its turns are not pinched where it crosses several lanes.
 */
const BEND = { stem: 4, from: 0.5, to: 0.75, wider: 0.1 } as const;
/** The shorter bend nobody took up: its handle at the receiver's lane is nearly its whole sway, so its last pixels are upright under the head. */
const LAST = { ...BEND, from: 0.4, to: 0.95 } as const;
const round = (value: number) => Math.round(value * 1000) / 1000;
const at = (x: number, y: number) => `${round(x)} ${round(y)}`;

/**
 * A hand-over's bend, one stroke from `from` (the sender's dot) to `to` (on the receiver's lane, `lanes` lanes away):
 * straight on along the sender's lane past the dot, then one sway that leaves that lane upright and arrives upright,
 * so the line it carries on as, or the head at its end, stands straight on the receiver's lane. Nowhere does it turn a
 * corner or run back along the time. `last`: nobody took it up (LANE.last long, wherever it is drawn).
 */
export function bendPath(from: Point, to: Point, lanes = 1, last = false): string {
  const shape = last ? LAST : BEND, stem = from.y + shape.stem / (last ? LANE.last : LANE.bend) * (to.y - from.y);
  const handle = (least: number) => (to.y - stem) * Math.min(1, least + shape.wider * (lanes - 1));
  return `M${at(from.x, from.y)}L${at(from.x, stem)}C${at(from.x, stem + handle(shape.from))} ${at(to.x, to.y - handle(shape.to))} ${at(to.x, to.y)}`;
}

/**
 * The same bend in a box of 1 by 1, to be stretched to the lanes' distance and to the bend's length by its element's
 * size (an `svg` with `preserveAspectRatio="none"` and a `non-scaling-stroke` path): the distance between lanes is a
 * CSS length, so no row reads its own layout to draw it. `right`: the receiver's lane is the one further right.
 */
export function unitBend(flow: Flow, right: boolean, lanes = 1, last = false): string {
  const from = { x: right ? 0 : 1, y: flow === "up" ? 1 : 0 };
  return bendPath(from, { x: 1 - from.x, y: 1 - from.y }, lanes, last);
}

/** The head as a path round `tip`, pointing the way time runs: as wide and as long as LANE.head. */
export function headPath(tip: Point, flow: Flow): string {
  const half = LANE.head.width / 2, back = flow === "up" ? LANE.head.length : -LANE.head.length;
  return `M${round(tip.x)} ${round(tip.y)} ${round(tip.x + half)} ${round(tip.y + back)}H${round(tip.x - half)}Z`;
}

/**
 * Where a hand-over's parts stand along the time, as distances from a row's dot (always positive: the flow turns
 * them). A row has 19px of its own over its dot at the least, and as much under it, and nothing of a hand-over is drawn
 * past its row's box.
 */
export const REACH = {
  /** Where a bend ends that a later row took up (the line runs straight on from it), or that is still open (inside its ring). */
  bend: LANE.bend,
  /** The middle of the ring an open hand-over ends in: the bend ends inside it, and it ends at the row's own room. */
  ring: 19 - LANE.ring / 2,
  /**
   * Taken up by nobody: the bend is shorter, so its head stands past its end, where the line is upright, inside the
   * row's own room. `bend`: where the bend ends and the head's base stands; `tip`: the head's tip.
   */
  last: { bend: LANE.last, tip: LANE.last + LANE.head.length },
  /**
   * In the row that took it up, on the side it came from: the head's tip stops short of the dot, clear of a mark that
   * stands as the dot (LANE.badge), and its base is still inside the row.
   */
  arrive: { tip: 10, base: 10 + LANE.head.length },
} as const;
