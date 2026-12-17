import { beforeAll,beforeEach,afterEach,test,expect,vi } from "vitest";
import { act,cleanup,render,screen,fireEvent,waitFor,within } from "@testing-library/react";
import { startI18n } from "@alpacawork/i18n";
import { Workbench } from "../src/features/shell/Workbench";
import { useDialogStore } from "../src/state/dialog-store";
import { useViewStore } from "../src/state/view-store";
import { useConversation } from "../src/features/coordinator/coordinator";
import { navigate } from "../src/lib/history";
import { useConnection } from "../src/data/connection";
import { queryClient } from "../src/data/query-client";
import { TestWorkspace,homeFixture,narrowScreen,pointerCanHover,screenData,tree,dto } from "./fixtures";

// Exercise the shared workbench across the desktop columns and phone sheet.
beforeAll(() => startI18n());
beforeEach(() => {
  queryClient.clear();
  useConnection.setState({ offline: false });
  useDialogStore.setState({ dialog: null });
  useConversation.setState(useConversation.getInitialState());
  useViewStore.setState(useViewStore.getInitialState());
  history.replaceState(null, "", "/");
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
/** T1 at work with its child T11: a row of the list's Working, which is never folded. */
const data = () => screenData(tree({ tasks: [dto({ hash: "a".repeat(64), body: "Body h0\n" }), dto({ id: "T11", parentId: "T1", title: "Child one" })],
  home: homeFixture([{ taskId: "T1", section: "doing", summary: { done: 0, total: 1 } }]) }));
/**
 * These component checks set up a local view first; restore it after the URL bootstrap mounts, as one change of the
 * screen (the URL then says it too).
 */
const mount = (workspace = data()) => {
  const view = useViewStore.getState();
  const dialog = useDialogStore.getState().dialog;
  const rendered = render(<TestWorkspace data={workspace}><Workbench /></TestWorkspace>);
  act(() => { navigate(() => useViewStore.setState({ ...view, navigationReady: true })); useDialogStore.setState({ dialog }); });
  return rendered;
};
const reader = () => screen.getByRole("complementary", { name: "Full text of the task" });
/** The phone's details stand folded: a section's rows show once it is unfolded. */
async function unfold(section: string) {
  const head = () => reader().querySelector<HTMLElement>(`[data-inbox-widget="${section}"] [data-widget-fold-head]`);
  await waitFor(() => expect(head()).toBeTruthy());
  fireEvent.click(head()!);
}

test("the C title key on a list row opens nothing: the screen makes no Task, even under a task with a responsible", () => {
  const responsible = { id: "P1", taskId: "T1", agentId: "A1", profileKey: "codex", responsible: true,
    active: true, revision: 1, startedAt: "2026-09-24T09:00:00Z", endedAt: null, headRunId: null,
    runtime: { displayState: "idle" as const, reason: null, sourceRunIds: [], runningCount: 0, queuedCount: 0,
      since: null } };
  useViewStore.getState().openReader("T1");
  mount(screenData(tree({ tasks: [dto({ hash: "a".repeat(64), body: "Body h0\n" }), dto({ id: "T11", parentId: "T1", title: "Child one" })],
    placements: [responsible], home: homeFixture([{ taskId: "T1", section: "doing", summary: { done: 0, total: 1 } }]) })));
  fireEvent.keyDown(document.querySelector('[data-read="T1"]')!, { key: "c" });
  expect(useDialogStore.getState().dialog).toBeNull();
});

const twoTasks = () => screenData(tree({ tasks: [dto({ hash: "a".repeat(64), body: "Body one\n" }), dto({ id: "T2", title: "Task two", hash: "b".repeat(64), body: "Body two\n" })],
  home: homeFixture(["T1", "T2"].map((taskId) => ({ taskId, section: "doing" as const }))) }));
const title = (id: string) => document.querySelector<HTMLElement>(`[data-read="${id}"]`)!;

test("the reader's title is read, not edited: its whole row is the heading, and T on a card opens nothing", () => {
  mount(twoTasks());
  act(() => useViewStore.getState().openTask("T2", { reader: true }));
  const heading = within(reader()).getByRole("heading", { level: 2 });
  expect(heading.textContent).toBe("Task two");
  expect(heading.parentElement!.querySelector("button")).toBeNull();
  fireEvent.keyDown(title("T2"), { key: "t" });
  expect(useDialogStore.getState().dialog).toBeNull();
});

test("the path in the full text's header follows the ancestor and offers a return", () => {
  pointerCanHover();
  useViewStore.getState().openTask("T11", { reader: true });
  mount();
  fireEvent.click(within(within(reader()).getByRole("navigation")).getByRole("button", { name: /Task one$/ }));
  expect(useViewStore.getState()).toMatchObject({ reader: { open: true }, selected: "T1" });
  expect(useDialogStore.getState().dialog).toBeNull();
  // Following the ancestor is a step of the reader: its one Back goes back to the task it was followed from.
  expect(within(reader()).getByRole("button", { name: "Back" })).toBeTruthy();
  expect(history.state.behind).toMatchObject({ task: "T11", pane: "task" });
});

test("a work file can be opened from the right column with just one deliverable", async () => {
  useViewStore.getState().openReader("T1");
  const at = "2026-09-24T09:00:00Z";
  mount(screenData(tree({
    tasks: [dto({ hash: "a".repeat(64), files: [
      { name: "report.md", size: 8, revision: "r", at },
      { name: "work/log.txt", size: 8, revision: "w", at },
    ] })],
    home: homeFixture([{ taskId: "T1", section: "doing" }]),
  })));

  const strip = await screen.findByRole("button", { name: "Deliverables 1" });
  expect(strip.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(strip);
  expect(strip.getAttribute("aria-expanded")).toBe("true");
  const artifacts = within(await screen.findByRole("region", { name: "Deliverables" }));
  fireEvent.click(artifacts.getByRole("button", { name: "1 more" }));
  fireEvent.click(artifacts.getByRole("button", { name: /^Work files\s*1$/ }));
  fireEvent.click(artifacts.getByRole("button", { name: /^log\.txt/ }));

  expect(screen.getByRole("tab", { name: "log.txt", selected: true })).toBeTruthy();
  expect(new URLSearchParams(location.search).get("view")).toBe("T1/work/log.txt");
});

test("the right column offers Files when a task has work files and no deliverable", async () => {
  // The column stands as a strip here; hovering it opens the cards and the entry they end with.
  pointerCanHover();
  useViewStore.getState().openReader("T1");
  mount(screenData(tree({
    tasks: [dto({ hash: "a".repeat(64), files: [
      { name: "work/notes.md", size: 8, revision: "w", at: "2026-09-24T09:00:00Z" },
      { name: "work/log.txt", size: 8, revision: "w", at: "2026-09-24T09:00:00Z" },
    ] })],
    home: homeFixture([{ taskId: "T1", section: "doing" }]),
  })));

  // No deliverable card: the only way to the files is the entry that stands in its place.
  expect(screen.queryByRole("button", { name: /^Deliverables/ })).toBeNull();
  fireEvent.pointerOver(document.querySelector("[data-inbox-right-strip]")!, { pointerType: "mouse" });
  fireEvent.click(await screen.findByRole("button", { name: "Files" }));

  // Files opens as an ordinary center tab: selected beside History, and its row carries the chosen mark.
  expect(useViewStore.getState().reader).toMatchObject({ open: true, pane: "files" });
  expect(new URLSearchParams(location.search).get("tab")).toBe("files");
  expect(screen.getByRole("tab", { name: "Files", selected: true })).toBeTruthy();
  expect(screen.getByRole("tab", { name: "History", selected: false })).toBeTruthy();
  expect(document.querySelector('[data-inbox-widget="files"][data-active]')).toBeTruthy();
  // The tab's body is the center's content, as History is, so the reader's own button styles apply inside it too.
  await waitFor(() => expect(document.querySelector('[data-inbox-center] [data-widget-page="files"]')).toBeTruthy());

  // Escape returns from the tab to History once the pointer has left the column's temporary opening.
  fireEvent.pointerLeave(document.querySelector("[data-inbox-right]")!, { pointerType: "mouse" });
  await waitFor(() => expect(document.querySelector("[data-inbox-right]")!.getAttribute("data-inbox-right")).toBe("closed"));
  fireEvent.keyDown(document, { key: "Escape" });
  expect(useViewStore.getState().reader).toMatchObject({ open: true, pane: "task" });
  expect(new URLSearchParams(location.search).get("tab")).toBeNull();
});

test("the phone opens details over the list, lets the reader reach files and restores title focus on close", async () => {
  const narrow = narrowScreen(true);
  try {
    useViewStore.getState().openReader("T1");
    mount(screenData(tree({ tasks: [dto({ hash: "a".repeat(64), body: "Body h0\n",
      files: [{ name: "notes.md", size: 8, revision: "r", at: "2026-09-24T09:00:00Z" }] })],
      home: homeFixture([{ taskId: "T1", section: "doing" }]) })));
    expect(title("T1")).toBeTruthy();
    expect(reader().dataset.readerMode).toBe("sheet");
    // The sheet's tab row leads to the task's details, whose rows open its files beside History.
    fireEvent.click(within(reader()).getByRole("button", { name: "Overview" }));
    await unfold("artifacts");
    fireEvent.click(await within(reader()).findByRole("button", { name: /^notes\.md/ }));
    expect(new URLSearchParams(location.search).get("view")).toBe("T1/notes.md");
    expect(within(reader()).getByRole("tab", { name: "notes.md" }).getAttribute("aria-selected")).toBe("true");
    // The tab row leads back to History, so the sheet's head offers no Back for a step inside the task.
    expect(within(reader()).queryByRole("button", { name: "Back" })).toBeNull();
    // Escape dismisses only the opened item, keeping the phone sheet open and returning focus to the active tab.
    fireEvent.keyDown(document, { key: "Escape" });
    expect(new URLSearchParams(location.search).get("view")).toBeNull();
    expect(useViewStore.getState().reader.open).toBe(true);
    await waitFor(() => expect(document.activeElement).toBe(within(reader()).getByRole("button", { name: "History" })));
    // Closing an opened item via its tab × restores focus to the active tab.
    fireEvent.click(within(reader()).getByRole("button", { name: "Overview" }));
    fireEvent.click(await within(reader()).findByRole("button", { name: /^notes\.md/ }));
    expect(new URLSearchParams(location.search).get("view")).toBe("T1/notes.md");
    const closeTab = within(reader()).getByRole("button", { name: "Close notes.md" });
    closeTab.focus();
    fireEvent.click(closeTab);
    expect(new URLSearchParams(location.search).get("view")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(within(reader()).getByRole("button", { name: "History" })));
    fireEvent.click(within(reader()).getByRole("button", { name: "Close details" }));
    await waitFor(() => expect(document.activeElement).toBe(title("T1")));
  } finally { narrow.restore(); }
});

test("the phone's sheet offers Back after following to another task", () => {
  const narrow = narrowScreen(true);
  try {
    useViewStore.getState().openTask("T11", { reader: true });
    mount();
    fireEvent.click(within(within(reader()).getByRole("navigation")).getByRole("button", { name: /Task one$/ }));
    expect(useViewStore.getState().selected).toBe("T1");
    expect(within(reader()).getByRole("button", { name: "Back" })).toBeTruthy();
  } finally { narrow.restore(); }
});

test("Escape inside search leaves the current task open", () => {
  const { container } = mount();
  act(() => useViewStore.getState().openTask("T1", { reader: true }));
  fireEvent.click(container.querySelector("[data-search-toggle]")!);
  const input = container.querySelector<HTMLInputElement>("[data-search-input]")!;
  fireEvent.change(input, { target: { value: "pending" } });
  fireEvent.keyDown(input, { key: "Escape" });
  expect(container.querySelector("[data-search-input]")).toBeNull();
  expect(useViewStore.getState().selected).toBe("T1");
  expect(reader()).toBeTruthy();
});

test("phone Escape yields to an open coordinator over a file and returns Context/Stats to History without closing the sheet", async () => {
  const narrow = narrowScreen(true);
  try {
    useViewStore.getState().openReader("T1");
    mount(screenData(tree({ tasks: [dto({ hash: "a".repeat(64), body: "Body h0\n",
      files: [{ name: "notes.md", size: 8, revision: "r", at: "2026-09-24T09:00:00Z" }] })],
      home: homeFixture([{ taskId: "T1", section: "doing" }]) })));
    // Open a file tab on phone, then open the coordinator sheet over it.
    fireEvent.click(within(reader()).getByRole("button", { name: "Overview" }));
    await unfold("artifacts");
    fireEvent.click(await within(reader()).findByRole("button", { name: /^notes\.md/ }));
    expect(new URLSearchParams(location.search).get("view")).toBe("T1/notes.md");
    act(() => { useConversation.setState({ open: true, expanded: true }); });
    // First Escape folds the coordinator sheet while keeping the file tab open underneath.
    fireEvent.keyDown(document, { key: "Escape" });
    expect(useConversation.getState().expanded).toBe(false);
    expect(new URLSearchParams(location.search).get("view")).toBe("T1/notes.md");
    // Second Escape closes the folded coordinator bar, still keeping the file tab open.
    fireEvent.keyDown(document, { key: "Escape" });
    expect(useConversation.getState().open).toBe(false);
    expect(new URLSearchParams(location.search).get("view")).toBe("T1/notes.md");
    // Third Escape returns from the file tab to History without closing the phone sheet.
    fireEvent.keyDown(document, { key: "Escape" });
    expect(new URLSearchParams(location.search).get("view")).toBeNull();
    expect(useViewStore.getState().reader).toMatchObject({ open: true, pane: "task" });
    // Context and Stats tabs also return to History on Escape instead of closing the phone sheet.
    for (const pane of ["about", "stats"] as const) {
      act(() => useViewStore.getState().setReaderPane(pane));
      expect(useViewStore.getState().reader).toMatchObject({ open: true, pane });
      fireEvent.keyDown(document, { key: "Escape" });
      expect(useViewStore.getState().reader).toMatchObject({ open: true, pane: "task" });
    }
  } finally { narrow.restore(); }
});

test("closing a desktop item tab via × restores focus to the active tab", async () => {
  useViewStore.getState().openReader("T1");
  mount(screenData(tree({ tasks: [dto({ hash: "a".repeat(64), body: "Body h0\n",
    files: [{ name: "notes.md", size: 8, revision: "r", at: "2026-09-24T09:00:00Z" }] })],
    home: homeFixture([{ taskId: "T1", section: "doing" }]) })));
  act(() => useViewStore.getState().setView("T1/notes.md", "task"));
  const closeTab = await screen.findByRole("button", { name: "Close notes.md" });
  closeTab.focus();
  fireEvent.click(closeTab);
  expect(new URLSearchParams(location.search).get("view")).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("tab", { name: "History" })));
});

test("desktop coordinator preserves the input element across expand and fold inside the left column", () => {
  const { container } = mount();
  const left = container.querySelector<HTMLElement>("[data-inbox-left]")!;
  const card = left.querySelector<HTMLElement>("[data-coordinator-card]")!;
  expect(card).toBeTruthy();
  expect(left.querySelector("[data-coordinator-fold-area]")).toBeTruthy();

  act(() => { useConversation.setState({ open: true, expanded: false }); });
  const input = card.querySelector<HTMLElement>("[data-one-input-area]")!;
  expect(input).toBeTruthy();

  act(() => { useConversation.setState({ expanded: true }); });
  const panel = left.querySelector<HTMLElement>("[data-coordinator-panel]")!;
  expect(panel).toBeTruthy();
  expect(panel.querySelector("[data-inbox-chat-edge]")).toBeTruthy();
  expect(left.querySelector("[data-coordinator-card] [data-one-input-area]")).toBe(input);

  act(() => { useConversation.setState({ expanded: false }); });
  expect(left.querySelector("[data-coordinator-card] [data-one-input-area]")).toBe(input);
});

test("reopening a maximized desktop conversation keeps the button in its Restore state even during an opening scale transform", async () => {
  // Simulate laid-out geometry: stage is 780px tall; panel grows to 780px when maximized and starts opening scaled to 0.98.
  const heightProto = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
  const rectProto = HTMLElement.prototype.getBoundingClientRect;
  const stageHeight = 780;
  let panelHeight = 549;
  let openingScale = 1;
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get() {
      if (this.hasAttribute("data-inbox-left-stage")) return stageHeight;
      if (this.hasAttribute("data-coordinator-panel")) return panelHeight;
      return heightProto?.get?.call(this) ?? 0;
    },
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute("data-inbox-left-stage")) return new DOMRect(0, 0, 528, stageHeight);
    if (this.hasAttribute("data-coordinator-panel")) return new DOMRect(0, 0, 528, Math.round(panelHeight * openingScale));
    return rectProto.call(this);
  });
  try {
    mount();
    act(() => { useConversation.setState({ open: true, expanded: true }); });
    const maximizeButton = screen.getByRole("button", { name: "Maximize the conversation" });
    expect(maximizeButton.getAttribute("aria-pressed")).toBe("false");

    panelHeight = stageHeight;
    fireEvent.click(maximizeButton);
    expect(screen.getByRole("button", { name: "Restore the conversation size" }).getAttribute("aria-pressed")).toBe("true");

    act(() => { useConversation.setState({ expanded: false }); });
    await waitFor(() => expect(document.querySelector("[data-coordinator-panel]")).toBeNull());

    // Reopen while the panel is mid-arise (0.98 visual scale, 780px laid-out height).
    openingScale = 0.98;
    act(() => { useConversation.setState({ expanded: true }); });
    expect(screen.getByRole("button", { name: "Restore the conversation size" }).getAttribute("aria-pressed")).toBe("true");
  } finally {
    if (heightProto) Object.defineProperty(HTMLElement.prototype, "offsetHeight", heightProto);
    localStorage.removeItem("alpacawork.inbox.chatHeight");
    localStorage.removeItem("alpacawork.inbox.chatHeightSmaller");
  }
});
