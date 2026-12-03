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

test("a row shows under its text what the result it stands on said, and folds it away when opened", async () => {
  const words = ((key: string) => key) as never;
  const pin = { version: 1, generation: 1 };
  const sent = (seq: number, kind: "ok" | "ng", note: string | undefined, uncounted: "earlier" | null = null) => ({ seq, item: 1, at: "2026-12-04T00:00:00Z",
    run: null, because: null, uncounted, kind, detail: { ...pin, receivedVersion: 1, receivedGeneration: 1, how: "self" as const, via: kind, ...note === undefined ? {} : { note } } });
  const base = { pass: "Reads well", how: "self" as const, path: null, ...pin, ngs: 0, source: { kind: "none" as const } };
  const passed = { ...base, id: "C1", text: "Copy reads well", status: "ok" as const, events: [sent(1, "ng", "Too long", "earlier"), sent(2, "ok", "Read it on the screen")] };
  const reopened = { ...base, id: "C2", text: "Spacing is even", status: "unchecked" as const, events: [sent(3, "ok", "Looked even")] };
  const summary = { unchecked: 1, ok: 1, ng: 0, excluded: 0 };
  read.checklist.mockResolvedValueOnce({ summary, senders: {}, groups: [{ path: null, summary, items: [passed, reopened] }] });
  const { container } = render(<QueryClientProvider client={new QueryClient()}><FeedWords.Provider value={{ reader: words, ui: words, people: words, locale: "en" }}>
    <Today.Provider value={0}><ChecklistLine taskId="T1" last="1:" /></Today.Provider></FeedWords.Provider></QueryClientProvider>);
  await waitFor(() => expect(container.querySelector("[data-checklist]")).not.toBeNull());
  (container.querySelector("[data-checklist] > button") as HTMLButtonElement).click();
  await waitFor(() => expect(container.querySelectorAll("li li").length).toBe(2));
  const [first, second] = [...container.querySelectorAll("li li")] as HTMLElement[];
  expect(first!.querySelector("button")!.textContent).toContain("Read it on the screen");
  expect(first!.querySelector("button")!.textContent).not.toContain("Too long");
  expect(second!.querySelector("button")!.textContent).not.toContain("Looked even");
  first!.querySelector("button")!.click();
  await waitFor(() => expect(first!.querySelector("button")!.getAttribute("aria-expanded")).toBe("true"));
  // Folded away in the row (hidden from reading out), the note is read once: in the opened log.
  expect(first!.querySelector("button [data-disclosure-body]")!.getAttribute("aria-hidden")).toBe("true");
  expect(first!.textContent!.split("Read it on the screen").length).toBe(3);
});
