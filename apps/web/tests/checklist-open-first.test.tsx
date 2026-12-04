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
import { ChecklistLine } from "@/features/reader/turns/ChecklistLine";
import { TurnCheckList, TurnNgChecks } from "@/features/reader/turns/TurnChecks";
import { ChecklistOf, turnChecks } from "@/features/reader/turns/turn-checks";
import { FeedWords, Today } from "@/features/reader/feed-context";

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
  const { container } = render(ui(<ChecklistLine taskId="T1" projectId="P1" last="1:" />));
  await waitFor(() => expect(container.querySelector("[data-checklist]")).not.toBeNull());
  (container.querySelector("[data-checklist] button[aria-expanded]") as HTMLButtonElement).click();
  await waitFor(() => expect(container.querySelectorAll("li li").length).toBe(6));
  expect(rowWords(container)).toEqual(["openNg", "openUnchecked", "openOk", "openOut", "settledOk", "settledOut"]);
});

// The request was asked at 10:00 and ended at 11:00; the check was sent back in it, and again after it.
const from = "2026-12-04T10:00:00Z", to = "2026-12-04T11:00:00Z";
const sentBack = item("sentBack", "ng", [added("2026-12-04T09:00:00Z"), sent(1, "ng", "2026-12-04T10:10:00Z"), sent(2, "ng", "2026-12-04T11:30:00Z")]);
const passed = item("passed", "ok", [added("2026-12-04T09:00:00Z"), sent(3, "ok", "2026-12-04T10:20:00Z")]);

test("a record shows the checks it left NG as the checklist's rows, with what was said then rather than a count grown since", async () => {
  const list = { summary: summary([sentBack, passed]), senders: {}, groups: [group("Screen", [sentBack, passed])] };
  const checks = turnChecks(list, from, to)!;
  const { container } = render(ui(<ChecklistOf.Provider value={list}><TurnNgChecks checks={checks} /><TurnCheckList checks={checks} /></ChecklistOf.Provider>));
  const ng = container.querySelector("[data-turn-ng]")!;
  expect(ng.textContent).toContain("turns.checklist.turn.ngLabel 1");
  const row = ng.querySelector("li > button") as HTMLButtonElement;
  expect(row.textContent).toContain("ng said at 2026-12-04T10:10:00Z");
  expect(row.textContent).not.toContain("turns.checklist.ngs");
  row.click();
  await waitFor(() => expect(ng.textContent).toContain("ng said at 2026-12-04T11:30:00Z"));
  // What it left NG is said once, above; the list under it holds the rest.
  const rest = container.querySelector("[data-turn-check-list]")!;
  expect(rest.textContent).toContain("passed");
  expect(rest.textContent).not.toContain("sentBack");
});

test("a record whose only checks are NG ones lists them once, with no list under them", () => {
  const list = { summary: summary([sentBack]), senders: {}, groups: [group("Screen", [sentBack])] };
  const checks = turnChecks(list, from, to)!;
  const { container } = render(ui(<ChecklistOf.Provider value={list}><TurnNgChecks checks={checks} /><TurnCheckList checks={checks} /></ChecklistOf.Provider>));
  expect(container.querySelectorAll("[data-turn-ng] li").length).toBe(1);
  expect(container.querySelector("[data-turn-check-list]")).toBeNull();
});
