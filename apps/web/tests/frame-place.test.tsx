import { describe, expect, it } from "vitest";
import { besidePanel, clearlySmaller, FIRST, frameAt, placeFrame, placeMaximized, restoredFrame, SIDE, stayingWhereDrawn, type Frame, type Room } from "@/features/coordinator/frame";

const room = (left: number, right: number): Room => ({ left, right, top: 60, reach: 12, bottom: 900, widest: 770 });

describe("where the coordinator first stands on a computer", () => {
  it("stands in the middle of its working room, beside a docked reader too", () => {
    const whole = placeFrame(FIRST, room(0, 1440), 50, false);
    expect(whole.left + whole.width / 2).toBe(720);
    const beside = placeFrame(FIRST, room(0, 860), 50, false);
    expect(beside.left + beside.width / 2).toBe(430);
  });
  it("narrows inside a narrow room, and once moved by the hand is kept by the nearer side", () => {
    const narrow = placeFrame(FIRST, room(0, 500), 50, false);
    expect([narrow.left, narrow.width]).toEqual([SIDE, 500 - 2 * SIDE]);
    const placed = placeFrame(FIRST, room(0, 1440), 50, false);
    expect(frameAt({ ...placed, left: placed.left + 200 }, room(0, 1440), "bottom", placed.height).side).toBe("right");
  });
});

describe("the conversation made smaller from its largest", () => {
  const at = room(0, 760), input = 50;
  const tallest = placeMaximized(placeFrame(FIRST, at, input, true), at).height;
  it("first stands three quarters as tall as it can be, in a tall room and a low one", () => {
    expect(placeFrame(FIRST, at, input, true).height).toBe(Math.round(tallest * 3 / 4));
    const low = { ...at, bottom: 400 }, lowest = placeMaximized(placeFrame(FIRST, low, input, true), low).height;
    expect(placeFrame(FIRST, low, input, true).height).toBe(Math.round(lowest * 3 / 4));
  });
  /** Maximized from `kept` in `space` (the input `tall` at every width unless given), then restored: as drawn. */
  const restore = (kept: Frame, space = at, tall: (width: number) => number = () => input) => {
    const now = placeMaximized(placeFrame(kept, space, tall(kept.width), true), space, tall);
    const frame = { ...kept, side: "left" as const, x: now.left - space.left, width: now.width, height: now.height };
    const back = restoredFrame(frame, kept, now, space, tall);
    return { now, back: placeFrame(back, space, tall(back.width), true) };
  };
  it("goes back to a height the hand left a little under its largest", () => {
    const sized = { ...FIRST, height: Math.round(tallest * 0.85) };
    expect(restore(sized).back.height).toBe(sized.height);
  });
  it("visibly shrinks to its first height after the hand sized it to the full height", () => {
    // Dragged to the full height and nearly the full width, then maximized: the frame it had is nearly as large.
    const dragged = { ...FIRST, width: placeMaximized(placeFrame(FIRST, at, input, true), at).width - 40, height: tallest };
    const { back } = restore(dragged);
    expect(clearlySmaller(back, at)).toBe(true);
    expect(back.height).toBe(placeFrame(FIRST, at, input, true).height);
  });
  it("goes to its first height, as narrow as the hand left it, when only its width was made smaller", () => {
    const { back } = restore({ ...FIRST, width: 500, height: tallest });
    expect([back.width, back.height]).toEqual([500, placeFrame(FIRST, at, input, true).height]);
  });
  it("never goes taller than it is drawn: kept at the foot of a room, restored at the top of it", () => {
    const top = { ...FIRST, edge: "top" as const, y: 300 }, now = placeMaximized(placeFrame(top, at, input, true), at);
    const frame = { ...top, width: now.width, height: now.height };
    const back = restoredFrame(frame, { ...FIRST, width: 700, height: 790 }, now, at, () => input);
    expect(placeFrame(back, at, input, true).height).toBeLessThan(now.height);
  });
  it("goes narrower in a room where it is at its least height and its first width is no narrower", () => {
    const tiny = { ...at, right: 470, bottom: 260 }, { now, back } = restore({ ...FIRST, width: 440, height: 400 }, tiny);
    expect(back.width).toBeLessThan(now.width);
  });
  it("beside the reader, judges how narrow it goes where it stands, not where it was kept", () => {
    // Kept further from the side, the reader narrowed it to its least there; maximized from the side, it is wider.
    const low = besidePanel({ left: 0, right: 1100, top: 12, reach: 12, bottom: 260, widest: 770 }, { left: 480 });
    const here = { ...FIRST, side: "left" as const, x: SIDE, width: 770 }, now = placeMaximized(placeFrame(here, low, input, true), low);
    const back = restoredFrame({ ...here, width: now.width, height: now.height }, { ...here, x: 300, height: 400 }, now, low, () => input);
    expect(placeFrame(back, low, input, true).width).toBeLessThanOrEqual(now.width * 0.9);
  });
  it("judges the height it goes back to with what is written wrapped at that width", () => {
    // Narrower, the input wraps to three lines and the conversation is drawn lower than it was kept.
    const tall = (width: number) => width < 500 ? 150 : 50, kept = { ...FIRST, width: 400, height: Math.round(tallest * 0.95) };
    const { now, back } = restore(kept, at, tall);
    expect(back.height).toBeLessThanOrEqual(now.height * 0.9);
    expect(back.width).toBe(400);
    expect(back.height).toBe(placeFrame(kept, at, 150, true).height);
  });
});

describe("a panel at the right put away", () => {
  const whole = room(0, 1600), input = 50;
  const closed = (frame: Frame, panel: number) => {
    const beside = besidePanel(whole, { left: panel }), placed = placeFrame(frame, beside, input, false);
    const kept = stayingWhereDrawn(frame, { placed, room: beside }, whole, false, false) ?? frame;
    return { placed, after: placeFrame(kept, whole, input, false) };
  };
  it("leaves the coordinator where and as wide as it was drawn beside it", () => {
    for (const [frame, panel] of [[FIRST, 900], [{ ...FIRST, side: "right", x: SIDE }, 1000], [{ ...FIRST, side: "right", x: 72 }, 1000],
      [FIRST, 400]] as const) {
      const { placed, after } = closed(frame, panel);
      expect([after.left, after.width]).toEqual([placed.left, placed.width]);
    }
    expect(closed(FIRST, 400).after.width).toBeLessThan(FIRST.width);
  });
  it("still holds it by its side when the window is sized or a panel's edge is held", () => {
    const beside = besidePanel(whole, { left: 900 }), placed = placeFrame(FIRST, beside, input, false);
    expect(stayingWhereDrawn(FIRST, { placed, room: beside }, whole, true, false)).toBeNull();
    expect(stayingWhereDrawn(FIRST, { placed, room: beside }, whole, false, true)).toBeNull();
  });
});
