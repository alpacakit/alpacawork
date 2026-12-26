import { beforeAll, expect, test } from "vitest";
import { TOKEN_STEPS, tokenText } from "../src/domain/tokens";
import { i18n, startI18n } from "@alpacawork/i18n";
import { comparison, delta, duration, format, parts, share, shareDelta, splitFigure } from "../src/features/analysis/format";
import { drillWords, heading, listCount, listMeasure, listTitle, showsDays, waitingListTime } from "../src/features/analysis/lists";
import { analysisSurfaces, analysisValues, belowLayer, normalizeDrill, readAnalysis, settleSpan, spanNow, spanQuery, stepChosen, type AnalysisPlace } from "../src/features/analysis/place";
import { axisLabels } from "../src/features/analysis/charts";
import { dayIntent, identifierEnd, legendRoom, lineDots } from "../src/features/analysis/rows";
import { tipAround, tipBeside, tipPlace } from "../src/features/analysis/parts";
import { chipsThatFit } from "../src/features/analysis/CompareFilters";
import type { AnalysisTasksCostView } from "@alpacawork/contract/analysis";
import { modelColors } from "../src/features/analysis/series";
import { isStep, surfacesOf } from "../src/state/history-step";
import type { Navigation } from "../src/state/view-store";

beforeAll(async () => { startI18n(); await i18n.changeLanguage("ja"); });

const HOUR = 3_600_000;

const signed = /^[+−]/;
const same = (text: string) => !signed.test(text);

test("hours are written to one place under ten and whole from ten; a count is grouped", () => {
  expect(parts("hours", 1.44 * HOUR).value).toBe("1.4");
  expect(parts("hours", 147.4 * HOUR).value).toBe("147");
  expect(parts("tasks", 1511).value).toBe("1,511");
  // The places follow the value as it rounds: 9.96 hours is 10, never 10.0; 59.6 minutes is an hour.
  expect(parts("hours", 9.96 * HOUR).value).toBe("10");
  expect(parts("hours", 9.94 * HOUR).value).toBe("9.9");
  expect(duration(59.6 * 60_000)).toBe("1.0時間");
  expect(duration(59.4 * 60_000)).toBe("59分");
});

const headingOf = (list: never, count: number) => heading(listTitle(list), listCount(count));
test("a list's heading says what it lists and how many tasks apart, in English too", async () => {
  expect(headingOf({ set: "used", value: "output" } as never, 3)).toBe("出力のタスク・3件");
  expect(headingOf({ set: "reworked", value: "lead" } as never, 24)).toBe("修正・差し戻しあり・24件");
  await i18n.changeLanguage("en");
  try {
    expect(headingOf({ set: "used", value: "output" } as never, 3)).toBe("Tasks with Output · 3 tasks");
    expect(headingOf({ set: "finished", value: null } as never, 1)).toBe("Finished tasks · 1 task");
  } finally { await i18n.changeLanguage("ja"); }
});

test("a drill-down is named by the number that was pressed, the rest of its conditions beside it", () => {
  const words = (selection: Parameters<typeof normalizeDrill>[0]) => drillWords(normalizeDrill(selection));
  expect(words({ source: "acceptance" })).toEqual({ title: "受け入れたタスク", about: [] });
  expect(words({ source: "acceptance", facet: "withoutCorrection" })).toEqual({ title: "修正なし", about: ["受け入れたタスク"] });
  expect(words({ source: "checkNg", check: "K29", metric: "firstNg" })).toEqual({ title: "初回 NG", about: ["K29", "NG が出た項目"] });
  expect(words({ source: "multipleSendBacks", facet: "one" })).toEqual({ title: "差し戻し 1回", about: [] });
});

