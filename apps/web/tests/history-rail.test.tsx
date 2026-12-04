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
  const reply = (id: string) => document.querySelector<HTMLElement>(`li[data-reply-of$=":${id}"]`)!;
  return { row, reply, turn: (key: string) => document.querySelector<HTMLElement>(`[data-turn="${key}"]`)! };
}

test("no line stands between turns; how long a turn took and its tokens stand under the record it ended with", async () => {
  const { row, reply, turn } = await twoTurns();
  // The older turn starts as a new exchange does, a little lower, with nothing drawn across the room but the rail.
  expect(document.querySelector("[data-turn-head], [data-turn-rule], [data-turn-line]")).toBeNull();
  expect(turn("D0").className).toMatch(/(^| )mt-3( |$)/);
  expect(turn("D1").className).not.toMatch(/(^| )mt-3( |$)/);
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
  expect(reply("D1").querySelector("[data-turn-figures]")).toBeNull();
  // What was passed on has no row of its own: the reply tells it.
  expect(row("R1")).toBeNull();
});

test("while a turn is still at work, the record it ended with says no time or tokens yet, and its work row says it is at work", async () => {
  const { row } = await twoTurns({ live: true });
  await waitFor(() => expect(row("E0").querySelector("[data-turn-figures]")).not.toBeNull());
  expect(row("E1").querySelector("[data-turn-figures]")).toBeNull();
  // No card of the work going on stands for it (nothing runs): its work row's head says it, and for how long since it was asked.
  expect(document.querySelector("[data-working-row]")).toBeNull();
  const live = document.querySelector<HTMLElement>('[data-work-row="D1"] [data-row-name] [data-work-live]');
  expect(live?.textContent).toMatch(/^WorkingSince the request: /);
  expect(document.querySelector('[data-work-row="D0"] [data-work-live]')).toBeNull();
});

test("the rail runs unbroken from mark to mark, across the room between turns, and breaks only for a hand-over's head", async () => {
  const { row, turn } = await twoTurns();
  // The room over the older turn carries on the line the newer one ends in (your words to the Coordinator: yours; its
  // reply stands on its own row above them), from the foot of the turn above to the top of this one.
  const join = turn("D0").querySelector<HTMLElement>(":scope > [data-rail-join]")!;
  expect(join.style.getPropertyValue("--above")).toBe("var(--party-you)");
  expect(join.className).toContain("-top-[17px] h-[17px]");
  // The first row under it carries the same line on down to its mark, and its own line runs from there to its foot.
  const first = row("E0");
  expect(first.querySelector<HTMLElement>(":scope > [data-rail-join]")?.style.getPropertyValue("--above")).toBe("var(--party-you)");
  expect(first.querySelector(":scope > [data-rail-line]")?.className).toContain("top-(--dot)");
  // The newest turn of the day has nothing on the rail above it to carry on.
  expect(turn("D1").querySelector("[data-rail-join]")).toBeNull();
});

test("a hand-over is one line in one colour from the row's foot through its mark to a filled head, and the line above stops short of it", async () => {
  const { row, reply } = await twoTurns();
  // The reply handed what it passed on to the work above it: its line rises from its foot to its top, with no line
  // carried on, and ends in a head 4px into the room above.
  const instruction = reply("D0"), line = instruction.querySelector<HTMLElement>(":scope > [data-rail-line]")!, head = instruction.querySelector<SVGElement>(":scope > [data-rail-hand]")!;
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
  // Your words under the reply were handed nothing by a row under them: their line runs to their foot.
  expect(row("D0").querySelector(":scope > [data-rail-line]")?.className).toContain("bottom-0");
});

test("rows keep room after what they say, and a row that starts a new exchange in its turn stands further down", async () => {
  const { reply, turn } = await twoTurns();
  // 14px after a closed row's words: its head's 10px and 4px of its own.
  expect(reply("D0").className).toMatch(/(^| )pb-1( |$)/);
  expect(reply("D0").querySelector("button[aria-expanded]")?.className).toContain("pb-2.5");
  // Rows a hand-over joins stand close; none of this turn's rows starts a new exchange.
  expect(turn("D0").querySelector("li.mt-3")).toBeNull();
  // A turn stands as far under the one above as a new exchange does under its row: the turn above ends 4px under its
  // last row, and the 12px over the turn (APART) follow.
  expect(turn("D1").className).toMatch(/(^| )pb-1( |$)/);
  expect(turn("D0").className).toMatch(/(^| )mt-3( |$)/);
});

