import { LeftColumn } from "../src/features/inbox/LeftColumn";
import { ProjectMenu } from "../src/features/chrome/ProjectMenu";
import { afterEach,beforeAll,beforeEach,expect,test,vi } from "vitest";
import { act,cleanup,fireEvent,render,screen,waitFor,within } from "@testing-library/react";
import { i18n,startI18n } from "@alpacawork/i18n";
import { queryClient } from "../src/data/query-client";
import { indexKey,resources } from "../src/data/resources";
import { useGlobalShortcuts } from "../src/features/chrome/use-shortcuts";
import { SearchResults } from "../src/features/chrome/SearchResults";
import { useDocumentTitle } from "../src/features/chrome/use-document-title";
import { useViewStore } from "../src/state/view-store";
import { useDialogStore } from "../src/state/dialog-store";
import { useReadStore } from "../src/state/read-store";
import { TestWorkspace,at,dto,indexOf,logEntry,screenData,searchAnswer,seedSearch,taskFixture,tree,userBall } from "./fixtures";

beforeAll(() => startI18n());
beforeEach(() => { localStorage.clear(); history.replaceState(null, "", "/"); useViewStore.setState(useViewStore.getInitialState()); });
afterEach(() => { cleanup(); queryClient.clear(); });

/** A task waiting for the reader's review of its report (L1), with the turn the server sends. */
const waiting = (id: string) => taskFixture({ id, state: "waiting", log: [logEntry({ kind: "reported", toState: "waiting" })],
  ball: userBall("review", "L1", at, { aboutRunId: "R1" }) });
function Title() { useDocumentTitle(); return null; }

test("Mark all read on search results marks only the tasks it shows read", async () => {
  const value = tree({ tasks: [dto({ id: "T1", state: "done" }), waiting("T2"), dto({ id: "T3", state: "doing" })] });
  const data = screenData(value);
  data.readIds = new Set();
  queryClient.setQueryData(indexKey, indexOf(value));
  const confirm = vi.fn(async () => true);
  useReadStore.setState({ confirm });
  seedSearch(value.root, "x", ["T2"]);
  useViewStore.setState({ query: "x" });
  render(<TestWorkspace data={data}><SearchResults /></TestWorkspace>);
  fireEvent.click(screen.getByRole("button", { name: i18n.t("chrome:gathered.markAllRead") }));
  await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
  expect((confirm.mock.calls[0] as unknown as [{ id: string }[]])[0].map((task) => task.id)).toEqual(["T2"]);
});

test("a failed search refresh retains its rows and offers a retry", async () => {
  const value = tree({ tasks: [dto({ id: "T1" })] });
  seedSearch(value.root, "x", ["T1"]);
  useViewStore.setState({ query: "x" });
  const fetcher = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
  render(<TestWorkspace data={screenData(value)}><SearchResults /></TestWorkspace>);
  await act(async () => {
    await queryClient.invalidateQueries({ queryKey: resources.taskSearch(value.root, "x", null).queryKey });
  });
  // Said once, where the results are, as every read that failed (ReadFailure).
  await waitFor(() => expect(screen.getByRole("button", { name: i18n.t("retry") })).toBeTruthy());
  expect(document.querySelectorAll("[data-result]")).toHaveLength(1);
  expect(screen.getByRole("alert").textContent).toContain(i18n.t("chrome:search.failedFirst"));
  fireEvent.click(screen.getByRole("button", { name: i18n.t("retry") }));
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  fetcher.mockRestore();
});

test("no match is said once: the results head is left only for the project the search is narrowed to", () => {
  const value = tree({ tasks: [dto({ id: "T1" })] });
  seedSearch(value.root, "x", []);
  queryClient.setQueryData(resources.taskSearch(value.root, "x", "P100").queryKey, { pages: [searchAnswer()], pageParams: [null] });
  useViewStore.setState({ query: "x" });
  render(<TestWorkspace data={screenData(value)}><SearchResults /></TestWorkspace>);
  expect(screen.getByText(i18n.t("chrome:search.empty"))).toBeTruthy();
  expect(document.querySelector("[data-results-head]")).toBeNull();
  act(() => useViewStore.setState({ project: "P100" }));
  expect(document.querySelector("[data-results-head] [data-search-project]")).not.toBeNull();
  expect(document.querySelector("[data-results-count]")).toBeNull();
});

