import { ProjectMenu } from '../src/features/chrome/ProjectMenu';
import { TenantRail } from '../src/features/inbox/TenantRail';
import { InboxWaitingButton } from '../src/features/inbox/InboxViewButton';
import { TaskLabelText } from '../src/features/coordinator/LabelFace';
import { newProjectColor } from '@alpacawork/contract';
import { beforeAll,beforeEach,afterEach,test,expect,vi } from "vitest";
import { act,cleanup,fireEvent,render,screen,waitFor,within } from "@testing-library/react";
import { i18n,startI18n } from "@alpacawork/i18n";
import { DEFAULT_LIMITS,DEFAULT_SCHEMA } from "@alpacawork/contract";
import { Workbench } from "../src/features/shell/Workbench";
import { DialogHost } from "../src/features/shell/DialogHost";
import { useDialogStore } from "../src/state/dialog-store";
import { useViewStore } from "../src/state/view-store";
import { useConnection } from "../src/data/connection";
import { queryClient } from "../src/data/query-client";
import { useReaderShelf } from "../src/features/reader/next-question";
import {
headOf,PROJECT_TASK,TestWorkspace,baselines,homeFixture,indexOf,logEntry,narrowScreen,project,rowOf,screenData,taskFixture,tree,userBall,viewsOf,
type TaskFixture,fieldList
} from "./fixtures";
import { taskBaseline } from "../src/data/notice-model";
import { type InfiniteData } from "@tanstack/react-query";
import type { TaskProjectedPageDTO } from "@alpacawork/contract/control";
import { indexKey,resources,showWrittenTask } from "../src/data/resources";
import { ProjectDialog } from "./settings-fixture";
import { RowProjectTile } from "../src/features/tree/RowProjectTile";
/** `field get` as the server answers a project: the fields its Tasks use (the default ones here). */
const schemaOfTasks = (url: URL) => ({ task: url.searchParams.get("task"), from: null, fields: [...DEFAULT_SCHEMA], version: "v".repeat(64), schema: {} });

/**
 * The screen of every project: one list of every project's tasks, each named by its own ID; a project is a
 * project Task, one nested in another under it. The header's name narrows the list to a project's tree, its nested
 * projects' included (a menu with each project indented under its own, the numbers of its tree and ⌘ keys), a phone's
 * too, where a dot on its menu tells Your turn waits outside the tree in view; on a desktop the project rail carries
 * that mark. What the detail counts (Remaining) is what is in view. A project is made with its name and the project it
 * is in, and its goal and guidance are its body.
 */