test("a report nobody's row took up says who it went to after who said it, quietly; no other row does", async () => {
  const { row, reply } = await twoTurns();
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
  // The reply whose request the work took up, and your words the Coordinator took up, name nobody.
  expect(reply("D0").querySelector("[data-row-toward]")).toBeNull();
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
  const { row, reply } = await twoTurns();
  // The newest report stands open.
  const report = row("E1");
  const copy = within(report).getByRole("button", { name: "Copy" });
  expect(copy.closest("[data-disclosure-body]")).toBeNull();
  expect(copy.parentElement?.querySelector(":scope > button[aria-expanded='true']")).not.toBeNull();
  expect(within(reply("D1")).queryByRole("button", { name: "Copy" })).toBeNull();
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
  // The words that answered the question: an answer. Words that answer nothing: a request. The question keeps its word.
  expect(kinds).toMatchObject({ D2: "Answer", D1: "Request", Q1: "Question" });
  // The words that answered stand where they were said, at the foot of the turn they started, under the Coordinator's
  // reply, which tells what it passed on of them. The question right under them hands up to them, with no room between.
  const at = (id: string) => document.querySelector<HTMLElement>(`[data-report-key$=":${id}"]`)!;
  const rows = (turn: Element) => [...turn.querySelectorAll<HTMLElement>("li[data-report-key], li[data-reply-of]")].map(row =>
    `${row.dataset.replyOf ? "reply " : ""}${(row.dataset.reportKey ?? row.dataset.replyOf!).replace(/^.*:/, "")}`);
  const asked = at("Q1").closest("[data-turn]")!, answered = at("D2").closest("[data-turn]")!;
  expect(rows(answered)).toEqual(["reply D2", "D2"]);
  expect(rows(asked)).toEqual(["Q1", "reply D1", "D1"]);
  expect(at("Q1").querySelector(":scope > [data-rail-hand]")).not.toBeNull();
  expect(at("D2").querySelector(":scope > [data-rail-line]")?.className).toContain("bottom-2");
  expect(asked.className).not.toMatch(/(^| )mt-3( |$)/);
  expect(asked.querySelector(":scope > [data-rail-join]")).toBeNull();
  // No frame is drawn round an exchange. Your own rows stand on your ground, the reply to them does not.
  expect(document.querySelector("[data-exchange-frame]")).toBeNull();
  const ground = (row: HTMLElement) => row.querySelector<HTMLElement>(":scope > article > [data-record]")!;
  expect([ground(at("D2")).dataset.yours, ground(at("D1")).dataset.yours]).toEqual(["true", "true"]);
  expect(ground(at("D2")).className).toContain("bg-you-ground");
  expect(ground(at("D2")).className).toContain("hover:bg-you-hover");
  expect([ground(at("Q1")).dataset.yours, ground(document.querySelector<HTMLElement>('li[data-reply-of$=":D2"]')!).dataset.yours]).toEqual([undefined, undefined]);
  expect(ground(at("Q1")).className).not.toContain("bg-you-ground");
  // What the Coordinator passed on is told on its reply's slips, one for each Task, in the conversation's words: an answer
  // and the request that carried it are one slip. Each opens, under itself, what the Task was told. Rows of anything else have no slip.
  const slips = (id: string) => [...document.querySelectorAll(`li[data-reply-of$=":${id}"] [data-row-slips] [data-handoff="handed"] > div > button`)].map(slip => slip.textContent);
  expect(slips("D2")).toEqual(["Answer passed to T1"]);
  // Either record's address lands on that slip; the answer, with no words of its own, opens nothing more.
  const both = document.querySelector<HTMLElement>('li[data-reply-of$=":D2"] [data-slip-records]')!;
  expect(both.dataset.slipRecords!.split(" ").map(key => key.replace(/^.*:/, ""))).toEqual(["R2", "A2"]);
  fireEvent.click(both.querySelector("button[aria-expanded]")!);
  expect(both.querySelectorAll("[data-disclosure-body] [data-folded-report]")).toHaveLength(0);
  expect(both.querySelector("[data-disclosure-body]")?.textContent).toContain("The second one.");
  expect(slips("D1")).toEqual(["Request passed to T1"]);
  expect(document.querySelector('[data-report-key] [data-row-slips], [data-row-slip]')).toBeNull();
  const told = document.querySelector<HTMLElement>('li[data-reply-of$=":D1"] [data-row-slips] [data-folded-report$=":R1"]')!;
  const press = told.querySelector<HTMLElement>("button[aria-expanded]")!;
  expect(press.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(press);
  expect(press.getAttribute("aria-expanded")).toBe("true");
  expect(told.querySelector("[data-disclosure-body]")?.textContent).toContain("Show nothing for an empty search.");
  // The Task it went to is the one being read: no way to open it beside the slip.
  expect(told.querySelector("[data-handoff-open-task]")).toBeNull();
  expect([...document.querySelectorAll("[data-row-kind]")].map(kind => kind.textContent)).not.toEqual(expect.arrayContaining(["Conversation"]));
  expect([...document.querySelectorAll("[data-row-kind]")].map(kind => kind.textContent)).not.toEqual(expect.arrayContaining(["Instruction"]));
});

/**
 * Turns that each end in a question (`question`) and turns your words answering one of those questions started
 * (`answers`), as the server sends them, newest first.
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
  const row = (id: string) => document.querySelector<HTMLElement>(`[data-report-key$=":${id}"]`)!;
  return {
    /** How a question's turn meets the turn above: whether the question hands up, and whether room is left between. */
    meets: (key: string, question: string) => [!!row(question).querySelector(":scope > [data-rail-hand]"), /(^| )mt-3( |$)/.test(turn(key).className)],
    /** What a question says of how it ended, under its words (null: nothing). */
    ended: (question: string) => row(question).querySelector("[data-row-end-words]")?.textContent ?? null,
    /** Whether the foot of an answer's turn, your words, stops short for a head from under it. */
    short: (key: string) => !!row(key).querySelector(":scope > [data-rail-line]")?.className.includes("bottom-2"),
  };
}

