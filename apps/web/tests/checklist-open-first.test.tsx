import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { TaskChecklistTimeline, TaskChecklistView } from "@alpacawork/contract";

const read = vi.hoisted(() => ({ checklist: vi.fn(), timeline: vi.fn(async (): Promise<Pick<TaskChecklistTimeline, "runs" | "entries">> => ({ runs: {}, entries: [] })) }));
vi.mock("@/data/queries", async original => ({ ...await original<object>(), useWorkspaceInfo: () => "root" }));
vi.mock("@/data/turns", async original => ({ ...await original<object>(), turnResources: {
  request: () => ({ queryKey: ["request"], queryFn: async () => null }),
  checklistTimeline: (_root: string, task: string, item: string, seq: number) => ({ queryKey: ["timeline", task, item, seq], queryFn: read.timeline, retry: false }),
  checklist: (root: string, task: string, last: string) => ({ queryKey: ["history-checklist", root, task],
    queryFn: async () => ({ of: last, checklist: await read.checklist(last) }), staleTime: Infinity, retry: false }),
} }));
import { useRef } from "react";
import { checklistOpening, Folders, TaskChecklist } from "@/features/reader/turns/Checklist";
import { PastTurnCheckFooter, QuestionTurnChecks, TurnCheckList } from "@/features/reader/turns/TurnChecks";
import { ChecklistOf, turnChecks } from "@/features/reader/turns/turn-checks";
import { FeedChosenContext, FeedChosenStore, FeedTurnKey } from "@/features/reader/feed-chosen";
import { FeedWords, Today } from "@/features/reader/feed-context";
import { heldReport, keepPressedRow, useReaderReportPosition } from "../src/features/reader/reading-position";
import { useViewStore } from "@/state/view-store";

afterEach(() => { cleanup(); useViewStore.setState({ view: null }); read.checklist.mockReset(); read.timeline.mockClear(); });

type Item = TaskChecklistView["groups"][number]["items"][number];
type Status = Item["status"];
const words = ((key: string, values?: { n?: number }) => values?.n === undefined ? key : `${key} ${values.n}`) as never;
const pin = { version: 1, generation: 1 };
const added = (at: string) => ({ seq: 0, item: 1, at, run: null, because: null, uncounted: null, kind: "added" as const,
  detail: { pass: "p", how: "self" as const, path: null, text: "t", source: { kind: "none" as const } } });
const sent = (seq: number, kind: "ok" | "ng", at: string) => ({ seq, item: 1, at, run: null, because: null, uncounted: null, kind,
  detail: { ...pin, receivedVersion: 1, receivedGeneration: 1, how: "self" as const, via: kind, note: `${kind} said at ${at}` } });
const item = (id: string, status: Status, events: unknown[] = [added("2026-12-04T09:00:00Z")]): Item => ({ id, text: id, pass: id, how: "self", path: null,
  source: { kind: "none" }, ...pin, status, ngs: events.filter(each => (each as { kind: string }).kind === "ng").length, events } as unknown as Item);
const summary = (items: Item[]) => Object.fromEntries((["unchecked", "ok", "ng", "excluded"] as const).map(status =>
  [status, items.filter(each => each.status === status).length])) as TaskChecklistView["summary"];
const group = (path: string, items: Item[]) => ({ path, summary: summary(items), items });
const ui = (children: React.ReactNode) => <QueryClientProvider client={new QueryClient()}>
  <FeedWords.Provider value={{ reader: words, ui: words, people: words, locale: "en" }}>
    <Today.Provider value={0}>
      <FeedChosenContext.Provider value={new FeedChosenStore("T1")}>
        <FeedTurnKey.Provider value="turn:test">{children}</FeedTurnKey.Provider>
      </FeedChosenContext.Provider>
    </Today.Provider>
  </FeedWords.Provider>
</QueryClientProvider>;
function HistoryChecklist() {
  const area = useRef<HTMLDivElement>(null);
  const placing = useRef<string | null>(null);
  useReaderReportPosition(area, "T1/task", placing, () => {});
  return <div ref={area} data-reader-content><TaskChecklist taskId="T1" projectId="P1" last="1:" /></div>;
}
function renderChecklist() {
  useViewStore.setState({ view: "checklist:T1" });
  return render(ui(<HistoryChecklist />));
}
const rowWords = (root: ParentNode) => [...root.querySelectorAll("li li button")].map(row => {
  const origin = row.querySelector("[data-check-origin]")?.textContent ?? "";
  return row.textContent!.replace(origin, "").replace(/turns\.checklist\.status\.(ng|ok|unchecked|excluded)/g, "");
});

test("the checklist lists NG items, then unchecked ones, within each group, and the groups with open items first", async () => {
  const settled = group("Settled", [item("settledOk", "ok"), item("settledOut", "excluded")]);
  const open = group("Open", [item("openOk", "ok"), item("openOut", "excluded"), item("openUnchecked", "unchecked"), item("openNg", "ng")]);
  const all = [...settled.items, ...open.items];
  read.checklist.mockResolvedValueOnce({ summary: summary(all), senders: {}, groups: [settled, open] });
  const { container } = renderChecklist();
  await waitFor(() => expect(container.querySelectorAll("li li").length).toBe(6));
  expect(container.querySelector("[data-reader-content] [data-checklist-drawer]")).toBeTruthy();
  expect(rowWords(container)).toEqual(["openNg", "openUnchecked", "openOk", "openOut", "settledOk", "settledOut"]);

});

