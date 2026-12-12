import { deviceValue, jsonCodec } from "@/lib/device-storage";

/*
 * Where the coordinator stands on a computer: its input and the conversation with it, moved and sized as one.
 *
 * One rule, the same across and up and down. It stands by the nearer side of the screen's working room (left or
 * right) and by the nearer end (`edge`: the top or the foot), and grows away from them. Not put anywhere yet, it
 * stands in the middle across (`center`), at the foot, under what is read: where the eye and the hand already are. the input grows away from its
 * end as more is written, and the conversation opens on the input's far side (by the foot it opens over the input, by
 * the top under it), so opening it never moves the input. What is kept is that (`Frame`): how far from that side and
 * that end the input stands, how wide both are, and how tall the conversation is. What is drawn is that held inside the
 * working room as it is now (placeFrame): the window less the
 * conversation's entrance over the input, less the keyboard at the foot (the visual viewport). The entrance
 * is the input's to keep clear: the conversation open over the input reaches the window's top (`reach`), over the entrance (hidden while it is open). Holding it in never changes what is kept,
 * so a window made smaller and large again, or the keyboard up and down, puts it back where it was.
 *
 * It is never wider than what is read in it (`widest`): wider would only add empty room round the reading column.
 * A side pulled on past that gives a little, less the further it is pulled (`pulledOut`), and goes back when let go:
 * what is kept is never past it (`keptWithin`).
 */

/** The end of the working room it stands by: the input is on that side of the conversation. */
export type Edge = "top" | "bottom";
/**
 * What is kept: `x` from the nearer side (none in the middle), `y` from the nearer end to the input's near edge, the
 * width, and the conversation's height: null for its first height, FIRST_SHARE of the tallest it can be where it
 * stands (placeFrame), so it follows the room until the hand sizes it.
 */
export type Frame = { side: "left" | "center" | "right"; x: number; edge: Edge; y: number; width: number; height: number | null };
/**
 * The working room, in the window's coordinates: what the coordinator may cover (`top`, where the input may stand, under
 * the entrance; `reach`, the highest the conversation open over it goes); and `widest`, the most it is
 * across: the reading column at its widest (reading-column.ts) with its surface's edges.
 */
export type Room = { left: number; right: number; top: number; reach: number; bottom: number; widest: number };
/** What is drawn: the input's left edge, width, top and foot (from the window's top), and the conversation's height. */
export type Placed = { left: number; width: number; edge: Edge; top: number; foot: number; height: number };
/** A side the hand holds, and how wide it asks the frame to be. */
export type Pull = { side: "left" | "right"; wanted: number };

/**
 * The least room between the coordinator and the sides and foot of its working room, and how far under the window's top
 * the conversation reaches (its top keeps its own): a window's margin (--spacing-window), as the reader's, so maximized
 * beside it the two stand on the same top and foot.
 */
export const EDGE = 12;
/**
 * How far under the window's top the input and its entrance stand, on a computer the window's margin
 * (EDGE, as the reader's); a phone's sheet keeps its own 8px at the top.
 */
export const ceilingOf = (narrow: boolean, bar: number) => narrow ? 8 + bar : EDGE;
/** Put down nearer a side or an end than this, it goes to where it stands from there (SIDE, FIRST.y). */
export const SNAP = 28;
/**
 * The room between two surfaces floating at the foot, each on its own: the conversation and the input, and the row over
 * the input (the conversation's news, the task's moves) and the input, the same on a phone and a computer. It is a step
 * closer than EDGE at the sides, so what stands over the input reads as one stack with it; on a phone with no safe
 * area at its foot, it is as far from the input as the input is from the foot (CoordinatorCard's 0.5rem).
 */
export const BETWEEN = 8;
/** How far from a side it stands put by it (snapped, or sized out to it). */
export const SIDE = 16;
/** Narrower, the input's own moves (attach, #, /, the model, send) no longer fit on its one row. */
export const LEAST_WIDTH = 340;
/**
 * Lower, the conversation shows little more than its head line: its head (48px) and foot over one line of the thread
 * clear of the 16px each of them fades over (parts.css pane-head-fade, pane-foot-fade).
 */
