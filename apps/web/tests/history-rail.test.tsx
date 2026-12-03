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

test("a turn's divider is one line set to the right: a rule, when it was asked, how long it took and its tokens, in one colour, size and weight", async () => {
  const { turn } = await twoTurns();
  const head = await waitFor(() => {
    const found = turn("D1").querySelector<HTMLElement>(":scope > [data-turn-head]");
    expect(found?.querySelector("[data-turn-tokens]")).not.toBeNull();
    return found!;
  });
  // One line: the rule first (it takes the room left and gives way first), then the words, set to the right.
  const line = head.querySelector<HTMLElement>(":scope > p")!;
  expect(head.querySelectorAll(":scope > p")).toHaveLength(1);
  expect([...line.children].map(part => part.hasAttribute("data-turn-rule") ? "rule" : "words")).toEqual(["rule", "words"]);
  expect(line.querySelector("[data-turn-rule]")?.className).toContain("min-w-0 flex-1");
  expect(line.querySelector("[data-turn-line]")?.className).toContain("justify-end");
  // Seen, the figures stand bare; what each is is said to a screen reader alone. The summary's lines are gone.
  const seen = (part: Element) => [...part.childNodes].filter(node => !(node instanceof HTMLElement && node.classList.contains("sr-only"))).map(node => node.textContent).join("");
  expect([...line.querySelectorAll("[data-turn-line] > span")].map(seen)).toEqual([expect.stringMatching(/^Request at /), "9 min", "1.2M tokens"]);
  expect(head.querySelector("[data-turn-took] .sr-only")?.textContent).toBe("Request to report: 9 min");
  expect(head.querySelector("[data-turn-tokens] .sr-only")?.textContent).toBe("1.2M tokens in all");
  expect(head.querySelector("[data-turn-summary]")).toBeNull();
  expect(head.textContent).not.toContain("Reported at");
  // Nothing in it stands out: the time takes neither the ink nor a size or weight of its own.
  expect(head.querySelector(".text-ink, .text-sm, [class*='font-']")).toBeNull();
});

test("the rail identifies each lane and keeps transfers within their own exchange", async () => {
  const { turn } = await twoTurns();
  // A phone has no pointer to rest on the marks: pressed, they name each lane beside the same mark.
  const key = document.querySelector<HTMLElement>('[data-lane-marks] [data-lane-key]')!;
  // One key opens the names for the whole History, with or without a day divider: no divider carries a second one.
  expect(document.querySelectorAll("[data-lane-key]")).toHaveLength(1);
  expect([...key.querySelectorAll("[data-lane-label]")].map(label => label.getAttribute("data-lane-label"))).toEqual(["you", "coordinator", "self"]);
  fireEvent.click(key);
  const names = await waitFor(() => document.querySelector("[data-lane-key-list]")!);
  expect([...names.querySelectorAll("li")].map(name => name.textContent)).toEqual(["You", "Coordinator", "Owner, members and other tasks"]);
  for (const id of ["D0", "D1"]) {
    const divider = turn(id).querySelector(":scope > [data-turn-head] [data-turn-pass]")!;
    expect(divider.querySelector("[data-lane-guide]")).not.toBeNull();
    expect(divider.querySelector('[data-lane-line="through"]')).toBeNull();
  }
});

