import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach,beforeAll,expect,onTestFinished,test,vi } from "vitest";
import { act,cleanup,fireEvent,render,waitFor,within } from "@testing-library/react";
import { i18n,startI18n } from "@alpacawork/i18n";
import { historyCursor, historyEventKey } from "@alpacawork/contract";
import { ReportFeed } from "../src/features/reader/ReportFeed";
import { jumpFromInboxTurns, openInboxTurns, shownHistoryMove, useHistoryShowing, useInboxStore } from "../src/features/inbox/state";
import { InboxDesk } from "@/features/inbox/CenterWorkspace";
import { useDeskShape } from "@/features/inbox/DeskWorkspace";
import { deskLayout } from "@/features/inbox/desk-preferences";
import { moveDeskTab, openDeskTab, toggleDeskMaximize, useDeskPlacement, useDeskTabs } from "@/features/inbox/desk-tabs";
import { usePhoneReaderInline } from "@/features/inbox/PhoneDetails";
import { ReopenPhoneTabs } from "@/features/inbox/PhoneItemPanels";
import { usePhoneTabs } from "@/features/inbox/phone-tabs";
import { Reader } from "@/features/reader/Reader";
import { useUrlBootstrap } from "@/state/bootstrap";
import { TooltipProvider } from "../src/features/inbox/ui/tooltip";
import { useViewStore } from "../src/state/view-store";
import { queryClient } from "../src/data/query-client";
import { resources } from "../src/data/resources";
import { turnResources } from "../src/data/turns";
import * as scroll from "../src/features/reader/scroll-report";
import { decideItem,dto,historyFixture,narrowScreen,questionFixture,screenData,taskFixture,TestWorkspace,tree,userBall } from "./fixtures";
import { stylesheet } from "./stylesheet";

beforeAll(() => startI18n());
afterEach(cleanup);

async function inEnglish() {
  const was = i18n.language;
  await i18n.changeLanguage("en");
  onTestFinished(async () => { await i18n.changeLanguage(was); });
}

function TaskHistoryDesk({ pinned }: { pinned: boolean }) {
  useUrlBootstrap();
  useDeskPlacement("T1", pinned);
  return <InboxDesk placement={pinned ? "pinned" : "strip"} {...useDeskShape("T1")} />;
}

function TaskHistoryPhone() {
  useUrlBootstrap();
  const inline = usePhoneReaderInline();
  return <><Reader mode="sheet" inline={inline} /><ReopenPhoneTabs /></>;
}

/**
 * Two turns of one day, each your words to the Coordinator, its instruction to the owner and the owner's report; the
 * newer one's work (1.2M tokens) hangs folded under its report. `asks`: the newer one ends with a question that waits
 * for you in place of a report. `checklist`: the Task's checklist, read with History.
 */
async function twoTurns({ live = false, reading = false, asks = false, reviewing = false, checklist, surface, turnsUrl, prelude = false }: { surface?: "desk" | "strip" | "phone"; turnsUrl?: string; live?: boolean; reading?: boolean; asks?: boolean | "parent"; reviewing?: boolean; checklist?: unknown; prelude?: boolean } = {}) {
  await inEnglish();
  onTestFinished(() => {
    useViewStore.setState(useViewStore.getInitialState());
    useInboxStore.setState(useInboxStore.getInitialState());
  });
  const part = (key: string, part: "ask" | "covered" | "work" | "result") => ({ turn: { key, part } });
  const events = historyFixture([
    { id: "E1", kind: asks ? "question" : reviewing ? "review" : "report", ...(asks ? { askedTo: asks === "parent" ? "T2" : "user" } : {}), at: "2026-09-24T05:09:00Z", title: "Empty searches show nothing", summary: "Done.", ...part("D1", asks === "parent" ? "work" : "result") },
    { id: "R1", kind: "request", at: "2026-09-24T05:00:20Z", by: "main", message: "D1", title: "Show nothing for an empty search", summary: "Show nothing for an empty search.", ...part("D1", "covered") },
    { id: "D1", kind: "dialogue", at: "2026-09-24T05:00:00Z", title: "An empty search shows everything", summary: "I asked the Task.", ...part("D1", "ask") },
    { id: "E0", kind: "report", at: "2026-09-24T04:05:00Z", title: "The list is sorted", summary: "Sorted.", ...part("D0", "result") },
    { id: "R0", kind: "request", at: "2026-09-24T04:00:20Z", by: "main", message: "D0", title: "Sort the list", summary: "Sort the list.", ...part("D0", "covered") },
    { id: "D0", kind: "dialogue", at: "2026-09-24T04:00:00Z", title: "The list is not sorted", summary: "I asked the Task.", ...part("D0", "ask") },
    ...prelude ? [{ id: "before", kind: "dialogue" as const, at: "2026-09-24T03:00:00Z", title: "What is this list for?", summary: "It shows the search results." }] : [],
  ]);
  const head = (number: number, from: string, to: string | null = null) => ({ number, from, to, seats: 1, tokens: 1_200_000, version: "1", live: false, reasons: [] });
  const seat = { key: "o", role: "owner", task: "T1", title: null, agent: "claude", modelId: null, effort: null, agents: 1, ms: 1000, tokens: 1_200_000, skills: [], mcp: [], anew: 0, compacted: 0, aim: null };
  const work = { version: "1", ms: 540_000, toResult: true, tokens: 1_200_000, seats: [seat], jobs: [], notes: [], working: [], verdicts: [] };
  const base = screenData(tree({
    tasks: [reviewing ? taskFixture({ state: "waiting", baseState: "waiting", userRequested: true, ball: userBall("review", "E1", "2026-09-24T05:09:00Z") }) : dto()],
    questions: asks ? [questionFixture({ id: "E1", decide: [decideItem("Keep the old search?", [["Keep"], ["Drop"]])],
      ...(asks === "parent" ? { destination: { kind: "task", taskId: "T2" } } : {}) })] : [],
    userReviews: reviewing ? { T1: [{ id: "E1", taskId: "T1", taskTitle: "Task one", title: "Empty searches show nothing", summary: "Done.", submittedAt: "2026-09-24T05:09:00Z" }] } : {},
  }));
  // `reading`: History says the Task has a checklist, and neither it nor the turns' work has been read yet.
  const read = { checklist: turnResources.checklist(base.info.root, "T1", "1:").queryKey, work: (key: string) => turnResources.work(base.info.root, "T1", key).queryKey };
  const address = (id: string) => {
    const event = events.find(each => each.id === id)!;
    return { key: historyEventKey(event), cursor: historyCursor(event) };
  };
  const result = (id: string, text: string) => ({ ...address(id), heading: { text } });
  const turns = {
    D1: { ...head(2, "2026-09-24T05:00:00Z"), live,
      ...asks === "parent" ? { start: address("D1") }
        : { result: result("E1", "Empty searches show nothing") } },
    D0: { ...head(1, "2026-09-24T04:00:00Z", "2026-09-24T05:00:00Z"), result: result("E0", "The list is sorted") },
  };
  const catalog = turnResources.index(base.info.root, "T1", "").queryKey;
  const data = { ...base, seed: () => { base.seed();
    queryClient.setQueryData(resources.history(base.info.root, "T1").queryKey,
      { pages: [{ events, nextBefore: null, live: null, turns, ...reading || checklist ? { checklist: "1:" } : {} }], pageParams: [null] });
    queryClient.setQueryData(catalog, { pages: [{ turns, nextBefore: null, of: "a:0" }], pageParams: [null] });
    if (checklist) queryClient.setQueryData(read.checklist, { of: "1:", checklist } as never);
    for (const key of ["D1", "D0"]) if (reading) queryClient.removeQueries({ queryKey: read.work(key) }); else queryClient.setQueryData(read.work(key), { work } as never); } };
  onTestFinished(() => queryClient.removeQueries({ queryKey: catalog }));
  if (checklist) onTestFinished(() => { queryClient.removeQueries({ queryKey: read.checklist }); });
  if (reading) onTestFinished(() => { vi.unstubAllGlobals(); for (const queryKey of [read.checklist, read.work("D1"), read.work("D0")]) queryClient.removeQueries({ queryKey }); });
  if (surface) {
    const layout = deskLayout.get();
    const screen = narrowScreen(surface === "phone");
    const url = new URL("/?task=T1&agent=1", location.href);
    if (turnsUrl) url.searchParams.set("view", turnsUrl);
    history.replaceState(null, "", url);
    onTestFinished(() => {
      screen.restore();
      history.replaceState(null, "", "/");
      deskLayout.set(layout);
      useDeskTabs.setState(useDeskTabs.getInitialState());
      usePhoneTabs.setState(usePhoneTabs.getInitialState());
    });
  }
  render(<TestWorkspace data={data}><TooltipProvider>
    {surface === "phone" ? <TaskHistoryPhone /> : surface ? <TaskHistoryDesk pinned={surface === "desk"} />
      : <ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} />}
  </TooltipProvider></TestWorkspace>);
  const row = (id: string) => document.querySelector<HTMLElement>(`[data-report-key$=":${id}"]`)!;
  await waitFor(() => expect(row("D0"), `older turn with question recipient ${asks || "none"}`).not.toBeNull());
  const reply = (id: string) => document.querySelector<HTMLElement>(`li[data-reply-of$=":${id}"]`)!;
  return { row, reply, turn: (key: string) => document.querySelector<HTMLElement>(`[data-turn="${key}"]`)!, read, work };
}

