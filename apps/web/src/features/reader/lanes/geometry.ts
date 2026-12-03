/**
 * The one geometry of History's lanes, outside (the rows of a Task's History) and inside (the rows of a turn's work).
 *
 * A lane is one party's upright line; a row's dot stands on the lane of whoever said it. What a row hands to another
 * party leaves its dot along its own lane, sways over into the receiver's lane and ends in a head there, so a line is
 * one stroke from the row before to the row that takes it up. Every length is in CSS pixels and is the same in both
 * places; only the distance between two lanes differs (PITCH).
 */
export const LANE = {
  /** A line that carries what was said, and the faint line of a lane nothing runs on. */
  line: 2, guide: 1,
  /** A row's dot (filled), the ring a hand-over nobody took up ends in (hollow), and a verdict's mark that stands as the dot. */
  dot: 6, ring: 7, badge: 14,
  /** How far along the time a bend runs from the dot it leaves. Across, it always spans the lanes' own distance. */
  bend: 16,
  /** The head at the receiver's lane: an arrowhead over the bend's end, its base `lap` before that end, where the bend is upright already. */
  head: { width: 7, length: 6, lap: 3 },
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
 * and at the receiver's (longer, so it is upright under the head). Each lane more it crosses adds `wider`, up to the
 * whole length, so its turns are not pinched where it crosses several lanes.
 */
const BEND = { stem: 4, from: 0.5, to: 0.75, wider: 0.1 } as const;
const round = (value: number) => Math.round(value * 1000) / 1000;
const at = (x: number, y: number) => `${round(x)} ${round(y)}`;

/**
 * A hand-over's bend, one stroke from `from` (the sender's dot) to `to` (on the receiver's lane, `lanes` lanes away):
 * straight on along the sender's lane past the dot, then one sway that leaves that lane upright and arrives upright,
 * so the line it carries on as, and the head on it, stand straight on the receiver's lane. Nowhere does it turn a
 * corner or run back along the time.
 */
export function bendPath(from: Point, to: Point, lanes = 1): string {
  const stem = from.y + BEND.stem * (to.y - from.y) / LANE.bend;
  const handle = (least: number) => (to.y - stem) * Math.min(1, least + BEND.wider * (lanes - 1));
  return `M${at(from.x, from.y)}L${at(from.x, stem)}C${at(from.x, stem + handle(BEND.from))} ${at(to.x, to.y - handle(BEND.to))} ${at(to.x, to.y)}`;
}

/**
 * The same bend in a box of 1 by 1, to be stretched to the lanes' distance by its element's size (an `svg` with
 * `preserveAspectRatio="none"` and a `non-scaling-stroke` path): the distance between lanes is a CSS length, so no
 * row reads its own layout to draw it. `right`: the receiver's lane is the one further right.
 */
export function unitBend(flow: Flow, right: boolean, lanes = 1): string {
  const from = { x: right ? 0 : 1, y: flow === "up" ? 1 : 0 };
  return bendPath(from, { x: 1 - from.x, y: 1 - from.y }, lanes);
}

/** The head as a path round `tip`, pointing the way time runs: as wide and as long as LANE.head. */
export function headPath(tip: Point, flow: Flow): string {
  const half = LANE.head.width / 2, back = flow === "up" ? LANE.head.length : -LANE.head.length;
  return `M${round(tip.x)} ${round(tip.y)} ${round(tip.x + half)} ${round(tip.y + back)}H${round(tip.x - half)}Z`;
}

/**
 * Where a hand-over's parts stand along the time, as distances from its row's dot (always positive: the flow turns
 * them). The tip is as far as a row's own room over its dot goes at the least (19px), so nothing of a hand-over is
 * drawn past its row's box.
 */
export const REACH = {
  /** The bend ends here, inside the head. */
  bend: LANE.bend,
  /** The head's base stands here. */
  base: LANE.bend - LANE.head.lap,
  /** The head's tip: from here on the line carries on to whoever took it up. */
  tip: LANE.bend - LANE.head.lap + LANE.head.length,
  /** The middle of the ring that stands in the head's place when nobody took it up: it ends where the head's tip would. */
  ring: LANE.bend - LANE.head.lap + LANE.head.length - LANE.ring / 2,
} as const;