// The request was asked at 10:00 and ended at 11:00; the check was sent back in it, and again after it.
const from = "2026-12-04T10:00:00Z", to = "2026-12-04T11:00:00Z";
const sentBack = item("sentBack", "ng", [added("2026-12-04T09:00:00Z"), sent(1, "ng", "2026-12-04T10:10:00Z"), sent(2, "ng", "2026-12-04T11:30:00Z")]);
// The same check, passed since: its record no longer opens by itself, and draws it with the one NG it had then.
const fixed = item("sentBack", "ok", [added("2026-12-04T09:00:00Z"), sent(1, "ng", "2026-12-04T10:10:00Z"), sent(2, "ok", "2026-12-04T11:30:00Z")]);
const passed = item("passed", "ok", [added("2026-12-04T09:00:00Z"), sent(3, "ok", "2026-12-04T10:20:00Z")]);
const retried = item("retried", "ok", [added("2026-12-04T09:00:00Z"), sent(6, "ng", "2026-12-04T10:05:00Z"), sent(7, "ng", "2026-12-04T10:10:00Z"), sent(8, "ok", "2026-12-04T10:40:00Z")]);

const kept = item("kept", "ok", [added("2026-12-04T09:00:00Z"), sent(4, "ok", "2026-12-04T09:30:00Z")]);
// Passed before and again in the request: passes alone show no results on its line.
const again = item("again", "ok", [added("2026-12-04T09:00:00Z"), sent(9, "ok", "2026-12-04T09:30:00Z"), sent(10, "ok", "2026-12-04T10:30:00Z")]);
const waiting = item("waiting", "ok", [added("2026-12-04T09:00:00Z"), sent(5, "ok", "2026-12-04T11:20:00Z")]);

/** Each folder of a list of checks: its name, then each check's name and the results its line shows. */
const foldersOf = (list: Element) => [...list.querySelectorAll(":scope > li")].map(folder => [folder.querySelector("div")!.textContent,
  ...[...folder.querySelectorAll(":scope > ul > li > button")].map(row => {
    const runs = row.querySelector("[data-check-runs]");
    const name = row.textContent!.replace(runs?.textContent ?? "", "").replace(/turns\.checklist\.status\.(ng|ok|unchecked)/g, "");
    return runs ? `${name}: ${[...runs.children].map(run => run.lastElementChild!.textContent).join(" > ")}` : name;
  })]);

test("a check in a record opens to the result that set its mark then, and every result can be read in its place", async () => {
  const list = { summary: summary([fixed]), senders: {}, groups: [group("Screen", [fixed])] };
  const checks = turnChecks(list, { from, to, inclusive: true })!;
  const statusOf = new Map(checks.active.map(entry => [entry.item.id, entry.status] as const));
  const { container } = render(ui(<ChecklistOf.Provider value={list}>
    <Folders list={list} shown={item => { const status = statusOf.get(item.id); return status ? { item, status, at: to } : undefined; }} />
  </ChecklistOf.Provider>));
  const row = container.querySelector<HTMLButtonElement>('[data-check-item="sentBack"]')!;
  row.click();
  await waitFor(() => expect(said(row)).toContain("ng said at 2026-12-04T10:10:00Z"));
  expect(said(row)).toContain("turns.checklist.nth 1");
  expect(said(row)).not.toContain("turns.checklist.afterThis");
  // Said whole above it, the result is not said again on its row in the timeline.
  expect(shown(row)).not.toContain("ng said at 2026-12-04T10:10:00Z");
  const marks = tryMarks(row);
  expect(marks.map(mark => mark.getAttribute("aria-pressed"))).toEqual(["false", "true"]);
  // The result that came after the request is there, told apart as after it.
  expect(marks[0]!.getAttribute("aria-label")).toContain("turns.checklist.afterThis");
  marks[0]!.click();
  await waitFor(() => expect(said(row)).toContain("ok said at 2026-12-04T11:30:00Z"));
  // Read in its place, it says it came after the request too.
  expect(said(row)).toContain("turns.checklist.afterThis");
  expect(tryMarks(row).map(mark => mark.getAttribute("aria-pressed"))).toEqual(["true", "false"]);
  // Closed and opened again, it leads with what set its mark then once more.
  row.click();
  await waitFor(() => expect(row.getAttribute("aria-expanded")).toBe("false"));
  row.click();
  await waitFor(() => expect(said(row)).toContain("ng said at 2026-12-04T10:10:00Z"));
  expect(tryMarks(row).map(mark => mark.getAttribute("aria-pressed"))).toEqual(["false", "true"]);
});

test("a turn lists targets before added checks, tags transitions, and selects a check when its row is pressed", () => {
  const items = [
    item("fixed", "ok", [added("2026-12-04T09:00:00Z"), sent(1, "ng", "2026-12-04T10:10:00Z"), sent(2, "ok", "2026-12-04T10:50:00Z")]),
    item("retried", "ok", [added("2026-12-04T09:00:00Z"), sent(3, "ng", "2026-12-04T10:05:00Z"), sent(4, "ng", "2026-12-04T10:10:00Z"), sent(5, "ok", "2026-12-04T10:40:00Z")]),
    item("reopened", "ng", [added("2026-12-04T09:00:00Z"), sent(6, "ok", "2026-12-04T09:30:00Z"), { ...pin, kind: "reopened", seq: 7, item: 1,
      at: "2026-12-04T10:05:00Z", run: null, because: null, uncounted: null, detail: pin }, sent(8, "ng", "2026-12-04T10:20:00Z")]),
    item("added", "ok", [{ ...added("2026-12-04T10:10:00Z"), seq: 9 }, { ...sent(10, "ok", "2026-12-04T10:30:00Z") }]),
    kept,
  ];
  const list = { summary: summary(items), senders: {}, groups: [group("Screen", items)] };
  const checks = turnChecks(list, { from, to, inclusive: true })!;
  const selected: string[] = [];
  const { container } = render(ui(<TurnCheckList checks={checks} cap={6} onSelectItem={id => selected.push(id)} />));
  const text = container.textContent!;
  expect(text).toContain("turns.checklist.turnView.targetSection 3");
  expect(text).toContain("turns.checklist.turnView.addedSection 1");
  const rows = [...container.querySelectorAll<HTMLButtonElement>("[data-turn-check-row]")];
  expect(rows.map(row => row.dataset.turnCheckRow)).toEqual(["reopened", "fixed", "retried", "added"]);
  expect(container.querySelector('[data-turn-check-row="retried"] [data-turn-check-tag="ok"]')?.textContent).toBe("turns.checklist.turnView.tagNgTimesOk 2");
  expect(container.querySelector('[data-turn-check-row="fixed"] [data-turn-check-tag="ok"]')?.textContent).toBe("turns.checklist.turnView.tagNgOk");
  expect(container.querySelector('[data-turn-check-row="reopened"] [data-turn-check-tag="recheck"]')?.textContent).toBe("turns.checklist.turnView.tagRecheck");
  container.querySelector<HTMLButtonElement>('[data-turn-check-row="retried"]')!.click();
  expect(selected).toEqual(["retried"]);
});