test("no line stands between turns; how long a turn took and its tokens stand under the record it ended with", async () => {
  const { row, reply, turn } = await twoTurns();
  // The older turn follows on the same rail, with nothing drawn between them and no room of their own: its rows' lines meet.
  expect(document.querySelector("[data-turn-head], [data-turn-rule], [data-turn-line]")).toBeNull();
  for (const key of ["D0", "D1"]) expect(turn(key).className).not.toMatch(/(^| )(pt|mt|pb|mb)-/);
  // The report the turn ended with puts its duration and tokens on the folded embedded work row inside its footer tray,
  // so the figures appear once without repeating in the header.
  const figures = await waitFor(() => {
    const found = row("E1").querySelector<HTMLElement>('[data-turn-footer-tray] [data-turn-work="D1"] [data-turn-work-head] [data-turn-figures]');
    expect(found?.querySelector("[data-turn-tokens]")).not.toBeNull();
    return found!;
  });
  expect(row("E1").querySelector("[data-row-foot] [data-turn-figures]")).toBeNull();
  const seen = (part: Element) => [...part.childNodes].filter(node => !(node instanceof HTMLElement && node.classList.contains("sr-only"))).map(node => node.textContent).join("");
  expect([...figures.children].filter(el => el.hasAttribute("data-turn-took") || el.hasAttribute("data-turn-tokens")).map(seen)).toEqual(["Since the request: 9 min", "1.2M tokens"]);
  expect(figures.querySelector("[data-turn-took] .sr-only")?.textContent).toBe("Request to report: 9 min");
  expect(figures.querySelector("[data-turn-tokens] .sr-only")?.textContent).toBe("1.2M tokens in all");
  // Only the record a turn ended with says them.
  expect(reply("D1").querySelector("[data-turn-figures]")).toBeNull();
  const work = await waitFor(() => { const head = row("E1").querySelector<HTMLElement>('[data-turn-work="D1"] [data-turn-work-head]'); expect(head).not.toBeNull(); return head!; });
  expect(work.getAttribute("aria-expanded")).toBe("false");
  // Folded, its title and its chevron share one line at any width: nothing makes the title take a line of its own.
  expect(work.innerHTML).not.toContain("narrow:basis-full");
  // The figures stay with the work summary; the column labels belong to the opened list.
  const summary = work.textContent;
  fireEvent.click(work);
  await waitFor(() => expect(work.getAttribute("aria-expanded")).toBe("true"));
  expect(work.textContent).toBe(summary);
  expect(work.querySelector("[data-turn-figures]")).not.toBeNull();
  expect(work.closest("[data-turn-work]")?.querySelector("[data-turn-seat-columns]")?.textContent).toContain("Worked");
  expect(work.closest("[data-turn-work]")?.querySelector(".bg-work-frame")).toBeNull();
  // What was passed on has no row of its own: the reply tells it.
  expect(row("R1")).toBeNull();
});

