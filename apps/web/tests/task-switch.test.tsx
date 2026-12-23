import { act } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { setPhoneTabOpener, usePhoneTabs } from "@/features/inbox/phone-tabs";
import { returnToTasks } from "@/features/inbox/task-face";
import { tabId, type InboxTab } from "@/features/inbox/tab-kinds";
import { useViewStore } from "@/state/view-store";

afterEach(() => {
  history.replaceState(null, "", "/");
  usePhoneTabs.setState(usePhoneTabs.getInitialState());
  useViewStore.setState(useViewStore.getInitialState());
});

const tab = (ref: object) => ({ ...ref, id: tabId(ref as InboxTab), lastUsed: 0 }) as InboxTab;

test("on the phone the next task keeps the shared tabs, and in place of an item shows the tab it was opened from", () => {
  const { turnTo, show } = usePhoneTabs.getState();
  turnTo("T1");
  show("T1", tab({ kind: "app-changes", all: true }));
  show("T1", tab({ kind: "files" }));
  show("T1", tab({ kind: "stats" }));
  setPhoneTabOpener("T1", "files");
  show("T1", tab({ kind: "files" }));
  setPhoneTabOpener("T1", "deliverable:D1");
  show("T1", tab({ kind: "deliverable", deliverableId: "D1" }));

  turnTo("T2");
  const { T2 } = usePhoneTabs.getState().tasks;
  expect(T2?.tabs.map(item => item.id)).toEqual(["app-changes", "files", "stats"]);
  expect(T2?.tabs[0]).toMatchObject({ all: true });
  expect(T2?.active.id).toBe("files");

  turnTo("T1");
  expect(usePhoneTabs.getState().tasks.T1?.tabs.map(item => item.id)).toContain("deliverable:D1");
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