test("a question's checks stay folded until pressed, and a turn with no active checks draws a static empty footer", async () => {
  const items = [passed, kept, waiting, sentBack];
  const list = { summary: summary(items), senders: {}, groups: [group("Screen", items)] };
  const checks = turnChecks(list, { from, to, inclusive: true });
  const { container, unmount } = render(ui(<QuestionTurnChecks checks={checks} onSelectItem={() => {}} />));
  const toggle = container.querySelector<HTMLButtonElement>("[data-turn-check-toggle]")!;
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(container.querySelector("[data-turn-check-row]")).toBeNull();
  toggle.click();
  await waitFor(() => expect(toggle.getAttribute("aria-expanded")).toBe("true"));
  expect([...container.querySelectorAll<HTMLElement>("[data-turn-check-row]")].map(row => row.dataset.turnCheckRow))
    .toEqual(["sentBack", "waiting", "passed"]);
  unmount();

  const onlyKept = { summary: summary([kept]), senders: {}, groups: [group("Screen", [kept])] };
  const emptyChecks = turnChecks(onlyKept, { from, to, inclusive: true });
  expect(emptyChecks.total).toBe(0);
  const empty = render(ui(<PastTurnCheckFooter checks={emptyChecks} turnNumber={1} onSelectItem={() => {}} />));
  expect(empty.container.querySelector("[data-turn-check-footer]")).not.toBeNull();
  expect(empty.container.querySelector('[data-turn-check-static="past"]')).not.toBeNull();
  expect(empty.container.querySelector("[data-turn-check-empty]")?.textContent).toBe("turns.checklist.turnView.noneInTurn");
  expect(empty.container.querySelector("[data-turn-check-toggle]")).toBeNull();
});

test("a past turn's checks footer expands beside the record and selects a check from its list", async () => {
  const items = [passed, kept];
  const list = { summary: summary(items), senders: {}, groups: [group("Screen", items)] };
  const checks = turnChecks(list, { from, to, inclusive: true })!;
  const selected: string[] = [];
  const { container } = render(ui(<PastTurnCheckFooter checks={checks} turnNumber={2} onSelectItem={id => selected.push(id)} />));
  const toggle = container.querySelector<HTMLButtonElement>("[data-turn-check-toggle]")!;
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(container.textContent).toContain("turns.checklist.turnView.turnLabel");
  toggle.click();
  await waitFor(() => expect(toggle.getAttribute("aria-expanded")).toBe("true"));
  const row = container.querySelector<HTMLButtonElement>('[data-turn-check-row="passed"]')!;
  row.click();
  expect(selected).toEqual(["passed"]);
});

const said = (row: Element) => row.parentElement!.querySelector("[data-check-said]")?.textContent ?? "";
const shown = (row: Element) => row.parentElement!.querySelector("[data-check-row=result][data-check-selected]")?.textContent ?? "";
const trail = (row: Element) => row.querySelector("[data-check-trail]");
const tryMarks = (row: Element) => [...row.parentElement!.querySelectorAll("[data-check-tries] button")] as HTMLButtonElement[];

test("a check opens to the last thing said of it once, numbered among its results, each earlier one a press away", async () => {
  const list = { summary: summary([retried, passed]), senders: {}, groups: [group("Screen", [retried, passed])] };
  read.checklist.mockResolvedValueOnce(list);
  const { container } = renderChecklist();
  await waitFor(() => expect(container.querySelector("li li button")).not.toBeNull());
  const [row, single] = [...container.querySelectorAll("li li > button")] as HTMLButtonElement[];
  expect(trail(row!)).not.toBeNull();
  row!.click();
  // The latest result is said once, by its row in the timeline: no second copy above it.
  await waitFor(() => expect(shown(row!)).toContain("ok said at 2026-12-04T10:40:00Z"));
  expect(said(row!)).toBe("");
  expect(shown(row!)).toContain("turns.checklist.timeline.nthResult 3");
  expect(tryMarks(row!).map(mark => mark.getAttribute("aria-label"))).toEqual(["turns.checklist.nth 3", "turns.checklist.nth 2", "turns.checklist.nth 1"]);
  tryMarks(row!)[2]!.click();
  await waitFor(() => expect(shown(row!)).toContain("ng said at 2026-12-04T10:05:00Z"));
  expect(shown(row!)).not.toContain("ok said at 2026-12-04T10:40:00Z");
  const heading = tryMarks(row!)[2]!;
  const scroller = container.querySelector<HTMLElement>("[data-reader-content]")!;
  Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 600 });
  Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 300 });
  scroller.scrollTop = 200;
  scroller.getBoundingClientRect = () => new DOMRect(0, 100, 300, 300);
  heading.getBoundingClientRect = () => new DOMRect(0, 220 - scroller.scrollTop, 300, 20);
  const frames: FrameRequestCallback[] = [];
  const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation(cb => frames.push(cb));
  try {
    tryMarks(row!)[2]!.click();
    expect(document.activeElement).toBe(heading);
    for (let n = 0; frames.length && n < 200; n++) frames.shift()!(1000 + n * 1000 / 60);
    expect(scroller.scrollTop).toBeCloseTo(120);
  } finally {
    raf.mockRestore();
  }
  // One result alone is what the part leads with already: no row of results.
  single!.click();
  await waitFor(() => expect(said(single!)).toContain("ok said at 2026-12-04T10:20:00Z"));
  expect(single!.parentElement!.querySelector("[data-check-timeline]")).toBeNull();
  expect(tryMarks(single!)).toEqual([]);
});

