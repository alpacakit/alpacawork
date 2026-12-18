import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { TaskChecklistView } from "@alpacawork/contract";

const read = vi.hoisted(() => ({ checklist: vi.fn() }));
vi.mock("@/data/queries", async original => ({ ...await original<object>(), useWorkspaceInfo: () => "root" }));
vi.mock("@/data/turns", async original => ({ ...await original<object>(), turnResources: {
  request: () => ({ queryKey: ["request"], queryFn: async () => null }),
  checklistTimeline: () => ({ queryKey: ["timeline"], queryFn: async () => ({ runs: {}, entries: [] }) }),
  checklist: (root: string, task: string, last: string) => ({ queryKey: ["history-checklist", root, task],
    queryFn: async () => ({ of: last, checklist: await read.checklist(last) }), staleTime: Infinity, retry: false }),
} }));
import { ChecklistTimeline } from "@/features/reader/turns/ChecklistTimeline";
import { TaskChecklist, shellCommand } from "@/features/reader/turns/Checklist";
import { useViewStore } from "@/state/view-store";
import { FeedWords, Today } from "@/features/reader/feed-context";
import { applyConnection } from "@/data/connection";

// A History list stands for a page that already has its index, not one still opening.
beforeEach(() => applyConnection({ state: "live", fresh: true, writable: true }));
afterEach(() => { cleanup(); read.checklist.mockReset(); useViewStore.setState({ view: null }); });
const t = ((key: string) => key) as never;
const list = (ok: number): TaskChecklistView => ({ summary: { unchecked: 0, ok, ng: 1 - ok, excluded: 0 }, senders: {},
  groups: [{ path: null, summary: { unchecked: 0, ok, ng: 1 - ok, excluded: 0 }, items: [] }] });

test("a list History moved past that could not be read again says so, rather than standing as the latest", async () => {
  useViewStore.setState({ view: "checklist:T1" });
  const queries = new QueryClient();
  const ui = (last: string) => <QueryClientProvider client={queries}><FeedWords.Provider value={{ reader: t, ui: t, people: t, locale: "en" }}>
    <Today.Provider value={0}><TaskChecklist taskId="T1" projectId="P1" last={last} /></Today.Provider></FeedWords.Provider></QueryClientProvider>;
  read.checklist.mockResolvedValueOnce(list(1));
  const { container, rerender } = render(ui("1:0"));
  await waitFor(() => expect(container.querySelector("[data-check-catalog-open]")).not.toBeNull());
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
  useViewStore.setState({ view: "checklist:T1" });
  const words = ((key: string, values?: { check?: string; how?: string }) => values?.check ? `${key} ${values.check}` : values?.how ? `${key} ${values.how}` : key) as never;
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
    <Today.Provider value={0}><TaskChecklist taskId="T1" projectId="P1" last="1:" /></Today.Provider></FeedWords.Provider></QueryClientProvider>);
  await waitFor(() => expect(container.querySelectorAll("li li").length).toBe(3));
  const [first, second, third] = [...container.querySelectorAll("li li")] as HTMLElement[];
  // Every catalog row shows its number beside the state, even when all rows come from the list of checks.
  for (const [row, check] of [[first!, "K12"], [second!, "K13"], [third!, "K14"]] as const) {
    const origin = row.querySelector<HTMLElement>('[data-check-origin="catalog"]');
    expect(origin).not.toBeNull();
    expect(origin!.textContent).toContain(check);
    expect(row.querySelector('[data-check-origin="task"]')).toBeNull();
  }
  for (const row of [first!, second!, third!]) row.querySelector("button")!.click();
  await waitFor(() => expect(first!.textContent).toContain("turns.checklist.follows K50"));
  expect(first!.textContent).toContain("turns.checklist.howHere Run pnpm test:webpnpm test");
  expect(third!.textContent).toContain("turns.checklist.follows K13");
  expect(third!.textContent).toContain("turns.checklist.howHereCommandsuite-target");
  expect(second!.textContent).not.toContain("turns.checklist.follows");
  expect(second!.textContent).not.toContain("turns.checklist.howHere");
});

