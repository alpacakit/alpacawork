import { afterEach, beforeAll, expect, onTestFinished, test } from "vitest";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import { ReportFeed } from "../src/features/reader/ReportFeed";
import { useViewStore } from "../src/state/view-store";
import { useTimeView } from "../src/state/time-view";
import { queryClient } from "../src/data/query-client";
import { resources } from "../src/data/resources";
import { turnResources } from "../src/data/turns";
import { dto, historyFixture, screenData, TestWorkspace, tree } from "./fixtures";

beforeAll(() => startI18n());
afterEach(cleanup);

async function inEnglish() {
  const was = i18n.language;
  await i18n.changeLanguage("en");
  onTestFinished(async () => { await i18n.changeLanguage(was); });
}

/**
 * Two turns of one day, each your words to the Coordinator, its instruction to the owner and the owner's report; the
 * newer one's work (1.2M tokens) hangs folded under its report.
 */
async function twoTurns({ live = false } = {}) {
  await inEnglish();
  onTestFinished(() => { useViewStore.setState(useViewStore.getInitialState()); useTimeView.getState().hover("T1", null); });
  const part = (key: string, part: "ask" | "covered" | "work" | "result") => ({ turn: { key, part } });
  const events = historyFixture([
    { id: "E1", kind: "report", at: "2026-09-24T05:09:00Z", title: "Empty searches show nothing", summary: "Done.", ...part("D1", "result") },
    { id: "R1", kind: "request", at: "2026-09-24T05:00:20Z", by: "main", message: "D1", title: "Show nothing for an empty search", summary: "Show nothing for an empty search.", ...part("D1", "covered") },
    { id: "D1", kind: "dialogue", at: "2026-09-24T05:00:00Z", title: "An empty search shows everything", summary: "I asked the Task.", ...part("D1", "ask") },
    { id: "E0", kind: "report", at: "2026-09-24T04:05:00Z", title: "The list is sorted", summary: "Sorted.", ...part("D0", "result") },
    { id: "R0", kind: "request", at: "2026-09-24T04:00:20Z", by: "main", message: "D0", title: "Sort the list", summary: "Sort the list.", ...part("D0", "covered") },
    { id: "D0", kind: "dialogue", at: "2026-09-24T04:00:00Z", title: "The list is not sorted", summary: "I asked the Task.", ...part("D0", "ask") }]);
  const head = (from: string) => ({ from, to: null, seats: 1, version: "1", live: false, reasons: [] });
  const seat = { key: "o", role: "owner", task: "T1", title: null, agent: "claude", modelId: null, effort: null, agents: 1, ms: 1000, tokens: 1_200_000, skills: [], mcp: [], anew: 0, compacted: 0, aim: null };
  const work = { version: "1", ms: 540_000, toResult: true, tokens: 1_200_000, seats: [seat], jobs: [], notes: [], working: [], verdicts: [] };
  const base = screenData(tree({ tasks: [dto()] }));
  const data = { ...base, seed: () => { base.seed();
    queryClient.setQueryData(resources.history(base.info.root, "T1").queryKey,
      { pages: [{ events, nextBefore: null, turns: { D1: { ...head("2026-09-24T05:00:00Z"), live }, D0: head("2026-09-24T04:00:00Z") } }], pageParams: [null] });
    for (const key of ["D1", "D0"]) queryClient.setQueryData(turnResources.work(base.info.root, "T1", key).queryKey, { work } as never); } };
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  const row = (id: string) => document.querySelector<HTMLElement>(`[data-report-key$=":${id}"]`)!;
  await waitFor(() => expect(row("D0")).not.toBeNull());
  return { row, turn: (key: string) => document.querySelector<HTMLElement>(`[data-turn="${key}"]`)! };
}