beforeAll(() => startI18n());
beforeEach(() => {
  queryClient.clear();
  useConnection.setState({ offline: false });
  useDialogStore.setState({ dialog: null });
  useViewStore.setState(useViewStore.getInitialState());
  history.replaceState(null, "", "/");
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => new Response(JSON.stringify(
    {}), { headers: { "Content-Type": "application/json" } }));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const LOOKED_AT = "2026-09-24T09:30:00Z";
/** A report asking the reader to review it. */
const waits = () => [logEntry(), logEntry({ id: "L2", kind: "reported", at: LOOKED_AT, title: "Look", toState: "waiting" })];
/** A question asked of the reader. */
const asks = () => [logEntry(), logEntry({ id: "L2", kind: "asked", askedTo: null, at: LOOKED_AT, title: "Look",
  description: "Which one?", actor: { kind: "placement", placementId: "P1" } })];
/** Three projects: alpacawork (P100) and Mobile rewrite (P200) at the top, Mobile web (P300) in Mobile rewrite. */
const PROJECTS = [project({ title: "alpacawork", body: "# alp" }), project({ id: "P200", title: "Mobile rewrite", body: "# mob" }),
  project({ id: "P300", parentId: "P200", title: "Mobile web", body: "# web" })];
/** The reader's turn on a report waiting for their review (L2), and on a question asked of them (L2). */
const review = userBall("review", "L2", LOOKED_AT, { aboutRunId: "R1" });
const question = userBall("question", "L2", LOOKED_AT, { questionId: "L2" });
/** Each task in its project as the server names it: Mobile rewrite's T3 and Mobile web's T4 are given theirs. */
const alpWaits = taskFixture({ id: "T1", title: "Alp waits", state: "waiting", log: waits(), ball: review });
const webWaits = taskFixture({ id: "T4", parentId: "P300", title: "Web waits", state: "waiting", log: waits(), ball: review, projectId: "P300" });
/** alpacawork: one wait and one task at work; Mobile rewrite: a question; Mobile web: a wait. */
const TASKS = [
  alpWaits,
  taskFixture({ id: "T2", title: "Alp works", state: "doing" }),
  taskFixture({ id: "T3", parentId: "P200", title: "Mob asks", state: "doing", log: asks(), ball: question, projectId: "P200" }),
  webWaits,
];
/** The home list the server sends of them: the turns in Your turn, T2 in Working. */
const HOME = homeFixture([{ taskId: "T2", section: "doing" },
  ...["T1", "T3", "T4"].map((taskId) => ({ taskId, section: "review" as const }))]);
/** The projects with `tasks`, listed as `home` says. */
const projectsTree = (tasks: TaskFixture[] = TASKS, home = HOME) => tree({ tasks: [...tasks, ...PROJECTS], home });
const mount = (value = projectsTree()) => render(<TestWorkspace data={screenData(value)}><Workbench /></TestWorkspace>);
/** The screen data with `read` Tasks read under the same notice baseline the fixtures use. */
const screenWithRead = (value: ReturnType<typeof projectsTree>, read: readonly string[]) => {
  const baseline = baselines(value.tasks);
  for (const id of read) {
    const task = value.tasks.find((item) => item.id === id);
    if (task) baseline.reads[id] = taskBaseline(rowOf(task, value));
  }
  return screenData(value, baseline);
};
const rowIds = () => [...document.querySelectorAll<HTMLElement>("li[data-row]")].map((row) => row.dataset.row).sort();
const projectTrigger = (name?: string) => within(screen.getByRole("heading", { level: 1 })).getByRole("button", { name });
const isIndented = (row: HTMLElement) => [...row.querySelectorAll<HTMLElement>("[style]")]
  .some(element => Number.parseFloat(element.style.paddingInlineStart) > 0);

test("a task's project mark shows for a parent with a nested project, but not a single or absent project", () => {
  const { container } = render(<TestWorkspace data={screenData(projectsTree())}><RowProjectTile project="P300" /></TestWorkspace>);
  const mark = () => container.querySelector("[data-project-tile]");
  expect(mark()).not.toBeNull();
  act(() => useViewStore.getState().setProject("P200"));
  expect(mark()).not.toBeNull();
  act(() => useViewStore.getState().setProject("P300"));
  expect(mark()).toBeNull();
  act(() => useViewStore.getState().setProject("P404"));
  expect(mark()).toBeNull();
});

test("a task's label in the input carries its project's mark whichever project the list shows, and none with one project", () => {
  const { container, unmount } = render(<TestWorkspace data={screenData(projectsTree())}>
    <TaskLabelText id="T4" title="Web waits" project="P300" /></TestWorkspace>);
  const mark = () => container.querySelector("[data-project-tile]");
  act(() => useViewStore.getState().setProject("P300"));
  expect(mark()?.getAttribute("aria-label")).toBe("Mobile web");
  unmount();
  const single = render(<TestWorkspace data={screenData(tree({ tasks: [alpWaits] }))}>
    <TaskLabelText id="T1" title="Alp waits" project={PROJECT_TASK} /></TestWorkspace>);
  expect(single.container.querySelector("[data-project-tile]")).toBeNull();
});

test("every project's tasks are one list, each named by its own ID alone", async () => {
  mount();
  await waitFor(() => expect(rowIds()).toEqual(["T1", "T2", "T3", "T4"]));
  const row = document.querySelector<HTMLElement>('li[data-row="T3"]')!;
  expect(row.textContent).toContain("T3");
  // A project Task is no row: the menu lists it.
  expect(document.querySelector('li[data-row="P200"]')).toBeNull();
  expect(projectTrigger(i18n.t("chrome:projects.all"))).toBeTruthy();
});

test("with one project the header is the project's title", async () => {
  render(<TestWorkspace data={screenData(tree({ tasks: [alpWaits], home: homeFixture([{ taskId: "T1", section: "review" }]) }))}>
    <Workbench /></TestWorkspace>);
  await waitFor(() => expect(rowIds()).toEqual(["T1"]));
  expect(projectTrigger("default")).toBeTruthy();
  expect(document.querySelector("[data-turn-elsewhere]")).toBeNull();
  expect(document.querySelector("[data-inbox-rail]")?.hasAttribute("data-inbox-rail-waiting")).toBe(false);
});

test("the header's name lists every project, a nested one indented under its own, with its tree's numbers and keys; choosing one narrows the list to its tree", async () => {
  mount();
  fireEvent.click(projectTrigger(i18n.t("chrome:projects.all")));
  const menu = await screen.findByRole("menu", { name: i18n.t("chrome:projects.menu") });
  const all = within(menu).getByRole("menuitemradio", { name: new RegExp(i18n.t("chrome:projects.all")) });
  expect(all.getAttribute("aria-checked")).toBe("true");
  // Purple is the unread waiting count, every project's for All.
  const unread = (count: number) => i18n.t("tree:home.unreadCount", { count });
  expect(all.querySelector('[data-count="unread"]')!.textContent).toBe(unread(3));
  const item = (id: string) => menu.querySelector<HTMLElement>(`[data-project-item="${id}"]`)!;
  // Each project follows the one it is in; its counts include nested projects, and its public P number follows its title.
  expect([...menu.querySelectorAll<HTMLElement>("[data-project-item]")].map((each) => each.dataset.projectItem))
    .toEqual(["all", "P100", "P200", "P300"]);
  expect(["P100", "P200", "P300"].map(id => isIndented(item(id)))).toEqual([false, false, true]);
  expect(item("P100").querySelector('[data-count="unread"]')!.textContent).toBe(unread(1));
  expect(item("P200").textContent).toContain("Mobile rewrite P200");
  expect(item("P200").querySelector('[data-count="unread"]')!.textContent).toBe(unread(2));
  expect(item("P300").querySelector('[data-count="unread"]')!.textContent).toBe(unread(1));
  expect(item("P200").textContent).toMatch(/(⌘|Ctrl\+)2/);
  expect(item("P300").textContent).toMatch(/(⌘|Ctrl\+)3/);
  expect(within(menu).getByRole("menuitem", { name: i18n.t("chrome:projects.new") })).toBeTruthy();
  fireEvent.click(item("P200"));
  await waitFor(() => expect(rowIds()).toEqual(["T3", "T4"]));
  expect(projectTrigger("Mobile rewrite")).toBeTruthy();
  await waitFor(() => expect(new URL(location.href).searchParams.get("project")).toBe("P200"));
});

test("a project whose parent project is archived (not listed) stands at the top, narrows to its own tree and opens as any other", async () => {
  // Mobile rewrite (P200) is archived: Mobile web (P300) still names it as its parent, which the index does not list.
  const value = tree({ tasks: [alpWaits, webWaits, PROJECTS[0]!, { ...PROJECTS[1]!, lifecycle: "archived" }, PROJECTS[2]!],
    home: homeFixture([{ taskId: "T1", section: "review" }, { taskId: "T4", section: "review" }]) });
  vi.mocked(globalThis.fetch).mockImplementation(async (input) => {
    const url = new URL(String(input), "http://screen");
    const answer = url.pathname === "/api/task/view" ? viewsOf(value).find((view) => view.task.id === url.searchParams.get("task"))
      : url.pathname === "/api/commands/field/get" ? schemaOfTasks(url) : url.pathname === "/api/commands/field/list" ? fieldList()
      : url.pathname === "/api/commands/automation/approval/get" ? { project: url.searchParams.get("under"), editApproval: { setting: null, effective: "manual", source: { kind: "global" }, inherited: { value: "manual", source: { kind: "global" } } } }
      : { hash: "b".repeat(64), agentsText: "agents: {}\n", agents: {}, catalog: [], limits: { ...DEFAULT_LIMITS } };
    return new Response(JSON.stringify(answer), { headers: { "Content-Type": "application/json" } });
  });
  mount(value);
  fireEvent.click(document.querySelector("[data-project-trigger]")!);
  const menu = await screen.findByRole("menu", { name: i18n.t("chrome:projects.menu") });
  const item = (id: string) => menu.querySelector<HTMLElement>(`[data-project-item="${id}"]`)!;
  expect([...menu.querySelectorAll<HTMLElement>("[data-project-item]")].map((each) => each.dataset.projectItem)).toEqual(["all", "P100", "P300"]);
  expect(isIndented(item("P300"))).toBe(false);
  fireEvent.click(item("P300"));
  // Its tree's tasks are the list's top level; another project's are not in it.
  await waitFor(() => expect(rowIds()).toEqual(["T4"]));
  act(() => useViewStore.getState().setProject("P100"));
  await waitFor(() => expect(rowIds()).toEqual(["T1"]));
  act(() => useViewStore.getState().setProject("P300"));
  await waitFor(() => expect(rowIds()).toEqual(["T4"]));
  cleanup();
  // Its settings open on its own goal.
  useDialogStore.getState().openProject("P300");
  render(<TestWorkspace data={screenData(value)}><ProjectDialog /></TestWorkspace>);
  await waitFor(() => expect((document.getElementById("project-policy") as HTMLTextAreaElement | null)?.value).toBe("# web"));
});

test("⌘ and a number narrow to that project; ⌘0 shows every project again", async () => {
  mount();
  await waitFor(() => expect(rowIds()).toHaveLength(4));
  fireEvent.keyDown(document, { key: "1", metaKey: true });
  await waitFor(() => expect(rowIds()).toEqual(["T1", "T2"]));
  fireEvent.keyDown(document, { key: "3", metaKey: true });
  await waitFor(() => expect(rowIds()).toEqual(["T4"]));
  fireEvent.keyDown(document, { key: "0", metaKey: true });
  await waitFor(() => expect(rowIds()).toHaveLength(4));
});

const choose = async (id: string) => {
  fireEvent.click(document.querySelector("[data-project-trigger]")!);
  fireEvent.click(await waitFor(() => document.querySelector<HTMLElement>(`[data-project-item="${id}"]`)!));
};
const dot = () => document.querySelector("h1 [data-turn-elsewhere]");
const railWaiting = () => document.querySelector("[data-inbox-rail]")?.hasAttribute("data-inbox-rail-waiting") ?? false;
const railDot = (id: string) => document.querySelector(`[data-rail-project="${id}"] [data-inbox-rail-dot]`)?.getAttribute("data-inbox-rail-dot") ?? null;
const inboxBadge = () => document.querySelector<HTMLElement>('[data-face="inbox"] [data-inbox-view-count]')?.textContent ?? null;
const inboxLabel = () => document.querySelector<HTMLElement>('[data-face="inbox"]')?.getAttribute("aria-label") ?? null;
const unreadText = (count: number) => i18n.t("tree:home.unreadCount", { count });
const unreadMark = (menu: HTMLElement, id: string) =>
  menu.querySelector<HTMLElement>(`[data-project-item="${id}"] [data-count="unread"]`)?.textContent ?? null;

test("the phone project switcher marks unread waiting tasks outside the current tree and clears the mark for all projects", async () => {
  const narrow = narrowScreen(true);
  try {
    mount();
    await waitFor(() => expect(rowIds()).toContain("T3"));
    expect(dot()).toBeNull();
    await choose("P100");
    await waitFor(() => expect(rowIds()).toEqual(["T1", "T2"]));
    const trigger = projectTrigger("alpacawork");
    // Mobile rewrite's tree waits: the dot sits on the menu icon, for the reader to find in the menu.
    expect(dot()).not.toBeNull();
    expect(dot()!.closest("[data-project-tile]")).toBeNull();
    expect(dot()!.parentElement!.querySelector('svg[data-icon="menu"]')).toBeTruthy();
    expect(trigger.getAttribute("aria-description")).toBe(i18n.t("chrome:projects.elsewhereUnread"));
    await choose("all");
    await waitFor(() => expect(projectTrigger(i18n.t("chrome:projects.all"))).toBeTruthy());
    expect(dot()).toBeNull();
    expect(projectTrigger(i18n.t("chrome:projects.all")).getAttribute("aria-description")).toBeNull();
  } finally { narrow.restore(); }
});

test("the phone menu carries no elsewhere dot when only the project in view has activity", async () => {
  const narrow = narrowScreen(true);
  try {
    mount(projectsTree([alpWaits], homeFixture([{ taskId: "T1", section: "review" }])));
    await waitFor(() => expect(rowIds()).toEqual(["T1"]));
    await choose("P100");
    await waitFor(() => expect(rowIds()).toEqual(["T1"]));
    expect(dot()).toBeNull();
    expect(projectTrigger("alpacawork").getAttribute("aria-description")).toBeNull();
  } finally { narrow.restore(); }
});

test("a project's own read waiting and another's work under way put no rail mark, while another project's unread waiting does", async () => {
  // Only alpacawork waits on the reader; Mobile rewrite has a task at work, which is not Your turn.
  mount(projectsTree([alpWaits, taskFixture({ id: "T3", parentId: "P200", title: "Mob works", state: "doing", projectId: "P200" })],
    homeFixture([{ taskId: "T3", section: "doing" }, { taskId: "T1", section: "review" }])));
  await waitFor(() => expect(rowIds()).toHaveLength(2));
  expect(railWaiting()).toBe(false);
  await choose("P100");
  await waitFor(() => expect(rowIds()).toEqual(["T1"]));
  expect(dot()).toBeNull();
  expect(railWaiting()).toBe(false);
  expect(railDot("all")).toBe("unread");
  expect(railDot("P100")).toBe("unread");
  expect(railDot("P200")).toBeNull();
  await choose("P200");
  await waitFor(() => expect(rowIds()).toEqual(["T3"]));
  expect(dot()).toBeNull();
  expect(railWaiting()).toBe(true);
  expect(railDot("P100")).toBe("unread");
  expect(railDot("P200")).toBeNull();
  expect(document.querySelector('[data-rail-project="P100"]')?.getAttribute("aria-description")).toBe(i18n.t("tree:home.unreadCount", { count: 1 }));
  expect(document.querySelector("[data-inbox-rail]")?.getAttribute("aria-description")).toBe(i18n.t("chrome:projects.elsewhereUnread"));
});

test("all projects shows no elsewhere mark on the desktop rail while each unread waiting tile shows a purple dot", async () => {
  mount();
  await waitFor(() => expect(rowIds()).toContain("T1"));
  expect(dot()).toBeNull();
  expect(railWaiting()).toBe(false);
  expect(railDot("all")).toBe("unread");
  expect(railDot("P100")).toBe("unread");
  expect(railDot("P200")).toBe("unread");
  expect(railDot("P300")).toBe("unread");
  expect(document.querySelector("[data-inbox-rail]")?.getAttribute("aria-description")).toBeNull();
});

test("the closed desktop rail handle opens the rail from click or keyboard, stays open through focus, and returns to the list", async () => {
  mount();
  await waitFor(() => expect(rowIds()).toEqual(["T1", "T2", "T3", "T4"]));
  const handle = document.querySelector<HTMLButtonElement>("[data-inbox-rail-handle]")!;
  const rail = document.querySelector<HTMLElement>("[data-inbox-rail]")!;
  const trigger = document.querySelector<HTMLElement>("[data-project-trigger]")!;
  expect(handle.tagName).toBe("BUTTON");
  expect(handle.getAttribute("aria-label")).toBe(i18n.t("chrome:projects.menu"));
  expect(handle.getAttribute("aria-expanded")).toBe("false");
  expect(rail.hasAttribute("data-inbox-rail-open")).toBe(false);

  // Focusing the handle alone does not latch it; activating it opens the panel at its first control.
  fireEvent.focus(handle);
  expect(rail.hasAttribute("data-inbox-rail-open")).toBe(false);
  fireEvent.click(handle);
  expect(handle.getAttribute("aria-expanded")).toBe("true");
  expect(rail.getAttribute("data-inbox-rail-open")).toBe("direct");
  const all = document.querySelector<HTMLElement>('[data-rail-project="all"]')!;
  expect(document.activeElement).toBe(all);
  // Moving focus within the panel keeps it open; Escape closes it and returns focus to the handle.
  const p100 = document.querySelector<HTMLElement>('[data-rail-project="P100"]')!;
  p100.focus();
  expect(handle.getAttribute("aria-expanded")).toBe("true");
  fireEvent.keyDown(p100, { key: "Escape" });
  expect(rail.hasAttribute("data-inbox-rail-open")).toBe(false);
  expect(handle.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(handle);

  // Pinning clears the handle's latch; unpinning leaves the rail in its hover mode.
  fireEvent.click(handle);
  const pin = document.querySelector<HTMLButtonElement>("[data-inbox-rail-pin]")!;
  fireEvent.click(pin);
  await waitFor(() => expect(pin.getAttribute("aria-pressed")).toBe("true"));
  expect(handle.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(pin);
  await waitFor(() => expect(pin.getAttribute("aria-pressed")).toBe("false"));
  (document.activeElement as HTMLElement | null)?.blur();
  await waitFor(() => expect(rail.hasAttribute("data-inbox-rail-open")).toBe(false));

  // Choosing the current project returns focus to the list's project trigger.
  fireEvent.click(handle);
  fireEvent.click(all);
  expect(rail.hasAttribute("data-inbox-rail-open")).toBe(false);
  expect(handle.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(trigger);
  expect(rowIds()).toEqual(["T1", "T2", "T3", "T4"]);
});

test("a nested project's unread waiting is in its parent's tree: no rail mark while the parent is in view", async () => {
  mount(projectsTree([webWaits], homeFixture([{ taskId: "T4", section: "review" }])));
  await waitFor(() => expect(rowIds()).toEqual(["T4"]));
  expect(railWaiting()).toBe(false);
  await choose("P200");
  await waitFor(() => expect(projectTrigger("Mobile rewrite")).toBeTruthy());
  expect(rowIds()).toEqual(["T4"]);
  expect(dot()).toBeNull();
  expect(railWaiting()).toBe(false);
  expect(railDot("P200")).toBe("unread");
  await choose("P100");
  await waitFor(() => expect(rowIds()).toEqual([]));
  expect(dot()).toBeNull();
  expect(railWaiting()).toBe(true);
  expect(railDot("P200")).toBe("unread");
});

test("unread waiting notifications follow the current tree, other projects, both together, and all projects; read waiting rows remain", async () => {
  const value = projectsTree();
  // T1 waits in P100; T3 waits in P200; T4 waits in P300 (nested in P200). T3 starts read.
  const view = render(<TestWorkspace data={screenWithRead(value, ["T3"])}><Workbench /></TestWorkspace>);
  await waitFor(() => expect(rowIds()).toEqual(["T1", "T2", "T3", "T4"]));
  // All projects: both unread waits count on the inbox badge; the read wait remains listed with its section total.
  expect(inboxBadge()).toBe("2");
  expect(inboxLabel()).toBe(`${i18n.t("ui:inbox.view.inbox")} · ${unreadText(2)}`);
  expect(document.querySelector('[data-face="inbox"]')?.getAttribute("data-inbox-tip")).toBe(inboxLabel());
  expect(document.querySelectorAll('[data-inbox-section="review"] [data-row]')).toHaveLength(3);
  expect(document.querySelector('[data-inbox-mode-bar] [data-seg="inbox"]')?.textContent).toContain("3");
  expect(railWaiting()).toBe(false);
  expect(railDot("all")).toBe("unread");
  expect(railDot("P100")).toBe("unread");
  expect(railDot("P200")).toBe("unread");
  expect(railDot("P300")).toBe("unread");
  fireEvent.click(document.querySelector("[data-project-trigger]")!);
  let menu = await screen.findByRole("menu", { name: i18n.t("chrome:projects.menu") });
  expect(unreadMark(menu, "all")).toBe(unreadText(2));
  expect(unreadMark(menu, "P100")).toBe(unreadText(1));
  expect(unreadMark(menu, "P200")).toBe(unreadText(1));
  expect(unreadMark(menu, "P300")).toBe(unreadText(1));
  fireEvent.click(menu.querySelector('[data-project-item="P100"]')!);
  await waitFor(() => expect(rowIds()).toEqual(["T1", "T2"]));
  // Current only? Still P100 unread and P300 unread: both scopes coexist.
  await waitFor(() => expect(inboxBadge()).toBe("1"));
  expect(inboxLabel()).toBe(`${i18n.t("ui:inbox.view.inbox")} · ${unreadText(1)}`);
  expect(railWaiting()).toBe(true);
  expect(railDot("P100")).toBe("unread");
  expect(railDot("P300")).toBe("unread");
  fireEvent.click(document.querySelector("[data-project-trigger]")!);
  menu = await screen.findByRole("menu", { name: i18n.t("chrome:projects.menu") });
  fireEvent.click(menu.querySelector('[data-project-item="P100"]')!);

  // Only the current project has unread waiting: no elsewhere dot, inbox badge stays 1.
  view.rerender(<TestWorkspace data={screenWithRead(value, ["T3", "T4"])}><Workbench /></TestWorkspace>);
  await waitFor(() => expect(inboxBadge()).toBe("1"));
  expect(railWaiting()).toBe(false);
  expect(railDot("P100")).toBe("unread");
  expect(railDot("P200")).toBeNull();
  expect(rowIds()).toEqual(["T1", "T2"]);

  // Only another project has unread waiting: no inbox badge for the current tree, rail dot points at P200/P300.
  view.rerender(<TestWorkspace data={screenWithRead(value, ["T1", "T3"])}><Workbench /></TestWorkspace>);
  await waitFor(() => expect(inboxBadge()).toBeNull());
  expect(inboxLabel()).toBe(i18n.t("ui:inbox.view.inbox"));
  expect(railWaiting()).toBe(true);
  expect(railDot("P100")).toBeNull();
  expect(railDot("P200")).toBe("unread");
  expect(railDot("P300")).toBe("unread");
  fireEvent.click(document.querySelector("[data-project-trigger]")!);
  menu = await screen.findByRole("menu", { name: i18n.t("chrome:projects.menu") });
  expect(unreadMark(menu, "all")).toBe(unreadText(1));
  expect(unreadMark(menu, "P100")).toBeNull();
  expect(unreadMark(menu, "P200")).toBe(unreadText(1));
  expect(unreadMark(menu, "P300")).toBe(unreadText(1));
  fireEvent.click(menu.querySelector('[data-project-item="all"]')!);
  await waitFor(() => expect(rowIds()).toEqual(["T1", "T2", "T3", "T4"]));
  await waitFor(() => expect(inboxBadge()).toBe("1"));
  expect(railWaiting()).toBe(false);
  expect(railDot("all")).toBe("unread");

  // All four waits read: no badge, no rail mark, no menu marks; all three waiting rows stay in the list.
  view.rerender(<TestWorkspace data={screenWithRead(value, ["T1", "T3", "T4"])}><Workbench /></TestWorkspace>);
  await waitFor(() => expect(inboxBadge()).toBeNull());
  expect(inboxLabel()).toBe(i18n.t("ui:inbox.view.inbox"));
  expect(railWaiting()).toBe(false);
  expect(railDot("all")).toBeNull();
  expect(railDot("P100")).toBeNull();
  expect(railDot("P200")).toBeNull();
  expect(railDot("P300")).toBeNull();
  expect(document.querySelectorAll('[data-inbox-section="review"] [data-row]')).toHaveLength(3);
  expect(document.querySelector('[data-inbox-mode-bar] [data-seg="inbox"]')?.textContent).toContain("3");
  fireEvent.click(document.querySelector("[data-project-trigger]")!);
  menu = await screen.findByRole("menu", { name: i18n.t("chrome:projects.menu") });
  expect(unreadMark(menu, "all")).toBeNull();
  expect(unreadMark(menu, "P100")).toBeNull();
  expect(unreadMark(menu, "P200")).toBeNull();
  expect(unreadMark(menu, "P300")).toBeNull();
});

test("phone menu dot and inbox badge follow unread waiting across scopes and clear when read", async () => {
  const narrow = narrowScreen(true);
  try {
    const value = projectsTree();
    // Only T4 (P300, nested in P200) is unread; T1 and T3 are read waiting tasks.
    const view = render(<TestWorkspace data={screenWithRead(value, ["T1", "T3"])}><Workbench /></TestWorkspace>);
    await waitFor(() => expect(rowIds()).toEqual(["T1", "T2", "T3", "T4"]));
    expect(dot()).toBeNull();
    expect(inboxBadge()).toBe("1");

    await choose("P100");
    await waitFor(() => expect(rowIds()).toEqual(["T1", "T2"]));
    expect(dot()).not.toBeNull();
    expect(inboxBadge()).toBeNull();
    expect(dot()!.className).toContain("bg-changed");

    await choose("P200");
    await waitFor(() => expect(rowIds()).toEqual(["T3", "T4"]));
    expect(dot()).toBeNull();
    expect(inboxBadge()).toBe("1");

    view.rerender(<TestWorkspace data={screenWithRead(value, ["T1", "T3", "T4"])}><Workbench /></TestWorkspace>);
    await waitFor(() => expect(inboxBadge()).toBeNull());
    expect(dot()).toBeNull();
    expect(rowIds()).toEqual(["T3", "T4"]);
  } finally { narrow.restore(); }
});

test("a capped unread badge keeps the exact count in its label, tooltip, and rail tile while the rail shows a dot", async () => {
  const count = 101;
  const waiting = Array.from({ length: count }, (_, index) => taskFixture({ id: `T${index + 1}`, state: "waiting", log: waits(), ball: review, projectId: "P100" }));
  const value = projectsTree(waiting, homeFixture(waiting.map(({ task }) => ({ taskId: task.id, section: "review" as const }))));
  render(<TestWorkspace data={screenData(value)}><InboxWaitingButton /><TenantRail /></TestWorkspace>);
  await waitFor(() => expect(document.querySelector('[data-face="inbox"] [data-inbox-view-count]')?.textContent).toBe("99+"));
  const button = document.querySelector<HTMLElement>('[data-face="inbox"]')!;
  expect(button.getAttribute("aria-label")).toBe(`${i18n.t("ui:inbox.view.inbox")} · ${unreadText(count)}`);
  expect(button.getAttribute("data-inbox-tip")).toBe(button.getAttribute("aria-label"));
  const tile = document.querySelector<HTMLElement>('[data-rail-project="P100"]')!;
  expect(tile.querySelector('[data-inbox-rail-dot="unread"]')).not.toBeNull();
  expect(tile.getAttribute("aria-description")).toBe(unreadText(count));
  expect(tile.getAttribute("data-inbox-tip")).toBe(`alpacawork (P100) · ${unreadText(count)}`);
});

test("unread waiting counts include Error rows, follow nested projects, and exclude read or non-waiting rows", async () => {
  const { unreadWaitingOf, unreadWaitingInView, unreadWaitingElsewhere } = await import("../src/data/unread-waiting");
  const projects = [{ id: "P100", parentId: null }, { id: "P200", parentId: null }, { id: "P300", parentId: "P200" }];
  const tasks = [
    { id: "T1", projectId: "P100" }, { id: "T2", projectId: "P100" },
    { id: "T3", projectId: "P200" }, { id: "T4", projectId: "P300" }, { id: "T5", projectId: "P300" },
  ];
  const home = [
    { taskId: "T1", section: "review" }, { taskId: "T2", section: "error" },
    { taskId: "T3", section: "review" }, { taskId: "T4", section: "error" },
    { taskId: "T5", section: "doing" },
  ] as const;
  const unread = unreadWaitingOf({ home, tasks, projects, readIds: new Set(["T2"]) });
  expect(unread.all).toBe(3);
  expect(unread.projects.get("P100")).toBe(1);
  expect(unread.projects.get("P200")).toBe(2);
  expect(unread.projects.get("P300")).toBe(1);
  expect(unreadWaitingInView(unread, "P100")).toBe(1);
  expect(unreadWaitingElsewhere(unread, "P100")).toBe(2);
  expect(unreadWaitingInView(unread, "P200")).toBe(2);
  expect(unreadWaitingElsewhere(unread, "P200")).toBe(1);
  expect(unreadWaitingInView(unread, null)).toBe(3);
  expect(unreadWaitingElsewhere(unread, null)).toBe(0);
});

test("what waits on the reader (remaining) is counted in view: every project's, or the one project's tree", async () => {
  const seen: number[] = [];
  function Left() { seen.push(useReaderShelf(null, null).waiting.length); return null; }
  render(<TestWorkspace data={screenData(projectsTree())}><Left /></TestWorkspace>);
  expect(seen.at(-1)).toBe(3);
  act(() => useViewStore.getState().setProject("P100"));
  expect(seen.at(-1)).toBe(1);
  act(() => useViewStore.getState().setProject("P200"));
  expect(seen.at(-1)).toBe(2);
});

test("a task opened from elsewhere that is not in the project in view widens the list to every project", async () => {
  mount();
  act(() => useViewStore.getState().setProject("P100"));
  await waitFor(() => expect(rowIds()).toEqual(["T1", "T2"]));
  act(() => useViewStore.getState().openTask("T3", { reader: true }));
  await waitFor(() => expect(rowIds()).toHaveLength(4));
  expect(useViewStore.getState().project).toBeNull();
});

test("narrowing closes what is open outside the project's tree, and keeps what is in it", async () => {
  mount();
  act(() => useViewStore.getState().openTask("T4", { reader: true }));
  act(() => useViewStore.getState().setProject("P200"));
  await waitFor(() => expect(rowIds()).toEqual(["T3", "T4"]));
  expect(useViewStore.getState().selected).toBe("T4");
  act(() => useViewStore.getState().setProject("P100"));
  await waitFor(() => expect(useViewStore.getState().reader.open).toBe(false));
  expect(useViewStore.getState().selected).toBeNull();
});

test("a written finished top-level task leaves its place to the server: no finished page of any project guesses its row", () => {
  const value = projectsTree([taskFixture({ id: "T1", title: "Alp", userRequested: true }),
    taskFixture({ id: "T3", parentId: "P200", title: "Mob", userRequested: true, projectId: "P200" }),
    taskFixture({ id: "T4", parentId: "P300", title: "Web", userRequested: true, projectId: "P300" })], []);
  queryClient.setQueryData(indexKey, indexOf(value));
  type Page = InfiniteData<TaskProjectedPageDTO, string | null>;
  const page: Page = { pages: [{ rows: [], total: 0, nextAfter: null, generation: "a", sourcePv: 0 as never }], pageParams: [null] };
  for (const scope of [null, "P100", "P200", "P300"]) queryClient.setQueryData(resources.finished(value.root, null, scope).queryKey, page);
  showWrittenTask(queryClient, headOf({ ...value.tasks.find((task) => task.id === "T4")!, state: "done", version: 2 }));
  const ids = (scope: string | null) => queryClient.getQueryData<Page>(
    resources.finished(value.root, null, scope).queryKey)!.pages[0]!.rows.map((row) => row.id);
  for (const scope of [null, "P100", "P200", "P300"]) {
    expect(ids(scope), String(scope)).toEqual([]);
  }
});

test("the project in settings is chosen by its title and public ID; it cannot be changed while its goal (its body) holds unsaved words; saved, it can", async () => {
  const value = projectsTree();
  vi.mocked(globalThis.fetch).mockImplementation(async (input) => {
    const url = new URL(String(input), "http://screen");
    const answer = url.pathname === "/api/task/view" ? viewsOf(value).find((view) => view.task.id === url.searchParams.get("task"))
      : url.pathname === "/api/commands/field/get" ? schemaOfTasks(url) : url.pathname === "/api/commands/field/list" ? fieldList()
      : url.pathname === "/api/commands/automation/approval/get" ? { project: url.searchParams.get("under"), editApproval: { setting: null, effective: "manual", source: { kind: "global" }, inherited: { value: "manual", source: { kind: "global" } } } }
      : { hash: "b".repeat(64), agentsText: "agents: {}\n", agents: {}, catalog: [], limits: { ...DEFAULT_LIMITS, run_minutes: 120 } };
    return new Response(JSON.stringify(answer), { headers: { "Content-Type": "application/json" } });
  });
  useDialogStore.getState().openProject(null);
  render(<TestWorkspace data={screenData(value)}><ProjectDialog /></TestWorkspace>);
  const goal = () => document.getElementById("project-policy") as HTMLTextAreaElement;
  const select = () => document.getElementById("project-settings-target") as HTMLSelectElement;
  await waitFor(() => expect(goal()?.value).toBe("# alp"));
  expect([...select().options].map((option) => [option.value, option.textContent]))
    .toEqual([["P100", "alpacawork P100"], ["P200", "Mobile rewrite P200"], ["P300", "\u00a0\u00a0Mobile web P300"]]);
  expect(select().disabled).toBe(false);
  fireEvent.change(goal(), { target: { value: "# unsaved" } });
  await waitFor(() => expect(select().disabled).toBe(true));
  // Back to what is saved: nothing is unsaved, the project can be changed.
  fireEvent.change(goal(), { target: { value: "# alp" } });
  await waitFor(() => expect(select().disabled).toBe(false));
});

test("a new project is named and put in the project chosen (the one in view at first), made as a project Task, then shown", async () => {
  const made = project({ id: "P400", parentId: "P200", title: "Mobile tools" });
  const value = projectsTree();
  queryClient.setQueryData(indexKey, indexOf(value));
  vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
    if (String(input) !== "/api/commands/task/new" || init?.method !== "POST") return new Response("{}");
    // The feed lists the new project as the answer arrives.
    queryClient.setQueryData(indexKey, indexOf(tree({ tasks: [...value.tasks, made] })));
    return new Response(JSON.stringify({ task: headOf(made) }), { headers: { "Content-Type": "application/json" } });
  });
  act(() => useViewStore.getState().setProject("P200"));
  render(<TestWorkspace data={screenData(value)}><DialogHost /></TestWorkspace>);
  act(() => useDialogStore.getState().openProject());
  const parent = await waitFor(() => {
    const select = document.getElementById("project-parent") as HTMLSelectElement | null;
    expect(select).not.toBeNull();
    return select!;
  });
  // A project names no short name; it is put in a project, or none at the top.
  expect(document.getElementById("project-key")).toBeNull();
  expect([...parent.options].map((option) => option.value)).toEqual(["none", "P100", "P200", "P300"]);
  expect([...parent.options].slice(1).map((option) => option.textContent)).toEqual(["alpacawork P100", "Mobile rewrite P200", "  Mobile web P300"]);
  expect(parent.value).toBe("P200");
  fireEvent.change(document.getElementById("project-new-name")!, { target: { value: "Mobile tools" } });
  fireEvent.click(screen.getByRole("button", { name: i18n.t("panels:project.create") }));
  await waitFor(() => expect(useViewStore.getState().project).toBe("P400"));
  const sent = vi.mocked(globalThis.fetch).mock.calls.filter(([input, init]) => String(input) === "/api/commands/task/new" && init?.method === "POST");
  expect(sent).toHaveLength(1);
  expect(JSON.parse(String(sent[0]![1]!.body))).toEqual({ kind: "project", color: newProjectColor(PROJECTS.map(project => project.settings!.color)), parent: "P200", title: "Mobile tools" });
  expect(useDialogStore.getState().dialog).toBeNull();
});

/** Makes a project whose write is answered before the feed lists it, up to the moment the list would list it. */
async function madeBeforeListed() {
  const made = project({ id: "P400", parentId: null, title: "Mobile tools" });
  const value = projectsTree();
  queryClient.setQueryData(indexKey, indexOf(value));
  vi.mocked(globalThis.fetch).mockImplementation(async () => new Response(JSON.stringify({ task: headOf(made) }), { headers: { "Content-Type": "application/json" } }));
  render(<TestWorkspace data={screenData(value)}><DialogHost /></TestWorkspace>);
  act(() => useDialogStore.getState().openProject());
  await waitFor(() => expect(document.getElementById("project-new-name")).not.toBeNull());
  fireEvent.change(document.getElementById("project-new-name")!, { target: { value: "Mobile tools" } });
  fireEvent.click(screen.getByRole("button", { name: i18n.t("panels:project.create") }));
  await waitFor(() => expect(vi.mocked(globalThis.fetch).mock.calls.some(([input]) => String(input) === "/api/commands/task/new")).toBe(true));
  // The answer is taken in; the list has not heard of the project.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(useViewStore.getState().project).toBeNull();
  return () => act(() => { queryClient.setQueryData(indexKey, indexOf(tree({ tasks: [...value.tasks, made] }))); });
}

test("a new project is shown once it is listed, however late, while the person stays where they were", async () => {
  const listed = await madeBeforeListed();
  listed();
  await waitFor(() => expect(useViewStore.getState().project).toBe("P400"));
});

test.each([
  ["another project", () => useViewStore.getState().setProject("P100"), { project: "P100", selected: null }],
  ["a task", () => useViewStore.getState().select("T1"), { project: null, selected: "T1" }],
])("a new project listed after the person went to %s leaves them there", async (_, move, there) => {
  const listed = await madeBeforeListed();
  act(move);
  listed();
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  const { project: shown, selected } = useViewStore.getState();
  expect({ project: shown, selected }).toEqual(there);
});

test('a loaded workspace with zero listed projects has a real name menu and Create, without project settings', async () => {
  const data = screenData(tree({tasks:[{...PROJECTS[0]!,lifecycle:'archived'}]}));
  expect(data.info.projects).toEqual([]);
  render(<TestWorkspace data={data}><ProjectMenu /></TestWorkspace>);
  fireEvent.click(projectTrigger(i18n.t("chrome:projects.all")));
  expect(document.querySelector('[data-project-settings]')).toBeNull();
  fireEvent.click(document.querySelector('[data-project-new]')!);
  await waitFor(() => expect(useDialogStore.getState().dialog).toMatchObject({kind:'project'}));
});
