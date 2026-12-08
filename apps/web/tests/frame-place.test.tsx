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
  it("goes back to a height the hand left a little under its largest", () => {
    const sized = { ...FIRST, height: Math.round(tallest * 0.85) };
    const back = placeFrame(restoredFrame(sized, placeMaximized(placeFrame(sized, at, input, true), at), at, input), at, input, true);
    expect(back.height).toBe(sized.height);
  });
  it("visibly shrinks to its first height after the hand sized it to the full height", () => {
    // Dragged to the full height and nearly the full width, then maximized: the frame it had is nearly as large.
    const dragged = { ...FIRST, width: placeMaximized(placeFrame(FIRST, at, input, true), at).width - 40, height: tallest };
    const most = placeMaximized(placeFrame(dragged, at, input, true), at);
    const back = placeFrame(restoredFrame(dragged, most, at, input), at, input, true);
    expect(clearlySmaller(back, at)).toBe(true);
    expect(back.height).toBe(placeFrame(FIRST, at, input, true).height);
  });
  it("goes to its first height, as narrow as the hand left it, when only its width was made smaller", () => {
    const narrow = { ...FIRST, width: 500, height: tallest };
    const back = placeFrame(restoredFrame(narrow, placeMaximized(placeFrame(narrow, at, input, true), at), at, input), at, input, true);
    expect([back.width, back.height]).toEqual([500, placeFrame(FIRST, at, input, true).height]);
  });
  it("never goes taller than it is drawn, and in a room at its least height goes narrower", () => {
    const kept = { ...FIRST, width: 770, height: 790 };
    const low = placeMaximized(placeFrame(FIRST, at, input, true), at), lower = { ...low, height: 700 };
    expect(placeFrame(restoredFrame(kept, lower, at, input), at, input, true).height).toBeLessThan(700);
    const tiny = { ...at, bottom: 260 }, least = placeMaximized(placeFrame(kept, tiny, input, true), tiny);
    expect(placeFrame(restoredFrame(kept, least, tiny, input), tiny, input, true).width).toBeLessThan(least.width);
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