test("a result opens its detail while its condition and neighboring rows stay", () => {
  const value = tree({ tasks: [waiting("T1"), waiting("T2")] });
  seedSearch(value.root, "x", ["T1", "T2"]);
  useViewStore.setState({ query: "x" });
  render(<TestWorkspace data={screenData(value)}><SearchResults /></TestWorkspace>);
  const first = document.querySelector<HTMLElement>(`[data-result="T1"]`)!;
  fireEvent.click(first);
  expect(useViewStore.getState()).toMatchObject({ query: "x", selected: "T1", reader: { open: true } });
  expect(document.querySelectorAll("[data-result]")).toHaveLength(2);
  expect(first.getAttribute("aria-current")).toBe("true");
  first.focus();
  fireEvent.keyDown(first, { key: "ArrowDown" });
  expect(useViewStore.getState().selected).toBe("T2");
});

test.each([false, true])("result arrows follow adjacent rows and leave boundaries alone (reader open=%s)", (readerOpen) => {
  const value = tree({ tasks: [waiting("T1"), waiting("T2"), waiting("T3")] });
  seedSearch(value.root, "x", ["T3", "T1", "T2"]);
  useViewStore.setState({ query: "x" });
  render(<TestWorkspace data={screenData(value)}><SearchResults /></TestWorkspace>);
  const rows = [...document.querySelectorAll<HTMLElement>("[data-result]")];
  expect(rows.map(row => row.dataset.result)).toEqual(["T3", "T1", "T2"]);
  if (readerOpen) fireEvent.click(rows[0]!);
  rows[0]!.focus();
  expect(fireEvent.keyDown(rows[0]!, { key: "ArrowUp" })).toBe(true);
  expect(document.activeElement).toBe(rows[0]);
  // A key from a title inside the button still belongs to that result.
  expect(fireEvent.keyDown(rows[0]!.querySelector("[data-inbox-row-title]")!, { key: "ArrowDown" })).toBe(false);
  expect(document.activeElement).toBe(rows[1]);
  expect(useViewStore.getState().selected).toBe(readerOpen ? "T1" : null);
  fireEvent.keyDown(rows[1]!, { key: "ArrowDown" });
  expect(document.activeElement).toBe(rows[2]);
  expect(fireEvent.keyDown(rows[2]!, { key: "ArrowDown" })).toBe(true);
  expect(document.activeElement).toBe(rows[2]);
  fireEvent.keyDown(rows[2]!, { key: "ArrowUp" });
  expect(document.activeElement).toBe(rows[1]);
  expect(useViewStore.getState().selected).toBe(readerOpen ? "T1" : null);
  expect(fireEvent.keyDown(rows[1]!, { key: "ArrowLeft" })).toBe(true);
  expect(document.activeElement).toBe(rows[1]);
});

function Shortcuts() { useGlobalShortcuts(); return null; }

