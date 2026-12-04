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
import { ChecklistLine, shellCommand } from "@/features/reader/turns/ChecklistLine";
import { FeedWords, Today } from "@/features/reader/feed-context";

afterEach(() => { cleanup(); read.checklist.mockReset(); });
const t = ((key: string) => key) as never;
const list = (ok: number): TaskChecklistView => ({ summary: { unchecked: 0, ok, ng: 1 - ok, excluded: 0 }, senders: {},
  groups: [{ path: null, summary: { unchecked: 0, ok, ng: 1 - ok, excluded: 0 }, items: [] }] });

test("a list History moved past that could not be read again says so, rather than standing as the latest", async () => {
  const queries = new QueryClient();
  const ui = (last: string) => <QueryClientProvider client={queries}><FeedWords.Provider value={{ reader: t, ui: t, people: t, locale: "en" }}>
    <Today.Provider value={0}><ChecklistLine taskId="T1" last={last} /></Today.Provider></FeedWords.Provider></QueryClientProvider>;
  read.checklist.mockResolvedValueOnce(list(1));
  const { container, rerender } = render(ui("1:0"));
  await waitFor(() => expect(container.querySelector("[data-checklist]")).not.toBeNull());
  expect(container.querySelector("[data-read-failure]")).toBeNull();
  read.checklist.mockRejectedValueOnce(new Error("offline for a moment"));
  rerender(ui("2:0"));
  await waitFor(() => expect(container.querySelector("[data-read-failure]")).not.toBeNull());
  read.checklist.mockResolvedValueOnce(list(0));
  (container.querySelector("[data-read-failure] button") as HTMLButtonElement).click();
  await waitFor(() => expect(container.querySelector("[data-read-failure]")).toBeNull());
});

test("a test's command reads as a shell would need it typed to run the same", () => {
  expect(shellCommand(["time", "-v", "true", "my app", "", "it's", "a=b"])).toBe(`'time' -v true 'my app' '' 'it'\\''s' a=b`);
  expect(shellCommand(["fixture=trial", "--run"])).toBe(`'fixture=trial' --run`);
});

test("an item that follows a global check names it and this project's way of checking, and its row looks as any other", async () => {
  const words = ((key: string, values?: { check?: string }) => values?.check ? `${key} ${values.check}` : key) as never;
  const item = { pass: "Every case passes", how: "test" as const, command: "pnpm test", path: null, version: 1, generation: 1,
    status: "unchecked" as const, ngs: 0, events: [] };
  const followed = { ...item, id: "C1", text: "Unit tests pass", howText: "Run pnpm test:web",
    source: { kind: "catalog" as const, check: "K12", project: "P1", revision: 2, catalogRevision: 3, global: { check: "K50", revision: 1 } } };
  const commandOnly = { ...item, id: "C3", text: "Suite passes", command: "suite-target",
    source: { kind: "catalog" as const, check: "K14", project: "P1", revision: 1, catalogRevision: 3, global: { check: "K13", revision: 1 } } };
  const own = { ...item, id: "C2", text: "Lint passes", source: { kind: "catalog" as const, check: "K13", project: "P1", revision: 1, catalogRevision: 3 } };
  const summary = { unchecked: 3, ok: 0, ng: 0, excluded: 0 };
  read.checklist.mockResolvedValueOnce({ summary, senders: {}, groups: [{ path: null, summary, items: [followed, own, commandOnly] }] });
  const { container } = render(<QueryClientProvider client={new QueryClient()}><FeedWords.Provider value={{ reader: words, ui: words, people: words, locale: "en" }}>
    <Today.Provider value={0}><ChecklistLine taskId="T1" last="1:" /></Today.Provider></FeedWords.Provider></QueryClientProvider>);
  await waitFor(() => expect(container.querySelector("[data-checklist]")).not.toBeNull());
  (container.querySelector("[data-checklist] > button") as HTMLButtonElement).click();
  await waitFor(() => expect(container.querySelectorAll("li li").length).toBe(3));
  const [first, second, third] = [...container.querySelectorAll("li li")] as HTMLElement[];
  expect(first!.querySelector("button")!.textContent).toBe(second!.querySelector("button")!.textContent!.replace("Lint passes", "Unit tests pass"));
  for (const row of [first!, second!, third!]) row.querySelector("button")!.click();
  await waitFor(() => expect(first!.textContent).toContain("turns.checklist.follows K50"));
  expect(first!.textContent).toContain("turns.checklist.howHereRun pnpm test:webpnpm test");
  expect(third!.textContent).toContain("turns.checklist.follows K13");
  expect(third!.textContent).toContain("turns.checklist.howHeresuite-target");
  expect(second!.textContent).not.toContain("turns.checklist.follows");
  expect(second!.textContent).not.toContain("turns.checklist.howHere");
});

