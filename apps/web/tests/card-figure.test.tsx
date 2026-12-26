import { expect, test } from "vitest";
import { fitColumns } from "@/features/inbox/column-fit";
import { checkFigure, childFigure, runFigure, shortWorkTime, unreadFigure, waitFigure } from "@/features/inbox/card-figure";

test("the strip says what needs the reader, and only without any how far a card is", () => {
  expect(checkFigure({ ok: 3, ng: 2, unchecked: 1 })).toMatchObject({ value: "2", tone: "ng" });
  expect(checkFigure({ ok: 3, ng: 0, unchecked: 1 })).toEqual({ value: "3/4", says: [{ of: "ok", n: "3/4" }] });
  expect(checkFigure({ ok: 4, ng: 0, unchecked: 0 })).toMatchObject({ value: "4/4", tone: "done" });
  expect(checkFigure({ ok: 0, ng: 0, unchecked: 0 })).toEqual({ value: "0/0", says: [{ of: "ok", n: "0/0" }] });

  const progress = { done: 1, total: 5 };
  expect(childFigure(progress, 1, 2)).toMatchObject({ value: "1", tone: "ng", says: [{ of: "children", ...progress }, { of: "failed", n: "1" }, { of: "turn", n: "2" }] });
  expect(childFigure(progress, 0, 2)).toMatchObject({ value: "2", tone: "turn" });
  expect(childFigure(progress, 0, 0)).toMatchObject({ value: "1/5" });

  expect(runFigure([{ state: "running" }, { state: "failed" }, { state: "done" }])).toMatchObject({ value: "1", tone: "ng" });
  expect(runFigure([{ state: "running" }, { state: "done" }])).toMatchObject({ value: "1", tone: "working" });
  expect(runFigure([{ state: "done" }])).toBeUndefined();
  expect(waitFigure(0)).toBeUndefined();
  expect(unreadFigure(0, true)).toBeUndefined();
  expect(unreadFigure(3, true)?.value).toBe("3+");
  expect(unreadFigure(0, false, true)).toMatchObject({ tone: "unread", says: [{ of: "unreadBefore" }] });
});

test("a work time is short enough for the strip", () => {
  const minute = 60_000;
  expect([0, 59 * minute, 60 * minute, 119 * minute, 11.9 * 60 * minute].map((ms) => shortWorkTime(ms, "en"))).toEqual(["1m", "59m", "1h", "1.9h", "11h"]);
  expect(["zh-CN", "pt-BR"].map((locale) => shortWorkTime(1234 * 60 * minute, locale))).toEqual(["1234h", "1234h"]);
});

test("as the window narrows a pinned Overview goes back to its strip first, then the desk to one column", () => {
  const at = (room: number, two = true) => fitColumns(room, { two, overview: true, pinned: true });
  expect(at(1344)).toEqual({ oneColumn: false, placement: "pinned" });
  expect(at(1343)).toEqual({ oneColumn: false, placement: "compact" });
  expect(at(1108)).toEqual({ oneColumn: false, placement: "compact" });
  expect(at(1107)).toEqual({ oneColumn: true, placement: "compact" });
  // With nothing opened beside History, the Overview stays pinned in a narrower window.
  expect(at(936, false).placement).toBe("pinned");
  expect(fitColumns(1056, { two: true, overview: false, pinned: false }).oneColumn).toBe(false);
});
