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