test("a record that ended a request keeps the room of its check count while it is read, and says its tokens from the start", async () => {
  // The checklist and the turns' work are read after History, and are not answered until the test gives them.
  vi.stubGlobal("fetch", (url: string) => /task\/(checklist|turns)\?/.test(String(url)) ? new Promise(() => {}) : Promise.reject(new TypeError("no network")));
  const { row, read, work } = await twoTurns({ reading: true });
  const open = row("E1"), closed = row("E0");
  expect(open.querySelector("[data-report-card-open]")).not.toBeNull();
  // Open or closed, the check placeholder holds its slot inside the shared footer tray while the checklist loads;
  // tokens come with the turn's head and are shown immediately on the embedded work row.
  const openTray = open.querySelector<HTMLElement>("[data-turn-footer-tray]")!;
  const closedTray = closed.querySelector<HTMLElement>("[data-turn-footer-tray]")!;
  expect(openTray.querySelector("[data-turn-check-held]")).not.toBeNull();
  expect(open.querySelector("[data-turn-check-footer]")).toBeNull();
  expect(openTray.querySelector("[data-turn-tokens]")?.textContent).toMatch(/1\.2M tokens$/);
  expect(closedTray.querySelector("[data-turn-check-held]")).not.toBeNull();
  expect(closedTray.querySelector("[data-turn-tokens]")?.textContent).toMatch(/1\.2M tokens$/);
  // Once read, each takes the place kept for it, and nothing is kept any more.
  const added = (at: string) => ({ seq: 1, item: 1, at, run: null, because: null, uncounted: null, kind: "added",
    detail: { text: "Empty searches", pass: "Show nothing", how: "self", path: null, source: { kind: "none" } } });
  const passed = { seq: 2, item: 1, at: "2026-09-24T05:05:00Z", run: null, because: null, uncounted: null, kind: "ok",
    detail: { version: 1, generation: 1, receivedVersion: 1, receivedGeneration: 1, how: "self", via: "ok" } };
  const summary = { unchecked: 0, ok: 1, ng: 0, excluded: 0 };
  const item = { id: "C1", text: "Empty searches", pass: "Show nothing", how: "self", path: null, source: { kind: "none" }, version: 1, generation: 1,
    status: "ok", ngs: 0, events: [added("2026-09-24T03:00:00Z"), passed] };
  act(() => {
    queryClient.setQueryData(read.checklist, { of: "1:", checklist: { summary, senders: {}, groups: [{ path: null, summary, items: [item] }] } } as never);
    for (const key of ["D1", "D0"]) queryClient.setQueryData(read.work(key), { work } as never);
  });
  const footer = await waitFor(() => { const found = open.querySelector<HTMLElement>("[data-turn-check-footer]"); expect(found).not.toBeNull(); return found!; });
  expect(footer.closest("[data-disclosure-body]")).toBeNull();
  expect(footer.closest("[data-turn-footer-tray]")?.previousElementSibling?.matches("[data-disclosure-body]")).toBe(true);
  expect(open.querySelector("button[aria-expanded]")!.contains(footer)).toBe(false);
  expect(document.querySelector("[data-turn-check-held], [data-held-words]")).toBeNull();
  const closedFooter = await waitFor(() => { const found = closed.querySelector<HTMLElement>("[data-turn-check-footer]"); expect(found).not.toBeNull(); return found!; });
  expect(closedFooter.closest("[data-disclosure-body]")).toBeNull();
  expect(closed.querySelector("[data-turn-check-held]")).toBeNull();
  expect(footer.querySelector("[data-turn-check-toggle]")?.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(footer.querySelector<HTMLButtonElement>("[data-turn-check-toggle]")!);
  await waitFor(() => expect(footer.querySelector("[data-turn-check-toggle]")?.getAttribute("aria-expanded")).toBe("true"));
  expect(footer.querySelector("[data-turn-check-row]")?.textContent).toContain("Empty searches");
});

test("a record whose question waits shows its checks before the question, closed for an NG; without one they close the record, open", async () => {
  // One check sent back (NG) while the newer turn worked: the same checklist under the same turn, the record a report or a question.
  const summary = { unchecked: 0, ok: 0, ng: 1, excluded: 0 };
  const item = { id: "C1", text: "Empty searches", pass: "Show nothing", how: "self", path: null, source: { kind: "none" }, version: 1, generation: 1,
    status: "ng", ngs: 1, events: [
      { seq: 1, item: 1, at: "2026-09-24T03:00:00Z", run: null, because: null, uncounted: null, kind: "added",
        detail: { text: "Empty searches", pass: "Show nothing", how: "self", path: null, source: { kind: "none" } } },
      { seq: 2, item: 1, at: "2026-09-24T05:05:00Z", run: null, because: null, uncounted: null, kind: "ng",
        detail: { version: 1, generation: 1, receivedVersion: 1, receivedGeneration: 1, how: "self", via: "ng" } }] };
  const checklist = { summary, senders: {}, groups: [{ path: null, summary, items: [item] }] };
  const footer = async (row: HTMLElement) => waitFor(() => { const found = row.querySelector<HTMLElement>("[data-turn-check-footer]"); expect(found).not.toBeNull(); return found!; });
  const expanded = (found: HTMLElement) => found.querySelector("[data-turn-check-toggle]")?.getAttribute("aria-expanded");

  // A past report: its checks are a footer beside the record, not inside its press or its body.
  const reported = await twoTurns({ checklist });
  const record = reported.row("E1"), last = await footer(record);
  expect(record.querySelector("[data-waiting-report-actions]")).toBeNull();
  expect(last.closest("[data-disclosure-body]")).toBeNull();
  expect(expanded(last)).toBe("false");
  fireEvent.click(last.querySelector<HTMLButtonElement>("[data-turn-check-toggle]")!);
  await waitFor(() => expect(expanded(last)).toBe("true"));
  expect(last.querySelector("[data-turn-check-row]")?.textContent).toContain("Empty searches");
  cleanup();

  // A question that waits: its checks live in the recessed footer tray below the question choices, folded by default
  // so they stay quiet beneath the primary action.
  const asked = await twoTurns({ asks: true, checklist });
  const question = asked.row("E1");
  const checks = await waitFor(() => { const found = question.querySelector<HTMLElement>("[data-question-turn-checks]"); expect(found).not.toBeNull(); return found!; });
  const card = await waitFor(() => { const found = question.querySelector<HTMLElement>("[data-waiting-report-actions]"); expect(found).not.toBeNull(); return found!; });
  expect(checks.closest("[data-turn-footer-tray]")).not.toBeNull();
  expect(card.compareDocumentPosition(checks) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(expanded(checks)).toBe("false");
  expect(checks.querySelector("[data-turn-check-row]")).toBeNull();
  expect(checks.querySelector("[data-turn-check-toggle]")?.textContent).toContain("Failed 1");
  fireEvent.click(checks.querySelector<HTMLButtonElement>("[data-turn-check-toggle]")!);
  await waitFor(() => expect(expanded(checks)).toBe("true"));
  expect(checks.querySelector("[data-turn-check-row]")?.textContent).toContain("Empty searches");
  // Opening folds the foot under the head rather than dropping it: closed, the foot stands; open, it stays in the DOM
  // and out of the reading while the head moves with the body instead of jumping.
  const press = question.querySelector<HTMLElement>("button[aria-expanded]")!;
  fireEvent.click(press);
  await waitFor(() => expect(press.getAttribute("aria-expanded")).toBe("false"));
  const foot = await waitFor(() => { const found = question.querySelector<HTMLElement>("[data-row-foot]"); expect(found).not.toBeNull(); return found!; });
  const footBody = foot.closest<HTMLElement>("[data-disclosure-body]")!;
  expect(footBody.dataset.open).toBe("true");
  fireEvent.click(press);
  await waitFor(() => expect(press.getAttribute("aria-expanded")).toBe("true"));
  expect(question.querySelector("[data-row-foot]")).toBe(foot);
  expect(footBody.dataset.open).toBe("false");
  expect(footBody.getAttribute("aria-hidden")).toBe("true");
  expect(footBody.hasAttribute("inert")).toBe(true);
});

test("while a turn is still at work, the record it ended with says no time or tokens yet, and its embedded work says it is at work", async () => {
  const { row } = await twoTurns({ live: true });
  await waitFor(() => expect(row("E0").querySelector("[data-turn-figures]")).not.toBeNull());
  expect(row("E1").querySelector("[data-turn-figures]")).toBeNull();
  // No card of the work going on stands for it (nothing runs): its embedded work footer says it, and for how long since it was asked.
  expect(document.querySelector("[data-working-row]")).toBeNull();
  const live = await waitFor(() => {
    const found = row("E1").querySelector<HTMLElement>('[data-turn-work="D1"] [data-work-live]');
    expect(found).not.toBeNull();
    return found!;
  });
  expect(live.textContent).toMatch(/^WorkingSince the request: /);
  expect(row("E0").querySelector('[data-turn-work="D0"] [data-work-live]')).toBeNull();
});

test("every row's line runs the whole row in its party's colour, and only the rail's own line crosses the room between turns", async () => {
  const { row, reply, turn } = await twoTurns();
  // One kind of line: from the row's top to its foot, the room after it included, so a turn's rows make one line.
  const lines = [...document.querySelectorAll<HTMLElement>("[data-turn] [data-rail-line]")];
  expect(lines.length).toBeGreaterThan(3);
  for (const line of lines) expect(line.className).toContain("inset-y-0");
  // Nothing else is drawn on it: no heads, no joins across the room between turns.
  expect(document.querySelector("[data-rail-hand], [data-rail-join]")).toBeNull();
  // The line takes the one colour its row sets (--rail-ink): its party's, as its mark, a little faint. The
  // Coordinator's line is its own colour, as every other party's is.
  const instruction = reply("D0"), line = instruction.querySelector<HTMLElement>(":scope > [data-rail-line]")!;
  expect(line.className).toContain("bg-(--rail-ink)");
  expect(instruction.className).toContain("[--rail-ink:color-mix(in_srgb,var(--tint)_55%,var(--lit))]");
  expect(instruction.className).toContain("[--tint:var(--party-coordinator)]");
  for (const each of [instruction, row("D0")]) expect(each.className).not.toContain("[--line-tint:");
  // The mark stands on the line: no disc of the ground is cut out round it.
  const mark = instruction.querySelector<HTMLElement>("[data-rail-time] [data-timeline-mark]")!;
  expect(mark.getAttribute("class")).toContain("bg-transparent ring-0");
  expect(mark.getAttribute("class")).not.toMatch(/bg-lit|ring-2/);
  // Every row keeps the same 4px after it, and a turn no room outside its rows, so the rail's line runs on from one turn
  // to the next. Where a turn ends, its foot keeps more room after it, inside its row, unless it is your words: their
  // ground shows where the turn begins and stands as far from the next turn's row as from the row above it.
  for (const each of document.querySelectorAll<HTMLElement>("[data-turn] li.history-row")) expect(each.className).toMatch(/(^| )pb-1( |$)/);
  expect(document.querySelector("[data-turn] li.mt-3")).toBeNull();
  for (const key of ["D0", "D1"]) expect(turn(key).className).not.toMatch(/(^| )(pt|mt|pb|mb)-/);
  const end = /\[&(>ol>li:last-child:not\(:has\(>article>\[data-yours\]\)\))\]:pb-4/.exec(turn("D1").className);
  expect(end).not.toBeNull();
  expect(turn("D0").className).not.toContain(end![0]);
  expect(reply("D0").querySelector("[data-record-head]")?.className).toMatch(/\bp[by]-2\.5\b/);
  // What stands on a ground keeps the room outside it that words keep inside a row: your words' ground, so a ground's
  // edge stands as far from the next row as words do.
  const yours = document.querySelector<HTMLElement>("[data-turn] [data-record][data-yours]")!;
  expect(yours.className).toMatch(/(^| )my-\(--ground-room\)( |$)/);
  // The room at a turn's end goes to its foot only when that is not your words (here it is; a parent's request is not).
  const foot = turn("D1").querySelector<HTMLElement>(":scope>ol>li:last-child")!;
  expect(turn("D1").querySelector(`:scope${end![1]}`)).toBeNull();
  foot.querySelector("[data-yours]")!.removeAttribute("data-yours");
  expect(turn("D1").querySelector(`:scope${end![1]}`)).toBe(foot);
});

test("a report nobody's row took up says who it went to after who said it, quietly; no other row does", async () => {
  const { row, reply } = await twoTurns();
  // No row stands over the owner's report to take it up: its head names you by your mark.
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

test("History has no legend: the turns start right at its top", async () => {
  await twoTurns();
  expect(document.querySelector("[data-rail-legend], [data-legend-hand]")).toBeNull();
  expect(document.querySelector("[data-report-feed]")?.textContent).not.toContain("Newest on top");
  const list = document.querySelector<HTMLElement>("[data-report-feed] ol")!;
  expect(list.className).toContain("pt-4");
});

test("a row pointed at says itself more strongly by its ground and words alone, and its turn work embeds inside its card", async () => {
  const { row } = await twoTurns();
  const report = row("E1");
  expect(report.querySelector(":scope > article > [data-record]")).toBeTruthy();
  // Nothing is laid over the rail: no line for the pointer, none for a state.
  expect(document.querySelector("[data-hover-line]")).toBeNull();
  expect(document.querySelector("[data-report-line]")).toBeNull();
  // The row's line keeps its colour: nothing on the rail follows the pointer.
  const line = report.querySelector<HTMLElement>(":scope > [data-rail-line]")!;
  expect(line.className).not.toMatch(/peer-|group-hover|hover:/);
  expect(report.querySelectorAll(":scope > [data-rail-line]")).toHaveLength(1);
  expect(report.querySelector(':scope > article > [data-record] [data-turn-work="D1"]')).not.toBeNull();
  expect(document.querySelector('[data-work-row="D1"]')).toBeNull();
});

test("a reply's copy action is available when the body is open", async () => {
  const { row, reply } = await twoTurns();
  // The newest report stands open.
  const report = row("E1");
  const copy = within(report).getByRole("button", { name: "Copy" });
  expect(copy.closest("[data-disclosure-body]")?.getAttribute("data-open")).toBe("true");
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
  const head = (number: number, from: string) => ({ number, from, to: null, seats: 1, tokens: null, version: "1", live: false, reasons: [] });
  const base = screenData(tree({ tasks: [dto()] }));
  const data = { ...base, seed: () => { base.seed();
    queryClient.setQueryData(resources.history(base.info.root, "T1").queryKey,
      { pages: [{ events, nextBefore: null, live: null, turns: { D2: head(2, "2026-09-24T06:00:00Z"), D1: head(1, "2026-09-24T05:00:00Z") } }], pageParams: [null] }); } };
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  await waitFor(() => expect(document.querySelector('[data-report-key$=":D1"]')).not.toBeNull());
  const kinds = Object.fromEntries([...document.querySelectorAll<HTMLElement>("[data-report-key]")].map(row =>
    [row.dataset.reportKey!.replace(/^.*:(?=[^:]+$)/, "").replace(/^reply:.*:/, "reply "), row.querySelector("[data-row-kind]")?.textContent]));
  // The words that answered the question: an answer. Words that answer nothing: a request. The question keeps its word.
  expect(kinds).toMatchObject({ D2: "Answer", D1: "Request", Q1: "Question" });
  // The words that answered stand where they were said, at the foot of the turn they started, under the Coordinator's
  // reply, which tells what it passed on of them. The question right under them, in the next turn, was taken up by them.
  const at = (id: string) => document.querySelector<HTMLElement>(`[data-report-key$=":${id}"]`)!;
  const rows = (turn: Element) => [...turn.querySelectorAll<HTMLElement>("li[data-report-key], li[data-reply-of]")].map(row =>
    `${row.dataset.replyOf ? "reply " : ""}${(row.dataset.reportKey ?? row.dataset.replyOf!).replace(/^.*:/, "")}`);
  const asked = at("Q1").closest("[data-turn]")!, answered = at("D2").closest("[data-turn]")!;
  expect(rows(answered)).toEqual(["reply D2", "D2"]);
  expect(rows(asked)).toEqual(["Q1", "reply D1", "D1"]);
  // No frame is drawn round an exchange. Your own rows stand on your ground, the reply to them does not.
  expect(document.querySelector("[data-exchange-frame]")).toBeNull();
  const ground = (row: HTMLElement) => row.querySelector<HTMLElement>(":scope > article > [data-record]")!;
  expect([ground(at("D2")).dataset.yours, ground(at("D1")).dataset.yours]).toEqual(["true", "true"]);
  expect(ground(at("D2")).className).toContain("bg-you-ground");
  // Jumped to, it goes a step deeper too, and stays yours, without lighting the whole card on hover.
  expect(ground(at("D2")).className).toContain("data-lit:bg-you-hover");
  expect(ground(at("D2")).className).not.toContain("hover:bg-you-hover");
  expect([ground(at("Q1")).dataset.yours, ground(document.querySelector<HTMLElement>('li[data-reply-of$=":D2"]')!).dataset.yours]).toEqual([undefined, undefined]);
  expect(ground(at("Q1")).className).not.toContain("bg-you-ground");
  // At rest your own words stand in ink, so a glance down the column follows what you said; the others stay lighter.
  const said = (row: HTMLElement) => ground(row).querySelector<HTMLElement>("[data-row-words]")!.className;
  expect(said(at("D2"))).toMatch(/(^| )text-ink( |$)/);
  expect(said(at("D2"))).not.toMatch(/text-soft|text-row-words/);
  expect(said(document.querySelector<HTMLElement>('li[data-reply-of$=":D2"]')!)).not.toMatch(/(^| )text-ink( |$)/);
  // What the Coordinator passed on is told on its reply's slips, one for each Task, in the conversation's words; to the
  // Task being read, they name its owner, as its rows do. An answer and the request that carried it are one slip. Each opens, under itself, what the Task was told. Rows of anything else have no slip.
  const slips = (id: string) => [...document.querySelectorAll(`li[data-reply-of$=":${id}"] [data-row-slips] [data-handoff="handed"] > div > button`)].map(slip => slip.textContent);
  expect(slips("D2")).toEqual(["Answer sent to owner"]);
  // Either record's address lands on that slip; the answer, with no words of its own, opens nothing more.
  const both = document.querySelector<HTMLElement>('li[data-reply-of$=":D2"] [data-slip-records]')!;
  expect(both.dataset.slipRecords!.split(" ").map(key => key.replace(/^.*:/, ""))).toEqual(["R2", "A2"]);
  fireEvent.click(both.querySelector("button[aria-expanded]")!);
  expect(both.querySelectorAll("[data-disclosure-body] [data-folded-report]")).toHaveLength(0);
  expect(both.querySelector("[data-disclosure-body]")?.textContent).toContain("The second one.");
  expect(slips("D1")).toEqual(["Request sent to owner"]);
  expect(document.querySelector('[data-report-key] [data-row-slips], [data-row-slip]')).toBeNull();
  const told = document.querySelector<HTMLElement>('li[data-reply-of$=":D1"] [data-row-slips] [data-slip-records$=":R1"]')!;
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
  const head = (number: number, from: string) => ({ number, from, to: null, seats: 1, tokens: null, version: "1", live: false, reasons: [] });
  const base = screenData(tree({ tasks: [dto()] }));
  const data = { ...base, seed: () => { base.seed();
    queryClient.setQueryData(resources.history(base.info.root, "T1").queryKey,
      { pages: [{ events, nextBefore: null, live: null, turns: Object.fromEntries(turns.map(({ key, day }, i) => [key, head(turns.length - i, `${day}:00:00Z`)])) }], pageParams: [null] }); } };
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  await waitFor(() => expect(document.querySelector(`[data-report-key$=":${turns.at(-1)!.key}"]`)).not.toBeNull());
  const row = (id: string) => document.querySelector<HTMLElement>(`[data-report-key$=":${id}"]`)!;
  return {
    /** What a question says of how it ended, under its words (null: nothing). */
    ended: (question: string) => row(question).querySelector("[data-row-end-words]")?.textContent ?? null,
  };
}

test("a question is taken up by its answer only when the answer is the foot of the turn right above", async () => {
  // Each answered right after it was asked: each question stands right under its answer, taken up by it.
  const ordered = await answeredTurns([{ key: "D4", day: "2026-09-24T08", question: "Q2", answers: true }, { key: "D3", day: "2026-09-24T07", question: "Q2" },
    { key: "D2", day: "2026-09-24T06", question: "Q1", answers: true }, { key: "D1", day: "2026-09-24T05", question: "Q1" }]);
  // Its answer right above it says who answered it, so it does not say it again (the newest question stands open,
  // where nothing is said under its words anyway). The turns still follow on as any two turns do.
  expect(ordered.ended("Q1")).toBeNull();
  expect(document.querySelector('[data-turn="D1"]')?.className).not.toMatch(/(^| )(pt|mt)-/);
  cleanup();
  // Answered in the other order: the answer right above each question answers the other one.
  const crossed = await answeredTurns([{ key: "D4", day: "2026-09-24T08", question: "Q2", answers: true }, { key: "D3", day: "2026-09-24T07", question: "Q1", answers: true },
    { key: "D2", day: "2026-09-24T06", question: "Q2" }, { key: "D1", day: "2026-09-24T05", question: "Q1" }]);
  // With another answer right above, it says who answered it.
  expect(crossed.ended("Q1")).toMatch(/answered/);
});

test("checks added after a waiting question or report still appear in that turn's History strip", async () => {
  const summary = { unchecked: 1, ok: 0, ng: 0, excluded: 0 };
  const addedAfter = { id: "C1", text: "Late check", pass: "Added after E1", how: "self", path: null, source: { kind: "none" }, version: 1, generation: 1,
    status: "unchecked", ngs: 0, events: [
      { seq: 1, item: 1, at: "2026-09-24T05:12:00Z", run: null, because: null, uncounted: null, kind: "added",
        detail: { text: "Late check", pass: "Added after E1", how: "self", path: null, source: { kind: "none" } } }] };
  const checklist = { summary, senders: {}, groups: [{ path: null, summary, items: [addedAfter] }] };

  for (const asks of [true, "parent"] as const) {
    const asked = await twoTurns({ asks, checklist });
    const row = asked.row("E1");
    const qBand = await waitFor(() => {
      const found = row.querySelector<HTMLElement>("[data-question-turn-checks]");
      expect(found).not.toBeNull();
      return found!;
    });
    expect(qBand.querySelector("[data-turn-check-empty]")).toBeNull();
    expect(qBand.querySelector("[data-turn-check-toggle]")?.textContent).toContain("1 check");
    expect(row.querySelector("button[data-history-turn-trigger] [data-turn-tag]")?.textContent).toBe("Turn 2");
    expect(asked.row("E0").querySelector("[data-turn-check-footer] [data-turn-check-empty]")).not.toBeNull();
    cleanup();
  }

  const reported = await twoTurns({ checklist });
  const footer = await waitFor(() => {
    const found = reported.row("E1").querySelector<HTMLElement>("[data-turn-check-footer]");
    expect(found).not.toBeNull();
    return found!;
  });
  expect(footer.querySelector("[data-turn-check-empty]")).toBeNull();
  expect(footer.querySelector("[data-turn-check-toggle]")?.textContent).toContain("1 check");
  expect(reported.row("E1").querySelector("button[data-history-turn-trigger] [data-turn-tag]")?.textContent).toBe("Turn 2");
});

test("jumping to a zero-check awaiting-review turn re-opens a report the user collapsed", async () => {
  const emptyChecklist = { summary: { unchecked: 0, ok: 0, ng: 0, excluded: 0 }, senders: {}, groups: [] };
  const { row } = await twoTurns({ reviewing: true, checklist: emptyChecklist });
  const report = row("E1");
  await waitFor(() => expect(report.querySelector("[data-review-turn-checks] [data-turn-check-empty]")).not.toBeNull());
  const headButton = report.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
  expect(headButton.getAttribute("aria-expanded")).toBe("true");

  // Collapsing keeps DisclosureBody's children mounted in DOM; jumping from the sidebar must still re-open the report.
  fireEvent.click(headButton);
  await waitFor(() => expect(headButton.getAttribute("aria-expanded")).toBe("false"));
  expect(report.querySelector("[data-turn-check-for='D1']")).not.toBeNull();

  act(() => { useInboxStore.getState().showHistory("T1", "shown"); useInboxStore.getState().moveHistoryTo("T1", { kind: "turn", turnKey: "D1" }); });
  await waitFor(() => expect(headButton.getAttribute("aria-expanded")).toBe("true"));
  expect(report.querySelector("[data-report-card-open]")).not.toBeNull();
  expect(report.querySelector("[data-review-turn-checks] [data-turn-check-empty]")).not.toBeNull();
});

test("a History jump is made once: not again after it lands, nor when History comes back into view", async () => {
  await twoTurns({ surface: "strip", live: true, asks: "parent" });
  const pending = () => useInboxStore.getState().historyMove;
  const scrollReport = vi.spyOn(scroll, "scrollReport");
  onTestFinished(() => scrollReport.mockRestore());

  act(() => { useInboxStore.getState().moveHistoryTo("T1", { kind: "turn", turnKey: "D0" }); });
  await waitFor(() => expect(scrollReport).toHaveBeenCalledTimes(1));
  expect(scrollReport.mock.calls[0]![0]).toBe(document.querySelector('li[data-report-key$=":E0"]'));
  expect(pending()).toBeNull();

  // A turn still at work keeps its jump to follow the result, but only while this History stays in view.
  act(() => { useInboxStore.getState().moveHistoryTo("T1", { kind: "turn", turnKey: "D1" }); });
  await waitFor(() => expect(scrollReport).toHaveBeenCalledTimes(2));
  expect(pending()).not.toBeNull();
  act(() => openInboxTurns("T1"));
  await waitFor(() => expect(document.querySelector("[data-reader-content]")?.closest("[hidden]")).not.toBeNull());
  act(() => openDeskTab("T1", { kind: "history" }));
  await waitFor(() => expect(pending()).toBeNull());
  expect(scrollReport).toHaveBeenCalledTimes(2);
});

test("a History jump still waiting is dropped when the reader turns to another task and back", async () => {
  await inEnglish();
  onTestFinished(() => useInboxStore.setState(useInboxStore.getInitialState()));
  function Column({ task }: { task: string }) { useHistoryShowing(task); return null; }
  const view = render(<Column task="T1" />);
  act(() => { useInboxStore.getState().moveHistoryTo("T1", { kind: "turn", turnKey: "D1" }); });
  expect(shownHistoryMove("T1")(useInboxStore.getState())).not.toBeNull();
  view.rerender(<Column task="T2" />);
  view.rerender(<Column task="T1" />);
  expect(useInboxStore.getState().historyMove).toBeNull();
});

test("History turn badges show the shared list hint on hover and keyboard focus", async () => {
  const { row } = await twoTurns();
  const trigger = row("E0").querySelector<HTMLButtonElement>("[data-history-turn-trigger]")!;
  const tooltip = () => document.querySelector("[data-inbox-tooltip]");
  const hint = "Open turn list";
  expect(trigger.getAttribute("title")).toBe(hint);

  fireEvent.pointerOver(trigger, { pointerType: "mouse" });
  expect(trigger.getAttribute("title")).toBe("");
  await waitFor(() => expect(tooltip()?.textContent).toBe(hint));
  expect(trigger.getAttribute("aria-describedby")).toBe(tooltip()?.id);
  fireEvent.wheel(trigger);
  expect(tooltip()).toBeNull();
  fireEvent.pointerOver(document.body, { pointerType: "mouse" });
  expect(trigger.getAttribute("title")).toBe(hint);

  const root = document.documentElement;
  const input = root.getAttribute("data-input");
  onTestFinished(() => {
    if (input === null) root.removeAttribute("data-input");
    else root.setAttribute("data-input", input);
  });
  root.dataset.input = "keyboard";
  act(() => trigger.focus());
  expect(tooltip()?.textContent).toBe(hint);
  fireEvent.keyDown(trigger, { key: "Escape" });
  expect(tooltip()).toBeNull();
  act(() => { trigger.blur(); trigger.focus(); });
  expect(tooltip()?.textContent).toBe(hint);
  fireEvent.keyDown(trigger, { key: "Enter" });
  fireEvent.click(trigger, { detail: 0 });
  expect(useViewStore.getState().view).toBe("turns:T1?turn=D0");
  expect(tooltip()).toBeNull();
});

test.each(["desk", "maximized", "center", "strip", "phone"] as const)(
  "a turn tab returns from %s to the top of the report without opening its checks", async mode => {
    const summary = { unchecked: 1, ok: 0, ng: 0, excluded: 0 };
    const item = { id: "C1", text: "Check the saved file", pass: "It opens", how: "self", path: null,
      source: { kind: "none" }, version: 1, generation: 1, status: "unchecked", ngs: 0, events: [
        { seq: 1, item: 1, at: "2026-09-24T05:05:00Z", run: null, because: null, uncounted: null, kind: "added",
          detail: { text: "Check the saved file", pass: "It opens", how: "self", path: null, source: { kind: "none" } } },
      ] };
    const surface = mode === "strip" || mode === "phone" ? mode : "desk";
    const { row } = await twoTurns({ surface, reviewing: true, checklist: { summary, senders: {}, groups: [{ path: null, summary, items: [item] }] } });
    const report = row("E1");
    const head = report.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
    const checks = report.querySelector<HTMLButtonElement>("[data-turn-check-toggle]")!;
    if (checks.getAttribute("aria-expanded") === "true") fireEvent.click(checks);
    fireEvent.click(head);
    const trigger = row("E0").querySelector<HTMLButtonElement>("[data-history-turn-trigger]")!;
    expect(trigger.parentElement?.closest("button")).toBeNull();
    const placements: (Element | null)[] = [];
    const originalScroll = scroll.scrollReport;
    const scrollReport = vi.spyOn(scroll, "scrollReport").mockImplementation((target, block, landed) => {
      placements.push(target.closest("[hidden]") ?? document.querySelector("[data-viewer-dock-sheet][data-open]"));
      return originalScroll(target, block, landed);
    });
    onTestFinished(() => scrollReport.mockRestore());
    const list = () => document.querySelector('[data-widget-page="turns"] [data-turn-check-index="index"]');

    fireEvent.pointerDown(trigger);
    fireEvent.click(trigger);
    await waitFor(() => expect(list()).not.toBeNull());
    expect(list()?.querySelector('[aria-current="location"]')?.getAttribute("data-turn-index-row")).toBe("D0");
    expect(head.getAttribute("aria-expanded")).toBe("false");
    if (mode === "maximized") {
      act(() => toggleDeskMaximize("right.top"));
      expect(deskLayout.get().maximized).toBe("right.top");
    }
    if (mode === "center") {
      act(() => moveDeskTab("T1", "turns", { at: "center.top" }));
    }
    if (mode === "phone") {
      expect(list()?.closest('[data-phone-panel="turns"]')).not.toBeNull();
      expect(scrollReport).not.toHaveBeenCalled();
    }
    if (mode === "maximized" || mode === "center" || mode === "strip") {
      expect(report.closest("[hidden]")).not.toBeNull();
    }
    fireEvent.click(list()!.querySelector('[data-turn-index-row="D1"]')!);
    await waitFor(() => expect(scrollReport).toHaveBeenCalledWith(report, "start", expect.any(Function)));
    expect(placements).toEqual([null]);
    expect(deskLayout.get().maximized).toBeNull();
    expect(head.getAttribute("aria-expanded")).toBe("true");
    expect(report.querySelector("[data-turn-check-toggle]")?.getAttribute("aria-expanded")).toBe("false");
    if (mode === "desk" || mode === "maximized") {
      expect(list()?.querySelector('[aria-current="location"]')?.getAttribute("data-turn-index-row")).toBe("D1");
    }
  });

test("reopening the phone Turns tab highlights the turn reached in History and keeps its address", async () => {
  const { row } = await twoTurns({ surface: "phone" });
  const reopen = () => document.querySelector<HTMLButtonElement>("[data-phone-tabs-reopen]");
  const current = () => document.querySelector('[data-phone-panel="turns"] [aria-current="location"]')?.getAttribute("data-turn-index-row");
  const view = () => new URL(location.href).searchParams.get("view");
  act(() => jumpFromInboxTurns("T1", "D0"));
  expect(reopen()).toBeNull();

  fireEvent.click(row("E0").querySelector("[data-history-turn-trigger]")!);
  await waitFor(() => expect(current()).toBe("D0"));
  fireEvent.click(document.querySelector('[data-phone-panel="turns"] [data-turn-index-row="D1"]')!);
  await waitFor(() => expect(reopen()).not.toBeNull());
  expect(view()).toBeNull();

  fireEvent.click(reopen()!);
  await waitFor(() => expect(current()).toBe("D1"));
  expect(view()).toBe("turns:T1?turn=D1");
});

test("the shared Turns tab opens for zero checks and reuses the same tab for another turn", async () => {
  const { row, reply } = await twoTurns({ surface: "desk", turnsUrl: "turns:T1?turn=D0", prelude: true });
  expect(row("before").textContent).toContain("What is this list for?");
  expect(reply("before").textContent).toContain("It shows the search results.");
  expect(row("before").closest("[data-turn]")?.querySelector("[data-turn-check-toggle], [data-turn-check-static]")).toBeNull();
  const tab = () => document.querySelector('[data-widget-page="turns"] [data-turn-check-index="index"]');
  await waitFor(() => expect(tab()?.querySelectorAll("button[data-turn-index-row]")).toHaveLength(2));
  expect(tab()?.querySelector('[data-turn-index-row="D1"]')?.textContent).toContain("Empty searches show nothing");
  expect(tab()?.querySelector('[data-turn-index-row="D0"] [data-turn-tag="1"]')).not.toBeNull();
  expect(tab()?.querySelector('[aria-current="location"]')?.getAttribute("data-turn-index-row")).toBe("D0");
  act(() => openInboxTurns("T1", "D1"));
  expect(tab()?.querySelector('[aria-current="location"]')?.getAttribute("data-turn-index-row")).toBe("D1");
  expect(document.querySelectorAll('[data-desk-tab="turns"]')).toHaveLength(1);
});

test("history question rows keep the same surface open and closed and use cool slate hues", async () => {
  await inEnglish();
  onTestFinished(() => useViewStore.setState(useViewStore.getInitialState()));
  const part = (key: string, part: "ask" | "covered" | "work" | "result") => ({ turn: { key, part } });
  const events = historyFixture([
    { id: "Q2", kind: "question", askedTo: "user", at: "2026-09-25T05:09:00Z", title: "Merge this PR?", summary: "Ready to merge.", ...part("D3", "result") },
    { id: "A1", kind: "answer", at: "2026-09-24T06:00:20Z", by: "main", message: "D2", answers: "Q1", title: "Keep", ...part("D2", "ask") },
    { id: "D2", kind: "dialogue", at: "2026-09-24T06:00:00Z", title: "Keep", summary: "I passed your answer on.", ...part("D2", "ask") },
    { id: "Q1", kind: "question", askedTo: "user", at: "2026-09-24T05:09:00Z", title: "Which option?", summary: "Option A or B?", ...part("D1", "result") },
  ] as never);
  const head = (number: number, from: string) => ({ number, from, to: null, seats: 1, tokens: null, version: "1", live: false, reasons: [] });
  const base = screenData(tree({
    tasks: [dto({ state: "waiting" })],
    questions: [questionFixture({ id: "Q2", decide: [decideItem("Merge this PR?", [["Merge"], ["Hold"]])] })],
  }));
  const data = { ...base, seed: () => { base.seed();
    queryClient.setQueryData(resources.history(base.info.root, "T1").queryKey,
      { pages: [{ events, nextBefore: null, live: null, turns: {
        D3: head(3, "2026-09-25T05:00:00Z"), D2: head(2, "2026-09-24T06:00:00Z"), D1: head(1, "2026-09-24T05:00:00Z"),
      } }], pageParams: [null] }); } };
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  const row = (id: string) => document.querySelector<HTMLElement>(`[data-report-key$=":${id}"]`)!;
  await waitFor(() => expect(row("Q2")).not.toBeNull());

  const cardOf = (id: string) => row(id).querySelector<HTMLElement>(":scope > article > [data-record]")!;
  const waitingCard = cardOf("Q2");
  const openSurface = waitingCard.className;
  fireEvent.click(row("Q2").querySelector<HTMLElement>("button[aria-expanded]")!);
  await waitFor(() => expect(row("Q2").querySelector("button[aria-expanded]")?.getAttribute("aria-expanded")).toBe("false"));
  expect(waitingCard.className).toBe(openSurface);

  // The turn card sets the hue that the transparent footer tray inherits.
  const turnTokens = [...stylesheet.matchAll(/--history-turn-(?:ground|hover|line|wait|wait-hover|wait-line):\s*oklch\([^)]*\s(\d+(?:\.\d+)?)\)/g)];
  expect(turnTokens.length).toBeGreaterThanOrEqual(10);
  for (const [, hue] of turnTokens) {
    expect(Number(hue)).toBeGreaterThanOrEqual(200);
    expect(Number(hue)).toBeLessThanOrEqual(280);
  }
});

test("waiting report cards use full-bleed band hover and inset focus rings without negative-margin tray hacks", async () => {
  const summary = { unchecked: 0, ok: 1, ng: 0, excluded: 0 };
  const item = { id: "C1", text: "Check passes", pass: "OK", how: "self", path: null, source: { kind: "none" }, version: 1, generation: 1,
    status: "ok", ngs: 0, events: [
      { seq: 1, item: 1, at: "2026-09-24T03:00:00Z", run: null, because: null, uncounted: null, kind: "added",
        detail: { text: "Check passes", pass: "OK", how: "self", path: null, source: { kind: "none" } } },
      { seq: 2, item: 1, at: "2026-09-24T05:05:00Z", run: null, because: null, uncounted: null, kind: "ok",
        detail: { version: 1, generation: 1, receivedVersion: 1, receivedGeneration: 1, how: "self", via: "ok" } }] };
  const { row } = await twoTurns({ reviewing: true, checklist: { summary, senders: {}, groups: [{ path: null, summary, items: [item] }] } });
  const report = row("E1");
  const card = report.querySelector<HTMLElement>(":scope > article > [data-record]")!;
  const recordHead = card.querySelector<HTMLElement>(":scope > [data-record-head]")!;
  const toggle = recordHead.querySelector<HTMLButtonElement>(":scope > button[data-record-toggle]")!;
  const tray = await waitFor(() => {
    const found = card.querySelector<HTMLElement>(":scope > [data-turn-footer-tray]");
    expect(found).not.toBeNull();
    return found!;
  });
  const checkToggle = tray.querySelector<HTMLButtonElement>("[data-turn-check-toggle]")!;
  const workToggle = tray.querySelector<HTMLButtonElement>("button[data-turn-work-head]")!;

  // Card frame delegates hover and inset focus to each band rather than lighting the whole card.
  expect(card.className).not.toMatch(/hover:bg-history-turn-wait-hover|px-\(--card-px\)/);
  expect(recordHead.className).toContain("frame-row");
  expect(recordHead.className).toContain("px-(--card-px)");
  expect(toggle.className).toContain("focus-visible:outline-none");
  expect(toggle.className).not.toContain("outline-offset-2");
  // Footer tray sits full-bleed under a top divider with no negative-margin compensation.
  expect(tray.className).toContain("border-t");
  expect(tray.className).toContain("overflow-clip");
  expect(tray.className).toContain("row-stack");
  expect(tray.className).not.toMatch(/-mx-|px-\(--card-px\)/);
  // Check and work rows share WorkingCard's full-bleed disclosure row, hover, and inset focus ring.
  for (const btn of [checkToggle, workToggle]) {
    expect(btn.className).toContain("frame-row");
    expect(btn.className).toContain("focus-inset");
    expect(btn.className).toContain("hover:bg-(--card-hover)");
    expect(btn.className).not.toContain("history-footer-head");
  }
  expect(tray.querySelector(".history-footer-band")).toBeNull();
  // Stylesheets own band-level focus/hover rules and no longer carry dead footer-band classes.
  const inboxCss = readFileSync(join(dirname(__filename), "../src/features/inbox/system.css"), "utf8");
  expect(stylesheet).toContain("[data-record-head]:has(> button[data-record-toggle]:focus-visible)");
  expect(stylesheet).not.toMatch(/\.history-footer-(?:band|head)\b/);
  expect(inboxCss).toContain("[data-record-head]:has(> button[data-record-toggle]:focus-visible)");
});