test("waiting lists and lists of tasks finished on one day omit the finish date", () => {
  const day = { from: "2026-10-03", to: "2026-10-03" }, week = { from: "2026-10-01", to: "2026-10-07" };
  for (const set of ["finished", "passed", "reworked", "stopped", "accepted"] as const) {
    expect(showsDays({ set }, day)).toBe(false);
    expect(showsDays({ set }, week)).toBe(true);
  }
  // The AI's use of a day lists the tasks it worked on that day, which may finish on any day, or not yet.
  expect(showsDays({ set: "used" }, day)).toBe(true);
  expect(showsDays({ set: "waitingForUser" }, day)).toBe(false);
  expect(showsDays({ set: "waitingForUser" }, week)).toBe(false);
  expect(showsDays({ set: "finished" }, null)).toBe(true);
});

test("waiting lists show their snapshot day and localize elapsed waits in days from 24 hours", async () => {
  const list = { set: "waitingForUser", value: null, group: null, member: null } as const;
  const { write } = listMeasure(list)!;
  expect([0.5, 23.99, 24, 227.7].map(hours => write(hours * HOUR))).toEqual(["30分", "24時間", "1日", "9.5日"]);
  expect(waitingListTime("2026-12-06", "2026-12-08")).toBe("12/6（日）の時点");
  expect(waitingListTime("2026-12-08", "2026-12-08")).toBe("現在の時点");
  await i18n.changeLanguage("en");
  try {
    expect(write(24 * HOUR)).toBe("1 day");
    expect(write(228 * HOUR)).toBe("9.5 days");
  } finally { await i18n.changeLanguage("ja"); }
});

test("large token counts take the largest step they reach, and a gap is written in the larger value's step", () => {
  // One way everywhere: a count that rounds up to a thousand of its step is written in the next.
  expect([950, 999.6, 12_345, 950_000, 999_950, 1_449_999, 999_960_000].map(tokenText)).toEqual(["950", "1k", "12k", "950k", "1.0M", "1.4M", "1.0B"]);
  // Tokens are written in k・M・B in every language, as the rest of the app writes them.
  const [big, , small] = TOKEN_STEPS;
  expect(parts("tokens", big!.at * 74).unit).toBe(big!.unit);
  expect(parts("tokens", small!.at * 301).unit).toBe(small!.unit);
  expect(parts("tokens", small!.at - 1).unit).toBe("");
  expect(delta("tokens", big!.at * 74, big!.at * 74.25)).toMatch(/^−0[.,]3\D/);
  expect(delta("tokens", big!.at * 99.7, big!.at * 79.29)).toMatch(/^\+20[.,]4\D/);
});

test("a gap has the direction of the change and the kind's rounding; one that rounds to nothing is the same", () => {
  expect(delta("tasks", 60, 64)).toBe("−4");
  expect(delta("tasks", 128, 105)).toBe("+23");
  expect(delta("hours", 1.4 * HOUR, 1.7 * HOUR)).toBe("−0.3");
  expect(delta("hours", 0.75 * HOUR, 0.5 * HOUR)).toBe("+15分");
  expect(delta("hours", 0.75 * HOUR, 1.25 * HOUR)).toBe("−30分");
  expect(delta("hours", 160.3 * HOUR, 161 * HOUR)).toBe("−1");
  expect(same(delta("tasks", 1, 1))).toBe(true);
  expect(same(delta("hours", 1.42 * HOUR, 1.44 * HOUR))).toBe(true);
  expect(same(delta("hours", 1.4 * HOUR, 1.5 * HOUR))).toBe(false);
  // No span before: nothing is said (no "no record" line).
  expect(comparison("tasks", 3, null, 1)).toBeNull();
});

test("every count is written with what it counts, and a language whose names say it writes no count word", async () => {
  // Things are 件, events 回, people 人; a gap is a sign and a number only.
  expect([format("prs", 62), format("conversations", 496), format("people", 1), format("questions", 3), format("times", 2)])
    .toEqual(["62件", "496件", "1人", "3回", "2回"]);
  expect(delta("tasks", 57, 58)).toBe("−1");
  await i18n.changeLanguage("en");
  try {
    expect([format("tasks", 58), format("prs", 62), format("questions", 3)]).toEqual(["58", "62", "3"]);
    // Hours and points keep their signs.
    expect(format("hours", 1.5 * HOUR)).toBe("1.5 h");
  } finally { await i18n.changeLanguage("ja"); }
});

