import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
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
import { checklistOpening, TaskChecklist } from "@/features/reader/turns/Checklist";
import { TurnCheckFold } from "@/features/reader/turns/TurnChecks";
import { ChecklistOf, turnChecks } from "@/features/reader/turns/turn-checks";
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
  <FeedWords.Provider value={{ reader: words, ui: words, people: words, locale: "en" }}><Today.Provider value={0}>{children}</Today.Provider></FeedWords.Provider></QueryClientProvider>;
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
const rowWords = (root: ParentNode) => [...root.querySelectorAll("li li button")].map(row => row.textContent!.replace(/turns\.checklist\.status\.(ng|ok|unchecked|excluded)/g, ""));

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
const foldersOf = (list: Element) => [...list.querySelectorAll(":scope > li:not(:has(> [data-passed-before]))")].map(folder => [folder.querySelector("div")!.textContent,
  ...[...folder.querySelectorAll(":scope > ul > li > button")].map(row => {
    const runs = row.querySelector("[data-check-runs]");
    const name = row.textContent!.replace(runs?.textContent ?? "", "").replace(/turns\.checklist\.status\.(ng|ok|unchecked)/g, "");
    return runs ? `${name}: ${[...runs.children].map(run => run.lastElementChild!.textContent).join(" > ")}` : name;
  })]);

test("a record's count opens to the checks it counts under their folders, each with the results it had then", async () => {
  const list = { summary: summary([passed, retried, again, kept, waiting, fixed]), senders: {},
    groups: [group("Screen", [passed, retried, again]), group("Words", [kept, waiting, fixed])] };
  const { container } = render(ui(<ChecklistOf.Provider value={list}><TurnCheckFold checks={turnChecks(list, from, to)!} /></ChecklistOf.Provider>));
  const fold = container.querySelector("[data-turn-check-fold]")!;
  const count = fold.querySelector(":scope > button") as HTMLButtonElement;
  expect(count.textContent).toContain("turns.checklist.title");
  expect(count.getAttribute("aria-expanded")).toBe("false");
  count.click();
  await waitFor(() => expect(count.getAttribute("aria-expanded")).toBe("true"));
  // The folder with what it left NG or to check first, and in it the NG first. A check sent back once then shows no
  // results of its own, though it passed since; one sent back twice before it passed in the request says so.
  expect(foldersOf(fold.querySelector("ul")!)).toEqual([["Words", "sentBack", "waiting"],
    ["Screen", "passed", "retried: turns.checklist.times 2 > turns.checklist.status.ok", "again"]]);
  // Under them, what had passed before the request, under its folder too, opened in place rather than on another page.
  const before = fold.querySelector("[data-passed-before]") as HTMLButtonElement;
  expect(before.textContent).toBe("turns.checklist.passedBefore 1");
  expect(before.getAttribute("aria-expanded")).toBe("false");
  const pane = useViewStore.getState().reader.pane;
  before.click();
  await waitFor(() => expect(before.getAttribute("aria-expanded")).toBe("true"));
  expect(useViewStore.getState().reader.pane).toBe(pane);
  expect(foldersOf(before.parentElement!.querySelector("ul")!)).toEqual([["Words", "kept"]]);
});

test("a record whose check is still NG opens to every check it counts", () => {
  const items = [passed, kept, waiting, sentBack];
  const list = { summary: summary(items), senders: {}, groups: [group("Screen", items)] };
  const { container } = render(ui(<ChecklistOf.Provider value={list}><TurnCheckFold checks={turnChecks(list, from, to)!} /></ChecklistOf.Provider>));
  const fold = container.querySelector("[data-turn-check-fold]")!;
  expect(fold.querySelector(":scope > button")!.getAttribute("aria-expanded")).toBe("true");
  expect(foldersOf(fold.querySelector("ul")!)).toEqual([["Screen", "sentBack", "waiting", "passed"]]);
  expect(fold.querySelector("[data-passed-before]")!.textContent).toBe("turns.checklist.passedBefore 1");
});