export const LEAST_HEIGHT = 152;
/** The most a side gives past the widest, however far it is pulled; and how far it is pulled for most of that. */
const GIVE = 28, GIVE_PULL = 90;
/** Of the tallest the conversation can be where it stands, how tall it first is: most of the room, short of all of it. */
export const FIRST_SHARE = 3 / 4;
/**
 * Where it first stands: in the middle across, at the foot, 600px wide (held within its widest and the room), the
 * conversation at its first height (FIRST_SHARE).
 */
export const FIRST: Frame = { side: "center", x: 0, edge: "bottom", y: 12, width: 600, height: null };
/**
 * The frame drawn at `placed` maximized in `room`, the room the hand sizes it in: as large as the hand can size it
 * from there (`sized` in frame-hand.tsx meets the same limits): as wide as it goes (`widthWithin`) within what its sides
 * reach (`reachAcross`), grown away from the side it stands by, and the conversation as tall as the room has it on the
 * input's far side (`tallest`), the input `inputAt` tall at that width (what is written in it wraps anew). The input
 * stays by its end where it is drawn. Maximized, that is what is kept (`keptAt`), as if the hand had pulled it so: the
 * hand sizes and moves it on from there.
 */
export function placeMaximized(placed: Placed, room: Room, inputAt: (width: number) => number = () => placed.foot - placed.top): Placed {
  const reach = reachAcross(placed, room), width = Math.min(widthWithin(Infinity, room), reach.right - reach.left);
  const byRight = room.right - placed.left - placed.width < placed.left - room.left;
  const left = Math.round(clamp(byRight ? placed.left + placed.width - width : placed.left, reach.left, reach.right - width));
  const input = inputAt(width), at = placed.edge === "bottom" ? { top: placed.foot - input, foot: placed.foot } : { top: placed.top, foot: placed.top + input };
  const wide = { ...placed, ...at, left, width };
  return { ...wide, height: tallest(wide, room) };
}
/** Whether `placed` is as large as the hand can size it in `room` (placeMaximized), to the pixel. */
export function atLargest(placed: Placed, room: Room) {
  const most = placeMaximized(placed, room);
  return Math.abs(most.width - placed.width) <= 1 && Math.abs(most.height - placed.height) <= 1;
}

/**
 * At most this share of its largest, across or up and down, a frame is smaller than its largest by enough to see: one
 * the hand left so is what ↙↗ puts back, at its own height where that is at most this share of the tallest. Over
 * FIRST_SHARE, so a frame sized a little taller than its first is kept too.
 */
export const SMALLER = 9 / 10;
/** Whether `placed` is clearly smaller than its largest in `room` (placeMaximized): what the head's ↙↗ may put back. */
export function clearlySmaller(placed: Placed, room: Room) {
  const most = placeMaximized(placed, room);
  return placed.width <= SMALLER * most.width || placed.height <= SMALLER * most.height;
}
/**
 * What the head's ↙↗ puts back from `frame`, drawn `now` at its largest in `room` (the input `inputAt` tall at a
 * width: what is written in it wraps anew): the last frame the hand left clearly smaller (`smaller`; unset, where it
 * first stands), where it is drawn clearly lower than `now` (at most SMALLER of it). Otherwise (sized nearly as tall by
 * the hand, smaller only across, or kept where the room is taller) `frame` where it stands at its first height
 * (FIRST_SHARE of `now`), as narrow as `smaller` where that is clearly narrower there, otherwise at its first width held
 * clearly narrower than `now`: so the press always visibly makes it smaller, never taller, even where the room has it
 * at its least height.
 */
