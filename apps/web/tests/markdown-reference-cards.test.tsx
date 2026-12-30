import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { startI18n } from "@alpacawork/i18n";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { queryClient } from "@/data/query-client";
import { CheckCatalog } from "@/features/checks/CheckCatalog";
import { defaultLayout, emptyTabs, shownAt } from "@/features/inbox/desk-layout";
import { deskLayout } from "@/features/inbox/desk-preferences";
import { useDeskPlacement, useDeskTabs } from "@/features/inbox/desk-tabs";
import { followTask } from "@/features/coordinator/follow-task";
import { tabFromView, tabId } from "@/features/inbox/tab-kinds";
import { MarkdownBody } from "@/features/reader/MarkdownBody";
import { useUrlBootstrap } from "@/state/bootstrap";
import { rememberNavigation } from "@/state/resume";
import { useViewStore } from "@/state/view-store";
import { automation, listOf, seedAutomations } from "./automation-fixture";
import { at, dto, narrowScreen, pointerCanHover, project, screenData, TestWorkspace, tree } from "./fixtures";

const name = "Phone layout";
const change = "Adjusted the card spacing";
const checkText = "Cards fit on the screen";
const when = "When a card changes";
const local = "P200";
const deliverable = (version: number | null = 2, droppedAt: string | null = null) => ({
  deliverable: { id: "D12", task_id: "T2", dropped_at: droppedAt, name, note: "Layout notes" },
  latest: version, version: version && { number: version, based_on: null, change, created_at: at, source: "human", turn: null },
  parts: [], preceding: null, following: null, verdicts: [], addresses: [], run: null,
});
const check = (projectId: string | null = local) => ({
  id: "K6", project: projectId, path: "Screens", text: checkText, when, pass: "No scrolling sideways",
  how: "self", sourceTasks: ["T2"], revision: 1, catalogRevision: 2,
});
const urlOf = (input: unknown) => new URL(String(input), location.href);
const fetchAnswer = (data: unknown) => vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(data));
const popover = (name: string) => screen.findByRole("dialog", { name });
const reference = (name: string) => screen.getByRole("button", { name });
function pendingResponse() {
  let resolve!: (response: Response) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<Response>((answer, fail) => { resolve = answer; reject = fail; });
  return { promise, resolve, reject };
}
function Bootstrap() { useUrlBootstrap(); return null; }

beforeAll(() => {
  // These fixtures render the label's text inline. jsdom has no layout-based innerText.
  Object.defineProperty(HTMLElement.prototype, "innerText", {
    configurable: true,
    get(this: HTMLElement) { return this.textContent; },
  });
  return startI18n();
});
afterAll(() => { Reflect.deleteProperty(HTMLElement.prototype, "innerText"); });
afterEach(() => {
  cleanup();
  queryClient.removeQueries({ queryKey: ["deliverables"] });
  queryClient.removeQueries({ queryKey: ["check-catalog"] });
  queryClient.removeQueries({ queryKey: ["check-catalog-check"] });
  queryClient.removeQueries({ queryKey: ["automations"] });
  useViewStore.setState(useViewStore.getInitialState());
  window.history.replaceState(null, "", "/");
  rememberNavigation("/fixture", new URL(location.href), false);
});

function show(text: string, inside = false,
  data = screenData(tree({ tasks: [dto(), dto({ id: "T2", parentId: local }), project({ id: local })] }))) {
  const onFollow = vi.fn(followTask);
  const task = data.tasks.find(task => task.id === "T1")!;
  if (inside) useViewStore.setState({ selected: task.id, reader: { ...useViewStore.getInitialState().reader, open: true } });
  const rendered = render(<TestWorkspace data={data}>{!inside && <Bootstrap />}
    <MarkdownBody text={text} task={inside ? task : null} onFollow={onFollow} /></TestWorkspace>);
  return { ...rendered, onFollow, data, task };
}