test("a still-NG record's checks that come while it stands open come closed", () => {
  const items = [passed, sentBack];
  const list = { summary: summary(items), senders: {}, groups: [group("Screen", items)] };
  const { container } = render(ui(<ChecklistOf.Provider value={list}><TurnCheckFold checks={turnChecks(list, from, to)!} ngFirst={false} /></ChecklistOf.Provider>));
  const fold = container.querySelector("[data-turn-check-fold]")!;
  expect(fold.querySelector(":scope > button")!.getAttribute("aria-expanded")).toBe("false");
});

test("a record whose request added no check says so, and opens straight to every check", async () => {
  const list = { summary: summary([kept]), senders: {}, groups: [group("Screen", [kept])] };
  const checks = turnChecks(list, from, to)!;
  const { container } = render(ui(<ChecklistOf.Provider value={list}><TurnCheckFold checks={checks} /></ChecklistOf.Provider>));
  const fold = container.querySelector("[data-turn-check-fold]")!;
  const count = fold.querySelector(":scope > button") as HTMLButtonElement;
  expect(count.textContent).toBe("turns.checklist.turn.none");
  count.click();
  await waitFor(() => expect(count.getAttribute("aria-expanded")).toBe("true"));
  expect(fold.querySelector("[data-passed-before]")).toBeNull();
  expect(foldersOf(fold.querySelector("ul")!)).toEqual([["Screen", "kept"]]);
});

const shown = (row: Element) => row.parentElement!.querySelector("[data-check-row=result][data-check-selected]")?.textContent ?? "";
const trail = (row: Element) => row.querySelector("[data-check-trail]");
const tryMarks = (row: Element) => [...row.parentElement!.querySelectorAll("[data-check-result-head]")] as HTMLButtonElement[];

test("a check in a record opens to the result that set its mark then, and every result can be read in its place", async () => {
  const list = { summary: summary([fixed]), senders: {}, groups: [group("Screen", [fixed])] };
  const { container } = render(ui(<ChecklistOf.Provider value={list}><TurnCheckFold checks={turnChecks(list, from, to)!} /></ChecklistOf.Provider>));
  (container.querySelector("[data-turn-check-fold] > button") as HTMLButtonElement).click();
  await waitFor(() => expect(container.querySelector("[data-turn-check-fold] ul ul > li > button")).not.toBeNull());
  const row = container.querySelector("[data-turn-check-fold] ul ul > li > button") as HTMLButtonElement;
  row.click();
  await waitFor(() => expect(shown(row)).toContain("ng said at 2026-12-04T10:10:00Z"));
  const boundary = row.parentElement!.querySelector("[data-check-report-boundary]")!;
  expect(boundary.querySelector("time")!.dateTime).toBe(to);
  expect(boundary.previousElementSibling!.textContent).toContain("timeline.nthResult 2");
  expect(boundary.nextElementSibling!.textContent).toContain("timeline.nthResult 1");
  expect(tryMarks(row).map(mark => mark.getAttribute("aria-expanded"))).toEqual(["false", "true"]);
  tryMarks(row)[0]!.click();
  await waitFor(() => expect(shown(row)).toContain("ok said at 2026-12-04T11:30:00Z"));
  expect(tryMarks(row).map(mark => mark.getAttribute("aria-expanded"))).toEqual(["true", "false"]);
  (row.parentElement!.querySelector("[data-check-order]") as HTMLButtonElement).click();
  await waitFor(() => expect(boundary.previousElementSibling!.textContent).toContain("timeline.nthResult 1"));
  expect(boundary.nextElementSibling!.textContent).toContain("timeline.nthResult 2");
  row.click();
  await waitFor(() => expect(row.getAttribute("aria-expanded")).toBe("false"));
  row.click();
  await waitFor(() => expect(shown(row)).toContain("ng said at 2026-12-04T10:10:00Z"));
});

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
  expect(shown(row!)).toContain("turns.checklist.timeline.nthResult 3");
  expect(tryMarks(row!).map(mark => mark.textContent?.match(/nthResult (\d)/)?.[1])).toEqual(["3", "2", "1"]);
  tryMarks(row!)[2]!.click();
  await waitFor(() => expect(shown(row!)).toContain("ng said at 2026-12-04T10:05:00Z"));
  expect(shown(row!)).not.toContain("ok said at 2026-12-04T10:40:00Z");
  tryMarks(row!)[2]!.click();
  await waitFor(() => expect(tryMarks(row!)[2]!.getAttribute("aria-expanded")).toBe("false"));
  expect(shown(row!)).toBe("");

  single!.click();
  await waitFor(() => expect(shown(single!)).toContain("ok said at 2026-12-04T10:20:00Z"));
  expect(tryMarks(single!)).toHaveLength(1);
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
  expect(shown(row)).toContain("The column drifts\nat the narrow width.");
  expect(shown(row)).toContain("pnpm test:web");
  expect(shown(row)).toContain("turns.checklist.exit");
  // An earlier result opens in its own place, taking the full words with it.
  tryMarks(row)[1]!.click();
  await waitFor(() => expect(shown(row)).toContain("ng said at 2026-12-04T10:05:00Z"));
  expect(shown(row)).not.toContain("pnpm test:web");
});