test("a share the server withholds (under ten accepted) is never written, nor is its gap", () => {
  expect(share(0.734)).toBe("73%");
  expect(share(null)).toBe("—");
  // Rounding never turns one case into none, nor all but one into all.
  expect([share(0), share(0.004), share(0.996), share(1)]).toEqual(["0%", "<1%", ">99%", "100%"]);
  expect(shareDelta(0.73, 0.67)).toMatch(/^\+6\D/);
  expect(same(shareDelta(0.731, 0.729)!)).toBe(true);
  expect(shareDelta(0.73, null)).toBeNull();
  expect(shareDelta(null, 0.67)).toBeNull();
});

const place = (url: string) => readAnalysis(new URLSearchParams(url));
const navigation = (analysis: AnalysisPlace | null, task: string | null = null): Navigation => ({ list: "inbox", summary: false, project: null, task, taskAddress: null,
  pane: "task", path: null, query: "", image: null, view: null, event: null, automations: null, automation: null, analysis, changes: null, beside: null, settings: null });
const step = (from: string, to: string) => isStep(navigation(place(from)), navigation(place(to)), new URL(`http://x/?${from}`), new URL(`http://x/?${to}`));

test("the analysis's place survives its URL, with the defaults left out", () => {
  const shown = place("face=analysis&span=2026-11-01~2026-11-30&list=used&measure=runMs&group=model&member=opus(high)")!;
  expect(shown).toEqual({ span: { from: "2026-11-01", to: "2026-11-30" },
    list: { set: "used", value: "runMs", group: "model", member: "opus(high)", days: null }, card: null });
  // A list opened from a chart's bin keeps that bin's days.
  const bin = place("face=analysis&list=finished&bin=2026-11-09~2026-11-15")!;
  expect(bin.list).toMatchObject({ set: "finished", days: { from: "2026-11-09", to: "2026-11-15" } });
  expect(place(new URLSearchParams(analysisValues(bin)).toString())).toEqual(bin);
  expect(place(new URLSearchParams(analysisValues(shown)).toString())).toEqual(shown);
  expect(analysisValues(place("face=analysis"))).toEqual([["face", "analysis"]]);
  // A whole of skills, tools or MCP has a list without a row; a model's breakdown needs its row.
  expect(place("face=analysis&list=used&measure=calls&group=tool")!.list).toMatchObject({ group: "tool", member: null });
  expect(place("face=analysis&list=finished&group=model")!.list).toMatchObject({ group: null, member: null });
  // A day that is not on the calendar is no day: the span, a bin and the card's end fall back as if not given.
  expect(place("face=analysis&span=2026-02-30~2026-03-05")!.span).toEqual({ period: "7d" });
  expect(place("face=analysis&card=7d~2026-13-18")!.card).toEqual({ length: "7d", end: null });
});

test("Back undoes one step at a time: a span chosen, the list opened, a task opened over it", () => {
  const list = "face=analysis&span=today&list=passed&measure=lead";
  expect(step("", "face=analysis")).toBe(true);
  expect(step("face=analysis", "face=analysis&span=28d")).toBe(true);
  expect(step("face=analysis&span=today", list)).toBe(true);
  // A task opened from the list is the reader over the face: a step, its surface over the list's.
  expect(isStep(navigation(place(list)), navigation(place(list), "T5"), new URL(`http://x/?${list}`), new URL(`http://x/?${list}&task=T5`))).toBe(true);
  expect(surfacesOf(`?${list}&task=T5`)).toEqual([expect.stringMatching(/^list:/), "T5"]);
  const open = place(list)!;
  expect(analysisSurfaces(belowLayer(open, 0))).toEqual([]);
  // The card is a layer as well: opening it is a step; another span on it, or a reload, keeps it as it is.
  expect(step("face=analysis&span=today", "face=analysis&span=today&card=7d")).toBe(true);
  expect(step("face=analysis&card=7d", "face=analysis&card=28d")).toBe(false);
  expect(belowLayer(place("face=analysis&card=7d")!, 0).card).toBeNull();
});