test("instructions bend to the owner, whose work stays on that lane until the report", async () => {
  const { row } = await twoTurns();
  const instruction = row("R0");
  const part = (element: Element, selector: string) => element.querySelector<HTMLElement>(`:scope > ${selector}`)!;
  expect(part(instruction, "[data-lane-bend]").style.getPropertyValue("--lane-tint")).toBe("var(--party-coordinator)");
  // The work took the instruction up: the line runs on from the bend, and its head stands at the work's row, not at the bend.
  expect(instruction.querySelector(':scope > [data-lane-head="last"]')).toBeNull();
  expect(part(instruction, '[data-lane-line="carry"]').style.getPropertyValue("--lane-tint")).toBe("var(--party-coordinator)");
  expect(instruction.querySelector("[data-rail-time] svg")?.getAttribute("class")).toContain("bg-transparent ring-0");
  const work = document.querySelector<HTMLElement>('[data-work-row="D0"]')!;
  expect(part(work, '[data-lane-line="into"]').style.getPropertyValue("--lane-tint")).toBe("var(--party-coordinator)");
  expect(part(work, '[data-lane-head="arrives"]').style.getPropertyValue("--lane-tint")).toBe("var(--party-coordinator)");
  expect(part(work, '[data-lane-head="arrives"]').querySelector("path")?.getAttribute("fill")).toContain("color-mix");
  expect(part(work, '[data-lane-line="stay"]').style.getPropertyValue("--lane-tint")).toBe("var(--muted)");
  const report = row("E0");
  expect(part(report, '[data-lane-line="into"]').style.getPropertyValue("--lane-tint")).toBe("var(--muted)");
  expect(part(report, "[data-lane-bend]").querySelector("path")?.getAttribute("d")).toMatch(/^M1 1/);
  expect(part(row("D0"), "[data-lane-bend]").querySelector("path")?.getAttribute("d")).toMatch(/^M0 1/);
});

test("rows keep room after what they say, and a row that starts a new exchange in its turn stands further down", async () => {
  const { row, turn } = await twoTurns();
  // 14px after a closed row's words: its head's 10px and 4px of its own.
  expect(row("R0").className).toMatch(/(^| )pb-1( |$)/);
  expect(row("R0").querySelector("button[aria-expanded]")?.className).toContain("pb-2.5");
  // Rows a hand-over joins stand close; none of this turn's rows starts a new exchange. Only a row whose hand-over
  // nobody took up has more room over it, for the straight line and the head past its bend.
  const roomy = [...turn("D0").querySelectorAll("li.pt-3")];
  expect(roomy.length).toBeGreaterThan(0);
  expect(roomy.every(each => each.querySelector(':scope > [data-lane-head="last"]'))).toBe(true);
  expect([...turn("D0").querySelectorAll('li:not(.pt-3) > [data-lane-head="last"]')]).toHaveLength(0);
  expect(row("R0").className).not.toMatch(/(^| )pt-3( |$)/);
  // The divider is a line of its own between two turns and takes no room but its line: the turn above ends 4px under
  // its last row (18px under that row's words), and the first row under it keeps its own 10px.
  expect(turn("D1").className).toMatch(/(^| )pb-1( |$)/);
  expect(turn("D0").querySelector(":scope > [data-turn-head]")?.className).not.toMatch(/(^| )p[tby]-/);
});

test("a report whose line leads to no row says who it went to after who said it, quietly; no other row does", async () => {
  const { row } = await twoTurns();
  // Nobody's row took the owner's report up: its line ends in a head on your lane, and its head names you by your mark.
  expect(row("E0").querySelector(':scope > [data-lane-head="last"]')).not.toBeNull();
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
  // Only the parts leaving the report's dot light up. The work reaches it in the same colour as before.
  const article = report.querySelector<HTMLElement>(":scope > article")!;
  expect(article.dataset.lit).toBe("true");
  expect(article.className).toContain("peer/record");
  expect(report.querySelector(":scope > article ~ [data-lane-bend]")?.getAttribute("class")).toContain("peer-data-lit/record:[--lane-mix:100%]");
  expect(report.querySelector(':scope > [data-lane-line="into"]')?.getAttribute("class")).not.toContain("peer-data-lit");
  expect(report.querySelector("[data-turn-work]")).toBeNull();
  const work = document.querySelector<HTMLElement>('[data-work-row="D1"]')!;
  expect(work.querySelector(":scope > article[data-record] [data-turn-work]")).not.toBeNull();
  expect(work.querySelector(':scope > article ~ [data-lane-line="stay"]')?.className).toContain("peer-hover/record:[--lane-mix:100%]");
});

