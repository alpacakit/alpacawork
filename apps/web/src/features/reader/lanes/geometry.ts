/**
 * The geometry of the lanes of a turn's work.
 *
 * A lane is one party's upright line; a row's dot stands on the lane of whoever said it, and the line on a lane is that
 * party at work. What a row hands to another party crosses level from its dot to the receiver's lane, at the dot's
 * height, and its head points at that lane; the receiver's line runs on from there to the row that took it up. Every
 * length is in CSS pixels; only the distance between two lanes depends on the width (PITCH).
 */
export const LANE = {
  /** A line that carries what was said or done, and the faint line of a lane nothing runs on. */
  line: 2, guide: 1,
  /** A row's dot (filled), the ring a hand-over nobody took up ends in (hollow), and a verdict's mark that stands as the dot. */
  dot: 6, ring: 7, badge: 14,
  /** The head at the receiver's lane: how far it reaches along the arrow, and how wide it is across it. */
  head: { width: 7, length: 6 },
  /** The ground laid along a worker's line while it worked on what was then judged: the result's colour. */
  band: 4,
} as const;

/** The distance between two lanes: outside three stand in the gutter of every row; inside they carry marks too. */
export const PITCH = { outside: { narrow: 12, wide: 16 }, inside: { narrow: 16, wide: 20 } } as const;
/** Inside on a phone, more lanes than this fold into one (the words say who): the rows' words keep their room. */
export const MOST_LANES_NARROW = 5;

/** Which way time runs down a list: newest on top, it rises ("up"); oldest on top, it falls ("down"). */
export type Flow = "up" | "down";
/** Which way a hand-over crosses: toward the lane further right, or further left. */
export type Toward = "right" | "left";
export type Point = { x: number; y: number };

const round = (value: number) => Math.round(value * 1000) / 1000;

/** The head as a path whose tip is `tip`, pointing across toward the receiver's lane: as long and as wide as LANE.head. */
export function headPath(tip: Point, toward: Toward): string {
  const half = LANE.head.width / 2, back = toward === "right" ? -LANE.head.length : LANE.head.length;
  return `M${round(tip.x)} ${round(tip.y)} ${round(tip.x + back)} ${round(tip.y - half)}V${round(tip.y + half)}Z`;
}
