import { act } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { usePhoneTabs } from "@/features/inbox/phone-tabs";
import { openInboxAutomationRun } from "@/features/inbox/state";
import { returnToTasks } from "@/features/inbox/task-face";
import { tabId, type InboxTab } from "@/features/inbox/tab-kinds";
import { useViewStore } from "@/state/view-store";

afterEach(() => {
  vi.unstubAllGlobals();
  history.replaceState(null, "", "/");
  usePhoneTabs.setState(usePhoneTabs.getInitialState());
  useViewStore.setState(useViewStore.getInitialState());
});

const tab = (ref: object) => ({ ...ref, id: tabId(ref as InboxTab), lastUsed: 0 }) as InboxTab;

test("on the phone the next task keeps the shared tabs, and in place of an item shows the tab it was opened from", () => {
  vi.stubGlobal("matchMedia", (media: string) => ({ matches: true, media, addEventListener() {}, removeEventListener() {} }));
  const { turnTo, show } = usePhoneTabs.getState();
  turnTo("T1");
  show("T1", tab({ kind: "app-changes", all: true }));
  show("T1", tab({ kind: "files" }));
  show("T1", tab({ kind: "stats" }));
  show("T1", tab({ kind: "files" }));
  act(() => useViewStore.getState().openTask("T1", { reader: true, pane: "files" }));
  act(() => openInboxAutomationRun("T1", "A1", 5));
  show("T1", tab({ kind: "automation", automationId: "A1", runNumber: 5 }));

  turnTo("T2");
  const { T2 } = usePhoneTabs.getState().tasks;
  expect(T2?.tabs.map(item => item.id)).toEqual(["app-changes", "files", "stats"]);
  expect(T2?.tabs[0]).toMatchObject({ all: true });
  expect(T2?.active.id).toBe("files");

  turnTo("T1");
  expect(usePhoneTabs.getState().tasks.T1?.tabs.map(item => item.id)).toContain("automation:A1");
});

test("coming back to the tasks from another face shows the task, its tab and the list last seen", () => {
  const view = useViewStore.getState();
  act(() => {
    view.setList("other");
    view.openTask("T1", { reader: true, pane: "stats" });
    view.showAutomations({ tab: "list" });
  });
  expect(useViewStore.getState().selected).toBeNull();
  act(() => returnToTasks());
  expect(useViewStore.getState()).toMatchObject({ automations: null, list: "other", selected: "T1", reader: { open: true, pane: "stats" } });
});

test("coming back on the phone shows what was open over the summary, with the summary still under it", () => {
  vi.stubGlobal("matchMedia", (media: string) => ({ matches: true, media, addEventListener() {}, removeEventListener() {} }));
  const view = useViewStore.getState();
  act(() => {
    view.openTask("T1", { reader: true });
    view.setReaderSummary(true);
    view.showFileList("T1", "work");
    view.setView("deliverable:D1");
  });
  const { view: item, filePath, reader: { pane, summary } } = useViewStore.getState();
  expect({ item, filePath, pane, summary }).toEqual({ item: "deliverable:D1", filePath: { taskId: "T1", path: "work" }, pane: "files", summary: true });
  act(() => view.showAutomations({ tab: "list" }));
  expect(useViewStore.getState().selected).toBeNull();
  act(() => returnToTasks());
  expect(useViewStore.getState()).toMatchObject({ automations: null, selected: "T1", view: item, filePath, reader: { open: true, pane, summary } });
});