test("a turn's divider says only when it was asked; how long the turn took and its tokens stand under the record it ended with", async () => {
  const { row, turn } = await twoTurns();
  const head = turn("D1").querySelector<HTMLElement>(":scope > [data-turn-head]")!;
  // One line: the rule first (it takes the room left and gives way first), then when it was asked, set to the right.
  const line = head.querySelector<HTMLElement>(":scope > p")!;
  expect(head.querySelectorAll(":scope > p")).toHaveLength(1);
  expect([...line.children].map(part => part.hasAttribute("data-turn-rule") ? "rule" : "words")).toEqual(["rule", "words"]);
  expect(line.querySelector("[data-turn-rule]")?.className).toContain("min-w-0 flex-1");
  expect(line.querySelector("[data-turn-line]")?.className).toContain("justify-end");
  expect(line.querySelector("[data-turn-line]")?.textContent).toMatch(/^Request at /);
  expect(head.querySelector("[data-turn-took], [data-turn-tokens]")).toBeNull();
  // Nothing in it stands out: the time takes neither the ink nor a size or weight of its own.
  expect(head.querySelector(".text-ink, .text-sm, [class*='font-']")).toBeNull();
  // The report the turn ended with says them under its words; what each is in whole is said to a screen reader.
  const figures = await waitFor(() => {
    const found = row("E1").querySelector<HTMLElement>("[data-row-foot] [data-turn-figures]");
    expect(found?.querySelector("[data-turn-tokens]")).not.toBeNull();
    return found!;
  });
  const seen = (part: Element) => [...part.childNodes].filter(node => !(node instanceof HTMLElement && node.classList.contains("sr-only"))).map(node => node.textContent).join("");
  expect([...figures.children].map(seen)).toEqual(["Since the request: 9 min", "1.2M tokens"]);
  expect(figures.querySelector("[data-turn-took] .sr-only")?.textContent).toBe("Request to report: 9 min");
  expect(figures.querySelector("[data-turn-tokens] .sr-only")?.textContent).toBe("1.2M tokens in all");
  // Only the record a turn ended with says them.
  expect(row("R1").querySelector("[data-turn-figures]")).toBeNull();
});

test("while a turn is still at work, the record it ended with says no time or tokens yet", async () => {
  const { row } = await twoTurns({ live: true });
  await waitFor(() => expect(row("E0").querySelector("[data-turn-figures]")).not.toBeNull());
  expect(row("E1").querySelector("[data-turn-figures]")).toBeNull();
});

test("the rail runs unbroken from mark to mark, across a turn's divider, and breaks only for a hand-over's head", async () => {
  const { row, turn } = await twoTurns();
  // The divider of the older turn carries on the line the newer one ends in (your words to the Coordinator: yours; its
  // reply stands on its own row above them).
  const join = turn("D0").querySelector<HTMLElement>(":scope > [data-turn-head] > [data-rail-join]")!;
  expect(join.style.getPropertyValue("--above")).toBe("var(--party-you)");
  expect(join.className).toContain("-top-1 bottom-0");
  // The first row under it carries the same line on down to its mark, and its own line runs from there to its foot.
  const first = row("E0");
  expect(first.querySelector<HTMLElement>(":scope > [data-rail-join]")?.style.getPropertyValue("--above")).toBe("var(--party-you)");
  expect(first.querySelector(":scope > [data-rail-line]")?.className).toContain("top-(--dot)");
  // The newest turn of the day has nothing on the rail above it to carry on.
  expect(turn("D1").querySelector("[data-rail-join]")).toBeNull();
});

