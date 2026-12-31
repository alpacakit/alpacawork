import { expect, test } from "vitest";
import { i18n, startI18n } from "@alpacawork/i18n";
import { fitColumns, readableRight, splitsReadably } from "@/features/inbox/column-fit";
import { automationFigure, checkFigure, childFigure, shortWorkTime, unreadFigure, waitFigure } from "@/features/inbox/card-figure";

test("the strip says what needs the reader, and only without any how far a card is", () => {
  expect(checkFigure({ ok: 3, ng: 2, checking: 0, unchecked: 1 })).toMatchObject({ value: "2", tone: "ng" });
  expect(checkFigure({ ok: 3, ng: 0, checking: 0, unchecked: 1 })).toEqual({ value: "3/4", says: [{ of: "ok", n: "3/4" }] });
  expect(checkFigure({ ok: 4, ng: 0, checking: 0, unchecked: 0 })).toMatchObject({ value: "4/4", tone: "done" });
  expect(checkFigure({ ok: 0, ng: 0, checking: 0, unchecked: 0 })).toBeUndefined();

  // Those being checked are said with the others, and count in the whole.
  expect(checkFigure({ ok: 3, ng: 0, checking: 2, unchecked: 1 })).toEqual({ value: "3/6", says: [{ of: "ok", n: "3/6" }, { of: "checking", n: "2" }] });

  const progress = { done: 1, total: 5 };
  expect(childFigure(progress, 1, 2)).toMatchObject({ value: "1", tone: "ng", says: [{ of: "children", ...progress }, { of: "failed", n: "1" }, { of: "turn", n: "2" }] });
  expect(childFigure(progress, 0, 2)).toMatchObject({ value: "2", tone: "turn" });
  expect(childFigure(progress, 0, 0)).toMatchObject({ value: "1/5" });

  expect(automationFigure(1, 1)).toMatchObject({ value: "1", tone: "ng" });
  expect(automationFigure(0, 1)).toMatchObject({ value: "1", tone: "working" });
  expect(automationFigure(0, 0)).toBeUndefined();
  expect(waitFigure(0)).toBeUndefined();
  expect(unreadFigure(0, true)).toBeUndefined();
  expect(unreadFigure(3, true)?.value).toBe("3+");
  expect(unreadFigure(0, false, true)).toMatchObject({ tone: "unread", says: [{ of: "unreadBefore" }] });
});

test("a work time on the strip is one number with a short unit in every language", async () => {
  startI18n();
  const minute = 60_000, said = (language: string, ms: number) => shortWorkTime(ms, language, i18n.getFixedT(language, "ui"));
  for (const language of ["en", "ja", "pt-BR"]) await i18n.changeLanguage(language);
  expect([0, 59 * minute, 60 * minute, 119 * minute, 11.9 * 60 * minute].map((ms) => said("en", ms))).toEqual(["1m", "59m", "1h", "1.9h", "11h"]);
  expect([37 * minute, 119 * minute].map((ms) => said("ja", ms))).toEqual(["37m", "1.9h"]);
  expect(said("pt-BR", 119 * minute)).toBe("1,9h");
});

test("as the window narrows a pinned Overview goes back to its strip first, then the desk to one column", () => {
  const at = (room: number, two = true) => fitColumns(room, { two, overview: true, pinned: true });
  expect(at(1400)).toEqual({ oneColumn: false, placement: "pinned" });
  expect(at(1399)).toEqual({ oneColumn: false, placement: "compact" });
  expect(at(1168)).toEqual({ oneColumn: false, placement: "compact" });
  expect(at(1167)).toEqual({ oneColumn: true, placement: "compact" });
  // With nothing opened beside History, the Overview stays pinned in a narrower window.
  expect(at(992, false).placement).toBe("pinned");
  expect(fitColumns(1112, { two: true, overview: false, pinned: false }).oneColumn).toBe(false);
});

test("a new column needs room for two of 500 px beside the list and the Overview as they are drawn", () => {
  // The page's gutters take 24 px of the window.
  const at = (view: number, pinned: boolean, own: { list?: number; overview?: number } = {}) =>
    splitsReadably(view - 24, { overview: true, pinned }, { view, list: own.list ?? null, overview: own.overview ?? null });
  expect([1440, 1684, 1920].map(view => at(view, false))).toEqual([false, true, true]);
  expect([1440, 1684, 1920].map(view => at(view, true))).toEqual([false, false, true]);
  // The widths the person gave the list and the Overview count.
  expect(at(1684, false, { list: 700 })).toBe(false);
  expect(at(1684, true, { list: 296, overview: 280 })).toBe(true);
  // A desk without an Overview.
  expect([1280, 1440].map(view => splitsReadably(view - 24, { overview: false, pinned: true }, { view, list: null, overview: null }))).toEqual([false, true]);
});

test("a new right column starts at the person's width as far as both columns stay readable", () => {
  const start = (view: number, width: number) =>
    readableRight(width, view - 24, { overview: true, pinned: false }, { view, list: null, overview: null });
  // The desk at 1684 has 1150 px for its two columns.
  expect([400, 600, 900].map(width => start(1684, width))).toEqual([500, 600, 650]);
  // Without room for two that read well, a column the person put there keeps their width.
  expect(start(1440, 420)).toBe(420);
});