export function restoredFrame(frame: Frame, smaller: Frame | null, now: Placed, room: Room, inputAt: (width: number) => number): Frame {
  const back = smaller ?? FIRST, wide = placeFrame(back, room, now.foot - now.top, true).width;
  const at = placeFrame(back, room, inputAt(wide), true);
  if (at.height <= SMALLER * now.height) return back;
  // Where it stands, not where `back` stood: beside the reader the room there narrows it otherwise.
  const here = (width: number): Frame => ({ ...frame, width, height: FIRST.height });
  const narrower = placeFrame(here(back.width), room, now.foot - now.top, true).width <= SMALLER * now.width;
  return here(narrower ? back.width : Math.min(FIRST.width, Math.floor(SMALLER * now.width)));
}

const frameCodec = jsonCodec<Frame | null>((value) => {
  const frame = value as Frame | null;
  if (!frame || !["left", "center", "right"].includes(frame.side) || (frame.edge !== "top" && frame.edge !== "bottom")) return null;
  if (![frame.x, frame.y, frame.width].every(Number.isFinite) || frame.width <= 0) return null;
  if (frame.height === null) return frame;
  if (!Number.isFinite(frame.height) || frame.height <= 0) return null;
  // Kept lower than the least it can now be sized to, it is read as that least.
  return frame.height < LEAST_HEIGHT ? { ...frame, height: LEAST_HEIGHT } : frame;
});
export const keptFrame = deviceValue<Frame | null>("alpacawork.coordinatorFrame", frameCodec, null);
/** The last frame kept clearly smaller than its largest: what the head's ↙↗ puts back (restoredFrame; unset: where it first stands). */
export const smallerFrame = deviceValue<Frame | null>("alpacawork.coordinatorFrameSmaller", frameCodec, null);

const clamp = (value: number, least: number, most: number) => Math.max(least, Math.min(value, most));
/** The room's sides less EDGE, and its foot; its top is already clear (the conversation's entrance keeps its own room). */
const inner = (room: Room) => ({ left: room.left + EDGE, right: room.right - EDGE, top: room.top, bottom: room.bottom - EDGE });
/** The most it is across in `room`: its widest, or the room less its EDGE where that is narrower. */
const across = (room: Room) => Math.min(room.widest, room.right - room.left - 2 * EDGE);

/**
 * The frame drawn in `room`, with the input `input` tall and the conversation `open` or not. Too narrow a room narrows
 * it; too low a room for the conversation on the input's far side draws the whole further that way, to the room's
 * other end, and the conversation as tall as what is left. At its first height (null), the conversation is FIRST_SHARE
 * of the tallest it can be where the input stands, and never lower than its least.
 */
export function placeFrame(frame: Frame, room: Room, input: number, open: boolean): Placed {
  if (frame.height === null) {
    const bare = placeFrame({ ...frame, height: 0 }, room, input, open);
    return placeFrame({ ...frame, height: Math.max(LEAST_HEIGHT, Math.round(FIRST_SHARE * tallest(bare, room))) }, room, input, open);
  }
  const at = inner(room);
  // As wide as the hand made it, up to its widest and the room; the room's far side come in, it narrows where it stands
  // down to its least, as far from that side as it stands from a side put by one (SIDE, as the hand sizes it), and
  // only then is moved. In the middle, it narrows from both sides.
  const from = room.right - room.left - SIDE - (frame.side === "center" ? SIDE : frame.x);
  const width = widthWithin(Math.min(frame.width, Math.max(LEAST_WIDTH, from)), room);
  const want = frame.side === "center" ? (room.left + room.right - width) / 2 : frame.side === "left" ? room.left + frame.x : room.right - frame.x - width;
  // Moved in from a side, it stops SIDE from it; where the room has not that, at the room's edge.
  const most = room.right - SIDE - width, least = room.left + SIDE;
  const left = Math.round(most >= least ? clamp(want, least, most) : clamp(want, at.left, at.right - width));
  const over = open ? BETWEEN + frame.height : 0;
  if (frame.edge === "bottom") {
    const foot = Math.round(Math.min(at.bottom, Math.max(room.bottom - frame.y, at.top + input, room.reach + over + input)));
    const height = Math.round(Math.max(0, Math.min(frame.height, foot - input - BETWEEN - room.reach)));
    return { left, width, edge: "bottom", top: foot - input, foot, height };
  }
  const top = Math.round(Math.max(at.top, Math.min(room.top + frame.y, at.bottom - input - over)));
  const height = Math.round(Math.max(0, Math.min(frame.height, at.bottom - top - input - BETWEEN)));
  return { left, width, edge: "top", top, foot: top + input, height };
}