test("a hand-over is one line in one colour from the row's foot through its mark to a filled head, and the line above stops short of it", async () => {
  const { row } = await twoTurns();
  // The instruction handed what it says to the work above it: its line rises from its foot to its top, with no line
  // carried on, and ends in a head 4px into the room above.
  const instruction = row("R0"), line = instruction.querySelector<HTMLElement>(":scope > [data-rail-line]")!, head = instruction.querySelector<SVGElement>(":scope > [data-rail-hand]")!;
  expect(instruction.querySelector(":scope > [data-rail-join]")).toBeNull();
  expect(line.className).toContain("top-px");
  expect(head.getAttribute("class")).toContain("-top-1");
  // The head is filled, and it and the line take the one colour the row sets (--rail-ink).
  expect(head.querySelector("path")?.getAttribute("fill")).toBe("currentColor");
  expect(head.getAttribute("class")).toContain("text-(--rail-ink)");
  expect(line.className).toContain("bg-(--rail-ink)");
  expect(instruction.className).toContain("[--rail-ink:color-mix(in_srgb,var(--tint)_55%,var(--lit))]");
  // The mark stands on the line: no disc of the ground is cut out round it.
  const mark = instruction.querySelector<SVGElement>("[data-rail-time] svg")!;
  expect(mark.getAttribute("class")).toContain("bg-transparent ring-0");
  expect(mark.getAttribute("class")).not.toMatch(/bg-lit|ring-2/);
  // The work above it was handed that: its line stops 8px short of its foot, 4px clear of the head, and it hands on too.
  const work = document.querySelector<HTMLElement>('[data-work-row="D0"]')!;
  expect(work.querySelector(":scope > [data-rail-line]")?.className).toContain("bottom-2");
  expect(work.querySelector(":scope > [data-rail-hand]")).not.toBeNull();
  // Your words under the instruction were handed nothing by a row under them: their line runs to their foot.
  expect(row("D0").querySelector(":scope > [data-rail-line]")?.className).toContain("bottom-0");
});

test("rows keep room after what they say, and a row that starts a new exchange in its turn stands further down", async () => {
  const { row, turn } = await twoTurns();
  // 14px after a closed row's words: its head's 10px and 4px of its own.
  expect(row("R0").className).toMatch(/(^| )pb-1( |$)/);
  expect(row("R0").querySelector("button[aria-expanded]")?.className).toContain("pb-2.5");
  // Rows a hand-over joins stand close; none of this turn's rows starts a new exchange.
  expect(turn("D0").querySelector("li.mt-3")).toBeNull();
  // The divider is a line of its own between two turns and takes no room but its line: the turn above ends 4px under
  // its last row (18px under that row's words), and the first row under it keeps its own 10px.
  expect(turn("D1").className).toMatch(/(^| )pb-1( |$)/);
  expect(turn("D0").querySelector(":scope > [data-turn-head]")?.className).not.toMatch(/(^| )p[tby]-/);
});

test("a report nobody's row took up says who it went to after who said it, quietly; no other row does", async () => {
  const { row } = await twoTurns();
  // No row stands over the owner's report to take it up: its line ends at its own mark, and its head names you by your mark.
  expect(row("E0").querySelector(":scope > [data-rail-hand]")).toBeNull();
  const toward = row("E0").querySelector<HTMLElement>("[data-row-name] [data-row-toward]")!;
  expect(toward.getAttribute("data-row-toward")).toBe("you");
  expect(toward.textContent).toBe("You");
  expect(toward.querySelector(".party-mark")).not.toBeNull();
  // The word gives way in a tight feed; the mark stays.
  expect(toward.querySelector("span.group-data-feed-tight\\/feed\\:hidden")?.textContent).toBe("You");
  // The sender's agent stays before it, and a screen reader hears both ends as before.
  expect(row("E0").querySelector("[data-row-said]")?.textContent).toContain("You");
  // The instruction the work took up, and your words the Coordinator took up, name nobody.
  expect(row("R0").querySelector("[data-row-toward]")).toBeNull();
  expect(row("D0").querySelector("[data-row-toward]")).toBeNull();
});

test("History has no legend: the turns start right under its head", async () => {
  await twoTurns();
  expect(document.querySelector("[data-rail-legend], [data-legend-hand]")).toBeNull();
  expect(document.querySelector("[data-report-feed]")?.textContent).not.toContain("Newest on top");
  const list = document.querySelector<HTMLElement>("[data-history-head] + ol")!;
  expect(list.className).toContain("pt-4");
});

