import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { startI18n, i18n } from "@alpacawork/i18n";
import { Workbench } from "../src/features/shell/Workbench";
import { ANALYSIS_DESK } from "../src/features/inbox/analysis-desk-address";
import { analysisDeskLayout, deskLayout } from "../src/features/inbox/desk-preferences";
import { defaultAnalysisLayout, defaultLayout, emptyTabs, shownAt, tabsAt } from "../src/features/inbox/desk-layout";
import { deskModel, moveDeskTab, useDeskTabs } from "../src/features/inbox/desk-tabs";
import { useInboxStore } from "../src/features/inbox/state";
import { useViewStore } from "../src/state/view-store";
import { useConversation } from "../src/features/coordinator/coordinator";
import { queryClient } from "../src/data/query-client";
import { dto, historyFixture, homeFixture, screenData, TestWorkspace, tree } from "./fixtures";

vi.mock("../src/features/analysis/lazy", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/features/analysis/lazy")>();
  return { ...actual, LazyAnalysisView: () => null };
});

beforeAll(() => startI18n());
beforeEach(async () => {
  await i18n.changeLanguage("en");
  localStorage.removeItem("alpacawork.navigation.v2");
  queryClient.clear();
  deskLayout.set(defaultLayout());
  analysisDeskLayout.set(defaultAnalysisLayout());
  const analysis = deskModel(ANALYSIS_DESK).store;
  analysis.setState(analysis.getInitialState());
  useDeskTabs.setState(useDeskTabs.getInitialState());
  useViewStore.setState(useViewStore.getInitialState());
  useInboxStore.setState(useInboxStore.getInitialState());
  useConversation.setState(useConversation.getInitialState());
  history.replaceState(null, "", "/");
});
afterEach(() => { cleanup(); queryClient.clear(); vi.restoreAllMocks(); });

const overview = (task: string) => `/?face=analysis&task=${task}&agent=1`;
const data = () => screenData(tree({
  tasks: [
    dto({ id: "T1", title: "First task", body: "Task context for the first task", files: [{ name: "work/steps.md", size: 8, revision: "r1", at: "2026-09-24T09:00:00Z" }] }),
    dto({ id: "T2", title: "Second task", body: "Task context for the second task" }),
  ],
  history: {
    T1: historyFixture([{ id: "L1", kind: "report", title: "First report", summary: "First body" }]),
    T2: historyFixture([{ id: "L2", kind: "report", title: "Second report", summary: "Second body" }]),
  },
  home: homeFixture([{ taskId: "T1", section: "doing" }, { taskId: "T2", section: "doing" }]),
}));

test("a task opened from analysis shows History without a menu, and Overview opens and updates one shared tab", async () => {
  history.replaceState(null, "", overview("T1"));
  const view = render(<TestWorkspace data={data()}><Workbench /></TestWorkspace>);
  const tab = (id: string) => view.container.querySelector<HTMLElement>(`[data-desk-tab="${id}"]`);
  const selected = (id: string) => tab(id)?.querySelector('[role="tab"]')?.getAttribute("aria-selected");
  await waitFor(() => expect(tab("task:T1")).toBeTruthy());
  expect(selected("task:T1")).toBe("true");
  expect(view.container.querySelector("[data-reader-entries]")).toBeNull();
  const button = await waitFor(() => {
    const found = view.container.querySelector<HTMLButtonElement>("[data-desk-slot] [data-reader-overview-button]");
    expect(found).toBeTruthy();
    return found!;
  });

  fireEvent.click(button);
  await waitFor(() => expect(selected("task-overview")).toBe("true"));
  expect(tab("task-overview")?.textContent).toContain("T1 · Overview");
  expect(view.container.querySelector('[data-desk-slot] [data-widget-right] [data-inbox-widget="context"]')).toBeTruthy();
  expect(view.container.querySelectorAll('[data-desk-tab="task-overview"]')).toHaveLength(1);
  expect(view.container.querySelector("[data-reader-overview-button]")).toBeNull();

  act(() => useViewStore.getState().openTask("T2", { reader: true }));
  await waitFor(() => expect(selected("task:T2")).toBe("true"));
  expect(tab("task:T1")).toBeTruthy();
  expect(tab("task:T2")).toBeTruthy();
  expect(selected("task:T1")).toBe("false");

  const secondButton = await waitFor(() => {
    const found = view.container.querySelector<HTMLButtonElement>("[data-desk-slot] [data-reader-overview-button]");
    expect(found).toBeTruthy();
    return found!;
  });
  fireEvent.click(secondButton);
  await waitFor(() => expect(selected("task-overview")).toBe("true"));
  expect(view.container.querySelectorAll('[data-desk-tab="task-overview"]')).toHaveLength(1);
  expect(tab("task-overview")?.textContent).toContain("T2 · Overview");
  expect(new URL(location.href).searchParams.get("summary")).toBe("1");
  expect(new URL(location.href).searchParams.get("task")).toBe("T2");
});