test("a question hands up to its answer only when the answer is the foot of the turn right above", async () => {
  // Each answered right after it was asked: each question stands right under its answer and hands up to it.
  const ordered = await answeredTurns([{ key: "D4", day: "2026-09-24T08", question: "Q2", answers: true }, { key: "D3", day: "2026-09-24T07", question: "Q2" },
    { key: "D2", day: "2026-09-24T06", question: "Q1", answers: true }, { key: "D1", day: "2026-09-24T05", question: "Q1" }]);
  expect([ordered.meets("D3", "Q2"), ordered.meets("D1", "Q1"), ordered.short("D4"), ordered.short("D2")]).toEqual([[true, false], [true, false], true, true]);
  // Its answer right above it says who answered it, so it does not say it again (the newest question stands open,
  // where nothing is said under its words anyway); the turns meet as rows of one turn do.
  expect(ordered.ended("Q1")).toBeNull();
  expect(document.querySelector('[data-turn="D1"]')?.className).toMatch(/(^| )-mt-1( |$)/);
  cleanup();
  // Answered in the other order: the answer right above each question answers the other one.
  const crossed = await answeredTurns([{ key: "D4", day: "2026-09-24T08", question: "Q2", answers: true }, { key: "D3", day: "2026-09-24T07", question: "Q1", answers: true },
    { key: "D2", day: "2026-09-24T06", question: "Q2" }, { key: "D1", day: "2026-09-24T05", question: "Q1" }]);
  expect([crossed.meets("D2", "Q2"), crossed.meets("D1", "Q1"), crossed.short("D3"), crossed.short("D4")]).toEqual([[false, true], [false, true], false, false]);
  // With another answer right above, it says who answered it.
  expect(crossed.ended("Q1")).toMatch(/answered/);
  cleanup();
  // Answered on another day: the question's turn is the first of its day, and no line reaches across the day's head.
  const later = await answeredTurns([{ key: "D2", day: "2026-09-25T06", question: "Q1", answers: true }, { key: "D1", day: "2026-09-24T05", question: "Q1" }]);
  expect([later.meets("D1", "Q1"), later.short("D2")]).toEqual([[false, false], false]);
});