test("a row pointed at says its own line and words more strongly, not its state's colour, and the work under it is a row apart", async () => {
  const { row } = await twoTurns();
  const report = row("E1");
  act(() => useTimeView.getState().hover("T1", report.dataset.reportKey!));
  const record = report.querySelector<HTMLElement>(":scope > article > [data-record]")!;
  await waitFor(() => expect(record.dataset.lit).toBe("true"));
  // Nothing is laid over the rail: no line for the pointer, none for a state.
  expect(document.querySelector("[data-hover-line]")).toBeNull();
  expect(document.querySelector("[data-report-line]")).toBeNull();
  // The row's line goes full while its record is pointed at or lit, on the line alone, by a sibling rule: the row's own
  // colour (--rail-ink) stays, so nothing else in the row is styled again. The work under the report is a row of its own,
  // so pointing at it lights only its own line and head.
  const article = report.querySelector<HTMLElement>(":scope > article")!;
  expect(article.dataset.lit).toBe("true");
  expect(article.className).toContain("peer/record");
  expect(report.querySelector(":scope > article ~ [data-rail-line]")?.className).toContain("peer-data-lit/record:bg-(--tint)");
  expect(report.className).not.toContain("has-[");
  expect(report.querySelectorAll(":scope > [data-rail-line]")).toHaveLength(1);
  expect(report.querySelector("[data-turn-work]")).toBeNull();
  const work = document.querySelector<HTMLElement>('[data-work-row="D1"]')!;
  expect(work.querySelector(":scope > article[data-record] [data-turn-work]")).not.toBeNull();
  expect(work.querySelector(":scope > article.peer\\/record ~ [data-rail-line]")?.className).toContain("peer-hover/record:bg-(--tint)");
});

test("an open row's copy stands on its head line, taking no line of its own; a closed row has none", async () => {
  const { row } = await twoTurns();
  // The newest report stands open.
  const report = row("E1");
  const copy = within(report).getByRole("button", { name: "Copy" });
  expect(copy.closest("[data-disclosure-body]")).toBeNull();
  expect(copy.parentElement?.querySelector(":scope > button[aria-expanded='true']")).not.toBeNull();
  expect(within(row("R1")).queryByRole("button", { name: "Copy" })).toBeNull();
});

test("an address naming a dialogue opens its reply's row with your words", async () => {
  const { row } = await twoTurns();
  const words = row("D0"), key = words.dataset.reportKey!;
  const reply = document.querySelector<HTMLElement>(`li[data-reply-of="${key}"]`)!;
  const head = (li: HTMLElement) => li.querySelector(":scope > article > [data-record] > div > button[aria-expanded]")!;
  expect(head(reply).getAttribute("aria-expanded")).toBe("false");
  act(() => useViewStore.getState().setEvent(key));
  await waitFor(() => expect(head(words).getAttribute("aria-expanded")).toBe("true"));
  expect(head(reply).getAttribute("aria-expanded")).toBe("true");
});