test("a closed line under its words reads every try in order and its latest round at the end", async () => {
  const many = item("many", "ng", [added("2026-12-04T09:00:00Z"),
    sent(1, "ng", "2026-12-04T10:01:00Z"), sent(2, "ok", "2026-12-04T10:02:00Z"), sent(3, "ng", "2026-12-04T10:03:00Z"),
    sent(4, "ok", "2026-12-04T10:04:00Z"), sent(5, "ng", "2026-12-04T10:05:00Z"), sent(6, "ng", "2026-12-04T10:06:00Z"),
    sent(7, "ng", "2026-12-04T10:07:00Z")]);
  // Still to check after passing, and set aside after passing: neither is repainted by the verdict it had before.
  const reopened = item("reopened", "unchecked", [...fixed.events, { ...pin, kind: "reopened", seq: 8,
    item: 1, at: "2026-12-04T10:30:00Z", run: null, because: null, uncounted: null, detail: pin }]);
  const excluded = item("excluded", "excluded", [added("2026-12-04T09:00:00Z"), sent(9, "ok", "2026-12-04T10:09:00Z"),
    { ...pin, kind: "excluded", seq: 10, item: 1, at: "2026-12-04T10:40:00Z", run: null, because: null, uncounted: null,
      detail: { ...pin, reason: "No longer applies", trigger: "found" } }]);
  read.checklist.mockResolvedValueOnce({ summary: summary([many, reopened, excluded]), senders: {}, groups: [group("Screen", [many, reopened, excluded])] });
  const { container } = renderChecklist();
  await waitFor(() => expect(container.querySelectorAll("li li > button").length).toBe(3));
  const [manyRow, reopenedRow, excludedRow] = [...container.querySelectorAll("li li > button")] as HTMLButtonElement[];
  const marks = trail(manyRow!)!;
  // The latest round and verdict stand together at the end, and the older tail stays in the order it came (… hides the first).
  expect(marks.textContent).toContain("…");
  expect(marks.querySelector("[data-check-latest]")!.textContent).toContain("turns.checklist.timeline.nthResult 7");
  expect([...marks.querySelectorAll(".sr-only")].map(each => each.textContent)).toEqual(
    [2, 3, 4, 5, 6].map(n => `turns.checklist.timeline.nthResult ${n}`));
  expect(trail(reopenedRow!)).toBeNull();
  expect(trail(excludedRow!)).toBeNull();
});

test("an opened check says its chosen result once, whole, with how a test ended", async () => {
  const trial = { id: "00000000-0000-4000-8000-000000000000", startedAt: "2026-12-04T10:19:00Z", endedAt: "2026-12-04T10:21:00Z",
    argv: ["pnpm", "test:web"], commit: "a".repeat(40), dirty: false, outputChars: 42 };
  const tested = { ...sent(2, "ng", "2026-12-04T10:20:00Z"), detail: { ...pin, receivedVersion: 1, receivedGeneration: 1,
    how: "test" as const, via: "test" as const, exitCode: 1, trial, note: "The column drifts\nat the narrow width." } };
  const check = item("tested", "ng", [added("2026-12-04T09:00:00Z"), sent(1, "ng", "2026-12-04T10:05:00Z"), tested]);
  read.checklist.mockResolvedValueOnce({ summary: summary([check]), senders: {}, groups: [group("Screen", [check])] });
  const { container } = renderChecklist();
  const row = await waitFor(() => { const found = container.querySelector<HTMLButtonElement>("li li > button"); expect(found).toBeTruthy(); return found!; });
  row.click();
  // Its timeline row is the latest result, so the lead above it would say the same date, writer and words again.
  await waitFor(() => expect(shown(row)).toContain("The column drifts"));
  expect(said(row)).toBe("");
  expect(shown(row)).toContain("The column drifts\nat the narrow width.");
  expect(shown(row)).toContain("pnpm test:web");
  expect(shown(row)).toContain("turns.checklist.exit");
  // An earlier result opens in its own place, taking the full words with it.
  tryMarks(row)[1]!.click();
  await waitFor(() => expect(shown(row)).toContain("ng said at 2026-12-04T10:05:00Z"));
  expect(shown(row)).not.toContain("pnpm test:web");
  expect(said(row)).toBe("");
});

test("a single result whose timeline is not drawn keeps its whole result in the opened part", async () => {
  const check = item("single", "ok", [added("2026-12-04T09:00:00Z"), { ...sent(1, "ok", "2026-12-04T10:20:00Z"),
    detail: { ...pin, receivedVersion: 1, receivedGeneration: 1, how: "self" as const, via: "result" as const, note: "One finding.\nAnd its second line." } }]);
  read.checklist.mockResolvedValueOnce({ summary: summary([check]), senders: {}, groups: [group("Screen", [check])] });
  const { container } = renderChecklist();
  const row = await waitFor(() => { const found = container.querySelector<HTMLButtonElement>("li li > button"); expect(found).toBeTruthy(); return found!; });
  row.click();
  await waitFor(() => expect(said(row)).toContain("One finding.\nAnd its second line."));
  expect(row.parentElement!.querySelector("[data-check-timeline]")).toBeNull();
});

