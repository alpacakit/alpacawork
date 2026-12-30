import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const folder = (under: string) => ({ projects: [], splitSuggested: false,
  folders: under === "" ? [{ path: "Screens", when: "When a screen changes", project: "P1", count: 2 }]
    : under === "Screens" ? [{ path: "Screens/Phone", when: "When a phone screen changes", project: "P1", count: 1 }] : [],
  checks: under === "Screens/Phone" ? [{ id: "K7", project: "P1", path: "Screens/Phone", text: "Nothing runs off a phone's width", when: "When a phone screen changes" }]
    : under === "Screens" ? [
      { id: "K5", project: "P1", path: "Screens", text: "The changed screen was used", when: "When a screen changes" },
      { id: "K9", project: null, path: "Screens", text: "Keyboard operation", when: "When a screen changes" },
    ] : [] });
vi.mock("@/data/checks", async original => ({
  ...await original<object>(),
  useCatalogDrawable: () => true,
  useCheckFolder: (_project: string, under: string) => ({ data: folder(under) }),
  useCatalogCheck: (_project: string, check: string, enabled: boolean) => {
    if (!enabled) return {};
    if (check === "K8") return { isError: true, error: new Error("Check read failed"), refetch: vi.fn() };
    return { data: {
      check: { id: check, project: check === "K9" ? null : "P1", path: check === "K6" || check === "K9" ? "Screens" : "Screens/Phone",
        text: "Nothing runs off a phone's width", when: "When a phone screen changes", pass: "No sideways scroll at 390px",
        how: "self", sourceTasks: ["T4"], revision: 1, catalogRevision: 3 },
      ...(check === "K6" && { replacement: { id: "K7", path: "Screens/Phone" } }),
    } };
  },
}));
vi.mock("@/data/queries", async original => ({
  ...await original<object>(), useProjects: () => [], useWorkspaceInfo: () => "root", useReferenceTask: () => ({}),
}));
import { CheckCatalog } from "@/features/checks/CheckCatalog";
import { tabFromView } from "@/features/inbox/tab-kinds";
import { CheckCatalogButton, CheckSourceMeta } from "@/features/reader/turns/Checklist";
import { useViewStore } from "@/state/view-store";
import { FeedWords, Today } from "@/features/reader/feed-context";

afterEach(() => { cleanup(); useViewStore.setState(useViewStore.getInitialState()); });
const words = ((key: string) => key) as never;

test("the checklist heading opens the list of checks, and a catalog check opens it at that check", async () => {
  const item = { id: "C1", text: "Nothing runs off a phone's width", pass: "No sideways scroll", how: "self" as const, path: "Screens/Phone",
    version: 1, generation: 1, status: "unchecked" as const, ngs: 0, events: [],
    source: { kind: "catalog" as const, check: "K7", project: "P1", revision: 1, catalogRevision: 3 } };
  const client = new QueryClient();
  const { container } = render(<QueryClientProvider client={client}><FeedWords.Provider value={{ reader: words, ui: words, people: words, locale: "en" }}>
    <Today.Provider value={0}>
      <CheckCatalogButton taskId="T9" />
      <dl><CheckSourceMeta item={item} scope={{ task: "T9", project: "P1" }} t={words} /></dl>
    </Today.Provider></FeedWords.Provider></QueryClientProvider>);
  const catalogButton = container.querySelector<HTMLButtonElement>("[data-check-catalog-open]")!;
  expect(catalogButton).not.toBeNull();
  expect(catalogButton.getAttribute("aria-label")).toBe("checkCatalog.open");
  fireEvent.click(catalogButton);
  expect(tabFromView("T9", "task", useViewStore.getState().view)).toMatchObject({ kind: "check-catalog" });

  useViewStore.setState(useViewStore.getInitialState());
  const link = container.querySelector<HTMLButtonElement>("[data-check-source-btn]")!;
  expect(link).not.toBeNull();
  expect(link.textContent).toBe("K7");
  fireEvent.click(link);
  expect(tabFromView("T9", "task", useViewStore.getState().view)).toMatchObject({
    kind: "check-catalog", check: "K7", path: "Screens/Phone", scope: "project",
  });
});

test.each([
  { check: "K7", path: "Screens/Phone" },
  { check: "K6", path: "Screens" },
])("the list opens and focuses the visible row for $check", async view => {
  const { container } = render(<QueryClientProvider client={new QueryClient()}>
    <CheckCatalog task={{ id: "T9", projectId: "P1" }} owner="T9" view={{ ...view, scope: "project" }} />
  </QueryClientProvider>);
  await waitFor(() => expect(container.querySelector('[data-check="K7"] [data-check-detail]')).not.toBeNull());
  expect(container.querySelector('[data-check="K7"] [data-check-detail]')!.textContent).toContain("No sideways scroll at 390px");
  expect(container.querySelector('[data-check="K5"] [data-check-detail]')).toBeNull();
  // The row takes the focus in an effect, after its details are drawn.
  await waitFor(() => expect(document.activeElement).toBe(container.querySelector('[data-check="K7"] button')));
});

test("a failed check read leaves the catalog available at its folder", async () => {
  const { container } = render(<QueryClientProvider client={new QueryClient()}>
    <CheckCatalog task={{ id: "T9", projectId: "P1" }} owner="T9" view={{ check: "K8", path: "Screens", scope: "project" }} />
  </QueryClientProvider>);
  await waitFor(() => expect(container.querySelector("[data-check-catalog] [data-read-failure]")).not.toBeNull());
  const row = await waitFor(() => {
    const button = container.querySelector<HTMLButtonElement>('[data-check="K5"] button');
    expect(button).not.toBeNull();
    return button!;
  });
  row.click();
  await waitFor(() => expect(container.querySelector('[data-check="K5"] [data-check-detail]')).not.toBeNull());
});

test("a global check opens its history even when the catalog is opened from a project", async () => {
  useViewStore.setState({ project: "P1" });
  const { container } = render(<QueryClientProvider client={new QueryClient()}>
    <CheckCatalog task={{ id: "T9", projectId: "P1" }} owner="T9" view={{ check: "K9", path: "Screens", scope: "global" }} />
  </QueryClientProvider>);
  const historyLink = await waitFor(() => {
    const link = container.querySelector<HTMLButtonElement>('[data-check="K9"] [data-check-change-history]');
    expect(link).not.toBeNull();
    return link!;
  });
  historyLink.click();
  expect(useViewStore.getState()).toMatchObject({ project: "P1", changes: { kind: "check", target: "K9" }, beside: null });
});

test("the catalog identifies other registrations at a glance and names every registration among the details", async () => {
  const { container } = render(<QueryClientProvider client={new QueryClient()}>
    <CheckCatalog task={{ id: "T9", projectId: "P1" }} owner="T9" view={{ path: "Screens" }} />
  </QueryClientProvider>);
  const local = await waitFor(() => {
    const row = container.querySelector('[data-check="K5"]');
    expect(row).not.toBeNull();
    return row!;
  });
  expect(container.querySelector('[data-check="K9"] [data-check-registration]')).not.toBeNull();
  expect(local.textContent).not.toContain("P1");
  for (const [check, name] of [["K5", "P1"], ["K9", "checkCatalog.scopeGlobal"]]) {
    fireEvent.click(container.querySelector(`[data-check="${check}"] > button`)!);
    await waitFor(() => expect(container.querySelector(`[data-check="${check}"] [data-check-detail] [data-check-registration]`)?.textContent).toContain(name));
  }
});