test("a span is asked for as a named period where it is one, and kept as one when it ends today", () => {
  expect(spanQuery({ period: "28d" })).toEqual({ period: "28d" });
  expect(spanQuery({ from: "2026-11-10", to: "2026-11-16" })).toEqual({ period: "7d", end: "2026-11-16" });
  expect(spanQuery({ from: "2026-11-01", to: "2026-11-30" })).toEqual({ from: "2026-11-01", to: "2026-11-30" });
  expect(settleSpan({ from: "2026-11-17", to: "2026-11-23" }, "2026-11-23")).toEqual({ period: "7d" });
  expect(settleSpan({ from: "2026-11-23", to: "2026-11-23" }, "2026-11-23")).toEqual({ period: "today" });
  expect(settleSpan({ from: "2026-11-10", to: "2026-11-16" }, "2026-11-23")).toEqual({ from: "2026-11-10", to: "2026-11-16" });
});

test("a line has no point where a bin has none and does not bridge it; a value over the top stands on it, marked", () => {
  const { dots, lines } = lineDots([0.9, null, 0, 0.5, 3], 1, at => at === 2);
  expect(dots.map(dot => dot && { y: Math.round(dot.y), faint: dot.faint, over: dot.over }))
    .toEqual([{ y: 10, faint: false, over: false }, null, { y: 100, faint: true, over: false }, { y: 50, faint: false, over: false }, { y: 0, faint: false, over: true }]);
  expect(lines.map(line => [line.from, line.to].map(dot => dots.indexOf(dot)))).toEqual([[2, 3], [3, 4]]);
});

test("the chart's day, week and month names never touch, at any width and length, and the last is always named", () => {
  for (const wide of [false, true]) for (const count of [1, 2, 7, 28, 41, 120, 366]) for (const width of [280, 330, 700, 1370]) {
    const named = axisLabels(count, wide, at => at % 7 === 3, width);
    expect(named.at(-1)).toBe(count - 1);
    const bin = width / count;
    const extent = (at: number) => wide ? [(at + 0.5) * bin - 17, (at + 0.5) * bin + 17] : at === count - 1 && at ? [width - 34, width] : [at * bin, at * bin + 34];
    for (let i = 1; i < named.length; i++) expect(extent(named[i]!)[0]! - extent(named[i - 1]!)[1]!).toBeGreaterThanOrEqual(8);
  }
  // Room for them: the first day and the Mondays are named.
  expect(axisLabels(41, false, at => at % 7 === 3, 1370)).toEqual([0, 3, 10, 17, 24, 31, 38, 40]);
});

test("a small window stands above its mark where it fits, else under it, else is held to the screen and scrolls", () => {
  expect(tipPlace({ top: 400, bottom: 410, height: 100, screen: 844 })).toEqual({ top: 294, maxHeight: null });
  expect(tipPlace({ top: 60, bottom: 70, height: 100, screen: 844 })).toEqual({ top: 76, maxHeight: null });
  // 38 marks' lines, taller than either side of a phone's screen: never past it.
  const tall = tipPlace({ top: 330, bottom: 340, height: 700, screen: 844 });
  expect(tall).toEqual({ top: 346, maxHeight: 494 });
  expect(tall.top + tall.maxHeight!).toBeLessThanOrEqual(844 - 4);
  expect(tipPlace({ top: 700, bottom: 710, height: 900, screen: 844 })).toEqual({ top: 4, maxHeight: 690 });
});