test("a check taken straight from the global list is the global check it follows; other sources follow none", async () => {
  const { globalCheck } = await import("@/features/reader/turns/ChecklistLine");
  expect(globalCheck({ kind: "catalog", check: "K50", project: null, revision: 1, catalogRevision: 1 })).toBe("K50");
  expect(globalCheck({ kind: "catalog", check: "K12", project: "P1", revision: 1, catalogRevision: 1 })).toBeUndefined();
  expect(globalCheck({ kind: "policy", id: "P1" })).toBeUndefined();
});

test("an item at work shows when it started, and one whose rounds ended shows how long they took on its line and by its result", async () => {
  const words = ((key: string, values?: { length?: string; count?: number; time?: string }) =>
    values?.length ? `${key} ${values.length}` : values?.time ? `${key} ${values.time}` : values?.count !== undefined ? `${key} ${values.count}` : key) as never;
  const item = { pass: "Passes", how: "self" as const, path: null, version: 1, generation: 0, source: { kind: "none" as const }, ngs: 0 };
  const working = { ...item, id: "C1", text: "At work", status: "unchecked" as const, startedAt: "2026-12-04T03:00:00.000Z", events: [] };
  const ended = { ...item, id: "C2", text: "Ended", status: "ok" as const, tookMs: 18 * 60_000, events: [
    { seq: 1, item: 2, at: "2026-12-04T03:00:00.000Z", run: null, because: null, kind: "started" as const, detail: { version: 1, generation: 0 }, uncounted: null },
    { seq: 2, item: 2, at: "2026-12-04T03:18:00.000Z", run: null, because: null, kind: "ok" as const, uncounted: null,
      took: { from: "2026-12-04T03:00:00.000Z", ms: 18 * 60_000 },
      detail: { version: 1, generation: 0, receivedVersion: 1, receivedGeneration: 0, how: "self" as const, via: "ok" as const, note: "Checked" } },
  ] };
  const summary = { unchecked: 1, ok: 1, ng: 0, excluded: 0 };
  read.checklist.mockResolvedValueOnce({ summary, senders: {}, groups: [{ path: null, summary, items: [working, ended] }] });
  const { container } = render(<QueryClientProvider client={new QueryClient()}><FeedWords.Provider value={{ reader: words, ui: words, people: words, locale: "en" }}>
    <Today.Provider value={0}><ChecklistLine taskId="T1" last="2:" /></Today.Provider></FeedWords.Provider></QueryClientProvider>);
  await waitFor(() => expect(container.querySelector("[data-checklist]")).not.toBeNull());
  (container.querySelector("[data-checklist] > button") as HTMLButtonElement).click();
  await waitFor(() => expect(container.querySelectorAll("li li").length).toBe(2));
  const [first, second] = [...container.querySelectorAll("li li")] as HTMLElement[];
  expect(first!.querySelector("button")!.textContent).toMatch(/turns\.checklist\.startedAt \S/);
  expect(second!.querySelector("button")!.textContent).toContain("duration.minutes 18");
  second!.querySelector("button")!.click();
  await waitFor(() => expect(second!.textContent).toContain("turns.checklist.took duration.minutes 18"));
  expect(second!.textContent).toContain("turns.checklist.event.started");
});