test("a migrated result without additional evidence is shown without a disclosure", async () => {
  const check = item("migration", "ok", [added("2026-12-04T09:00:00Z"), { ...sent(1, "ok", "2026-12-04T10:20:00Z"),
    detail: { ...pin, receivedVersion: 1, receivedGeneration: 1, how: "self" as const, via: "migration" as const } }]);
  read.checklist.mockResolvedValueOnce({ summary: summary([check]), senders: {}, groups: [group("Screen", [check])] });
  const { container } = renderChecklist();
  const row = await waitFor(() => { const found = container.querySelector<HTMLButtonElement>("li li > button"); expect(found).toBeTruthy(); return found!; });
  row.click();
  await waitFor(() => expect(row.parentElement!.textContent).toContain("turns.checklist.via.migration"));
  expect(tryMarks(row)).toHaveLength(0);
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

test("a reopening discloses its recorded answer in place and describes an unresolved cause", async () => {
  const again = (seq: number, because: string) => ({ ...sent(seq, "ng", to), run: "R1", kind: "reopened", detail: pin, because });
  const check = item("layout", "unchecked", [...fixed.events.slice(0, 2), again(3, "answer-id"), again(4, "missing-id")]);
  read.checklist.mockResolvedValueOnce({ summary: summary([check]), groups: [group("Screen", [check])], senders: sendersOf("R1") });
  read.timeline.mockResolvedValueOnce({ runs: {}, entries: [{ kind: "instruction", id: "ans:answer-id", sourceId: "answer-id",
    from: { role: "user" }, relation: "answer", at: from, run: null, body: "Keep the heading.", preview: "Keep the heading.", more: false, turnRef: null }] });
  const { container } = renderChecklist();
  const row = await waitFor(() => { const row = container.querySelector<HTMLButtonElement>("li li > button"); expect(row).toBeTruthy(); return row!; });
  row.click();
  const changes = await waitFor(() => {
    const rows = container.querySelectorAll<HTMLElement>("[data-check-row=event]");
    expect(rows).toHaveLength(2); return rows;
  });
  const reset = changes[1]!.querySelector("button")!;
  await waitFor(() => expect(reset.textContent).toContain("Keep the heading."));
  expect(reset.textContent).toContain("reportFeed.row.party.you");
  expect(reset.textContent).not.toContain("reportFeed.row.party.member");
  reset.click();
  const answer = await waitFor(() => {
    const found = changes[1]!.querySelector("[data-check-instruction]");
    expect(found?.textContent).toContain("Keep the heading."); return found!;
  });
  expect(answer.querySelector("time")?.dateTime).toBe(from);
  changes[0]!.querySelector("button")!.click();
  await waitFor(() => expect(changes[0]!.textContent).toContain("turns.checklist.timeline.sourceUnknown"));
  expect(changes[1]!.querySelector("[data-check-instruction]")).toBeNull();
});

test("opening a check inside the drawer scrolls History", async () => {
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
      const found = lower.parentElement!.querySelector<HTMLElement>("[data-disclosure-body] > .flow-root > div");
      expect(found).toBeTruthy(); return found!;
    });
    well.getBoundingClientRect = () => new DOMRect(0, 304 - scroller.scrollTop, 300, 220);
    const opening = checklistOpening(well)!;
    opening.getBoundingClientRect = () => new DOMRect(0, 304 - scroller.scrollTop, 300, 88);
    for (let n = 0; frames.length && n < 200; n++) frames.shift()!(1000 + n * 1000 / 60);
    expect(opening.getBoundingClientRect().bottom).toBeCloseTo(scroller.getBoundingClientRect().bottom);
    expect(lower.getBoundingClientRect().top).toBeGreaterThan(scroller.getBoundingClientRect().top);

  } finally {
    raf.mockRestore();
  }
});