test("a check reopened or set aside after a result keeps that result readable without saying it twice", async () => {
  const reopened = item("reopened", "unchecked", [added("2026-12-04T09:00:00Z"),
    { ...sent(1, "ng", "2026-12-04T10:05:00Z"), detail: { ...pin, receivedVersion: 1, receivedGeneration: 1,
      how: "self" as const, via: "result" as const, note: "Found the drift." } },
    { ...pin, kind: "reopened", seq: 2, item: 1, at: "2026-12-04T10:10:00Z", run: null, because: null, uncounted: null, detail: pin }]);
  const excluded = item("excluded", "excluded", [added("2026-12-04T09:00:00Z"),
    { ...sent(3, "ok", "2026-12-04T10:15:00Z"), detail: { ...pin, receivedVersion: 1, receivedGeneration: 1,
      how: "self" as const, via: "result" as const, note: "Checked before setting aside." } },
    { ...pin, kind: "excluded", seq: 4, item: 1, at: "2026-12-04T10:20:00Z", run: null, because: null, uncounted: null,
      detail: { ...pin, reason: "No longer applies", trigger: "found" } }]);
  read.checklist.mockResolvedValueOnce({ summary: summary([reopened, excluded]), senders: {}, groups: [group("Screen", [reopened, excluded])] });
  const { container } = renderChecklist();
  await waitFor(() => expect(container.querySelectorAll("li li > button").length).toBe(2));
  for (const [row, note, event] of [
    [container.querySelectorAll("li li > button")[0] as HTMLButtonElement, "Found the drift.", "reopened"],
    [container.querySelectorAll("li li > button")[1] as HTMLButtonElement, "Checked before setting aside.", "excluded"],
  ] as const) {
    row.click();
    // The reopening or setting aside leads the timeline; the result below it still reads whole when pressed, and the
    // lead above the timeline is gone.
    await waitFor(() => expect(row.parentElement!.querySelector("[data-check-row=event]")!.textContent).toContain(`turns.checklist.event.${event}`));
    expect(said(row)).toBe("");
    tryMarks(row)[0]!.click();
    await waitFor(() => expect(shown(row)).toContain(note));
    expect(trail(row)).toBeNull();
  }
});

test("opening a check reads its context on demand, and a failed read still leaves the results selectable", async () => {
  const list = { summary: summary([retried]), senders: {}, groups: [group("Screen", [retried])] };
  read.checklist.mockResolvedValue(list);
  read.timeline.mockRejectedValueOnce(new Error("Offline"));
  const { container } = renderChecklist();
  await waitFor(() => expect(container.querySelector("li li > button")).not.toBeNull());
  const row = container.querySelector("li li > button") as HTMLButtonElement;
  expect(read.timeline).not.toHaveBeenCalled();
  row.click();
  await waitFor(() => expect(container.textContent).toContain("turns.checklist.timeline.unread"));
  expect(said(row)).toBe("");
  tryMarks(row)[1]!.click();
  await waitFor(() => expect(shown(row)).toContain("turns.checklist.timeline.nthResult 2"));
  expect(shown(row)).toContain("ng said at 2026-12-04T10:10:00Z");
  row.click();
  await waitFor(() => expect(tryMarks(row)).toEqual([]));
  row.click();
  await waitFor(() => expect(read.timeline).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(container.textContent).not.toContain("turns.checklist.timeline.unread"));
  expect(shown(row)).toContain("turns.checklist.timeline.nthResult 3");
});

test("a reopened row leads to its recorded answer and leaves an unresolved cause unlinked", async () => {
  const again = (seq: number, because: string) => ({ ...sent(seq, "ng", to), kind: "reopened", detail: pin, because });
  const check = item("layout", "ng", [...fixed.events, again(3, "answer-id"), again(4, "missing-id")]);
  read.checklist.mockResolvedValueOnce({ summary: summary([check]), groups: [group("Screen", [check])], senders: {} });
  read.timeline.mockResolvedValueOnce({ runs: {}, entries: [{ kind: "instruction", id: "ans:answer-id", sourceId: "answer-id",
    from: { role: "user" }, relation: "answer", at: from, run: null, body: "Keep the heading.", preview: "Keep the heading.", more: false, turnRef: null }] });
  const { container } = renderChecklist();
  const row = await waitFor(() => { const row = container.querySelector<HTMLButtonElement>("li li > button"); expect(row).toBeTruthy(); return row!; });
  row.click();
  const source = await waitFor(() => {
    const links = container.querySelectorAll<HTMLButtonElement>("[data-check-row=event] button");
    expect(links.length).toBe(1); return links[0]!;
  });
  expect(source.querySelector("time")?.dateTime).toBe(from);
  // The answer is folded with what happened before the reopening; following the source opens that fold to it.
  expect(container.querySelector("[data-check-row=user]")).toBeNull();
  source.click();
  const answer = container.querySelector<HTMLElement>("[data-check-row=user]")!;
  expect(document.activeElement).toBe(answer);
  expect(answer.textContent).toContain("Keep the heading.");
});