test("⌘, and Ctrl+, open the settings on General from an input, keep them as they are, and replace another dialog", async () => {
  vi.useFakeTimers();
  try {
    useDialogStore.setState(useDialogStore.getInitialState());
    render(<><Shortcuts /><input data-testid="field" /></>);
    const field = screen.getByTestId("field");
    field.focus();
    for (const press of [{ metaKey: true }, { ctrlKey: true }]) {
      // Whatever tab was read last, the settings start from the first.
      act(() => { useDialogStore.getState().open("settings", { tab: "notifications" }); useDialogStore.getState().closeSettings(); });
      expect(fireEvent.keyDown(field, { key: ",", ...press })).toBe(false);
      expect(useDialogStore.getState().settings).toMatchObject({ kind: "settings", tab: "general" });
    }
    // Already open on a tab of its own, the press leaves it there.
    useDialogStore.setState({ settings: { kind: "settings", tab: "projects", request: 3 }, settingsShown: true });
    fireEvent.keyDown(document, { key: ",", metaKey: true });
    expect(useDialogStore.getState().settings).toEqual({ kind: "settings", tab: "projects", request: 3 });
    // Behind another tab, they come forward on the tab they are on.
    useDialogStore.setState({ settingsShown: false });
    fireEvent.keyDown(document, { key: ",", metaKey: true });
    expect(useDialogStore.getState()).toMatchObject({ settings: { tab: "projects", request: 3 }, settingsShown: true });
    // Another dialog closes first, then the settings open.
    useDialogStore.setState(useDialogStore.getInitialState());
    useDialogStore.setState({ dialog: { kind: "diagnostics" } });
    fireEvent.keyDown(document, { key: ",", ctrlKey: true });
    expect(useDialogStore.getState().dialog).toBeNull();
    await act(async () => { await vi.runAllTimersAsync(); });
    expect(useDialogStore.getState().settings).toMatchObject({ kind: "settings", tab: "general" });
    // A comma alone, with Shift or Option, or while an IME is composing, is left to the page.
    for (const press of [{}, { metaKey: true, shiftKey: true }, { ctrlKey: true, altKey: true }, { metaKey: true, isComposing: true }]) {
      useDialogStore.setState(useDialogStore.getInitialState());
      expect(fireEvent.keyDown(field, { key: ",", ...press })).toBe(true);
      expect(useDialogStore.getState().dialog).toBeNull();
    }
  } finally { vi.useRealTimers(); }
});

// The header no longer reads config.yaml (`config/get`) for its name: it is the project's name from the index's
// project rows, and the tab title keeps that name alongside the product.
test("the bar and tab use the project's name from the index", async () => {
  const data = screenData(tree());
  const named = (name: string) => ({ ...data, info: { ...data.info, projects: data.info.projects.map((project) => ({ ...project, title: name })) } });
  const view = render(<TestWorkspace data={data}><Title /><ProjectMenu /></TestWorkspace>);
  const bar = () => within(screen.getByRole("heading", { level: 1 }));
  expect(bar().getByRole("button", { name: "default" })).toBeTruthy();
  await waitFor(() => expect(document.title).toBe("default · alpacawork"));
  view.rerender(<TestWorkspace data={named("منصة البيانات")}><Title /><ProjectMenu /></TestWorkspace>);
  expect(await bar().findByRole("button", { name: "منصة البيانات" })).toBeTruthy();
  expect(bar().queryByRole("button", { name: "default" })).toBeNull();
  await waitFor(() => expect(document.title).toBe("منصة البيانات · alpacawork"));
  const long = "A very long project name for another server";
  view.rerender(<TestWorkspace data={named(long)}><Title /><ProjectMenu /></TestWorkspace>);
  expect(await bar().findByRole("button", { name: long })).toBeTruthy();
  await waitFor(() => expect(document.title).toContain(long));
  expect(bar().getByRole("button", { name: long }).dataset.inboxTip).toContain(long);
});

function mountSearch(query = '') {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));
  useViewStore.setState({ query, navigationReady: true }); useDialogStore.setState(useDialogStore.getInitialState());
  const value = tree({ tasks: [dto({ id: 'T1', title: 'Invoice' })] });
  seedSearch(value.root, 'Invoice', ['T1']);
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(function(this: HTMLElement) {
    const visible = this.matches("[data-search-input]") || this.matches("[data-project-trigger]");
    return visible ? [{}] as unknown as DOMRectList : [] as unknown as DOMRectList;
  });
  return render(
    <TestWorkspace data={screenData(value)}>
      <Shortcuts />
      <LeftColumn ready coordinatorReady={false} />
    </TestWorkspace>,
  );
}
const visibleSearch = () => document.querySelector<HTMLInputElement>("[data-search-input]")!;