test("Overview cards open shared Context and Files tabs with the task's data", async () => {
  history.replaceState(null, "", overview("T1"));
  const view = render(<TestWorkspace data={data()}><Workbench /></TestWorkspace>);
  const selected = (id: string) => view.container.querySelector(`[data-desk-tab="${id}"] [role="tab"]`)?.getAttribute("aria-selected");
  const button = await waitFor(() => {
    const found = view.container.querySelector<HTMLButtonElement>("[data-desk-slot] [data-reader-overview-button]");
    expect(found).toBeTruthy();
    return found!;
  });
  fireEvent.click(button);
  const contextWidget = await waitFor(() => {
    const found = view.container.querySelector<HTMLElement>('[data-desk-slot] [data-widget-right] [data-inbox-widget="context"]');
    expect(found).toBeTruthy();
    return found!;
  });
  fireEvent.click(contextWidget);
  await waitFor(() => expect(selected("context:T1")).toBe("true"));
  await waitFor(() => expect(view.container.querySelector("[data-task-about]")?.textContent).toContain("Task context for the first task"));

  fireEvent.click(view.container.querySelector('[data-desk-tab="task-overview"] [role="tab"]')!);
  await waitFor(() => expect(selected("task-overview")).toBe("true"));
  const files = await waitFor(() => {
    const found = view.container.querySelector<HTMLElement>('[data-desk-slot] [data-widget-right] [data-inbox-widget="files"]');
    expect(found).toBeTruthy();
    return found!;
  });
  fireEvent.click(files);
  await waitFor(() => expect(selected("files:T1")).toBe("true"));
  await waitFor(() => expect(view.container.querySelector("[data-widget-page='files'] [data-file-row='work/steps.md']")).toBeTruthy());
});

test("split History and Overview of the same task hide the duplicate Overview button, and closing Overview restores History", async () => {
  history.replaceState(null, "", overview("T1"));
  const view = render(<TestWorkspace data={data()}><Workbench /></TestWorkspace>);
  const selected = (id: string) => view.container.querySelector(`[data-desk-tab="${id}"] [role="tab"]`)?.getAttribute("aria-selected");
  const button = await waitFor(() => {
    const found = view.container.querySelector<HTMLButtonElement>("[data-desk-slot] [data-reader-overview-button]");
    expect(found).toBeTruthy();
    return found!;
  });
  fireEvent.click(button);
  await waitFor(() => expect(selected("task-overview")).toBe("true"));
  const { store } = deskModel(ANALYSIS_DESK);
  act(() => {
    const tabs = store.getState().tasks[ANALYSIS_DESK] ?? emptyTabs;
    expect(tabsAt(analysisDeskLayout.get(), tabs, "right.top").map(entry => entry.id)).toContain("task-overview");
    moveDeskTab(ANALYSIS_DESK, "task-overview", { column: "right", split: "bottom" });
  });
  await waitFor(() => expect(view.container.querySelector('[data-desk-slot="right.bottom"] [data-desk-tab="task-overview"]')).toBeTruthy());
  fireEvent.click(view.container.querySelector('[data-desk-slot="right.top"] [data-desk-tab="task:T1"] [role="tab"]')!);
  await waitFor(() => expect(selected("task:T1")).toBe("true"));
  expect(view.container.querySelector('[data-desk-slot="right.bottom"] [data-desk-tab="task-overview"]')).toBeTruthy();
  expect(view.container.querySelector("[data-reader-overview-button]")).toBeNull();

  fireEvent.click(view.container.querySelector('[data-desk-slot="right.bottom"] [data-inbox-tab-close]')!);
  await waitFor(() => expect(view.container.querySelector('[data-desk-tab="task-overview"]')).toBeNull());
  await waitFor(() => expect(view.container.querySelector("[data-reader-overview-button]")).toBeTruthy());
  expect(shownAt(analysisDeskLayout.get(), store.getState().tasks[ANALYSIS_DESK]!, "right.top")?.id).toBe("task:T1");
});
