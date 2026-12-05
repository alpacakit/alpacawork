import { afterEach, expect, test, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { TaskChecklistView } from "@alpacawork/contract";

const read = vi.hoisted(() => ({ checklist: vi.fn() }));
vi.mock("@/data/queries", async original => ({ ...await original<object>(), useWorkspaceInfo: () => "root" }));
vi.mock("@/data/turns", async original => ({ ...await original<object>(), turnResources: {
  checklist: (root: string, task: string, last: string) => ({ queryKey: ["history-checklist", root, task],
    queryFn: async () => ({ of: last, checklist: await read.checklist(last) }), staleTime: Infinity, retry: false }),
} }));
import { TaskChecklist } from "@/features/reader/turns/Checklist";
import { TurnCheckFold } from "@/features/reader/turns/TurnChecks";
import { ChecklistOf, turnChecks } from "@/features/reader/turns/turn-checks";
import { FeedWords, Today } from "@/features/reader/feed-context";
import { useViewStore } from "@/state/view-store";

afterEach(() => { cleanup(); read.checklist.mockReset(); });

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
const rowWords = (root: ParentNode) => [...root.querySelectorAll("li li button")].map(row => row.textContent!.replace(/turns\.checklist\.(status\.(ng|ok|unchecked|excluded)|ngs \d+)/g, ""));

test("the checklist lists NG items, then unchecked ones, within each group, and the groups with open items first", async () => {
  const settled = group("Settled", [item("settledOk", "ok"), item("settledOut", "excluded")]);
  const open = group("Open", [item("openOk", "ok"), item("openOut", "excluded"), item("openUnchecked", "unchecked"), item("openNg", "ng")]);
  const all = [...settled.items, ...open.items];
  read.checklist.mockResolvedValueOnce({ summary: summary(all), senders: {}, groups: [settled, open] });
  const { container } = render(ui(<TaskChecklist taskId="T1" projectId="P1" last="1:" />));
  await waitFor(() => expect(container.querySelectorAll("li li").length).toBe(6));
  expect(rowWords(container)).toEqual(["openNg", "openUnchecked", "openOk", "openOut", "settledOk", "settledOut"]);
});

// The request was asked at 10:00 and ended at 11:00; the check was sent back in it, and again after it.
const from = "2026-12-04T10:00:00Z", to = "2026-12-04T11:00:00Z";
const sentBack = item("sentBack", "ng", [added("2026-12-04T09:00:00Z"), sent(1, "ng", "2026-12-04T10:10:00Z"), sent(2, "ng", "2026-12-04T11:30:00Z")]);
// The same check, passed since: its record no longer opens by itself.
const fixed = item("sentBack", "ok", [added("2026-12-04T09:00:00Z"), sent(1, "ng", "2026-12-04T10:10:00Z"), sent(2, "ok", "2026-12-04T11:30:00Z")]);
const passed = item("passed", "ok", [added("2026-12-04T09:00:00Z"), sent(3, "ok", "2026-12-04T10:20:00Z")]);

const kept = item("kept", "ok", [added("2026-12-04T09:00:00Z"), sent(4, "ok", "2026-12-04T09:30:00Z")]);
const waiting = item("waiting", "ok", [added("2026-12-04T09:00:00Z"), sent(5, "ok", "2026-12-04T11:20:00Z")]);

test("a record's count opens to the checks it counts, as the checklist's rows, with what was said then", async () => {
  const items = [passed, kept, waiting, fixed];
  const list = { summary: summary(items), senders: {}, groups: [group("Screen", items)] };
  const checks = turnChecks(list, from, to)!;
  const { container } = render(ui(<ChecklistOf.Provider value={list}><TurnCheckFold checks={checks} /></ChecklistOf.Provider>));
  const fold = container.querySelector("[data-turn-check-fold]")!;
  const count = fold.querySelector(":scope > button") as HTMLButtonElement;
  expect(count.getAttribute("aria-expanded")).toBe("false");
  count.click();
  await waitFor(() => expect(count.getAttribute("aria-expanded")).toBe("true"));
  // NG first, then what it left to check, then what passed in it; what passed in an earlier request is not counted.
  const top = fold.querySelector("ul")!;
  const rows = [...top.querySelectorAll(":scope > li > button:not([data-passed-before])")].map(row => row.textContent!);
  expect(rows.map(row => row.match(/^\D*?(sentBack|waiting|passed)/)?.[1])).toEqual(["sentBack", "waiting", "passed"]);
  expect(rows[0]).toContain("ng said at 2026-12-04T10:10:00Z");
  expect(rows[0]).not.toContain("turns.checklist.ngs");
  // Under them, what had passed before the request, opened in place rather than on another page.
  const before = fold.querySelector("[data-passed-before]") as HTMLButtonElement;
  expect(before.textContent).toBe("turns.checklist.passedBefore 1");
  expect(before.getAttribute("aria-expanded")).toBe("false");
  const pane = useViewStore.getState().reader.pane;
  before.click();
  await waitFor(() => expect(before.getAttribute("aria-expanded")).toBe("true"));
  expect(useViewStore.getState().reader.pane).toBe(pane);
  const rest = [...before.parentElement!.querySelectorAll("ul > li > button")].map(row => row.textContent!);
  expect(rest).toHaveLength(1);
  expect(rest[0]).toContain("kept");
  expect(rest[0]).toContain("ok said at 2026-12-04T09:30:00Z");
});

test("a record whose check is still NG opens to it alone, the rest behind a row that shows them", async () => {
  const items = [passed, kept, waiting, sentBack];
  const list = { summary: summary(items), senders: {}, groups: [group("Screen", items)] };
  const { container } = render(ui(<ChecklistOf.Provider value={list}><TurnCheckFold checks={turnChecks(list, from, to)!} /></ChecklistOf.Provider>));
  const fold = container.querySelector("[data-turn-check-fold]")!;
  expect(fold.querySelector(":scope > button")!.getAttribute("aria-expanded")).toBe("true");
  const rows = () => [...fold.querySelector("ul")!.querySelectorAll(":scope > li > button:not([data-passed-before]):not([data-more-checks])")]
    .map(row => row.textContent!.match(/^\D*?(sentBack|waiting|passed)/)?.[1]);
  expect(rows()).toEqual(["sentBack"]);
  // The rest of the checklist comes with what it folded, not as a second row that opens more.
  expect(fold.querySelector("[data-passed-before]")).toBeNull();
  const more = fold.querySelector("[data-more-checks]") as HTMLButtonElement;
  expect(more.textContent).toBe("turns.checklist.more 2");
  more.focus();
  more.click();
  await waitFor(() => expect(rows()).toEqual(["sentBack", "waiting", "passed"]));
  expect(fold.querySelector("[data-more-checks]")).toBeNull();
  expect(fold.querySelector("[data-passed-before]")!.textContent).toBe("turns.checklist.passedBefore 1");
  // The keyboard's place moves to the first row it showed, not out of the record.
  expect(document.activeElement?.textContent).toMatch(/^\D*?waiting/);
});

test("a still-NG record with nothing else counted shows the rest of the checklist's row under its NG", () => {
  const list = { summary: summary([sentBack, kept]), senders: {}, groups: [group("Screen", [sentBack, kept])] };
  const { container } = render(ui(<ChecklistOf.Provider value={list}><TurnCheckFold checks={turnChecks(list, from, to)!} /></ChecklistOf.Provider>));
  const fold = container.querySelector("[data-turn-check-fold]")!;
  expect(fold.querySelector("[data-more-checks]")).toBeNull();
  expect(fold.querySelector("[data-passed-before]")).not.toBeNull();
});

test("a still-NG record with one other check counted shows it, not a row that would", () => {
  const items = [passed, sentBack];
  const list = { summary: summary(items), senders: {}, groups: [group("Screen", items)] };
  const { container } = render(ui(<ChecklistOf.Provider value={list}><TurnCheckFold checks={turnChecks(list, from, to)!} /></ChecklistOf.Provider>));
  const fold = container.querySelector("[data-turn-check-fold]")!;
  expect(fold.querySelector("[data-more-checks]")).toBeNull();
  expect([...fold.querySelectorAll("ul > li > button")].map(row => row.textContent!.match(/^\D*?(sentBack|passed)/)?.[1])).toEqual(["sentBack", "passed"]);
});

test("a still-NG record's checks that come while it stands open come closed, so its words stay where they are", () => {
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
  const rows = [...fold.querySelectorAll("ul > li > button")].map(row => row.textContent!);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toContain("kept");
});