test("the arrows move from the span chosen now, not from the answer still on screen", () => {
  const head = { today: "2026-11-24", firstDay: "2026-10-15" };
  // Today chosen (the 7 days' answer may still be shown): earlier is the day before.
  expect(stepChosen({ period: "today" }, head, -1)).toEqual({ from: "2026-11-23", to: "2026-11-23" });
  expect(stepChosen({ period: "today" }, head, 1)).toBeNull();
  expect(stepChosen({ from: "2026-11-11", to: "2026-11-17" }, head, 1)).toEqual({ period: "7d" });
  expect(stepChosen({ period: "all" }, head, -1)).toBeNull();
  // The way back to today keeps the length, and is there only for days further back.
  expect(spanNow({ from: "2026-11-11", to: "2026-11-17" }, head.today)).toEqual({ period: "7d" });
  expect(spanNow({ period: "7d" }, head.today)).toBeNull();
});

test("a pressed bin's window stands over or under it, where there is more room, and beside it only when neither holds it", () => {
  const screen = { screenWidth: 390, screenHeight: 844 };
  // Low on the screen: over the bin, centred on it, kept on the screen.
  expect(tipAround({ left: 300, right: 310, top: 600, bottom: 690, width: 240, height: 250, ...screen })).toEqual({ left: 146, top: 342, maxHeight: null });
  // High on the screen: under it.
  expect(tipAround({ left: 20, right: 30, top: 100, bottom: 190, width: 240, height: 250, ...screen })).toEqual({ left: 4, top: 198, maxHeight: null });
  // Neither side holds it: beside it.
  expect(tipAround({ left: 20, right: 30, top: 300, bottom: 600, width: 240, height: 400, ...screen }).left).toBe(38);
});

test("a day's window stands beside its bar, on the side with room, and never past the screen", () => {
  const screen = { screenWidth: 1440, screenHeight: 900 };
  expect(tipBeside({ left: 600, right: 620, top: 300, width: 220, height: 160, ...screen })).toEqual({ left: 628, top: 300, maxHeight: null });
  // Near the right edge it goes left of the bar; near the foot it moves up; taller than the screen it is held to it.
  expect(tipBeside({ left: 1380, right: 1400, top: 300, width: 220, height: 160, ...screen }).left).toBe(1152);
  expect(tipBeside({ left: 600, right: 620, top: 820, width: 220, height: 160, ...screen }).top).toBe(736);
  expect(tipBeside({ left: 600, right: 620, top: 100, width: 220, height: 1200, ...screen })).toEqual({ left: 628, top: 4, maxHeight: 892 });
});

test("a day the pointer passes going left fast, on its way to the row's legend, waits; slower or any other way it is taken at once", () => {
  const at = (x: number, y: number, time: number) => ({ x, y, time });
  expect(dayIntent(at(800, 100, 0), at(700, 104, 20))).toBe("wait");
  expect(dayIntent(at(800, 100, 0), at(790, 100, 100))).toBe("now");
  expect(dayIntent(at(800, 100, 0), at(900, 100, 20))).toBe("now");
  expect(dayIntent(at(800, 100, 0), at(760, 160, 20))).toBe("now");
  expect(dayIntent(null, at(700, 100, 20))).toBe("now");
  // Starting left from rest, it waits (a slow one is taken a moment later).
  expect(dayIntent(at(800, 100, 0), at(790, 100, 400))).toBe("wait");
  // A small move from rest (over a column's edge) is taken at once.
  expect(dayIntent(at(800, 100, 0), at(798, 100, 400))).toBe("now");
});