test("one word for one act: your words and what the Coordinator passes on are a request, and both are an answer when they answer a question", async () => {
  await inEnglish();
  onTestFinished(() => useViewStore.setState(useViewStore.getInitialState()));
  const part = (key: string, part: "ask" | "covered" | "work" | "result") => ({ turn: { key, part } });
  const events = historyFixture([
    { id: "R2", kind: "request", at: "2026-09-24T06:00:40Z", by: "main", answers: "Q1", title: "The second one", summary: "The second one.", ...part("D2", "covered") },
    { id: "A2", kind: "answer", at: "2026-09-24T06:00:20Z", by: "main", message: "D2", answers: "Q1", title: "The second one", ...part("D2", "ask") },
    { id: "D2", kind: "dialogue", at: "2026-09-24T06:00:00Z", title: "The second one", summary: "I passed your answer on.", ...part("D2", "ask") },
    { id: "Q1", kind: "question", at: "2026-09-24T05:09:00Z", title: "Which one?", summary: "The first or the second?", ...part("D1", "result") },
    { id: "R1", kind: "request", at: "2026-09-24T05:00:20Z", by: "main", message: "D1", title: "Show nothing for an empty search", summary: "Show nothing for an empty search.", ...part("D1", "covered") },
    { id: "D1", kind: "dialogue", at: "2026-09-24T05:00:00Z", title: "An empty search shows everything", summary: "I asked the Task.", ...part("D1", "ask") }] as never);
  const head = (from: string) => ({ from, to: null, seats: 1, version: "1", live: false, reasons: [] });
  const base = screenData(tree({ tasks: [dto()] }));
  const data = { ...base, seed: () => { base.seed();
    queryClient.setQueryData(resources.history(base.info.root, "T1").queryKey,
      { pages: [{ events, nextBefore: null, turns: { D2: head("2026-09-24T06:00:00Z"), D1: head("2026-09-24T05:00:00Z") } }], pageParams: [null] }); } };
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  await waitFor(() => expect(document.querySelector('[data-report-key$=":D1"]')).not.toBeNull());
  const kinds = Object.fromEntries([...document.querySelectorAll<HTMLElement>("[data-report-key]")].map(row =>
    [row.dataset.reportKey!.replace(/^.*:(?=[^:]+$)/, "").replace(/^reply:.*:/, "reply "), row.querySelector("[data-row-kind]")?.textContent]));
  // The words that answered the question, and what carried them to the Task: an answer.
  expect(kinds).toMatchObject({ D2: "Answer", A2: "Answer", R2: "Answer" });
  // Words that answer nothing, and what was passed on of them: a request. The question and the Coordinator's reply keep their words.
  expect(kinds).toMatchObject({ D1: "Request", R1: "Request", Q1: "Question" });
  // The words that answered stand right over their question, in the question's turn, the two in one frame; the turn
  // those words started keeps the Coordinator's reply and what it passed on of them, in a frame of their own.
  const at = (id: string) => document.querySelector<HTMLElement>(`[data-report-key$=":${id}"]`)!;
  const framed = (turn: Element) => [...turn.querySelectorAll<HTMLElement>("li[data-report-key], li[data-reply-of]")].map(row =>
    `${row.dataset.replyOf ? "reply " : ""}${(row.dataset.reportKey ?? row.dataset.replyOf!).replace(/^.*:/, "")} ${row.querySelector<HTMLElement>(":scope > [data-exchange-frame]")?.dataset.exchangeFrame ?? "-"}`);
  const asked = at("Q1").closest("[data-turn]")!, answered = at("R2").closest("[data-turn]")!;
  expect(framed(answered)).toEqual(["R2 first", "A2 middle", "reply D2 last"]);
  expect(framed(asked)).toEqual(["D2 first", "Q1 last", "R1 first", "reply D1 middle", "D1 last"]);
  // A frame lies under its record and is as wide as it: the record's own ground covers it when the row is pointed at.
  expect(at("Q1").querySelector(":scope > [data-exchange-frame] + article")).not.toBeNull();
  expect(at("Q1").querySelector(":scope > [data-exchange-frame]")?.className).toContain("left-(--gutter)");
  // The question hands up to its answer; the answer hands up across the divider to the turn that took it up: the line
  // over it is its own, with a head, and the turn above stops short for that head.
  expect(at("Q1").querySelector(":scope > [data-rail-hand]")).not.toBeNull();
  const divider = asked.querySelector<HTMLElement>(":scope > [data-turn-head]")!;
  expect(divider.querySelector<HTMLElement>("[data-rail-join]")?.style.getPropertyValue("--above")).toBe("var(--party-you)");
  expect(divider.querySelector("[data-rail-hand]")).not.toBeNull();
  expect(answered.querySelector('li[data-reply-of$=":D2"] > [data-rail-line]')?.className).toContain("bottom-2");
  // The address of the words still finds their row, where it stands now.
  expect(asked.contains(at("D2"))).toBe(true);
  // What the Coordinator passed on says first where it went, in the conversation's slip, with the row's own word; it
  // stands in the head on a line of its own, so the words under it keep their two lines, closed and open alike.
  const slip = (id: string) => document.querySelector(`[data-report-key$=":${id}"] [data-row-slip] [data-task-slip]`)?.textContent ?? null;
  expect([slip("R2"), slip("A2"), slip("R1")]).toEqual(["Answer passed to T1", "Answer passed to T1", "Request passed to T1"]);
  expect([slip("D2"), slip("D1"), slip("Q1")]).toEqual([null, null, null]);
  const passedRow = document.querySelector<HTMLElement>('[data-report-key$=":R1"]')!;
  expect(passedRow.querySelector("[data-row-slip] + [data-row-said-lines] [data-row-words]")?.className).toContain("line-clamp-2");
  fireEvent.click(passedRow.querySelector("button[aria-expanded]")!);
  expect(passedRow.querySelector("button[aria-expanded='true'] [data-row-slip]")?.textContent).toBe("Request passed to T1");
  expect([...document.querySelectorAll("[data-row-kind]")].map(kind => kind.textContent)).not.toEqual(expect.arrayContaining(["Conversation"]));
  expect([...document.querySelectorAll("[data-row-kind]")].map(kind => kind.textContent)).not.toEqual(expect.arrayContaining(["Instruction"]));
});