/** The end of the room the input at `top`..`foot` is nearer. */
export const nearerEdge = (top: number, foot: number, room: Room): Edge => top - room.top < room.bottom - foot ? "top" : "bottom";

/**
 * What to keep for an input drawn from `top` to `foot` (and `left`, `width`) in `room`, standing by `edge`: measured
 * from the nearer side and from that end, so it stays by them as the room changes. Within SNAP of either it goes to
 * where it first stands from there.
 */
export function frameAt(at: { left: number; width: number; top: number; foot: number }, room: Room, edge: Edge, height: number | null): Frame {
  const fromLeft = at.left - room.left, fromRight = room.right - at.left - at.width;
  const side = fromLeft < fromRight ? "left" : "right";
  const x = Math.round(side === "left" ? fromLeft : fromRight);
  const y = Math.round(edge === "bottom" ? room.bottom - at.foot : at.top - room.top);
  return { side, x: x < SNAP ? SIDE : x, edge, y: y < SNAP ? (edge === "bottom" ? FIRST.y : 0) : y,
    width: Math.round(at.width), height: height === null ? null : Math.round(height) };
}

/**
 * What to keep for `placed` sized from `kept`: up and down where `kept` stands from its end (sizing never moves it so),
 * and across where it is drawn (not snapped again, which would move the side not held).
 */
export function keptAt(placed: Placed, room: Room, kept: Frame): Frame {
  const frame = frameAt(placed, room, kept.edge, placed.height);
  return { ...frame, x: Math.round(frame.side === "left" ? placed.left - room.left : room.right - placed.left - placed.width), y: kept.y };
}

/** A width the hand asks for, held between the least and the most (its widest, and the room). */
export function widthWithin(width: number, room: Room) {
  return Math.round(clamp(width, Math.min(LEAST_WIDTH, room.right - room.left - 2 * EDGE), across(room)));
}

/** What is kept of `frame` in `room`: never wider than its widest there, however it was asked for. */
export const keptWithin = (frame: Frame, room: Room): Frame => frame.width > room.widest ? { ...frame, width: room.widest } : frame;

/**
 * `placed` drawn with the side the hand holds given way as it pulls: only where it is drawn at its widest (not where the
 * room stops it short of that), less the further past it the hand goes, and inside the room.
 */
export function pulledOut(placed: Placed, { side, wanted }: Pull, room: Room): Placed {
  const past = wanted - room.widest;
  if (past <= 0 || placed.width < room.widest) return placed;
  const by = Math.round(GIVE * (1 - Math.exp(-past / GIVE_PULL))), at = inner(room);
  if (side === "right") return { ...placed, width: Math.min(placed.width + by, at.right - placed.left) };
  const left = Math.max(at.left, placed.left - by);
  return { ...placed, left, width: placed.width + placed.left - left };
}

/**
 * How far the sides of a frame drawn at `placed` reach as the hand sizes it: to where it stands put by the room's
 * sides (SIDE), never pulling in a side that already stands further out.
 */
export const reachAcross = (placed: Placed, room: Room) =>
  ({ left: Math.min(room.left + SIDE, placed.left), right: Math.max(room.right - SIDE, placed.left + placed.width) });

/** The most the conversation can be on the far side of an input drawn at `placed`. */
export const tallest = (placed: Placed, room: Room) =>
  Math.max(0, placed.edge === "bottom" ? placed.top - BETWEEN - room.reach : inner(room).bottom - placed.foot - BETWEEN);
