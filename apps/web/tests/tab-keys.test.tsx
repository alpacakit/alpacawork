import { startI18n } from "@alpacawork/i18n";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { useConversation } from "@/features/coordinator/coordinator";
import { useGlobalShortcuts } from "@/features/chrome/use-shortcuts";
import { deskModel, moveDeskTab, openDeskTab, useDeskPlacement } from "@/features/inbox/desk-tabs";
import { drawnDesk, emptyTabs, shownAt, slots } from "@/features/inbox/desk-layout";
import { ItemTab } from "@/features/inbox/TaskTabs";
import { usePhoneTabs } from "@/features/inbox/phone-tabs";
import { HtmlFrame } from "@/features/reader/files/HtmlFrame";
import { useUrlBootstrap } from "@/state/bootstrap";
import { useDialogStore } from "@/state/dialog-store";
import { screenNavigation, useViewStore } from "@/state/view-store";
import { dto, narrowScreen, screenData, TestWorkspace, tree } from "./fixtures";

beforeAll(() => startI18n());
beforeEach(() => history.replaceState(null, "", "/?task=T1"));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  const { store, preferences } = deskModel("T1");
  store.setState(store.getInitialState(), true);
  preferences.remove();
  useDialogStore.setState(useDialogStore.getInitialState());
  usePhoneTabs.setState(usePhoneTabs.getInitialState(), true);
  useConversation.setState({ open: false, expanded: false });
  useViewStore.setState(useViewStore.getInitialState());
});

function stand() {
  function Host() {
    useUrlBootstrap();
    useDeskPlacement("T1", false);
    useGlobalShortcuts();
    return <>
      {slots.map(at => <div key={at} data-desk-slot={at}><button data-testid={at} /></div>)}
      <div data-desk-slot="right.top"><HtmlFrame url="/page.html" name="page" fill /></div>
      <input data-testid="outside" />
    </>;
  }
  return render(<TestWorkspace data={screenData(tree({ tasks: [dto({ id: "T1" })] }))}><Host /></TestWorkspace>);
}
function shown() {
  const { store, preferences } = deskModel("T1");
  const { layout, tabs } = drawnDesk(preferences.get(), store.getState().tasks.T1 ?? emptyTabs, false);
  return Object.fromEntries(slots.flatMap(at => { const id = shownAt(layout, tabs, at)?.id; return id ? [[at, id]] : []; }));
}
const open = (path: string, from?: "center.top" | "right.top") => act(() => openDeskTab("T1", { kind: "file", path }, { from }));
/** Opens a file and puts it in the left pane, as the person does by dragging its tab. */
const openLeft = (path: string) => { open(path); act(() => moveDeskTab("T1", `file:${path}`, { at: "center.top" })); };
const ids = () => deskModel("T1").store.getState().tasks.T1!.open.map(tab => tab.id);
/** False when the page took the key. */
const press = (key: string, more: KeyboardEventInit = {}, at: Element = document.body) => {
  let left = true;
  act(() => { left = fireEvent.keyDown(at, { key, metaKey: true, ...more }); });
  return left;
};

test("⌘W closes the tab just opened, then leaves History and the window's own key alone", () => {
  const { getByTestId } = stand();
  act(() => getByTestId("center.top").focus());
  open("a.md", "center.top");
  const [opened] = ids().filter(id => id !== "history");
  expect(Object.values(shown())).toContain(opened);
  expect(press("w")).toBe(false);
  expect(ids()).not.toContain(opened);
  expect(Object.values(shown())).toContain("history");
  expect(press("w")).toBe(true);
});

test("⌘W closes the tab of the pane the person went to, not the newest one", () => {
  const { getByTestId } = stand();
  open("a.md", "center.top");
  openLeft("b.md");
  expect(shown()).toEqual({ "center.top": "file:b.md", "right.top": "file:a.md" });
  act(() => getByTestId("right.top").focus());
  press("w");
  expect(ids()).not.toContain("file:a.md");
  expect(ids()).toContain("file:b.md");
});

test("a held ⌘W, one over a dialog, or one with Shift or Option closes no tab", () => {
  stand();
  open("a.md");
  const before = ids();
  expect(press("w", { repeat: true })).toBe(false);
  expect(press("w", { shiftKey: true })).toBe(true);
  expect(press("w", { altKey: true })).toBe(true);
  useDialogStore.setState({ dialog: { kind: "diagnostics" } });
  expect(press("w")).toBe(false);
  expect(ids()).toEqual(before);
});

test("⌘[ and ⌘] go back and forward, from an input too, once for a held key", () => {
  const back = vi.spyOn(history, "back").mockImplementation(() => {}), forward = vi.spyOn(history, "forward").mockImplementation(() => {});
  const { getByTestId } = stand();
  expect(press("[", {}, getByTestId("outside"))).toBe(false);
  expect(press("[", { repeat: true })).toBe(false);
  expect(back).toHaveBeenCalledTimes(1);
  expect(press("]", { metaKey: false, ctrlKey: true })).toBe(false);
  expect(forward).toHaveBeenCalledTimes(1);
  expect(press("[", { metaKey: false })).toBe(true);
  expect(back).toHaveBeenCalledTimes(1);
});