/**
 * Turns that each end in a question (`asked`: the turn's key, when, and the question) and turns your words answering
 * one of those questions started (`answered`: the turn's key, when, and the question answered), as the server sends them.
 */
async function answeredTurns(turns: readonly { key: string; day: string; question: string; answers?: true }[]) {
  await inEnglish();
  onTestFinished(() => useViewStore.setState(useViewStore.getInitialState()));
  const part = (key: string, part: "ask" | "covered" | "work" | "result") => ({ turn: { key, part } });
  const events = historyFixture(turns.flatMap(({ key, day, question, answers }) => answers ? [
    { id: `R${key}`, kind: "request", at: `${day}:00:40Z`, by: "main", answers: question, title: "The second one", summary: "The second one.", ...part(key, "covered") },
    { id: `A${key}`, kind: "answer", at: `${day}:00:20Z`, by: "main", message: key, answers: question, title: "The second one", ...part(key, "ask") },
    { id: key, kind: "dialogue", at: `${day}:00:00Z`, title: "The second one", summary: "I passed your answer on.", ...part(key, "ask") }] : [
    { id: question, kind: "question", at: `${day}:09:00Z`, title: "Which one?", summary: "The first or the second?", ...part(key, "result") },
    { id: `R${key}`, kind: "request", at: `${day}:00:20Z`, by: "main", message: key, title: "Show nothing for an empty search", summary: "Show nothing for an empty search.", ...part(key, "covered") },
    { id: key, kind: "dialogue", at: `${day}:00:00Z`, title: "An empty search shows everything", summary: "I asked the Task.", ...part(key, "ask") }]) as never);
  const head = (from: string) => ({ from, to: null, seats: 1, version: "1", live: false, reasons: [] });
  const base = screenData(tree({ tasks: [dto()] }));
  const data = { ...base, seed: () => { base.seed();
    queryClient.setQueryData(resources.history(base.info.root, "T1").queryKey,
      { pages: [{ events, nextBefore: null, turns: Object.fromEntries(turns.map(({ key, day }) => [key, head(`${day}:00:00Z`)])) }], pageParams: [null] }); } };
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  await waitFor(() => expect(document.querySelector(`[data-report-key$=":${turns.at(-1)!.key}"]`)).not.toBeNull());
  const turn = (key: string) => document.querySelector<HTMLElement>(`[data-turn="${key}"]`)!;
  return {
    /** A turn's rows, top first, each with its part of a frame. */
    framed: (key: string) => [...turn(key).querySelectorAll<HTMLElement>("li[data-report-key], li[data-reply-of]")].map(row =>
      `${row.dataset.replyOf ? "reply " : ""}${(row.dataset.reportKey ?? row.dataset.replyOf!).replace(/^.*:/, "")} ${row.querySelector<HTMLElement>(":scope > [data-exchange-frame]")?.dataset.exchangeFrame ?? "-"}`),
    /** A turn's divider: the colour of the line across it (null with no line) and whether that line ends in a head. */
    divider: (key: string) => { const head = turn(key).querySelector<HTMLElement>(":scope > [data-turn-head]")!;
      return [head.querySelector<HTMLElement>("[data-rail-join]")?.style.getPropertyValue("--above") ?? null, !!head.querySelector("[data-rail-hand]")]; },
    /** Whether a turn's foot, the Coordinator's reply to the words that left it, stops short for a head from under it. */
    short: (key: string) => !!turn(key).querySelector(`li[data-reply-of$=":${key}"] > [data-rail-line]`)?.className.includes("bottom-2"),
  };
}

