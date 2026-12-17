import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const folder = (under: string) => ({ projects: [], splitSuggested: false,
  folders: under === "" ? [{ path: "Screens", when: "When a screen changes", project: "P1", count: 2 }]
    : under === "Screens" ? [{ path: "Screens/Phone", when: "When a phone screen changes", project: "P1", count: 1 }] : [],
  checks: under === "Screens/Phone" ? [{ id: "K7", project: "P1", path: "Screens/Phone", text: "Nothing runs off a phone's width", when: "When a phone screen changes" }]
    : under === "Screens" ? [{ id: "K5", project: "P1", path: "Screens", text: "The changed screen was used", when: "When a screen changes" }] : [] });
const searched: string[] = [];
vi.mock("@/data/checks", () => ({
  useCheckFolder: (_project: string, under: string, text = "") => { if (under === "") searched.push(text); return { data: folder(under) }; },
  useCatalogCheck: (_project: string, check: string, enabled: boolean) => ({ data: enabled ? { check: { id: check, project: "P1",
    path: "Screens/Phone", text: "Nothing runs off a phone's width", when: "When a phone screen changes", pass: "No sideways scroll at 390px",
    how: "self", sourceTasks: ["T4"], revision: 1, catalogRevision: 3 } } : undefined }),
}));
vi.mock("@/data/queries", async original => ({ ...await original<object>(), useProjects: () => [], useWorkspaceInfo: () => "root" }));
import { CheckCatalogLayer } from "@/features/checks/CheckCatalog";
import { TaskChecklist } from "@/features/reader/turns/Checklist";
import { useViewStore } from "@/state/view-store";
import { FeedWords, Today } from "@/features/reader/feed-context";
import { closeCheckCatalog, useCheckCatalog } from "@/state/check-catalog";

afterEach(() => { cleanup(); closeCheckCatalog(false); useViewStore.setState({ view: null }); });
const words = ((key: string) => key) as never;

test("the task's checklist opens the list of checks from its heading, and at a check from an item taken from it", async () => {
  const summary = { unchecked: 1, ok: 0, ng: 0, excluded: 0 };
  const item = { id: "C1", text: "Nothing runs off a phone's width", pass: "No sideways scroll", how: "self" as const, path: "Screens/Phone",
    version: 1, generation: 1, status: "unchecked" as const, ngs: 0, events: [],
    source: { kind: "catalog" as const, check: "K7", project: "P1", revision: 1, catalogRevision: 3 } };
  const client = new QueryClient();
  client.setQueryData(["history-checklist", "root", "T9"], { of: "1:", checklist: { summary, senders: {}, groups: [{ path: "Screens/Phone", summary, items: [item] }] } });
  useViewStore.setState({ view: "checklist:T9" });
  const { container } = render(<QueryClientProvider client={client}><FeedWords.Provider value={{ reader: words, ui: words, people: words, locale: "en" }}>
    <Today.Provider value={0}><TaskChecklist taskId="T9" projectId="P1" last="1:" /></Today.Provider></FeedWords.Provider></QueryClientProvider>);
  const catalogButton = await waitFor(() => {
    const found = container.querySelector<HTMLButtonElement>("[data-check-catalog-open]");
    expect(found).not.toBeNull();
    return found!;
  });
  expect(catalogButton.getAttribute("aria-label")).toBe("checkCatalog.open");
  catalogButton.click();
  expect(useCheckCatalog.getState().place).toEqual({ task: "T9", project: "P1" });
  await waitFor(() => expect(container.querySelector("li li button")).not.toBeNull());
  (container.querySelector("li li button") as HTMLButtonElement).click();
  const link = await waitFor(() => {
    const found = [...container.querySelectorAll("button")].find(each => each.textContent === "turns.checklist.source.catalog");
    if (!found) throw new Error(container.innerHTML);
    return found;
  });
  link.click();
  expect(useCheckCatalog.getState().place).toEqual({ task: "T9", project: "P1", check: "K7", path: "Screens/Phone" });
});

test("the list stands over its own task only, opens at a check with the folders on its way, and Escape is the task again", async () => {
  act(() => useCheckCatalog.setState({ place: { task: "T9", project: "P1", check: "K7", path: "Screens/Phone" } }));
  const other = render(<QueryClientProvider client={new QueryClient()}><CheckCatalogLayer task="T8" /></QueryClientProvider>);
  expect(other.container.querySelector("[data-check-catalog]")).toBeNull();
  other.unmount();
  const { container } = render(<QueryClientProvider client={new QueryClient()}><CheckCatalogLayer task="T9" /></QueryClientProvider>);
  await waitFor(() => expect(container.querySelector('[data-check="K7"] [data-check-detail]')).not.toBeNull());
  expect(container.querySelector('[data-check="K7"] [data-check-detail]')!.textContent).toContain("No sideways scroll at 390px");
  expect(container.querySelector('[data-check="K5"] [data-check-detail]')).toBeNull();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(useCheckCatalog.getState().place).toBeNull();
});

test("typing in the list's search searches once the typing rests, over the same list rather than a fresh one per key", async () => {
  act(() => useCheckCatalog.setState({ place: { task: "T9", project: "P1" } }));
  const { container } = render(<QueryClientProvider client={new QueryClient()}><CheckCatalogLayer task="T9" /></QueryClientProvider>);
  const list = await waitFor(() => container.querySelector('[data-check-catalog] ul')!);
  searched.length = 0;
  const field = container.querySelector<HTMLInputElement>('input[name="check-search"]')!;
  for (const typed of ["s", "sc", "scr"]) fireEvent.change(field, { target: { value: typed } });
  await waitFor(() => expect(searched).toContain("scr"));
  expect(searched.filter(text => text !== "" && text !== "scr")).toEqual([]);
  expect(list.isConnected).toBe(true);
});