test('compact search closes with Escape or its button after entering a query back at the project name, and its menu opens it again', async () => {
  mountSearch();
  expect(document.querySelector('[data-inbox-task-list]')).toBeTruthy();
  fireEvent.keyDown(document, { key: 'k', metaKey: true });
  expect(visibleSearch().placeholder).toBe('Search');
  expect(visibleSearch().getAttribute('aria-label')).toBe('Search title, body or ID');
  fireEvent.change(visibleSearch(), { target: { value: 'Invoice' } });
  await waitFor(() => expect(document.querySelector('[data-result-list]')).toBeTruthy());
  fireEvent.keyDown(visibleSearch(), { key: 'Escape' });
  await waitFor(() => expect(document.querySelector('[data-inbox-search]')).toBeNull());
  const projectTrigger = document.querySelector<HTMLElement>('[data-project-trigger]')!;
  await waitFor(() => expect(document.activeElement).toBe(projectTrigger));
  expect(document.documentElement.dataset.input).toBe('keyboard');
  expect(document.querySelector('[data-result-list]')).toBeNull();
  fireEvent.click(projectTrigger);
  fireEvent.click(document.querySelector('[data-bar-menu-search]')!);
  expect(document.activeElement).toBe(visibleSearch());
  fireEvent.change(visibleSearch(), { target: { value: "Invoice" } });
  fireEvent.click(document.querySelector("[data-inbox-search-field] > button")!);
  expect(document.querySelector("[data-inbox-search]")).toBeNull();
});

test('Escape cancels a delayed search', async () => {
  mountSearch();
  expect(document.querySelector('[data-inbox-task-list]')).toBeTruthy();
  fireEvent.keyDown(document, { key: 'k', metaKey: true });
  fireEvent.change(visibleSearch(), { target: { value: 'Invoice' } });
  fireEvent.keyDown(visibleSearch(), { key: 'Escape' });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 250)); });
  expect(document.querySelector('[data-result-list]')).toBeNull();
  expect(document.querySelector('[data-inbox-search]')).toBeNull();
});

test('moving focus from empty search to history back keeps the search header mounted so Back can click', () => {
  const nav = { canGoBack: true, canGoForward: false, addEventListener: vi.fn(), removeEventListener: vi.fn() };
  Object.defineProperty(window, 'navigation', { value: nav, configurable: true });
  const backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => {});
  try {
    mountSearch();
    fireEvent.keyDown(document, { key: 'k', metaKey: true });
    const search = visibleSearch();
    const back = document.querySelector<HTMLButtonElement>('[data-inbox-search] [data-history-back]')!;
    expect(back).toBeTruthy();
    fireEvent.blur(search, { relatedTarget: back });
    expect(document.querySelector('[data-inbox-search]')).toBeTruthy();
    fireEvent.click(back);
    expect(backSpy).toHaveBeenCalledTimes(1);
  } finally {
    delete (window as unknown as { navigation?: unknown }).navigation;
  }
});

test('opening the limits popover from an empty search header keeps search and the popover open', async () => {
  const value = tree({ tasks: [dto({ id: 'T1', title: 'Invoice' })] });
  queryClient.setQueryData(resources.agentLimits(value.root).queryKey, {
    agents: [{
      adapter: 'claude',
      state: 'ok',
      account: null,
      observedAt: new Date().toISOString(),
      failedAt: null,
      windows: [{ kind: 'weekly', minutes: 10_080, model: null, usedPercent: 42, resetsAt: null }],
    }],
    stack: [{ adapter: 'claude', model: null }],
  });
  useViewStore.setState({ query: '', navigationReady: true });
  useDialogStore.setState(useDialogStore.getInitialState());
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(function(this: HTMLElement) {
    const visible = this.matches('[data-search-input]');
    return visible ? [{}] as unknown as DOMRectList : [] as unknown as DOMRectList;
  });
  render(<TestWorkspace data={screenData(value)}><Shortcuts /><LeftColumn ready coordinatorReady={false} /></TestWorkspace>);
  fireEvent.keyDown(document, { key: 'k', metaKey: true });
  const trigger = document.querySelector<HTMLButtonElement>('[data-inbox-search] [data-limits-trigger]')!;
  expect(trigger).toBeTruthy();
  fireEvent.click(trigger);
  await waitFor(() => expect(trigger.getAttribute('aria-expanded')).toBe('true'));
  const settingsBtn = document.querySelector<HTMLButtonElement>('[data-limits-settings]')!;
  expect(settingsBtn).toBeTruthy();
  // Moving focus into the portaled limits popover keeps the empty search header open via Popup's surfaceRef.
  fireEvent.blur(trigger, { relatedTarget: settingsBtn });
  expect(document.querySelector('[data-inbox-search]')).toBeTruthy();
  expect(trigger.getAttribute('aria-expanded')).toBe('true');
});

