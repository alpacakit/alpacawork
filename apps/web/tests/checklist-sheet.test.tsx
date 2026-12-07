import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { TaskChecklistTimeline, TaskChecklistView } from "@alpacawork/contract";

const read = vi.hoisted(() => ({ checklist: vi.fn(), timeline: vi.fn(async (): Promise<Pick<TaskChecklistTimeline, "runs" | "entries">> => ({ runs: {}, entries: [] })) }));
vi.mock("@/data/queries", async original => ({ ...await original<object>(), useWorkspaceInfo: () => "root", useProjects: () => [] }));
vi.mock("@/data/checks", () => ({
  useCheckFolder: (_project: string, under: string) => ({ data: { projects: [], splitSuggested: false,
    folders: under === "" ? [{ path: "Screens", when: "When a screen changes", project: "P1", count: 0 }] : [],
    checks: under === "Screens" ? [{ id: "K5", project: "P1", path: "Screens", text: "The changed screen was used", when: "When a screen changes" }] : [] } }),
  useCatalogCheck: (_project: string, check: string, enabled: boolean) => ({ data: enabled ? { check: { id: check, project: "P1",
    path: "Screens", text: "The changed screen was used", when: "When a screen changes", pass: "It was used", how: "self",
    sourceTasks: [], revision: 1, catalogRevision: 1 } } : undefined }),
}));
vi.mock("@/data/turns", async original => ({ ...await original<object>(), turnResources: {
  request: () => ({ queryKey: ["request"], queryFn: async () => null }),
  checklistTimeline: (_root: string, task: string, item: string, seq: number) => ({ queryKey: ["timeline", task, item, seq], queryFn: read.timeline, retry: false }),
  checklist: (root: string, task: string, last: string) => ({ queryKey: ["history-checklist", root, task],
    queryFn: async () => ({ of: last, checklist: await read.checklist(last) }), staleTime: Infinity, retry: false }),
} }));
import { TaskChecklist } from "@/features/reader/turns/Checklist";
import { CheckCatalogLayer } from "@/features/checks/CheckCatalog";
import { FeedWords, Today } from "@/features/reader/feed-context";
import { closeCheckCatalog, useCheckCatalog } from "@/state/check-catalog";
import { useViewStore } from "@/state/view-store";

type Item = TaskChecklistView["groups"][number]["items"][number];
const words = ((key: string, values?: { n?: number }) => values?.n === undefined ? key : `${key} ${values.n}`) as never;
const pin = { version: 1, generation: 1 };
const added = (at: string) => ({ seq: 0, item: 1, at, run: null, because: null, uncounted: null, kind: "added" as const,
  detail: { pass: "p", how: "self" as const, path: null, text: "t", source: { kind: "none" as const } } });
const sent = (seq: number, kind: "ok" | "ng", at: string) => ({ seq, item: 1, at, run: null, because: null, uncounted: null, kind,
  detail: { ...pin, receivedVersion: 1, receivedGeneration: 1, how: "self" as const, via: kind, note: `${kind} said at ${at}` } });
const item = (id: string, status: Item["status"]): Item => ({ id, text: id, pass: id, how: "self", path: null,
  source: { kind: "none" }, ...pin, status, ngs: 0, events: [added("2026-12-04T09:00:00Z")] } as unknown as Item);
const summary = (items: Item[]) => Object.fromEntries((["unchecked", "ok", "ng", "excluded"] as const).map(status =>
  [status, items.filter(each => each.status === status).length])) as TaskChecklistView["summary"];
const group = (path: string, items: Item[]) => ({ path, summary: summary(items), items });
const ui = (children: React.ReactNode) => <QueryClientProvider client={new QueryClient()}>
  <FeedWords.Provider value={{ reader: words, ui: words, people: words, locale: "en" }}><Today.Provider value={0}>{children}</Today.Provider></FeedWords.Provider></QueryClientProvider>;