test("a check taken straight from the global list is the global check it follows; other sources follow none", async () => {
  const { globalCheck } = await import("@/features/reader/turns/Checklist");
  expect(globalCheck({ kind: "catalog", check: "K50", project: null, revision: 1, catalogRevision: 1 })).toBe("K50");
  expect(globalCheck({ kind: "catalog", check: "K12", project: "P1", revision: 1, catalogRevision: 1 })).toBeUndefined();
  expect(globalCheck({ kind: "policy", id: "P1" })).toBeUndefined();
});

test("checklist timeline work lines draw ConversationMark for compaction and new conversation without legacy conversation colour", () => {
  const actor = { role: "owner" as const, agent: "claude", modelId: "opus", effort: "medium" };
  const event = {
    seq: 2, kind: "ok" as const, at: "2026-12-12T10:30:00Z", sender: "owner", run: "R1",
    because: null, note: "Looks good", version: 1, generation: 1, deliverables: [],
  };
  const item = {
    id: "C1", text: "Check", pass: "Pass", how: "self" as const, path: null,
    source: { kind: "none" as const }, version: 1, generation: 1, status: "ok" as const, ngs: 0,
    events: [event],
  } as unknown as TaskChecklistView["groups"][number]["items"][number];
  const entries = [
    { kind: "conversation" as const, id: "conv:1", at: "2026-12-12T10:10:00Z", run: "R1", actor, change: "compacted" as const,
      beforeTokens: 400_000, afterTokens: 120_000, windowTokens: 1_000_000, because: "agent" },
    { kind: "conversation" as const, id: "conv:2", at: "2026-12-12T10:20:00Z", run: "R1", actor, change: "new" as const,
      beforeTokens: null, afterTokens: null, windowTokens: null, because: "handoff" },
  ];
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}>
      <FeedWords.Provider value={{ reader: t, ui: t, people: t, locale: "en" }}>
        <Today.Provider value={0}>
          <ChecklistTimeline
            taskId="T1"
            item={item}
            all={[{ n: 1, round: 1, event: event as never }]}
            until={2}
            shown={event as never}
            senders={{}}
            inWell={false}
            pick={() => {}}
            saidRef={{ current: null }}
            timelineRead={{ data: { runs: {}, entries }, isPending: false, isError: false, error: null, refetch: vi.fn() } as never}
            leadPlacement="above"
          />
        </Today.Provider>
      </FeedWords.Provider>
    </QueryClientProvider>,
  );
  const work = container.querySelector<HTMLElement>("[data-check-work]")!;
  expect(work).not.toBeNull();
  expect([...work.querySelectorAll("[data-conversation-mark]")].map(el => el.getAttribute("data-conversation-mark")))
    .toEqual(["compacted", "new"]);
  expect(work.querySelector(".text-conversation")).toBeNull();
});

test("a check made only for this task shows its task-only mark, even when it is the only check", async () => {
  useViewStore.setState({ view: "checklist:T1" });
  const item = { id: "C1", text: "Lint passes", pass: "No warnings", how: "self" as const, path: null, version: 1, generation: 1,
    status: "unchecked" as const, ngs: 0, events: [], source: { kind: "none" as const } };
  const summary = { unchecked: 1, ok: 0, ng: 0, excluded: 0 };
  read.checklist.mockResolvedValueOnce({ summary, senders: {}, groups: [{ path: null, summary, items: [item] }] });
  const { container } = render(<QueryClientProvider client={new QueryClient()}><FeedWords.Provider value={{ reader: t, ui: t, people: t, locale: "en" }}>
    <Today.Provider value={0}><TaskChecklist taskId="T1" projectId="P1" last="1:" /></Today.Provider></FeedWords.Provider></QueryClientProvider>);
  const origin = await waitFor(() => {
    const found = container.querySelector<HTMLElement>('[data-check-origin="task"]');
    expect(found).not.toBeNull();
    return found!;
  });
  expect(origin.textContent).toContain("turns.checklist.taskOnly");
  expect(origin.textContent).toContain("turns.checklist.made");
});
