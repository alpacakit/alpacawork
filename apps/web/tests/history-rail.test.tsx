import { afterEach, beforeAll, expect, onTestFinished, test } from "vitest";
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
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
async function twoTurns() {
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
      { pages: [{ events, nextBefore: null, turns: { D1: head("2026-09-24T05:00:00Z"), D0: head("2026-09-24T04:00:00Z") } }], pageParams: [null] });
    for (const key of ["D1", "D0"]) queryClient.setQueryData(turnResources.work(base.info.root, "T1", key).queryKey, { work } as never); } };
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  const row = (id: string) => document.querySelector<HTMLElement>(`[data-report-key$=":${id}"]`)!;
  await waitFor(() => expect(row("D0")).not.toBeNull());
  return { row, turn: (key: string) => document.querySelector<HTMLElement>(`[data-turn="${key}"]`)! };
}

test("a turn's summary says each figure with its label, in one colour and weight", async () => {
  const { turn } = await twoTurns();
  const summary = await waitFor(() => {
    const found = turn("D1").querySelector<HTMLElement>("[data-turn-summary]");
    expect(found?.textContent).toContain("tokens in all");
    return found!;
  });
  expect(summary.textContent).toMatch(/^Reported at .+Request to report: 9 min.*1\.2M tokens in all$/);
  // No figure stands out from its words: nothing in it takes the ink or a weight of its own.
  expect(summary.querySelector(".text-ink, [class*='font-']")).toBeNull();
});

test("the rail runs unbroken from mark to mark, across a turn's divider, and breaks only for a hand-over's head", async () => {
  const { row, turn } = await twoTurns();
  // The divider of the older turn carries on the line the newer one ends in (your words to the Coordinator: yours; its
  // reply stands on its own row above them).
  const join = turn("D0").querySelector<HTMLElement>(":scope > [data-turn-head] > [data-rail-join]")!;
  expect(join.style.getPropertyValue("--above")).toBe("var(--party-you)");
  // The first row under it carries the same line on down to its mark, and its own line runs from there to its foot.
  const first = row("E0");
  expect(first.querySelector<HTMLElement>(":scope > [data-rail-join]")?.style.getPropertyValue("--above")).toBe("var(--party-you)");
  expect(first.querySelector(":scope > [data-rail-line]")?.className).toContain("top-(--dot)");
  // The instruction handed what it says to the report above: its own line rises to its head (↑), with no line carried on,
  // and the report's line stops short of that head.
  const instruction = row("R0");
  expect(instruction.querySelector(":scope > [data-rail-hand]")).not.toBeNull();
  expect(instruction.querySelector(":scope > [data-rail-join]")).toBeNull();
  expect(first.querySelector(":scope > [data-rail-line]")?.className).toContain("bottom-1");
  // The newest turn of the day has nothing on the rail above it to carry on.
  expect(turn("D1").querySelector("[data-rail-join]")).toBeNull();
  // Every row has room after what it says, which its line runs through.
  expect(first.className).toContain("pb-2");
});

test("a row pointed at says its own line and words more strongly, not its state's colour, and the work under it is a row apart", async () => {
  const { row } = await twoTurns();
  const report = row("E1");
  act(() => useTimeView.getState().hover("T1", report.dataset.reportKey!));
  const record = report.querySelector<HTMLElement>(":scope > article > [data-record]")!;
  await waitFor(() => expect(record.dataset.lit).toBe("true"));
  // No line in a state's colour is laid over the party's own.
  expect(document.querySelector("[data-hover-line]")).toBeNull();
  expect(report.querySelector("[data-report-line]")).toBeNull();
  // The record's own line takes its full colour while its record is pointed at or lit; the work under the report is a row
  // of its own, so pointing at it lights only its own line.
  expect(report.querySelector(":scope > [data-rail-line]")?.className).toContain("group-has-[[data-record][data-lit]]/rail:bg-(--tint)");
  expect(report.querySelector("[data-turn-work]")).toBeNull();
  const work = document.querySelector<HTMLElement>('[data-work-row="D1"]')!;
  expect(work.querySelector(":scope > article[data-record] [data-turn-work]")).not.toBeNull();
  expect(work.querySelector(":scope > [data-rail-line]")?.className).toContain("group-has-[[data-record]:hover]/rail:bg-(--tint)");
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
