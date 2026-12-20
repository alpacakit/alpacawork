import { use } from "react";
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
import { CheckVerification } from "@/features/checks/CheckVerification";
import { CheckOrigin, CheckSourceMeta, TaskChecklist } from "@/features/reader/turns/Checklist";
import { ChecklistOf } from "@/features/reader/turns/turn-checks";
import { FeedWords, Today } from "@/features/reader/feed-context";
import { applyConnection } from "@/data/connection";

// A History list stands for a page that already has its index, not one still opening.
beforeEach(() => applyConnection({ state: "live", fresh: true, writable: true }));
afterEach(() => { cleanup(); read.checklist.mockReset(); });
const t = ((key: string) => key) as never;
const list = (ok: number): TaskChecklistView => ({ summary: { unchecked: 0, ok, ng: 1 - ok, excluded: 0 }, senders: {},
  groups: [{ path: null, summary: { unchecked: 0, ok, ng: 1 - ok, excluded: 0 }, items: [] }] });

function ChecklistProbe() {
  const value = use(ChecklistOf);
  return <span data-checklist-ok={value?.summary.ok ?? ""} />;
}

test("a list History moved past that could not be read again says so, rather than standing as the latest", async () => {
  const queries = new QueryClient();
  const ui = (last: string) => <QueryClientProvider client={queries}><FeedWords.Provider value={{ reader: t, ui: t, people: t, locale: "en" }}>
    <Today.Provider value={0}><TaskChecklist taskId="T1" last={last}><ChecklistProbe /></TaskChecklist></Today.Provider></FeedWords.Provider></QueryClientProvider>;
  read.checklist.mockResolvedValueOnce(list(1));
  const { container, rerender } = render(ui("1:0"));
  await waitFor(() => expect(container.querySelector("[data-checklist-ok]")?.getAttribute("data-checklist-ok")).toBe("1"));
  expect(container.querySelector("[data-read-failure]")).toBeNull();
  read.checklist.mockRejectedValueOnce(new Error("offline for a moment"));
  rerender(ui("2:0"));
  await waitFor(() => expect(container.querySelector("[data-read-failure]")).not.toBeNull());
  read.checklist.mockResolvedValueOnce(list(0));
  (container.querySelector("[data-read-failure] button") as HTMLButtonElement).click();
  await waitFor(() => expect(container.querySelector("[data-read-failure]")).toBeNull());
  expect(container.querySelector("[data-checklist-ok]")?.getAttribute("data-checklist-ok")).toBe("0");
});

test("a check shows its verification instructions and command independently of its origin", () => {
  const words = ((key: string, values?: { check?: string }) => values?.check ? `${key} ${values.check}` : key) as never;
  const item = { pass: "Every case passes", how: "test" as const, command: "pnpm test", path: null, version: 1, generation: 1,
    status: "unchecked" as const, ngs: 0, events: [] };
  const followed = { ...item, id: "C1", text: "Unit tests pass", howText: "Run pnpm test:web",
    source: { kind: "catalog" as const, check: "K12", project: "P1", revision: 2, catalogRevision: 3, global: { check: "K50", revision: 1 } } };
  const commandOnly = { ...item, id: "C3", text: "Suite passes", command: "suite-target",
    source: { kind: "catalog" as const, check: "K14", project: "P1", revision: 1, catalogRevision: 3, global: { check: "K13", revision: 1 } } };
  const own = { ...item, id: "C2", text: "Lint passes", howText: "Run from the repository root", command: "pnpm lint",
    source: { kind: "catalog" as const, check: "K13", project: "P1", revision: 1, catalogRevision: 3 } };
  const rows = [followed, own, commandOnly];
  const { container } = render(<QueryClientProvider client={new QueryClient()}><FeedWords.Provider value={{ reader: words, ui: words, people: words, locale: "en" }}>
    <Today.Provider value={0}>
      <ul>{rows.map(row => <li key={row.id} data-row={row.id}>
        <CheckOrigin source={row.source} />
        <dl>
          <dd data-check-meta-how><CheckVerification check={row} t={words} /></dd>
          <CheckSourceMeta item={row} scope={{ task: "T1", project: "P1" }} t={words} />
        </dl>
      </li>)}</ul>
    </Today.Provider></FeedWords.Provider></QueryClientProvider>);
  const [first, second, third] = [...container.querySelectorAll("[data-row]")] as HTMLElement[];
  for (const [row, check] of [[first!, "K12"], [second!, "K13"], [third!, "K14"]] as const) {
    const origin = row.querySelector<HTMLElement>('[data-check-origin="catalog"]');
    expect(origin).not.toBeNull();
    expect(origin!.textContent).toContain(check);
    expect(row.querySelector('[data-check-origin="task"]')).toBeNull();
  }
  expect(first!.textContent).toContain("turns.checklist.follows K50");
  expect(first!.querySelector("[data-check-meta-how]")?.textContent).toContain("Run pnpm test:web");
  expect(first!.querySelector("[data-check-meta-how] code")?.textContent).toBe("pnpm test");
  expect(third!.textContent).toContain("turns.checklist.follows K13");
  expect(third!.querySelector("[data-check-meta-how] code")?.textContent).toBe("suite-target");
  expect(second!.textContent).not.toContain("turns.checklist.follows");
  expect(second!.querySelector("[data-check-meta-how]")?.textContent).toContain("Run from the repository root");
  expect(second!.querySelector("[data-check-meta-how] code")?.textContent).toBe("pnpm lint");
});

test("a check made only for this task shows its task-only mark, even when it is the only check", () => {
  const { container } = render(<FeedWords.Provider value={{ reader: t, ui: t, people: t, locale: "en" }}>
    <Today.Provider value={0}><CheckOrigin source={{ kind: "none" }} /></Today.Provider></FeedWords.Provider>);
  const origin = container.querySelector<HTMLElement>('[data-check-origin="task"]')!;
  expect(origin).not.toBeNull();
  expect(origin.textContent).toContain("turns.checklist.taskOnly");
  expect(origin.textContent).toContain("turns.checklist.made");
});