test("a key an HTML page passes on works only while the person is in that page", () => {
  const { container, getByTestId } = stand();
  open("a.md", "center.top");
  openLeft("b.md");
  expect(shown()).toEqual({ "center.top": "file:b.md", "right.top": "file:a.md" });
  const count = ids().length;
  const frame = container.querySelector("iframe")!;
  const pass = (shortcut = { key: "w", metaKey: true, ctrlKey: false, repeat: false }) => act(() => {
    dispatchEvent(new MessageEvent("message", { source: frame.contentWindow, data: { alpacaworkFrame: 1, shortcut } }));
  });
  const heard = vi.fn();
  frame.addEventListener("keydown", heard);
  act(() => getByTestId("outside").focus());
  pass();
  expect(ids()).toHaveLength(count);
  act(() => frame.focus());
  // A key that acts on the task by itself is not the page's to press.
  pass({ key: "h", metaKey: false, ctrlKey: false, repeat: false });
  pass({ key: "Enter", metaKey: true, ctrlKey: false, repeat: false });
  expect(heard).not.toHaveBeenCalled();
  pass();
  // The frame stands in the right pane, whose tab is not the newest.
  expect(ids()).not.toContain("file:a.md");
  expect(ids()).toContain("file:b.md");
});

test("of the tabs two panes show, only the one ⌘W closes names the key", () => {
  vi.stubGlobal("alpacaworkDesktop", {});
  const { getByTestId } = stand();
  act(() => getByTestId("center.top").focus());
  open("a.md", "center.top"); openLeft("b.md");
  const at = shown();
  const tabs = render(<>{(["center.top", "right.top"] as const).map(slot =>
    <ItemTab key={slot} kind="file" icon="file" name={slot} desktopId={at[slot]!} active onPick={() => {}} onClose={() => {}} />)}</>);
  const named = () => [...tabs.container.querySelectorAll("[data-inbox-tab-close]")].map(close => {
    fireEvent.pointerEnter(close);
    return !!close.getAttribute("data-inbox-tip-key");
  });
  act(() => getByTestId("center.top").focus());
  const first = named();
  act(() => getByTestId("right.top").focus());
  expect([first, named()]).toEqual([[true, false], [false, true]]);
});

test("⌘D takes the front tab to the other column and back, and ⌘⇧D below the others and back", () => {
  const { getByTestId } = stand();
  act(() => getByTestId("center.top").focus());
  open("a.md", "center.top");
  press("d");
  const beside = shown();
  press("d");
  expect([beside, shown()]).toEqual([{ "center.top": "file:a.md" }, { "center.top": "history", "right.top": "file:a.md" }]);
  press("d");
  press("D", { shiftKey: true });
  const split = shown();
  press("D", { shiftKey: true });
  expect([split, shown()]).toEqual([{ "center.top": "history", "center.bottom": "file:a.md" }, { "center.top": "file:a.md" }]);
});

test("⌘⇧] and ⌘⇧[ go through the tabs of every pane in view, and round again", () => {
  const { getByTestId } = stand();
  open("a.md", "center.top"); openLeft("b.md");
  act(() => getByTestId("center.top").focus());
  const front = () => { press("{", { shiftKey: true }); return ids().map(id => deskModel("T1").store.getState().tasks.T1!.open.find(tab => tab.id === id)!).sort((a, b) => b.lastUsed - a.lastUsed)[0]!.id; };
  const seen = [front(), front(), front()];
  expect(new Set(seen)).toEqual(new Set(["history", "file:a.md", "file:b.md"]));
  press("}", { shiftKey: true });
  expect(front()).toBe(seen[2]);
});

test("the keys that arrange tabs leave them under a dialog, held down, or with Option", () => {
  stand();
  open("a.md");
  const before = shown();
  press("d", { repeat: true });
  expect(press("d", { altKey: true })).toBe(true);
  useDialogStore.setState({ dialog: { kind: "diagnostics" } });
  expect(press("d")).toBe(false);
  useDialogStore.setState({ dialog: null });
  expect(shown()).toEqual(before);
});

test("⌘J opens the conversation and folds it, from an input too; on a Mac, Ctrl+J is left to the text", () => {
  const { getByTestId } = stand();
  expect(press("j", {}, getByTestId("outside"))).toBe(false);
  expect(useConversation.getState().expanded).toBe(true);
  press("j");
  expect(useConversation.getState().expanded).toBe(false);
  press("j", { shiftKey: true });
  expect(useConversation.getState().expanded).toBe(true);
  vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  expect(press("j", { metaKey: false, ctrlKey: true })).toBe(true);
  expect(useConversation.getState().expanded).toBe(true);
});

test("the keys that arrange tabs reach the screen from an HTML page", () => {
  const { container, getByTestId } = stand();
  act(() => getByTestId("center.top").focus());
  open("a.md", "center.top");
  const frame = container.querySelector("iframe")!;
  act(() => frame.focus());
  act(() => { dispatchEvent(new MessageEvent("message", { source: frame.contentWindow,
    data: { alpacaworkFrame: 1, shortcut: { key: "d", metaKey: true, ctrlKey: false, shiftKey: false, repeat: false } } })); });
  expect(shown()).toEqual({ "center.top": "file:a.md" });
});

test("⌘W on a narrow window closes the tab its panel shows", async () => {
  narrowScreen(true);
  stand();
  act(() => useViewStore.getState().setReaderPane("files"));
  const tab = { kind: "files", id: "files", lastUsed: 1 } as const;
  act(() => usePhoneTabs.getState().show("T1", tab));
  expect(screenNavigation().pane).toBe("files");
  // The unfolded conversation covers the panel; its input alone does not.
  act(() => useConversation.setState({ open: true, expanded: true }));
  expect(press("w")).toBe(false);
  expect(usePhoneTabs.getState().tasks.T1).toBeDefined();
  act(() => useConversation.setState({ expanded: false }));
  expect(press("w")).toBe(false);
  expect(usePhoneTabs.getState().tasks.T1).toBeUndefined();
  await waitFor(() => expect(screenNavigation().pane).toBe("task"));
  expect(press("w")).toBe(true);
});
