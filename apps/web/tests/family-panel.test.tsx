import { afterEach,beforeAll,expect,test,vi } from "vitest";
import { Profiler } from "react";
import { cleanup,fireEvent,render,screen,within } from "@testing-library/react";
import { startI18n,i18n } from "@alpacawork/i18n";
import { indexTasks } from "../src/domain/tasks";
import { useReaderIndex } from "../src/data/queries";
import type { Task } from "../src/data/types";
import { branchOpen,familyRoot,familyShape,familySize,FAMILY_LEVEL_CAP,forgetFamilyShapes,hasChildren,openOn,shownChildren,wayTo } from "../src/features/reader/family";
import { TestWorkspace,at,userBall,dto,homeFixture,screenData,tree } from "./fixtures";
import { HomeTaskList } from "../src/features/inbox/HomeTaskList";
import { FamilyTree } from "../src/features/reader/FamilyTree";
import { flushScroll } from "../src/lib/scroll-hub";

beforeAll(async () => { startI18n(); await i18n.changeLanguage("en"); });
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  forgetFamilyShapes();
});

// T1 right under the project; T2 and T4 its children; T3 a grandchild under T2. T9 stands alone.
const family = [
  dto({ id: "T1", title: "Root work" }),
  dto({ id: "T2", title: "First child", parentId: "T1" }),
  dto({ id: "T3", title: "Grandchild", parentId: "T2", state: "todo" }),
  dto({ id: "T4", title: "Second child", parentId: "T1", state: "done" }),
  dto({ id: "T9", title: "Alone" }),
];
const treeData = () => screenData(tree({ tasks: family }));
function FamilyUnderTest({ root, current, onPick }: { root: Task; current: string; onPick: (id: string) => void }) {
  const index = useReaderIndex(root);
  return <FamilyTree root={root} current={current} index={index} onPick={onPick} />;
}
function renderTree(data: ReturnType<typeof screenData>, rootId: string, current: string, onPick: (id: string) => void = () => {}) {
  const root = data.tasks.find(task => task.id === rootId)!;
  return render(<TestWorkspace data={data}><FamilyUnderTest root={root} current={current} onPick={onPick} /></TestWorkspace>);
}
const panel = () => screen.getByRole("list", { name: /Task tree of/ });
const row = (name: RegExp) => within(panel()).getByRole("button", { name });

/** A minimal index for the rules: ids with parents (null right under the project). */
const index = (pairs: [string, string | null][]) => indexTasks(pairs.map(([id, parent]) =>
  ({ id, parent, kind: "task", title: id, state: "doing", ball: null }) as unknown as Task));

test("the family's root is the work right under the project, and its size counts the root", () => {
  const at = index([["T1", null], ["T2", "T1"], ["T3", "T2"], ["T9", null]]);
  expect(familyRoot("T3", at)?.id).toBe("T1");
  expect(familySize("T1", at)).toBe(3);
  expect(familySize("T9", at)).toBe(1);
});

test("each showing opens the way to the task being read, even folded before, and keeps the way to the one read before", () => {
  const at = index([["T1", null], ["T2", "T1"], ["T3", "T2"], ["T4", "T1"], ["T5", "T4"], ["T6", "T5"]]);
  const shape = familyShape("T1");
  openOn(shape, "T3", at);
  expect(branchOpen(shape, "T2", wayTo("T3", at))).toBe(true);
  shape.folds.set("T2", false);
  openOn(shape, "T3", at);
  expect(branchOpen(shape, "T2", wayTo("T3", at))).toBe(true);
  openOn(shape, "T6", at);
  expect(branchOpen(shape, "T2", wayTo("T6", at))).toBe(true);
  expect(branchOpen(shape, "T5", wayTo("T6", at))).toBe(true);
});

test("a level shows its first rows and the rest as more, the branch toward the task being read always among them", () => {
  const kids = Array.from({ length: FAMILY_LEVEL_CAP + 4 }, (_, n): [string, string] => [`T${100 + n}`, "T1"]);
  const at = index([["T1", null], ...kids]);
  const last = kids.at(-1)![0];
  const shape = familyShape("T1");
  const way = wayTo(last, at);
  const { shown, rest } = shownChildren(shape, "T1", at, way);
  expect(shown).toHaveLength(FAMILY_LEVEL_CAP);
  expect(shown.map((task) => task.id)).toContain(last);
  expect(rest).toBe(4);
  shape.more.add("T1");
  expect(shownChildren(shape, "T1", at, way)).toMatchObject({ rest: 0 });
});

test("from a grandchild, the tree shows the whole family from the root, the task being read boxed, and no counts on rows", () => {
  renderTree(treeData(), "T1", "T3");
  const here = row(/^T3 Grandchild, Not started, current$/);
  expect(here.getAttribute("aria-current")).toBe("page");
  expect(row(/^T1 Root work, Waiting$/)).toBeTruthy();
  expect(row(/^T4 Second child, Done/)).toBeTruthy();
  expect(within(panel()).queryByText(/^\d+$/)).toBeNull();
});