test("opening and jumping inside the desktop checklist scrolls History", async () => {
  const list = { summary: summary([retried, passed]), senders: {}, groups: [group("Screen", [retried, passed])] };
  read.checklist.mockResolvedValueOnce(list);
  const { container } = renderChecklist();
  const rows = await waitFor(() => {
    const found = [...container.querySelectorAll<HTMLButtonElement>("li li > button")];
    expect(found.length).toBe(2); return found;
  });
  const scroller = container.querySelector<HTMLElement>("[data-reader-content]")!;
  Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 600 });
  Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 200 });
  scroller.getBoundingClientRect = () => new DOMRect(0, 100, 300, 200);
  const lower = rows[1]!;
  lower.getBoundingClientRect = () => new DOMRect(0, 260 - scroller.scrollTop, 300, 44);
  const frames: FrameRequestCallback[] = [];
  const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation(cb => frames.push(cb));
  try {
    lower.click();
    const well = await waitFor(() => {
      const found = lower.parentElement!.querySelector<HTMLElement>("[data-disclosure-body] .flow-root > div");
      expect(found).toBeTruthy(); return found!;
    });
    well.getBoundingClientRect = () => new DOMRect(0, 304 - scroller.scrollTop, 300, 220);
    const opening = well.querySelector<HTMLElement>("[data-check-said]")!;
    opening.getBoundingClientRect = () => new DOMRect(0, 304 - scroller.scrollTop, 300, 88);
    for (let n = 0; frames.length && n < 200; n++) frames.shift()!(1000 + n * 1000 / 60);
    expect(opening.getBoundingClientRect().bottom).toBeCloseTo(scroller.getBoundingClientRect().bottom);
    expect(lower.getBoundingClientRect().top).toBeGreaterThan(scroller.getBoundingClientRect().top);

    // Jumping back to the chosen result also moves the History scrollport.
    rows[0]!.click();
    await waitFor(() => expect(shown(rows[0]!)).toContain("ok said at 2026-12-04T10:40:00Z"));
    expect(said(rows[0]!)).toBe("");
    frames.length = 0;
    const heading = rows[0]!.parentElement!.querySelector<HTMLElement>("[data-check-row=result][data-check-selected] button")!;
    scroller.scrollTop = 250;
    heading.getBoundingClientRect = () => new DOMRect(0, 260 - scroller.scrollTop, 300, 20);
    tryMarks(rows[0]!)[0]!.click();
    expect(document.activeElement).toBe(heading);
    for (let n = 0; frames.length && n < 200; n++) frames.shift()!(5000 + n * 1000 / 60);
    expect(scroller.scrollTop).toBeCloseTo(160);
  } finally {
    raf.mockRestore();
  }
});