test("a row keeps the room of one legend made of the widest words each of its lines takes over its days", () => {
  const names = ["1/5（月）", "12/25（金）", "3/3（水）"];
  const say = { name: "トークン", total: (at: number) => ["9万", "1,234万", "50万"][at]!,
    parts: (at: number) => [{ color: "", name: "出力", value: ["1万", "2万", "300万"][at]!, share: ["5%", "", "12%"][at] }],
    line: { name: "1件あたり", value: (at: number) => ["—", "8万", "1.5万"][at]!, base: (at: number) => ["終わった 0件", "終わった 12件", "受け入れたタスクが10件未満"][at]! } };
  const room = legendRoom(say, names);
  expect(room.day).toBe("12/25（金）");
  expect(room.say.total(0)).toBe("1,234万");
  expect(room.say.parts!(0)[0]).toMatchObject({ value: "300万", share: "12%" });
  expect(room.say.line[0]!.value(0)).toBe("1.5万");
  // A full-width letter stands as two: the longest words to the eye, not by their count of letters.
  expect(room.say.line[0]!.base?.(0)).toBe("受け入れたタスクが10件未満");
});

test("a number written with its unit parts again into the number and the unit, so the unit is drawn at the body's step", () => {
  expect(splitFigure("9,622万")).toEqual({ value: "9,622", unit: "万" });
  expect(splitFigure("1,623 h")).toEqual({ value: "1,623", unit: "h" });
  expect(splitFigure("55,3mil M")).toEqual({ value: "55,3", unit: "mil M" });
  expect(splitFigure("2.5時間")).toEqual({ value: "2.5", unit: "時間" });
  expect(splitFigure("430")).toEqual({ value: "430", unit: "" });
  expect(splitFigure("—")).toEqual({ value: "—", unit: "" });
});

test("chips stand on one line: all where they fit, else as many as leave room for the button the rest stand behind", () => {
  expect(chipsThatFit([100, 100, 100], 80, 8, 316)).toBe(3);
  expect(chipsThatFit([100, 100, 100], 80, 8, 315)).toBe(2);
  expect(chipsThatFit([100, 100, 100], 80, 8, 295)).toBe(1);
  expect(chipsThatFit([256, 100], 80, 8, 200)).toBe(1);
});

test("an identifier too long for its line keeps the piece that tells it apart", () => {
  const cut = (name: string) => [name.slice(0, identifierEnd(name)), name.slice(identifierEnd(name))];
  expect(cut("claude-opus-5-5")).toEqual(["claude-opus", "-5-5"]);
  expect(cut("gpt-6.3-astra")).toEqual(["gpt-6.3", "-astra"]);
  expect(cut("claude-haiku-4-5-20251001")).toEqual(["claude-haiku-4-5-20251001", ""]);
});

test("the six models with the largest share anywhere have one colour each, those without a cost only where one is left", () => {
  const spent = (names: string) => [...names].map((model, at) => ({ model, total: { cost: 100 - at, tokens: 1 }, weeks: [] }));
  const none = { models: [], week: [], month: [] };
  expect([...modelColors(spent("abcdefg"), none, ["g", "z"]).keys()]).toEqual(["a", "b", "c", "d", "e", "f"]);
  expect([...modelColors(spent("abcde"), none, ["b", "z", "y"]).keys()]).toEqual(["a", "b", "c", "d", "e", "z"]);
  // A model that took much of an earlier week takes the place of the least one; one of an earlier month only a colour left.
  const point = [{ models: [0.7, 0.3] }] as unknown as AnalysisTasksCostView["perTask"]["week"];
  const inWeek = { models: ["old", "a"], week: point, month: [] }, inMonth = { models: ["old", "a"], week: [], month: point };
  expect([...modelColors(spent("abcdef"), inWeek).keys()]).toEqual(["a", "b", "c", "d", "e", "old"]);
  expect([...modelColors(spent("abcdef"), inMonth).keys()]).toEqual(["a", "b", "c", "d", "e", "f"]);
  // A model with no cost, coloured in one chart only, leaves the others their colours.
  const free = [...spent("abc"), { model: "free", total: { cost: 0, tokens: 1 }, weeks: [] }];
  expect(modelColors(free, inWeek, ["free"]).get("old")).toBe(modelColors(free, inWeek).get("old"));
  expect(new Set(modelColors(free, inWeek, ["free"]).values()).size).toBe(5);
});