test('search shortcut retains an existing query and results', async () => {
  mountSearch('Invoice');
  const search = visibleSearch();
  expect(search.value).toBe('Invoice'); expect(document.querySelector('[data-result-list]')).toBeTruthy();
  search.blur();
  expect(screen.queryByRole('menu', { name: 'Projects' })).toBeNull();
  fireEvent.keyDown(document, { key: 'k', metaKey: true });
  expect(document.activeElement).toBe(search);
  expect(search.value).toBe('Invoice'); expect(document.querySelector('[data-result-list]')).toBeTruthy();
});

test("a search result says its state in the words the list says, and marks an unread title as the list does", async () => {
  await i18n.changeLanguage("en");
  // A working child with no estimate asks the user: the list and the tree say Question, and so does its result.
  const asking = taskFixture({ id: "T2", parentId: "T1", state: "doing",
    ball: userBall("question", "Lask", at, { questionId: "Lask" }) });
  const finished = taskFixture({ id: "T3", state: "done", title: "The next step", log: [logEntry({ id: "Ldone", kind: "reported", toState: "done", fromState: "doing" })] });
  // A member's Run failed while its owner asks the user: still a question, as the list says, not the member's error.
  const memberFailed = taskFixture({ id: "T6", state: "doing", ball: userBall("question", "Lask6", at, { questionId: "Lask6" }) });
  const member = { id: "P6", taskId: "T6", agentId: "A-P6", profileKey: "codex", responsible: false, active: true, revision: 1,
    startedAt: at, endedAt: null, headRunId: null,
    runtime: { displayState: "attention" as const, reason: "exit" as const, sourceRunIds: [], runningCount: 0, queuedCount: 0, since: null } };
  const value = tree({ tasks: [dto({ id: "T1" }), asking, finished, memberFailed, waiting("T7")], placements: [member] });
  seedSearch(value.root, "x", ["T2", "T3", "T6", "T7"]);
  useViewStore.setState({ query: "x" });
  const data = screenData(value);
  data.readIds = new Set(["T3"]);
  render(<TestWorkspace data={data}><SearchResults /></TestWorkspace>);
  const word = (id: string) => document.querySelector<HTMLElement>(`[data-row="${id}"] [data-inbox-status-word]`)!;
  expect(word("T2").textContent).toBe(i18n.t("ui:turn.question"));
  expect(word("T2").className).toContain("text-turn");
  expect(word("T3").textContent).toBe(i18n.t("ui:state.done"));
  expect(word("T6").textContent).toBe(i18n.t("ui:turn.question"));
  // Awaiting review is said in the list's word for it, not the state's.
  expect(word("T7").textContent).toBe(i18n.t("tree:row.review"));
  expect(document.querySelector('[data-row="T2"] [data-inbox-row-title][data-unread]')).not.toBeNull();
  expect(document.querySelector('[data-row="T3"] [data-unread]')).toBeNull();
  // A title with the words in it is cut around them on screen, and still read out whole.
  expect(document.querySelector('[data-result="T3"] mark')!.textContent).toBe("x");
  expect(screen.getByRole("button", { name: "The next step" })).toBe(document.querySelector('[data-result="T3"]'));
});