test("Markdown links prose and explicit references while keeping code, paths and web addresses intact", () => {
  const fetcher = vi.spyOn(globalThis, "fetch");
  const { container } = show(
    "D12 D12@1 D12@1..2 K6/K7 [Part](deliverable:D12@2#Phone) [Version](D12@2) [Rule](K8)\n\n" +
    '<a href="D12">Artifact</a>\n\n' +
    "`D20` `<K20>` <code>K22 D22</code> path/D23 D24.png https://example.test/D25\n\n```\nK21 D21@1\n```", true);
  expect([...container.querySelectorAll("[data-deliverable-reference],[data-check-reference]")].map(node => node.textContent))
    .toEqual(["D12", "D12@1", "D12@1..2", "K6", "K7", "Part", "Version", "Rule", "Artifact"]);
  expect(screen.getByRole("link", { name: "https://example.test/D25" })).toBeTruthy();
  expect(container.querySelector("pre")?.textContent).toContain("K21 D21@1");
  expect(fetcher).not.toHaveBeenCalled();
});

test("only the number of an automation there is becomes a link, whose card opens it in the current task", async () => {
  const phone = narrowScreen(true);
  try {
    const data = screenData(tree({ tasks: [dto()] }));
    seedAutomations(data, listOf([automation({ id: "A8", name: "Daily tidy", enabled: false })]));
    const { container, onFollow } = show("Print A8 on A4 paper. [the tidy](A8) `A8`", true, data);
    expect([...container.querySelectorAll("[data-automation-reference]")].map(node => node.textContent)).toEqual(["A8", "the tidy"]);
    expect(container.textContent).toContain("Print A8 on A4 paper. the tidy A8");
    fireEvent.click(reference("A8"));
    const card = await popover("A8");
    expect(within(card).getByText("Daily tidy")).toBeTruthy();
    expect(within(card).getByText("Off")).toBeTruthy();
    fireEvent.click(within(card).getByRole("button", { name: "Open" }));
    expect(useViewStore.getState()).toMatchObject({ selected: "T1", view: "automation:A8" });
    expect(onFollow).not.toHaveBeenCalled();
  } finally { phone.restore(); }
});

test("a mouse can inspect a comparison, move onto the card and open that comparison inside the task", async () => {
  pointerCanHover();
  const fetcher = fetchAnswer(deliverable());
  const { onFollow } = show("Read D12@1..2.", true);
  const trigger = reference("D12@1..2");
  fireEvent.pointerEnter(trigger, { pointerType: "mouse" });
  const card = await popover("D12@1..2");
  fireEvent.pointerLeave(trigger);
  fireEvent.pointerEnter(card, { pointerType: "mouse" });
  expect(await within(card).findByText(name)).toBeTruthy();
  expect(within(card).getByText(change)).toBeTruthy();
  expect(within(card).getByText("T2")).toBeTruthy();
  expect(urlOf(fetcher.mock.calls[0]![0]).searchParams.get("version")).toBe("2");
  fireEvent.click(trigger);
  expect(useViewStore.getState()).toMatchObject({ selected: "T1", view: "deliverable:D12@2?mode=compare&against=1" });
  expect(onFollow).not.toHaveBeenCalled();
  expect(fetcher).toHaveBeenCalledTimes(1);
});

test("only a deliverable number used as the whole link label previews its destination", async () => {
  pointerCanHover();
  const fetcher = fetchAnswer(deliverable());
  show('[Compare changes](deliverable:D12@1..2)\n\n' +
    '<a href="D12@1..2">D12@1..2 <img alt="comparison"></a>\n\n' +
    '<a href="D12@1..2"><strong><img alt="D13@1..3"></strong></a>');
  vi.useFakeTimers();
  try {
    for (const label of ["Compare changes", "D12@1..2 comparison"]) {
      fireEvent.pointerEnter(reference(label), { pointerType: "mouse" });
      await act(() => vi.runOnlyPendingTimersAsync());
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(fetcher).not.toHaveBeenCalled();
    }
  } finally { vi.useRealTimers(); }
  fireEvent.pointerEnter(reference("D13@1..3"), { pointerType: "mouse" });
  expect(await within(await popover("D12@1..2")).findByText(name)).toBeTruthy();
  expect(urlOf(fetcher.mock.calls[0]![0]).searchParams.get("id")).toBe("D12");
  expect(urlOf(fetcher.mock.calls[0]![0]).searchParams.get("version")).toBe("2");
});