const phone = () => {
  const original = window.matchMedia;
  window.matchMedia = ((query: string) => ({ get matches() { return query.includes("700px"); }, media: query, onchange: null,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  return () => { window.matchMedia = original; };
};

let restore: () => void;
beforeEach(() => { restore = phone(); });
afterEach(() => { cleanup(); restore(); read.checklist.mockReset(); closeCheckCatalog(false); window.history.replaceState(null, "", "/"); });

const seed = () => {
  const items = [item("openNg", "ng"), item("openOk", "ok")];
  read.checklist.mockResolvedValue({ summary: summary(items), senders: {}, groups: [group("Screen", items)] });
};

const bar = (root: ParentNode) => root.querySelector<HTMLButtonElement>("[data-checklist-toggle]")!;
const sheet = () => document.querySelector<HTMLElement>("[role=dialog]");
const localStep = () => (window.history.state as { alpacaworkLocalStep?: unknown } | null)?.alpacaworkLocalStep;

test("on a phone the bar opens the checks as a sheet over the reader, and × closes it back to the bar", async () => {
  seed();
  useViewStore.setState({ selected: "T1" });
  const { container } = render(ui(<div data-reader-content><TaskChecklist taskId="T1" projectId="P1" title="Save the file" last="1:" /></div>));
  const history = container.querySelector<HTMLElement>("[data-reader-content]")!;
  history.scrollTop = 300;
  const toggle = bar(container);
  expect(toggle.getAttribute("aria-haspopup")).toBe("dialog");

  act(() => toggle.click());
  const dialog = await waitFor(() => { expect(sheet()).toBeTruthy(); return sheet()!; });
  // The same checks, with the task named, and no dropdown in History behind it.
  expect(dialog.textContent).toContain("Save the file");
  await waitFor(() => expect(dialog.querySelectorAll("li li > button").length).toBe(2));
  expect(dialog.querySelector("[data-checklist-scroll]")).toBeTruthy();
  expect(container.querySelector("[data-checklist]")).toBeNull();
  expect(localStep()).toBeTruthy();

  act(() => dialog.querySelector<HTMLButtonElement>("[aria-label='popup.close']")!.click());
  await waitFor(() => expect(sheet()).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(toggle));
  // History stayed where it was read, the task stays open, and the sheet's browser entry is gone.
  expect(history.scrollTop).toBe(300);
  expect(useViewStore.getState().selected).toBe("T1");
  await waitFor(() => expect(localStep()).toBeUndefined());
});

test("the device's Back closes the checklist sheet alone, keeping the task and the History read", async () => {
  seed();
  useViewStore.setState({ selected: "T1" });
  const { container } = render(ui(<div data-reader-content><TaskChecklist taskId="T1" projectId="P1" title="Save the file" last="1:" /></div>));
  const history = container.querySelector<HTMLElement>("[data-reader-content]")!;
  history.scrollTop = 300;
  act(() => bar(container).click());
  await waitFor(() => expect(sheet()).toBeTruthy());
  expect(localStep()).toBeTruthy();

  act(() => window.history.back());
  await waitFor(() => expect(sheet()).toBeNull());
  expect(useViewStore.getState().selected).toBe("T1");
  expect(history.scrollTop).toBe(300);
  expect(localStep()).toBeUndefined();
});

test("Escape closes the checklist sheet, and a press on the scrim does too", async () => {
  seed();
  const { container } = render(ui(<div data-reader-content><TaskChecklist taskId="T1" projectId="P1" last="1:" /></div>));
  act(() => bar(container).click());
  await waitFor(() => expect(sheet()).toBeTruthy());
  act(() => { fireEvent.keyDown(document, { key: "Escape" }); });
  await waitFor(() => expect(sheet()).toBeNull());

  act(() => bar(container).click());
  await waitFor(() => expect(sheet()).toBeTruthy());
  const scrim = document.querySelector<HTMLElement>("[data-slot='sheet']")!.parentElement!.querySelector<HTMLElement>(".bg-dim")!;
  act(() => { fireEvent.pointerDown(scrim, { button: 0 }); fireEvent.click(scrim); });
  await waitFor(() => expect(document.querySelector("[role=dialog] [data-slot='sheet']")).toBeNull());
});

test("the sheet's catalog entry stands over the sheet, and Escape leaves the checks still open", async () => {
  seed();
  const { container } = render(ui(<div data-reader-content>
    <TaskChecklist taskId="T1" projectId="P1" last="1:" /><CheckCatalogLayer task="T1" /></div>));
  act(() => bar(container).click());
  const dialog = await waitFor(() => { expect(sheet()).toBeTruthy(); return sheet()!; });
  // The checks are drawn (the catalog stands in their first folder, not in the waiting list).
  await waitFor(() => expect(dialog.querySelectorAll("li li > button").length).toBe(2));
  const entry = await waitFor(() => { const found = dialog.querySelector<HTMLButtonElement>("[data-check-catalog-open]"); expect(found?.isConnected).toBe(true); return found!; });
  act(() => entry.click());
  expect(useCheckCatalog.getState().place).toEqual({ task: "T1", project: "P1", over: "sheet" });
  // The list stands inside the sheet, not over the reader behind it.
  await waitFor(() => expect(dialog.querySelector("[data-check-catalog]")).not.toBeNull());
  expect(container.querySelector("[data-check-catalog]")).toBeNull();
  act(() => { fireEvent.keyDown(document, { key: "Escape" }); });
  expect(useCheckCatalog.getState().place).toBeNull();
  await waitFor(() => expect(dialog.querySelector("[data-check-catalog]")).toBeNull());
  expect(sheet()).toBeTruthy();
  act(() => { fireEvent.keyDown(document, { key: "Escape" }); });
  await waitFor(() => expect(sheet()).toBeNull());
});