test("each row, parent, child and grandchild alike, shows its task's ID before its title", () => {
  renderTree(treeData(), "T1", "T3");
  for (const [id, title] of [["T1", "Root work"], ["T2", "First child"], ["T3", "Grandchild"], ["T4", "Second child"]]) {
    const go = panel().querySelector(`[data-family-row="${id}"] [data-family-go]`)!;
    const [shownId, shownTitle] = [...go.querySelectorAll("span")].filter((span) => span.textContent).map((span) => span);
    expect(shownId!.textContent).toBe(id);
    expect(shownTitle!.textContent).toBe(title);
  }
});

test("picking a task reports its id and leaves the tree's folds as they were", () => {
  const picked = vi.fn();
  renderTree(treeData(), "T1", "T3", picked);
  fireEvent.click(row(/^T4 Second child/));
  expect(picked).toHaveBeenCalledWith("T4");
  expect(row(/^T3 Grandchild/)).toBeTruthy();
});

test("the fold mark opens and folds a branch without picking a task", () => {
  const picked = vi.fn();
  renderTree(treeData(), "T1", "T4", picked);
  expect(within(panel()).queryByRole("button", { name: /^T3 Grandchild/ })).toBeNull();
  const fold = within(panel()).getByRole("button", { name: "Expand tasks under First child" });
  expect(fold.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(fold);
  expect(row(/^T3 Grandchild/)).toBeTruthy();
  expect(within(panel()).getByRole("button", { name: "Collapse tasks under First child" }).getAttribute("aria-expanded")).toBe("true");
  expect(picked).not.toHaveBeenCalled();
});

const states = { todo: 0, doing: 0, error: 0, waiting: 0, held: 0, done: 2, stopped: 0 };

test("a branch whose children are all finished has children, by the server's count, before any of them is read", () => {
  const at = indexTasks([{ id: "T1", parent: null, kind: "task" }, { id: "T2", parent: "T1", kind: "task" }] as unknown as Task[],
    { T2: { live: 0, finished: 2, states, runningBelow: 0, below: 2 }, T1: { live: 1, finished: 0, states, runningBelow: 0, below: 3 } });
  expect(hasChildren("T2", at)).toBe(true);
  expect(familySize("T1", at)).toBe(4);
});

test("a branch with only finished children has its fold mark, and opening it reads their page", async () => {
  const data = screenData(tree({ tasks: family.slice(0, 3), children: {
    T1: { live: 1, finished: 0, states: { ...states, done: 0, doing: 1 }, runningBelow: 0, below: 4 },
    T2: { live: 1, finished: 0, states: { ...states, done: 0, todo: 1 }, runningBelow: 0, below: 1 },
    T3: { live: 0, finished: 2, states, runningBelow: 0, below: 2 } } }));
  renderTree(data, "T1", "T2");
  const fold = within(panel()).getByRole("button", { name: "Expand tasks under Grandchild" });
  fireEvent.click(fold);
  expect(within(panel()).getByRole("button", { name: "Collapse tasks under Grandchild" }).getAttribute("aria-expanded")).toBe("true");
  // The finished page is being read (or says why it could not be): the branch does not stay empty in silence.
  await vi.waitFor(() => expect(within(panel()).queryByRole("status") ?? within(panel()).queryByRole("alert")).not.toBeNull());
});

test("a task reflects the same status in the icon-free list and in the task tree: idle work waits, a stop for the user is an error", () => {
  const tasks = [dto({ id: "T1", title: "Root work" }), dto({ id: "T2", title: "Held child", parentId: "T1", state: "held" }),
    dto({ id: "T3", title: "Stopped child", parentId: "T1" })];
  const data = () => screenData(tree({ tasks, balls: { T3: userBall("limit", "Llimit", at, { count: 1 }) },
    home: homeFixture([{ taskId: "T1", section: "awaited" }, { taskId: "T3", section: "error" }]) }));
  const listData = data();
  const list = render(<TestWorkspace data={listData}><HomeTaskList mode="inbox" widthTier="wide" /></TestWorkspace>);
  expect(document.querySelector('[data-row="T3"] [data-inbox-status-word="error"]')).toBeTruthy();
  expect(document.querySelector('[data-row="T3"] [data-row-label] [data-icon="error"]')).toBeNull();
  list.rerender(<TestWorkspace data={listData}><HomeTaskList mode="other" widthTier="wide" /></TestWorkspace>);
  expect(document.querySelector('[data-inbox-section="awaited"] [data-row="T1"]')).toBeTruthy();
  expect(document.querySelector('[data-row="T1"] [data-row-label] [data-icon="pause"]')).toBeNull();
  list.unmount();
  renderTree(data(), "T1", "T1");
  const inTree = (id: string) => document.querySelector(`[data-family-row="${id}"] [data-icon]:not([data-icon="right"])`)?.getAttribute("data-icon");
  expect([inTree("T1"), inTree("T2"), inTree("T3")]).toEqual(["pause", "held", "error"]);
});

test("unrelated re-renders of FamilyTree do not read list scrollTop", () => {
  const data = treeData();
  const index = indexTasks(data.tasks);
  const view = render(<TestWorkspace data={data}><FamilyTree root={data.tasks[0]!} current="T2" index={index} onPick={() => {}} /></TestWorkspace>);
  const list = document.querySelector<HTMLElement>("[data-family-panel] > div")!;
  let top = 40;
  const reads = vi.fn(() => top);
  Object.defineProperty(list, "scrollTop", { configurable: true, get: reads, set: (v: number) => { top = v; } });

  fireEvent.scroll(list);
  flushScroll(list);
  reads.mockClear();

  view.rerender(<TestWorkspace data={data}><FamilyTree root={data.tasks[0]!} current="T2" index={index} onPick={() => {}} /></TestWorkspace>);
  expect(reads).not.toHaveBeenCalled();
});

test("scrolling FamilyTree toggles data-scrolled on the list without re-rendering the tree", () => {
  const data = treeData();
  const index = indexTasks(data.tasks);
  const renders = vi.fn();
  render(
    <TestWorkspace data={data}>
      <Profiler id="family-tree" onRender={renders}>
        <FamilyTree root={data.tasks[0]!} current="T2" index={index} onPick={() => {}} />
      </Profiler>
    </TestWorkspace>,
  );
  const list = document.querySelector<HTMLElement>("[data-family-panel] > div")!;
  renders.mockClear();

  list.scrollTop = 48;
  fireEvent.scroll(list);
  flushScroll(list);
  expect(list.hasAttribute("data-scrolled")).toBe(true);
  expect(renders).not.toHaveBeenCalled();

  list.scrollTop = 0;
  fireEvent.scroll(list);
  flushScroll(list);
  expect(list.hasAttribute("data-scrolled")).toBe(false);
  expect(renders).not.toHaveBeenCalled();
});

test("switching current, folding a sibling branch, or re-rendering with a fresh onPick leaves unchanged family rows un-rendered", () => {
  const tasks = [
    dto({ id: "T1", title: "Root work" }),
    dto({ id: "T2", title: "First child", parentId: "T1" }),
    dto({ id: "T3", title: "Second child", parentId: "T1" }),
    dto({ id: "T4", title: "Branch child", parentId: "T1" }),
    dto({ id: "T5", title: "Unchanged sibling", parentId: "T1" }),
    dto({ id: "T6", title: "Grandchild under branch", parentId: "T4" }),
  ];
  const data = screenData(tree({ tasks }));
  const index = indexTasks(data.tasks);
  const unchanged = index.byId.get("T5")!;
  let siblingReads = 0;
  Object.defineProperty(unchanged, "title", {
    configurable: true,
    enumerable: true,
    get() { siblingReads += 1; return "Unchanged sibling"; },
  });

  const picked = vi.fn();
  const view = render(
    <TestWorkspace data={data}>
      <FamilyTree root={data.tasks[0]!} current="T2" index={index} onPick={(id) => picked(id)} />
    </TestWorkspace>,
  );
  expect(document.querySelector('[data-family-row="T2"][data-family-here]')).toBeTruthy();
  expect(document.querySelector('[data-family-row="T5"]')).toBeTruthy();
  expect(siblingReads).toBeGreaterThan(0);

  siblingReads = 0;
  view.rerender(
    <TestWorkspace data={data}>
      <FamilyTree root={data.tasks[0]!} current="T3" index={index} onPick={(id) => picked(id)} />
    </TestWorkspace>,
  );
  expect(document.querySelector('[data-family-row="T3"][data-family-here]')).toBeTruthy();
  expect(document.querySelector('[data-family-row="T2"][data-family-here]')).toBeNull();
  expect(siblingReads).toBe(0);

  fireEvent.click(document.querySelector<HTMLButtonElement>('[data-family-row="T5"] [data-family-go]')!);
  expect(picked).toHaveBeenCalledWith("T5");

  siblingReads = 0;
  const foldT4 = document.querySelector<HTMLButtonElement>('[data-family-row="T4"] [data-family-fold]')!;
  fireEvent.click(foldT4);
  expect(document.querySelector('[data-family-row="T6"]')).toBeTruthy();
  fireEvent.click(foldT4);
  expect(document.querySelector('[data-family-row="T6"]')).toBeNull();
  expect(siblingReads).toBe(0);

  view.rerender(
    <TestWorkspace data={data}>
      <FamilyTree root={data.tasks[0]!} current="T3" index={index} onPick={(id) => picked(id)} />
    </TestWorkspace>,
  );
  expect(siblingReads).toBe(0);
});