test("an open deliverable preview closes when an image visibly adds text to the link", async () => {
  pointerCanHover();
  fetchAnswer(deliverable());
  const data = screenData(tree({ tasks: [dto({
    files: [{ name: "badge.png", size: 8, revision: "r1", at }],
  })] }));
  show('<a href="D12">D12 <img src="badge.png" alt="comparison"></a>', true, data);
  const trigger = reference("D12 comparison");
  const badge = within(trigger).getByRole("img", { name: "comparison" });
  fireEvent.pointerEnter(trigger, { pointerType: "mouse" });
  const card = await popover("D12");
  expect(await within(card).findByText(name)).toBeTruthy();
  fireEvent.error(badge);
  expect(within(trigger).getByText("comparison")).toBeTruthy();
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("a touch opens a deliverable directly with its range, version and part, without a card", async () => {
  const phone = narrowScreen(true);
  try {
    const fetcher = fetchAnswer(deliverable());
    const { onFollow } = show("D12@1..2 [Phone](deliverable:D12@2#Phone?show=whole)", true);
    const trigger = reference("D12@1..2");
    expect(trigger.getAttribute("aria-haspopup")).toBeNull();
    fireEvent.click(trigger);
    await waitFor(() => expect(useViewStore.getState()).toMatchObject({ selected: "T1", view: "deliverable:D12@2?mode=compare&against=1" }));
    expect(tabFromView("T1", "task", useViewStore.getState().view, undefined, "phone")?.kind).toBe("deliverable");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onFollow).not.toHaveBeenCalled();
    fireEvent.click(reference("Phone"));
    await waitFor(() => expect(useViewStore.getState()).toMatchObject({ selected: "T1", view: "deliverable:D12@2?mode=whole&part=Phone" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onFollow).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(urlOf(fetcher.mock.calls[0]![0]).searchParams.has("project")).toBe(false);
  } finally { phone.restore(); }
});

test.each([
  { text: "K6", answer: { check: check() }, detail: when, view: "check-catalog:P200/K6" },
])("a touch opens $text in the current task only after Open is pressed", async ({ text, answer, detail, view }) => {
  const phone = narrowScreen(true);
  try {
    const fetcher = fetchAnswer(answer);
    const { onFollow } = show(text, true);
    const trigger = reference(text);
    expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
    fireEvent.click(trigger);
    const card = await popover(text);
    expect(await within(card).findByText(detail)).toBeTruthy();
    expect(useViewStore.getState().view).toBeNull();
    fireEvent.click(within(card).getByRole("button", { name: "Open" }));
    expect(useViewStore.getState()).toMatchObject({ selected: "T1", view });
    expect(tabFromView("T1", "task", view, undefined, "phone")?.kind).toBe("check-catalog");
    expect(onFollow).not.toHaveBeenCalled();
    expect(urlOf(fetcher.mock.calls[0]![0]).searchParams.has("project")).toBe(false);
  } finally { phone.restore(); }
});

test("a direct press in the conversation resolves the owner once even if pressed again during the read", async () => {
  pointerCanHover();
  const wait = pendingResponse();
  const fetcher = vi.spyOn(globalThis, "fetch").mockReturnValue(wait.promise);
  const { onFollow } = show("[Phone](deliverable:D12@2#Phone?show=whole)");
  const trigger = reference("Phone");
  fireEvent.click(trigger);
  fireEvent.click(trigger);
  expect(fetcher).toHaveBeenCalledTimes(1);
  wait.resolve(Response.json(deliverable()));
  await waitFor(() => expect(useViewStore.getState()).toMatchObject({ selected: "T2", view: "deliverable:D12@2?mode=whole&part=Phone" }));
  expect(onFollow).toHaveBeenCalledExactlyOnceWith("T2", expect.any(String), { fromSlot: null });
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a delayed report link opens beside the slot it was pressed in after focus moves", async () => {
  pointerCanHover();
  const wait = pendingResponse();
  const fetcher = vi.spyOn(globalThis, "fetch").mockReturnValue(wait.promise);
  const data = screenData(tree({ tasks: [dto(), dto({ id: "T2", parentId: local }), project({ id: local })] }));
  history.replaceState(null, "", "/?task=T1");
  deskLayout.set(defaultLayout());
  useDeskTabs.setState(useDeskTabs.getInitialState());

  function Desk() {
    useUrlBootstrap();
    useDeskPlacement("T1", false);
    return <>
      <div data-desk-slot="center.top"><MarkdownBody text="D12@2" task={data.tasks[0]!} onFollow={followTask} /></div>
      <div data-desk-slot="right.top"><button type="button">Other pane</button></div>
    </>;
  }
  try {
    render(<TestWorkspace data={data}><Desk /></TestWorkspace>);
    const trigger = reference("D12@2");
    fireEvent.pointerDown(trigger);
    fireEvent.click(trigger);
    expect(fetcher).toHaveBeenCalledTimes(1);
    act(() => screen.getByRole("button", { name: "Other pane" }).focus());
    wait.resolve(Response.json(deliverable()));

    const selected = (at: "center.top" | "right.top") =>
      shownAt(deskLayout.get(), useDeskTabs.getState().tasks.T1 ?? emptyTabs, at)?.id;
    await waitFor(() => expect(selected("right.top")).toBe("deliverable:D12"));
    expect(selected("center.top")).toBe("history");
  } finally {
    cleanup();
    useDeskTabs.setState(useDeskTabs.getInitialState());
  }
});

test("Open in the overview link preview uses the link's pane", async () => {
  const data = screenData(tree({ tasks: [dto()] }));
  history.replaceState(null, "", "/?task=T1");
  // With History on the right, only a press known to come from the left pane opens over History.
  const layout = defaultLayout();
  deskLayout.set({ ...layout, home: { ...layout.home, history: "right.top" } });
  useDeskTabs.setState(useDeskTabs.getInitialState());

  function Desk() {
    useUrlBootstrap();
    useDeskPlacement("T1", false);
    const href = new URL("/?task=T1&view=deliverable:D12@2", location.origin);
    return <div data-desk-slot="center.top"><MarkdownBody text={`[Open the design](${href})`} task={data.tasks[0]!} onFollow={followTask} /></div>;
  }

  try {
    render(<TestWorkspace data={data}><Desk /></TestWorkspace>);
    fireEvent.click(reference("Open the design"));
    const card = await popover("T1");
    const open = await within(card).findByRole("button", { name: "Open" });
    fireEvent.pointerDown(open);
    fireEvent.click(open);

    const selected = (at: "center.top" | "right.top") =>
      shownAt(deskLayout.get(), useDeskTabs.getState().tasks.T1 ?? emptyTabs, at)?.id;
    await waitFor(() => expect(selected("right.top")).toBe("deliverable:D12"));
    expect(selected("center.top")).toBeUndefined();
  } finally {
    cleanup();
    deskLayout.set(layout);
    useDeskTabs.setState(useDeskTabs.getInitialState());
  }
});

test("a conversation on a phone opens a deliverable directly at its owner and lowers its sheet", async () => {
  const phone = narrowScreen(true);
  const half = vi.fn();
  window.addEventListener("alpacawork:coordinator-half-screen", half);
  try {
    fetchAnswer(deliverable());
    const { onFollow } = show("[Phone](deliverable:D12@2#Phone?show=whole)");
    const trigger = reference("Phone");
    expect(trigger.getAttribute("aria-haspopup")).toBeNull();
    fireEvent.click(trigger);
    await waitFor(() => expect(useViewStore.getState()).toMatchObject({ selected: "T2", view: "deliverable:D12@2?mode=whole&part=Phone" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(half).toHaveBeenCalledTimes(1);
    expect(onFollow).toHaveBeenCalledExactlyOnceWith("T2", expect.any(String), { fromSlot: null });
  } finally {
    window.removeEventListener("alpacawork:coordinator-half-screen", half);
    phone.restore();
  }
});

test.each([
  { text: "K6", answer: { check: check() }, target: local, view: "check-catalog:P200/K6", detail: when },
  { text: "K6", answer: { check: check(null) }, target: "P100", view: "check-catalog:P100/K6?scope=global", detail: "Global" },
])("a conversation on a phone follows the resolved owner and lowers its sheet for $view", async ({ text, answer, target, view, detail }) => {
  const phone = narrowScreen(true);
  const half = vi.fn();
  window.addEventListener("alpacawork:coordinator-half-screen", half);
  try {
    fetchAnswer(answer);
    const { onFollow } = show(text);
    fireEvent.click(reference(text));
    const card = await popover(text);
    expect(await within(card).findByText(detail)).toBeTruthy();
    expect(useViewStore.getState().selected).toBeNull();
    fireEvent.click(within(card).getByRole("button", { name: "Open" }));
    expect(half).toHaveBeenCalledTimes(1);
    expect(onFollow).toHaveBeenCalledExactlyOnceWith(target, expect.any(String), { fromSlot: null });
    expect(useViewStore.getState()).toMatchObject({ selected: target, view });
  } finally {
    window.removeEventListener("alpacawork:coordinator-half-screen", half);
    phone.restore();
  }
});

test.each([
  { registration: "P300", catalog: "P100", owner: undefined, view: "check-catalog:T1/K6" },
  { registration: local, catalog: local, owner: local, view: "check-catalog:P200/K6" },
])("a check registered in $registration opens in the catalog for $catalog and focuses the check", async ({ registration, catalog, owner, view }) => {
  pointerCanHover();
  const full = check(registration);
  const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
    const { pathname, searchParams } = urlOf(input);
    if (pathname.endsWith("/checklist/list")) {
      const under = searchParams.get("under");
      return Response.json({ projects: [], splitSuggested: false,
        folders: under ? [] : [{ project: registration, path: full.path, when, count: 1 }], checks: under ? [
        { id: full.id, project: full.project, path: full.path, text: full.text, when: full.when },
      ] : [] });
    }
    return Response.json({ check: full });
  });
  const data = screenData(tree({ tasks: [dto(), project({ parentId: "P300" }), project({ id: "P300" }), project({ id: local })] }));
  const { task } = show("K6", true, data);
  fireEvent.click(reference("K6"));
  await waitFor(() => expect(useViewStore.getState().view).toBe(view));
  const tab = tabFromView(task.id, "task", useViewStore.getState().view);
  if (tab?.kind !== "check-catalog") throw new Error("The catalog did not open");
  expect(tab.owner).toBe(owner);
  expect(tabId(tab)).toBe(owner ? `check-catalog:${owner}` : "check-catalog");
  const { findByText } = render(<TestWorkspace data={data}><CheckCatalog task={task} owner={tab.owner ?? task.id} view={tab} /></TestWorkspace>);
  expect(await findByText(full.pass)).toBeTruthy();
  const requests = fetcher.mock.calls.map(([input]) => urlOf(input));
  expect(requests.find(url => url.pathname.endsWith("/checklist/list"))?.searchParams.get("project")).toBe(catalog);
  if (!owner) expect(requests.some(url => url.pathname.endsWith("/task/view"))).toBe(false);
});

test("a missing reference shows an error with no retry or Open", async () => {
  const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
    Response.json({ error: { code: "not_found", message: "Missing", retry: "fix" } }, { status: 404 }));
  const { onFollow } = show("K6");
  fireEvent.click(reference("K6"));
  const card = await popover("K6");
  await waitFor(() => expect(card.querySelector("[data-read-failure]")).toBeTruthy());
  expect(within(card).queryByRole("button")).toBeNull();
  expect(onFollow).not.toHaveBeenCalled();
  expect(fetcher).toHaveBeenCalledTimes(1);
});

test("a connection failure offers retry even on a direct press", async () => {
  const pending = pendingResponse();
  vi.spyOn(globalThis, "fetch").mockReturnValueOnce(pending.promise)
    .mockImplementation(async () => Response.json(deliverable()));
  show("D12");
  fireEvent.click(reference("D12"));
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(async () => pending.reject(new TypeError("Connection closed")));
  const card = await popover("D12");
  expect(within(card).queryByRole("button", { name: "Open" })).toBeNull();
  fireEvent.click(await within(card).findByRole("button", { name: "Retry" }));
  expect(await within(card).findByText(name)).toBeTruthy();
  expect(within(card).getByRole("button", { name: "Open" })).toBeTruthy();
});