test("a released question ends in a ring even when a newer row was written by the same recipient", async () => {
  await inEnglish();
  const at = "2026-09-24T05:00:00Z";
  const events = historyFixture([
    { id: "L2", kind: "changed", by: "human", at: "2026-09-24T05:03:00Z", title: "Change scope", turn: { key: "L1", part: "notice" } },
    { id: "L1", kind: "question", askedTo: "user", closure: "withdrawn", at, title: "Which output?", turn: { key: "L1", part: "result" } },
  ]);
  const base = screenData(tree({ tasks: [dto()] }));
  const data = { ...base, seed: () => { base.seed();
    queryClient.setQueryData(resources.history(base.info.root, "T1").queryKey,
      { pages: [{ events, nextBefore: null, turns: { L1: { from: at, to: null, seats: 0, version: "1", live: false, reasons: [] } } }], pageParams: [null] }); } };
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  const question = await waitFor(() => {
    const row = document.querySelector('[data-report-key$=":L1"]');
    expect(row).not.toBeNull();
    return row!;
  });
  expect(question.querySelector('[data-lane-bend] path')?.getAttribute("stroke-dasharray")).toBe("2 3");
  expect(question.querySelector('[data-lane-ring]')).not.toBeNull();
  expect(question.previousElementSibling?.getAttribute("data-report-key")).toMatch(/:L2$/);
  expect(question.previousElementSibling?.querySelector('[data-lane-line="into"]')).toBeNull();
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
    { id: "R2", kind: "request", at: "2026-09-25T06:00:40Z", by: "main", answers: "Q1", title: "The second one", summary: "The second one.", ...part("D2", "covered") },
    { id: "A2", kind: "answer", at: "2026-09-25T06:00:20Z", by: "main", message: "D2", answers: "Q1", title: "The second one", ...part("D2", "ask") },
    { id: "D2", kind: "dialogue", at: "2026-09-25T06:00:00Z", title: "The second one", summary: "I passed your answer on.", ...part("D2", "ask") },
    { id: "Q1", kind: "question", at: "2026-09-24T05:09:00Z", askedTo: "user", title: "Which one?", summary: "The first or the second?", ...part("D1", "result") },
    { id: "R1", kind: "request", at: "2026-09-24T05:00:20Z", by: "main", message: "D1", title: "Show nothing for an empty search", summary: "Show nothing for an empty search.", ...part("D1", "covered") },
    { id: "D1", kind: "dialogue", at: "2026-09-24T05:00:00Z", title: "An empty search shows everything", summary: "I asked the Task.", ...part("D1", "ask") }] as never);
  const head = (from: string) => ({ from, to: null, seats: 1, version: "1", live: false, reasons: [] });
  const base = screenData(tree({ tasks: [dto()] }));
  const data = { ...base, seed: () => { base.seed();
    queryClient.setQueryData(resources.history(base.info.root, "T1").queryKey,
      { pages: [{ events, nextBefore: null, turns: { D2: head("2026-09-25T06:00:00Z"), D1: head("2026-09-24T05:00:00Z") } }], pageParams: [null] }); } };
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  await waitFor(() => expect(document.querySelector('[data-report-key$=":D1"]')).not.toBeNull());
  const kinds = Object.fromEntries([...document.querySelectorAll<HTMLElement>("[data-report-key]")].map(row =>
    [row.dataset.reportKey!.replace(/^.*:(?=[^:]+$)/, "").replace(/^reply:.*:/, "reply "), row.querySelector("[data-row-kind]")?.textContent]));
  // The words that answered the question, and what carried them to the Task: an answer.
  expect(kinds).toMatchObject({ D2: "Answer", A2: "Answer", R2: "Answer" });
  const question = document.querySelector('[data-report-key$=":Q1"]')!, words = document.querySelector('[data-report-key$=":D2"]')!;
  expect(question.querySelector('[data-lane-line="carry"]')).not.toBeNull();
  expect(question.closest("[data-turn]")!.querySelector('[data-turn-pass] [data-lane-line="through"]')).not.toBeNull();
  expect(question.closest("[data-day]")!.querySelector('[data-day-head] [data-lane-line="through"]')).not.toBeNull();
  expect(words.querySelector('[data-lane-line="into"]')).not.toBeNull();
  // Words that answer nothing, and what was passed on of them: a request. The question and the Coordinator's reply keep their words.
  expect(kinds).toMatchObject({ D1: "Request", R1: "Request", Q1: "Question" });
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