test("opening a check glides its disclosure height when async timeline entries arrive after it opens", async () => {
  const callbacks: (() => void)[] = [];
  vi.stubGlobal("ResizeObserver", class { constructor(cb: () => void) { callbacks.push(cb); } observe() {} unobserve() {} disconnect() {} });
  let height = 240;
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) { return this.classList.contains("flow-root") ? height : 0; });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({ height: 240 } as DOMRect));
  let resolveTimeline!: (value: Pick<TaskChecklistTimeline, "runs" | "entries">) => void;
  read.timeline.mockImplementationOnce(() => new Promise(resolve => { resolveTimeline = resolve; }));
  read.checklist.mockResolvedValueOnce({ summary: summary([retried]), senders: {}, groups: [group("Screen", [retried])] });
  try {
    const { container } = renderChecklist();
    const row = await waitFor(() => { const found = container.querySelector<HTMLButtonElement>("li li > button"); expect(found).toBeTruthy(); return found!; });
    row.click();
    const body = await waitFor(() => { const found = row.parentElement!.querySelector<HTMLElement>("[data-disclosure-body]"); expect(found?.dataset.open).toBe("true"); return found!; });
    // Simulate settled initial disclosure height before the async timeline resolves.
    for (const cb of callbacks) cb();
    body.style.height = "";
    height = 520;
    resolveTimeline({ runs: {}, entries: [{ kind: "skill_read", id: "rs1", at: from, run: "R1", actor: { role: "member", agent: "claude" }, skills: ["sample-skill"], timeSource: "reported", state: "done" }] });
    await waitFor(() => expect(body.style.height).toBe("520px"));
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
  const well = row.parentElement!.querySelector<HTMLElement>("[data-disclosure-body] > .flow-root > div")!;
  const lead = checklistOpening(well)!;
  expect(lead).toBe(well.querySelector("[data-check-row=result][data-check-selected]"));
  expect(lead.textContent).toContain("ok said at 2026-12-04T10:40:00Z");
  cleanup();

  read.checklist.mockResolvedValueOnce({ summary: summary([passed]), senders: {}, groups: [group("Screen", [passed])] });
  const second = renderChecklist();
  const single = await waitFor(() => { const found = second.container.querySelector<HTMLButtonElement>("li li > button"); expect(found).toBeTruthy(); return found!; });
  single.click();
  await waitFor(() => expect(shown(single)).toContain("ok said at 2026-12-04T10:20:00Z"));
  const singleWell = single.parentElement!.querySelector<HTMLElement>("[data-disclosure-body] > .flow-root > div")!;
  expect(checklistOpening(singleWell)).toBe(singleWell.querySelector("[data-check-row=result][data-check-selected]"));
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
  const before = row.parentElement!.querySelector("[data-check-row=result][data-check-selected]");
  resolveTimeline({ runs: {}, entries: [{ kind: "skill_read", id: "rs1", at: from, run: "R1", actor: { role: "member", agent: "claude" }, skills: ["sample-skill"], timeSource: "reported", state: "done" }] });
  const skillToggle = await within(row.parentElement!).findByRole("button", { name: "turns.skills" });
  expect(shown(row)).not.toContain("sample-skill");
  skillToggle.click();
  const skills = await within(document.body).findByRole("dialog", { name: "turns.skills" });
  expect(skills.textContent).toContain("sample-skill");
  // The late record is added around it; the result keeps the same row and the same words.
  expect(row.parentElement!.querySelector("[data-check-row=result][data-check-selected]")).toBe(before);
  expect(shown(row)).toContain("Run result note.");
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
  read.timeline.mockResolvedValueOnce({ runs: {}, entries: [] });
  (row.parentElement!.querySelector("[data-read-failure] button") as HTMLButtonElement).click();
  await waitFor(() => expect(row.parentElement!.textContent).not.toContain("turns.checklist.timeline.unread"));
  expect(row.parentElement!.querySelector("[data-check-row=result][data-check-selected]")).toBe(before);
  expect(shown(row)).toContain("Run result note.");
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

test("a result uses a linked request first, or the nearest recorded request in its conversation since the previous check", async () => {
  const at = (minute: string) => `2026-12-04T10:${minute}:00Z`;
  const result = (seq: number, minute: string, run: string, because: string | null = null) =>
    ({ ...runSent(seq, seq === 5 ? "ok" : "ng", at(minute), run), because });
  const check = item("layout", "ok", [added(at("00")), result(1, "05", "R1", "linked"),
    result(2, "15", "R3"), result(3, "20", "R3", "linked"),
    { ...result(4, "21", "R3"), kind: "reopened", detail: pin },
    result(5, "25", "R4")]);
  const request = (id: string, run: string, minute: string) => ({
    kind: "instruction" as const, relation: "run_request" as const, id: `req:${id}`, sourceId: id, run, at: at(minute),
    from: { role: "coordinator" as const }, to: { role: "member" as const }, body: id, preview: id, more: false, turnRef: null,
  });
  const run = (id: string, predecessor: string | null = null) => ({
    id, role: "owner" as const, agent: "codex" as const, modelId: "gpt-6.2-sol", effort: "high",
    startedAt: null, endedAt: null, resumes: predecessor,
    tally: { status: "empty" as const, resumedFrom: predecessor, skills: [], priorSkills: [], stepSkillsUntimed: [] },
  });
  read.checklist.mockResolvedValueOnce({ summary: summary([check]), senders: {}, groups: [group("Screen", [check])] });
  const completedRun = { ...run("R1"), endedAt: at("04") };
  const currentRun = run("R3", "R2");
  read.timeline.mockResolvedValueOnce({
    runs: { R1: { ...completedRun, tally: { ...completedRun.tally, status: "recorded", skills: ["completed-run-skill"] } },
      R2: run("R2", "R1"), R3: { ...currentRun,
      tally: { ...currentRun.tally, status: "partial", skills: ["timed-skill", "recorded-skill", "failed-skill", "later-skill"],
        priorSkills: ["previous-skill"], stepSkillsUntimed: ["untimed-step"] } },
      R4: run("R4", "R3"), Other: run("Other") },
    entries: [
      request("linked", "R1", "01"), request("previous run request", "R2", "10"),
      { ...request("standalone answer", "R3", "12"), relation: "answer" },
      request("same-time unrelated request", "Other", "14"),
      { ...request("duplicate original words", "R3", "11"), sourceId: undefined },
      { kind: "conversation", id: "compact", at: at("17"), change: "compacted", run: "R3",
        actor: { role: "owner" }, beforeTokens: 1400, afterTokens: 300 },
      { kind: "skill_read", id: "skill", at: at("14"), run: "R3", actor: { role: "owner" },
        skills: ["timed-skill"], timeSource: "reported", state: "done" },
      { kind: "skill_read", id: "failed-skill", at: at("14"), run: "R3", actor: { role: "owner" },
        skills: ["failed-skill"], timeSource: "reported", state: "failed" },
      { kind: "skill_read", id: "later-skill", at: at("16"), run: "R3", actor: { role: "owner" },
        skills: ["later-skill"], timeSource: "reported", state: "done" },
    ],
  });
  const { container } = renderChecklist();
  const row = await waitFor(() => { const found = container.querySelector<HTMLButtonElement>("li li > button"); expect(found).toBeTruthy(); return found!; });
  row.click();
  await waitFor(() => expect(shown(row)).toContain("ok said"));
  expect(shown(row)).not.toContain("previous run request");
  expect(within(row.parentElement!).queryByRole("button", { name: "turns.skills" })).toBeNull();
  const fold = [...row.parentElement!.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent!.includes("timeline.earlier"))!;
  fold.click();
  await waitFor(() => expect(tryMarks(row)).toHaveLength(4));
  tryMarks(row)[1]!.click();
  await waitFor(() => expect(shown(row)).toContain("linked"));
  expect(shown(row)).toContain("timeline.sameRun 2");
  expect(shown(row)).toContain("turns.compacted");
  expect(shown(row)).not.toContain("timed-skill");
  expect(shown(row)).not.toContain("timeline.nearbyRequest");
  within(tryMarks(row)[1]!.closest("li")!).getByRole("button", { name: "turns.skills" }).click();
  const laterSkills = await within(document.body).findByRole("dialog", { name: "turns.skills" });
  expect(within(laterSkills).getAllByRole("listitem").map(item => item.textContent)).toEqual(["later-skill"]);
  fireEvent.keyDown(laterSkills, { key: "Escape" });
  await waitFor(() => expect(within(document.body).queryByRole("dialog", { name: "turns.skills" })).toBeNull());
  tryMarks(row)[2]!.click();
  await waitFor(() => expect(shown(row)).toContain("previous run request"));
  expect(shown(row)).toContain("timeline.nearbyRequest");
  expect(shown(row)).not.toContain("timed-skill");
  expect(shown(row)).not.toContain("standalone answer");
  expect(shown(row)).not.toContain("duplicate original words");
  expect(shown(row)).not.toContain("unrelated request");
  const selected = row.parentElement!.querySelector("[data-check-selected]")!;
  const instruction = selected.querySelector("[data-check-instruction]")!;
  expect(instruction.querySelector("[data-check-instruction-recipient]")).toBeNull();
  (instruction.querySelector("button") as HTMLButtonElement).click();
  await waitFor(() => expect(instruction.querySelector("[data-check-instruction-recipient]")?.textContent)
    .toContain("reportFeed.row.party.member"));
  const skillToggle = within(selected as HTMLElement).getByRole("button", { name: "turns.skills" });
  expect(skillToggle.getAttribute("aria-expanded")).toBe("false");
  expect(skillToggle.textContent).toBe("");
  skillToggle.click();
  const skills = await within(document.body).findByRole("dialog", { name: "turns.skills" });
  expect(within(skills).getAllByRole("listitem").map(item => item.textContent)).toEqual(["timed-skill"]);
  fireEvent.keyDown(skills, { key: "Escape" });
  await waitFor(() => expect(within(document.body).queryByRole("dialog", { name: "turns.skills" })).toBeNull());
  tryMarks(row)[3]!.click();
  await waitFor(() => expect(shown(row)).toContain("linked"));
  const completedResult = row.parentElement!.querySelector<HTMLElement>("[data-check-selected]")!;
  within(completedResult).getByRole("button", { name: "turns.skills" }).click();
  const completedSkills = await within(document.body).findByRole("dialog", { name: "turns.skills" });
  expect(within(completedSkills).getAllByRole("listitem").map(item => item.textContent)).toEqual(["completed-run-skill"]);
});

test("a long history initially shows only checks since the last reopening and can disclose every prior counted result", async () => {
  const results = Array.from({ length: 16 }, (_, index) => sent(index + 1, "ok", `2026-12-04T10:${String(index).padStart(2, "0")}:00Z`));
  const reopening = { ...added("2026-12-04T10:09:30Z"), seq: 21, kind: "reopened", detail: pin };
  const check = item("long-history", "ok", [added("2026-12-04T09:00:00Z"),
    ...results.slice(0, 10), reopening, { ...results[9], seq: 22, uncounted: "earlier" }, ...results.slice(10)]);
  read.checklist.mockResolvedValueOnce({ summary: summary([check]), senders: {}, groups: [group("Screen", [check])] });
  const { container } = renderChecklist();
  const row = await waitFor(() => { const found = container.querySelector<HTMLButtonElement>("li li > button"); expect(found).toBeTruthy(); return found!; });
  row.click();
  await waitFor(() => expect(tryMarks(row)).toHaveLength(6));
  const fold = [...row.parentElement!.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent!.includes("timeline.earlier 10"))!;
  expect(fold.getAttribute("aria-expanded")).toBe("false");
  fold.click();
  await waitFor(() => expect(tryMarks(row)).toHaveLength(16));
  expect(tryMarks(row).at(-1)!.textContent).toContain("timeline.nthResult 1");
  fold.click();
  await waitFor(() => expect(tryMarks(row)).toHaveLength(6));
});