test("opening a check glides its disclosure height when async timeline entries arrive after it opens", async () => {
  const callbacks: (() => void)[] = [];
  vi.stubGlobal("ResizeObserver", class { constructor(cb: () => void) { callbacks.push(cb); } observe() {} unobserve() {} disconnect() {} });
  let height = 240;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return new DOMRect(0, 0, 300, this.classList.contains("flow-root") ? height : Number.parseFloat(this.style.height) || 240);
  });
  const animated: { target: Element; frames: Keyframe[]; finish: () => void }[] = [];
  vi.spyOn(HTMLElement.prototype, "animate").mockImplementation(function (this: HTMLElement, frames, options) {
    let state: AnimationPlayState = "running";
    let resolveFinished!: () => void;
    const finished = new Promise<void>(resolve => { resolveFinished = resolve; });
    animated.push({ target: this, frames: Array.isArray(frames) ? frames : [], finish: () => {
      if (state !== "running") return;
      state = "finished";
      resolveFinished();
    } });
    return { id: (options as KeyframeAnimationOptions | undefined)?.id ?? "", get playState() { return state; },
      startTime: 0, currentTime: 0, finished, cancel() { state = "idle"; } } as unknown as Animation;
  });
  let resolveTimeline!: (value: Pick<TaskChecklistTimeline, "runs" | "entries">) => void;
  read.timeline.mockImplementationOnce(() => new Promise(resolve => { resolveTimeline = resolve; }));
  read.checklist.mockResolvedValueOnce({ summary: summary([retried]), senders: {}, groups: [group("Screen", [retried])] });
  try {
    const { container } = renderChecklist();
    const row = await waitFor(() => { const found = container.querySelector<HTMLButtonElement>("li li > button"); expect(found).toBeTruthy(); return found!; });
    row.click();
    const body = await waitFor(() => { const found = row.parentElement!.querySelector<HTMLElement>("[data-disclosure-body]"); expect(found?.dataset.open).toBe("true"); return found!; });
    await act(async () => { for (const move of animated) move.finish(); });
    for (const cb of callbacks) cb();
    animated.length = 0;
    height = 520;
    resolveTimeline({ runs: {}, entries: [{ kind: "run_start", id: "rs1", at: from, run: "R1", actor: { role: "member", agent: "claude" } }] });
    await waitFor(() => {
      const clipMove = animated.find(entry => entry.target.hasAttribute("data-disclosure-clip"));
      expect(clipMove).toBeDefined();
      expect(clipMove!.frames[0]).toEqual({ transform: "translate3d(0px, -280px, 0px)" });
      expect(clipMove!.frames[1]).toEqual({ transform: "translate3d(0px, 0px, 0px)" });
    });
    await act(async () => { for (const move of animated) move.finish(); });
    expect(body.style.height).toBe("");
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

const runSent = (seq: number, kind: "ok" | "ng", at: string, run: string, detail: Record<string, unknown> = {}) => ({
  ...sent(seq, kind, at), run, detail: { ...sent(seq, kind, at).detail, ...detail } });
const sendersOf = (...runs: string[]) => Object.fromEntries(runs.map(run => [run,
  { role: "member" as const, agent: "claude" as const, modelId: null, effort: null }]));

test("opening a check reveals the chosen result with its comment", async () => {
  read.checklist.mockResolvedValueOnce({ summary: summary([retried]), senders: {}, groups: [group("Screen", [retried])] });
  const first = renderChecklist();
  const row = await waitFor(() => { const found = first.container.querySelector<HTMLButtonElement>("li li > button"); expect(found).toBeTruthy(); return found!; });
  row.click();
  await waitFor(() => expect(shown(row)).toContain("ok said at 2026-12-04T10:40:00Z"));
  const well = row.parentElement!.querySelector<HTMLElement>("[data-disclosure-body] .flow-root > div")!;
  const lead = checklistOpening(well)!;
  expect(lead).toBe(well.querySelector("[data-check-row=result][data-check-selected]"));
  expect(lead.textContent).toContain("ok said at 2026-12-04T10:40:00Z");
  cleanup();

  read.checklist.mockResolvedValueOnce({ summary: summary([passed]), senders: {}, groups: [group("Screen", [passed])] });
  const second = renderChecklist();
  const single = await waitFor(() => { const found = second.container.querySelector<HTMLButtonElement>("li li > button"); expect(found).toBeTruthy(); return found!; });
  single.click();
  await waitFor(() => expect(said(single)).toContain("ok said at 2026-12-04T10:20:00Z"));
  const singleWell = single.parentElement!.querySelector<HTMLElement>("[data-disclosure-body] .flow-root > div")!;
  expect(checklistOpening(singleWell)).toBe(singleWell.querySelector("[data-check-said]"));
});

test("a single result with its Run keeps its place in the timeline while its records arrive", async () => {
  const check = item("runResult", "ng", [added("2026-12-04T09:00:00Z"),
    runSent(1, "ng", "2026-12-04T10:05:00Z", "R1", { note: "Run result note." })]);
  read.checklist.mockResolvedValueOnce({ summary: summary([check]), senders: sendersOf("R1"), groups: [group("Screen", [check])] });
  let resolveTimeline!: (value: Pick<TaskChecklistTimeline, "runs" | "entries">) => void;
  read.timeline.mockImplementationOnce(() => new Promise(resolve => { resolveTimeline = resolve; }));
  const { container } = renderChecklist();
  const row = await waitFor(() => { const found = container.querySelector<HTMLButtonElement>("li li > button"); expect(found).toBeTruthy(); return found!; });
  row.click();
  // The Run is already recorded, so the result is drawn in the timeline from the start, before any read returns.
  await waitFor(() => expect(shown(row)).toContain("Run result note."));
  expect(said(row)).toBe("");
  const before = row.parentElement!.querySelector("[data-check-row=result][data-check-selected]");
  resolveTimeline({ runs: {}, entries: [{ kind: "run_start", id: "rs1", at: "2026-12-04T10:00:00Z", run: "R1", actor: { role: "member", agent: "claude" } }] });
  await waitFor(() => expect(row.parentElement!.querySelector("[data-check-row=gap]")).toBeTruthy());
  // The late record is added around it; the result keeps the same row and the same words.
  expect(row.parentElement!.querySelector("[data-check-row=result][data-check-selected]")).toBe(before);
  expect(shown(row)).toContain("Run result note.");
  expect(said(row)).toBe("");
});

test("a chosen result shows the skills confirmed before its judgment inline with the check details, without later names", async () => {
  const check = { ...item("runSkills", "ng", [added("2026-12-04T09:00:00Z"),
    runSent(1, "ng", "2026-12-04T10:05:00Z", "R1", { note: "Run result note." })]),
    pass: "Pass for runSkills", reason: "Reason for runSkills", how: "self" as const };
  const opened = async (entries: unknown[]) => {
    cleanup();
    read.checklist.mockResolvedValueOnce({ summary: summary([check]), senders: sendersOf("R1"), groups: [group("Screen", [check])] });
    read.timeline.mockResolvedValueOnce({ runs: {}, entries } as never);
    const { container } = renderChecklist();
    const row = await waitFor(() => { const found = container.querySelector<HTMLButtonElement>("li li > button"); expect(found).toBeTruthy(); return found!; });
    row.click();
    const well = row.parentElement!;
    await waitFor(() => expect(well.querySelector("[data-check-row=result][data-check-selected]")?.textContent).toContain("Run result note."));
    return well;
  };
  const runStart = { kind: "run_start", id: "start", at: "2026-12-04T09:59:00Z", run: "R1", actor: { role: "owner" } };
  const readSkill = (id: string, at: string, skills: string[], state: "done" | "failed", endedAt = at) =>
    ({ kind: "skill_read", id, at, endedAt, run: "R1", actor: { role: "owner" }, skills, timeSource: "reported", state });
  const timeline = [
    readSkill("skill", "2026-12-04T10:00:00Z", ["timed-skill"], "done", "2026-12-04T10:01:00Z"),
    readSkill("spanning", "2026-12-04T10:04:00Z", ["spanning-skill"], "done", "2026-12-04T10:06:00Z"),
    readSkill("failed", "2026-12-04T10:01:00Z", ["failed-skill"], "failed"),
    readSkill("later", "2026-12-04T10:10:00Z", ["later-skill"], "done"),
  ];
  const well = await opened([runStart, ...timeline]);
  // Pass criteria, reason, and method are open without pressing anything, even while the skills row is there.
  expect(well.textContent).toContain("Pass for runSkills");
  expect(well.textContent).toContain("Reason for runSkills");
  expect(well.textContent).toContain("turns.checklist.how.self");
  const skills = await waitFor(() => { const found = well.querySelector<HTMLElement>("[data-check-skills]"); expect(found).toBeTruthy(); return found!; });
  expect(skills.textContent).toContain("turns.checklist.skillsLabel");
  expect(within(skills).getAllByRole("listitem").map(item => item.textContent)).toEqual(["timed-skill"]);
  // The old book button and popup are gone; the spanning, failed and later reads stay out.
  expect(within(well).queryByRole("button", { name: "turns.skills" })).toBeNull();
  expect(within(document.body).queryByRole("dialog", { name: "turns.skills" })).toBeNull();
  expect(skills.textContent).not.toContain("spanning-skill");
  expect(skills.textContent).not.toContain("failed-skill");
  expect(skills.textContent).not.toContain("later-skill");
  // No confirmed skill leaves no skills row, while the rest of the details stay open.
  const none = await opened([runStart]);
  await waitFor(() => expect(none.querySelector("[data-check-row=gap]")).toBeTruthy());
  expect(none.querySelector("[data-check-skills]")).toBeNull();
  expect(within(none).queryByRole("button", { name: "turns.skills" })).toBeNull();
  expect(none.textContent).toContain("Pass for runSkills");
  expect(none.textContent).toContain("Reason for runSkills");
  expect(none.textContent).not.toContain("skillsNone");
});

test("opening a check shows its full pass condition under its heading when it matches a long item text", async () => {
  const longText = "Sample Cedar Supplies と Sample Maple Delivery の請求書番号と金額を元の伝票で確かめ、再発行された請求書かどうかと重複か別請求かの判断を、根拠となる伝票とともに最後まで書き残している";
  const same = { ...item("sameText", "ok", [added("2026-12-04T09:00:00Z"), sent(1, "ok", "2026-12-04T10:05:00Z")]), text: longText, pass: longText };
  read.checklist.mockResolvedValueOnce({ summary: summary([same]), senders: {}, groups: [group("Screen", [same])] });
  const { container } = renderChecklist();
  const row = await waitFor(() => { const found = container.querySelector<HTMLButtonElement>("li li > button"); expect(found).toBeTruthy(); return found!; });
  row.click();
  const well = row.parentElement!;
  const notes = await waitFor(() => { const found = well.querySelector<HTMLElement>("[data-check-notes]"); expect(found).toBeTruthy(); return found!; });
  expect(notes.textContent).toContain("turns.checklist.pass");
  expect(within(notes).getByText(longText)).toBeTruthy();
  expect(within(notes).getByText(longText).className).toContain("whitespace-pre-wrap");
});

test("a single result with its Run keeps its place when its records fail and are retried", async () => {
  const check = item("runResult", "ng", [added("2026-12-04T09:00:00Z"),
    runSent(1, "ng", "2026-12-04T10:05:00Z", "R1", { note: "Run result note." })]);
  read.checklist.mockResolvedValueOnce({ summary: summary([check]), senders: sendersOf("R1"), groups: [group("Screen", [check])] });
  read.timeline.mockRejectedValueOnce(new Error("Offline"));
  const { container } = renderChecklist();
  const row = await waitFor(() => { const found = container.querySelector<HTMLButtonElement>("li li > button"); expect(found).toBeTruthy(); return found!; });
  row.click();
  await waitFor(() => expect(row.parentElement!.textContent).toContain("turns.checklist.timeline.unread"));
  const before = row.parentElement!.querySelector("[data-check-row=result][data-check-selected]");
  expect(shown(row)).toContain("Run result note.");
  expect(said(row)).toBe("");
  read.timeline.mockResolvedValueOnce({ runs: {}, entries: [] });
  (row.parentElement!.querySelector("[data-read-failure] button") as HTMLButtonElement).click();
  await waitFor(() => expect(row.parentElement!.textContent).not.toContain("turns.checklist.timeline.unread"));
  expect(row.parentElement!.querySelector("[data-check-row=result][data-check-selected]")).toBe(before);
  expect(shown(row)).toContain("Run result note.");
  expect(said(row)).toBe("");
});

test("the chosen result's comment and command are text outside its button, read after it", async () => {
  const trial = { id: "00000000-0000-4000-8000-000000000001", startedAt: "2026-12-04T10:19:00Z", endedAt: "2026-12-04T10:21:00Z",
    argv: ["pnpm", "test:web"], commit: "a".repeat(40), dirty: false, outputChars: 42 };
  const check = item("runResult", "ng", [added("2026-12-04T09:00:00Z"),
    runSent(1, "ng", "2026-12-04T10:20:00Z", "R1", { via: "test", exitCode: 1, trial, note: "The column drifts\nat the narrow width." })]);
  read.checklist.mockResolvedValueOnce({ summary: summary([check]), senders: sendersOf("R1"), groups: [group("Screen", [check])] });
  const { container } = renderChecklist();
  const row = await waitFor(() => { const found = container.querySelector<HTMLButtonElement>("li li > button"); expect(found).toBeTruthy(); return found!; });
  row.click();
  await waitFor(() => expect(shown(row)).toContain("The column drifts"));
  const result = row.parentElement!.querySelector("[data-check-row=result][data-check-selected]")!;
  const head = result.querySelector("[data-check-result-head]")!;
  const body = result.querySelector("[data-check-result-body]")!;
  expect(head.nextElementSibling).toBe(body);
  expect(head.contains(body)).toBe(false);
  expect(body.closest("button")).toBeNull();
  expect(body.textContent).toContain("The column drifts\nat the narrow width.");
  expect(body.textContent).toContain("pnpm test:web");
  expect(head.textContent).not.toContain("pnpm test:web");
});

test("History holds a pressed row within the checklist disclosure", async () => {
  read.checklist.mockResolvedValueOnce({ summary: summary([retried]), senders: {}, groups: [group("Screen", [retried])] });
  const { container } = renderChecklist();
  const row = await waitFor(() => { const found = container.querySelector<HTMLButtonElement>("li li > button"); expect(found).toBeTruthy(); return found!; });
  const scroller = container.querySelector<HTMLElement>("[data-reader-content]")!;
  keepPressedRow(row);
  expect(heldReport(scroller)?.row).toBe(row);
});
