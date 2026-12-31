import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi, onTestFinished } from "vitest";
import { SettingsBody, SettingsFrame } from "@/features/panels/SettingsFrame";
import { useUrlBootstrap } from "@/state/bootstrap";
import { guardSettingsLeave, openSettings, openSettingsAddress, useDialogStore, type SettingsTab } from "@/state/dialog-store";
import { backInSettings, settingsBehind } from "@/state/history-step";
import { useViewStore } from "@/state/view-store";
import { dto, screenData, TestWorkspace, tree, narrowScreen } from "./fixtures";
import { fakeNavigation, sessionHistory } from "./navigation-fake";

const dialogs = useDialogStore.getState;
beforeEach(() => { sessionHistory(); fakeNavigation(); });
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useDialogStore.setState(useDialogStore.getInitialState(), true);
  useViewStore.setState(useViewStore.getInitialState());
  history.replaceState(null, "", "/");
});

function stand(address = "/") {
  history.replaceState(null, "", address);
  function Host() { useUrlBootstrap(); return null; }
  render(<TestWorkspace data={screenData(tree({ tasks: [dto({ id: "T1" })] }))}><Host /></TestWorkspace>);
}
const shown = (settings: string | null) => waitFor(() => {
  expect(openSettingsAddress()).toBe(settings);
  expect(new URLSearchParams(location.search).get("settings")).toBe(settings);
});
const browserBack = () => act(() => { history.back(); });

test("on a phone, Back goes one page back in the settings, a tab is no step, and closing leaves none of them behind", async () => {
  onTestFinished(narrowScreen(true).restore);
  stand();
  act(() => openSettings("general"));
  await shown("general");
  act(() => dialogs().showSettingsTab("projects"));
  await shown("projects");
  act(() => dialogs().openProject("P100"));
  act(() => dialogs().showProjectTab("models"));
  await shown("P100.models");
  act(backInSettings);
  await shown("projects");
  browserBack();
  await shown(null);

  act(() => openSettings("projects"));
  act(() => dialogs().openProject("P100"));
  await shown("P100");
  act(() => dialogs().closeSettings());
  await shown(null);
  act(() => openSettings("host"));
  await shown("host");
  // The page and one step for the settings: the closed ones are written over.
  expect(history.length).toBe(2);
});

test("a task opened from the settings is a step after them, so Back brings the page back; so does a reload", async () => {
  stand();
  act(() => openSettings("policy"));
  act(() => useViewStore.getState().openTask("T1", { reader: true }));
  await shown(null);
  expect(new URLSearchParams(location.search).get("task")).toBe("T1");
  browserBack();
  await shown("policy");
  cleanup();
  useDialogStore.setState(useDialogStore.getInitialState(), true);
  stand(location.search);
  await shown("policy");
});

test("Back asks before it leaves unsaved changes: kept, the page and its address stay; discarded, it goes back", async () => {
  stand();
  act(() => openSettings("projects"));
  act(() => dialogs().openProject("P100"));
  await shown("P100");
  let discard: (() => void) | undefined;
  const release = guardSettingsLeave("project", leave => { discard = leave; });
  browserBack();
  await waitFor(() => expect(discard).toBeDefined());
  await shown("P100");
  release();
  act(() => discard!());
  await shown("projects");
});

test("a step taken in the list beside the settings is no page of theirs: Back passes it", async () => {
  stand();
  act(() => openSettings("policy"));
  act(() => useViewStore.getState().setList("other"));
  expect(settingsBehind()).toBeNull();
  act(() => dialogs().showSettingsTab("projects"));
  act(() => dialogs().openProject("P100"));
  await shown("P100");
  act(() => useViewStore.getState().setList("inbox"));
  await shown("P100");
  act(backInSettings);
  await shown("projects");
  act(backInSettings);
  await shown(null);
});

test("a page is held where it was read through every change of its height, until the person acts in it", () => {
  let resized = () => {}, room = 1000;
  vi.stubGlobal("ResizeObserver", class { constructor(notify: () => void) { resized = notify; } observe() {} disconnect() { resized = () => {}; } });
  const settings = (page?: SettingsTab) =>
    <TestWorkspace data={screenData(tree({ tasks: [] }))}><SettingsFrame kind="settings"><SettingsBody page={page}>page</SettingsBody></SettingsFrame></TestWorkspace>;
  const { container, rerender } = render(settings());
  const box = container.querySelector<HTMLElement>("[data-settings-face-scroll]")!;
  let top = 0;
  Object.defineProperty(box, "scrollTop", { get: () => top, set: (to: number) => { top = Math.min(to, room); fireEvent.scroll(box); } });
  const resize = (to: number) => act(() => { room = to; if (top > room) box.scrollTop = room; resized(); });
  act(() => openSettings("policy"));
  act(() => { fireEvent.wheel(box); box.scrollTop = 250; });
  act(() => dialogs().showSettingsTab("host"));
  expect(top).toBe(0);
  // The page left stands a moment longer, then this one's content comes in.
  act(() => dialogs().showSettingsTab("policy"));
  expect(top).toBe(250);
  resize(40);
  expect(top).toBe(40);
  resize(200);
  act(() => dialogs().showSettingsTab("host"));
  act(() => dialogs().showSettingsTab("policy"));
  resize(1000);
  expect(top).toBe(250);
  // Pressing a row that opens leaves the page as it stands.
  resize(100);
  fireEvent.pointerDown(box.firstElementChild!);
  resize(1000);
  expect(top).toBe(100);
  // The page on screen stays as it was read while the picked one is waited for.
  rerender(settings("policy"));
  act(() => dialogs().showSettingsTab("host"));
  expect(top).toBe(100);
  rerender(settings("host"));
  expect(top).toBe(0);
});