test("an answer over its question hands up across the divider only to the turn right above that took it up", async () => {
  // Two questions answered in the other order than they were asked: the turn right above the newer question took up
  // the answer to the older one.
  const { framed, divider, short } = await answeredTurns([
    { key: "D4", day: "2026-09-24T08", question: "Q2", answers: true }, { key: "D3", day: "2026-09-24T07", question: "Q1", answers: true },
    { key: "D2", day: "2026-09-24T06", question: "Q2" }, { key: "D1", day: "2026-09-24T05", question: "Q1" }]);
  // Each answer stands over its own question, the two in one frame, and each turn it left keeps its own frame.
  expect(framed("D2").slice(0, 2)).toEqual(["D4 first", "Q2 last"]);
  expect(framed("D1").slice(0, 2)).toEqual(["D3 first", "Q1 last"]);
  expect([framed("D4"), framed("D3")]).toEqual([["RD4 first", "AD4 middle", "reply D4 last"], ["RD3 first", "AD3 middle", "reply D3 last"]]);
  // No head points at a turn that did not take the answer up, and no foot stops short for a head that does not come:
  // the rail runs on across those dividers in the colour it ends in above, as it does over any other row.
  const coordinator = divider("D3")[0];
  expect(coordinator).not.toBe("var(--party-you)");
  expect([divider("D3"), divider("D2"), divider("D1")]).toEqual([[coordinator, false], [coordinator, false], [expect.any(String), false]]);
  expect([short("D4"), short("D3")]).toEqual([false, false]);
});

test("an answer taken up in another day, or with a turn between, stands over its question with no head and no room left for one", async () => {
  const day = await answeredTurns([{ key: "D2", day: "2026-09-25T06", question: "Q1", answers: true }, { key: "D1", day: "2026-09-24T05", question: "Q1" }]);
  expect(day.framed("D1").slice(0, 2)).toEqual(["D2 first", "Q1 last"]);
  // The question's turn is the first of its day: nothing stands above it to carry a line on from.
  expect([day.divider("D1"), day.short("D2")]).toEqual([[null, false], false]);
  cleanup();
  const between = await answeredTurns([{ key: "D3", day: "2026-09-24T07", question: "Q1", answers: true }, { key: "D2", day: "2026-09-24T06", question: "Q2" }, { key: "D1", day: "2026-09-24T05", question: "Q1" }]);
  expect(between.framed("D1").slice(0, 2)).toEqual(["D3 first", "Q1 last"]);
  // The open question of the turn between was said to nothing above it. The answer under that turn carries on the
  // rail of that turn's foot, your own request, as any other row would: a line with no head.
  expect([between.divider("D2"), between.short("D3")]).toEqual([[null, false], false]);
  expect(between.divider("D1")).toEqual(["var(--party-you)", false]);
});
