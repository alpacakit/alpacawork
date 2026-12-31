import { viewsOf,searchAnswer,indexOf } from './fixtures';
import { beforeAll,beforeEach,afterEach,expect,test,vi } from "vitest";
import { act,cleanup,render,waitFor } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import { Workbench } from "../src/features/shell/Workbench";
import { OpenTaskTabBody } from "../src/features/inbox/TaskTabs";
import { useViewStore } from "../src/state/view-store";
import { useDialogStore } from "../src/state/dialog-store";
import { draftKey,useDraftStore } from "../src/features/forms/draft-store";
import { TestWorkspace,at,dto,screenData,tree } from "./fixtures";
import { seedDraft } from "./draft-fixture";
import { queryClient } from "../src/data/query-client";
import { readState, receiveFullIndex, resources } from "../src/data/resources";
import { restoreReadScope } from "../src/data/read-model";
import { openScreenLink, useUrlBootstrap } from "../src/state/bootstrap";

const workspace = () => screenData(tree({ tasks: [
  dto({ id: "T1", title: "Parent" }),
  dto({ id: "T11", parentId: "T1", path: "tasks/T11", title: "Child" }),
  dto({ id: "T111", parentId: "T11", path: "tasks/T111", title: "Grandchild" }),
] }));
const mount = () => render(<TestWorkspace data={workspace()}><Workbench /></TestWorkspace>);
const flush = async () => act(async () => { await Promise.resolve(); });

beforeAll(() => startI18n());
beforeEach(() => {
  queryClient.clear();
  history.replaceState(null, "", "/");
  useViewStore.setState(useViewStore.getInitialState());
  useDialogStore.setState({ dialog: null });
  useDraftStore.setState({ entries: {}, unavailable: false });
  sessionStorage.clear();
  localStorage.clear();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

test("one open action writes one entry, while tab and search edits replace", async () => {
  mount();
  const push = vi.spyOn(history, "pushState");
  const replace = vi.spyOn(history, "replaceState");
  act(() => useViewStore.getState().openTask("T1", { reader: true }));
  await flush();
  expect(new URL(location.href).searchParams.get("task")).toBe("T1");
  expect(push).toHaveBeenCalledTimes(1);
  act(() => useViewStore.getState().setReaderPane("task"));
  await flush();
  expect(new URL(location.href).searchParams.get("tab")).toBeNull();
  expect(push).toHaveBeenCalledTimes(1);
  expect(replace).not.toHaveBeenCalled();
  act(() => useViewStore.getState().openTask("T1", { pane: "task", reader: true }));
  await flush();
  expect(push).toHaveBeenCalledTimes(1);
  act(() => useViewStore.getState().setQuery("one"));
  await flush();
  act(() => useViewStore.getState().setQuery("two"));
  await flush();
  expect(push).toHaveBeenCalledTimes(2);
  expect(new URL(location.href).searchParams.get("q")).toBe("two");
});

test("shared URL and popstate apply a validated snapshot without writing it back as a step", async () => {
  history.replaceState(null, "", "/?task=T11&tab=task&q=Child");
  mount();
  expect(useViewStore.getState()).toMatchObject({ selected: "T11", query: "Child",
    reader: { open: true, pane: "task" } });
  history.replaceState({ alpacaworkNavigation: 1 }, "", "/?task=T998&tab=rule:missing&q=kept");
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ error: {
    code: "not_found", message: "No task", retry: "fix",
  } }), { status: 404, headers: { "Content-Type": "application/json" } }));
  const push = vi.spyOn(history, "pushState");
  const replace = vi.spyOn(history, "replaceState");
  act(() => window.dispatchEvent(new PopStateEvent("popstate")));
  await waitFor(() => expect(useViewStore.getState()).toMatchObject({ selected: null, query: "kept",
    reader: { open: false } }));
  expect([...new URL(location.href).searchParams]).toEqual([["q", "kept"]]);
  expect(push).not.toHaveBeenCalled();
  // The step is written over as the URL is read: its addresses kept while looked up, then left out once missing.
  expect(replace.mock.calls.length).toBeLessThanOrEqual(2);
});

test("a task read only once it is opened adds no second step to pass over with Back", async () => {
  const late = tree({ tasks: [dto({ id: "T9", title: "Read late", state: "done" })] });
  const [view] = viewsOf(late);
  let answer!: (response: Response) => void;
  vi.spyOn(globalThis, "fetch").mockImplementation(url => new Promise(done => { if (String(url).includes("task/view")) answer = done; }));
  mount();
  const push = vi.spyOn(history, "pushState");
  act(() => openScreenLink("/?task=T9"));
  await waitFor(() => expect(answer).toBeTruthy());
  await act(async () => { answer(Response.json(view)); });
  // The list that holds the task is chosen once the task is known, over the step its opening took.
  await waitFor(() => expect(new URL(location.href).searchParams.get("tasks")).toBe("other"));
  expect(push).toHaveBeenCalledTimes(1);
});

test("a direct link survives a temporary address lookup failure", async () => {
  history.replaceState(null, "", "/?task=T999");
  const fetcher = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
  mount();
  await waitFor(() => expect(fetcher).toHaveBeenCalled());
  await flush();
  expect(new URL(location.href).searchParams.get("task")).toBe("T999");
});

test("opening a task link keeps its event and agent view", async () => {
  history.replaceState(null, "", "/?task=T1&agent=1&event=log:test");
  mount();
  expect(document.querySelector("[data-reader-mode='embedded']")).toBeTruthy();
  expect(new URL(location.href).searchParams.get("agent")).toBe("1");
  expect(new URL(location.href).searchParams.get("event")).toBe("log:test");
});

test("an unknown rule tab is repaired in place", () => {
  const value = tree({ tasks: [dto({ files: [
    { name: "report.md", size: 8, revision: "a".repeat(64), at },
  ] })] });
  const shared = screenData(value);
  history.replaceState(null, "", "/?task=T1&tab=rule%3Agoal");
  render(<TestWorkspace data={shared}><Workbench /></TestWorkspace>);
  expect(useViewStore.getState().reader.pane).toBe("task");
  expect(new URL(location.href).searchParams.get("tab")).toBeNull();
  history.replaceState({ alpacaworkNavigation: 1 }, "", "/?task=T1&tab=rule%3Agone");
  act(() => window.dispatchEvent(new PopStateEvent("popstate")));
  expect(useViewStore.getState().reader.pane).toBe("task");
  expect(new URL(location.href).searchParams.get("tab")).toBeNull();
});

test("navigation away and back keeps a stored draft", () => {
  const key = draftKey("/fixture", "project", null);
  seedDraft(key, { values: { name: "Unsent", cwd: "", parent: "" } });
  history.replaceState(null, "", "/?task=T1");
  mount();
  act(() => useViewStore.getState().openTask("T11", { reader: true }));
  act(() => window.dispatchEvent(new PopStateEvent("popstate")));
  expect(useDraftStore.getState().entries[key]?.values.name).toBe("Unsent");
});

test("a task followed from the open reader stays open: the URL is read once the store's navigation is written", async () => {
  // The page was opened on T1's address, looked up from the server (as a task not in the list first is).
  history.replaceState(null, "", "/?task=T1");
  queryClient.setQueryData(resources.taskView("/fixture", "T1").queryKey, () => ({ ...viewsOf(tree({ tasks: [dto({ id: 'T1' })] })).find(view => view.task.id === 'T1')!, resolved: { row: searchAnswer(['T1']).rows[0]!, ancestors: [] } }));
  mount();
  await flush();
  expect(useViewStore.getState().selected).toBe("T1");
  // A reference pressed in T1's report: the press's own render runs the URL's repair before the URL is written.
  act(() => useViewStore.getState().openTask("T11", { reader: true }));
  await flush();
  await flush();
  expect(useViewStore.getState().selected).toBe("T11");
  expect(new URL(location.href).searchParams.get("task")).toBe("T11");
});

test("the Files tab keeps its folder path while image slides replace one history entry", async () => {
  const file = (name: string) => ({ name, size: 8, revision: "a".repeat(64), at });
  const data = screenData(tree({ tasks: [dto({ files: [file("spec.md"), file("shots/a-light.png"), file("shots/a-dark.png"), file("work/log.txt")] })] }));
  history.replaceState(null, "", "/?task=T1&tab=files&path=shots%2F");
  render(<TestWorkspace data={data}><Workbench /></TestWorkspace>);
  expect(useViewStore.getState().filePath).toEqual({ taskId: "T1", path: "shots/" });
  const push = vi.spyOn(history, "pushState");
  act(() => useViewStore.getState().setImage("shots/a-light.png"));
  await flush();
  expect(new URL(location.href).searchParams.get("path")).toBe("shots/");
  expect(new URL(location.href).searchParams.get("image")).toBe("shots/a-light.png");
  expect(push).toHaveBeenCalledTimes(1);
  act(() => useViewStore.getState().setImage("shots/a-dark.png"));
  await flush();
  expect(push).toHaveBeenCalledTimes(1);
  expect(new URL(location.href).searchParams.get("path")).toBe("shots/");
  expect(new URL(location.href).searchParams.get("image")).toBe("shots/a-dark.png");
  act(() => useViewStore.getState().setImage(null));
  await flush();
  expect(new URL(location.href).searchParams.get("image")).toBeNull();
  // A path that names nothing in the task is dropped from the entry.
  history.replaceState({ alpacaworkNavigation: 1 }, "", "/?task=T1&tab=files&path=gone.png");
  act(() => window.dispatchEvent(new PopStateEvent("popstate")));
  expect([useViewStore.getState().filePath?.path, useViewStore.getState().image]).toEqual(["", null]);
  expect([...new URL(location.href).searchParams.keys()]).toEqual(["task", "tab"]);
});

test("the work files' sheet opens from the URL only when files exist under work/", () => {
  const file = (name: string) => ({ name, size: 8, revision: "a".repeat(64), at });
  const withoutWork = screenData(tree({ tasks: [dto({ files: [file("report.md"), file("run.log")] })] }));
  history.replaceState(null, "", "/?task=T1&tab=files&path=work%2F");
  render(<TestWorkspace data={withoutWork}><Workbench /></TestWorkspace>);
  expect(useViewStore.getState().filePath).toBeNull();
  cleanup();
  const withWork = screenData(tree({ tasks: [dto({ files: [file("report.md"), file("work/run.log")] })] }));
  history.replaceState(null, "", "/?task=T1&tab=files&path=work%2F");
  render(<TestWorkspace data={withWork}><Workbench /></TestWorkspace>);
  expect(useViewStore.getState().filePath).toEqual({ taskId: "T1", path: "work/" });
});

test("an empty restored file list keeps a folder link until the live list confirms it is missing", async () => {
  function Navigation() {
    useUrlBootstrap();
    return null;
  }
  const value = tree({ tasks: [dto({ files: [] })] });
  const data = screenData(value);
  const index = indexOf(value);
  const files = resources.taskFiles(value.root, "T1").queryKey;
  restoreReadScope(queryClient, false);
  expect(readState(queryClient, files).assessment).toMatchObject({ state: "current", project: false });
  history.replaceState(null, "", "/?task=T1&tab=files&path=images%2F");
  render(<TestWorkspace data={data}><Navigation /></TestWorkspace>);
  await flush();
  expect(useViewStore.getState().filePath?.path).toBe("images/");
  expect(new URL(location.href).searchParams.get("path")).toBe("images/");

  act(() => { receiveFullIndex(queryClient, index); });
  await waitFor(() => expect(new URL(location.href).searchParams.get("path")).toBeNull());
  expect(useViewStore.getState().filePath).toBeNull();
});

test("a picture opens in the slider from its folder URL, and a work picture opens from work/", async () => {
  const file = (name: string) => ({ name, size: 8, revision: "a".repeat(64), at });
  const data = screenData(tree({ tasks: [dto({ files: [file("demo/shot.png"), file("work/sample.png"), file("work/log.txt")] })] }));
  history.replaceState(null, "", "/?task=T1&tab=files&path=demo%2F&image=demo%2Fshot.png");
  render(<TestWorkspace data={data}><Workbench /></TestWorkspace>);
  expect([useViewStore.getState().filePath?.path, useViewStore.getState().image]).toEqual(["demo/", "demo/shot.png"]);
  await waitFor(() => expect(document.querySelector("[data-image-slider-modal]")).toBeTruthy());
  history.replaceState({ alpacaworkNavigation: 1 }, "", "/?task=T1&tab=files&path=work%2F&image=work%2Fsample.png");
  act(() => window.dispatchEvent(new PopStateEvent("popstate")));
  expect([useViewStore.getState().filePath?.path ?? "", useViewStore.getState().image]).toEqual(["work/", "work/sample.png"]);
});

test("with a document open beside the Files tab, its chips still move to their lists", async () => {
  const file = (name: string) => ({ name, size: 8, revision: "a".repeat(64), at });
  const data = screenData(tree({ tasks: [dto({ files: [file("notes.md"), file("data/report.md"), file("data/a.json"), file("work/demo/log.txt")] })] }));
  history.replaceState(null, "", "/?task=T1&tab=files&view=T1%2Fnotes.md");
  render(<TestWorkspace data={data}><Workbench /></TestWorkspace>);
  const chip = (path: string) => document.querySelector<HTMLElement>(`[data-files-folders] [data-seg="${path}"]`)!;
  await waitFor(() => expect(chip("work/")).toBeTruthy());
  for (const path of ["work/", "data/"]) {
    act(() => chip(path).click());
    await flush();
    expect([useViewStore.getState().filePath?.path, useViewStore.getState().view]).toEqual([path, "T1/notes.md"]);
  }
});

test("the Files tab kept while the next tab is read keeps the document opened over it", async () => {
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise(() => {}));
  const file = (name: string) => ({ name, size: 8, revision: "a".repeat(64), at });
  const data = screenData(tree({ tasks: [dto({ files: [file("notes.md"), file("work/a.txt")] })] }));
  history.replaceState(null, "", "/?task=T1&tab=files&path=work%2F&view=T1%2Fnotes.md");
  render(<TestWorkspace data={data}><Workbench /></TestWorkspace>);
  const opened = await waitFor(() => {
    const viewer = document.querySelector("[data-inbox-center] + [data-viewer]");
    expect(viewer).toBeTruthy();
    return viewer!;
  });
  history.pushState(null, "", "/?task=T1&view=T1%2Fwork%2Fa.txt");
  act(() => window.dispatchEvent(new PopStateEvent("popstate")));
  expect(opened.closest("[inert]")).toBeTruthy();
});

test("a confirmed missing file drops the empty viewer toolbar", async () => {
  const { findByText, container } = render(
    <TestWorkspace data={workspace()}>
      <OpenTaskTabBody task="T1" project="P1" activeTab={{ kind: "file", path: "missing.txt" }} showSource={false} onShowSource={() => {}} />
    </TestWorkspace>,
  );
  const message = await findByText(i18n.t("reader:viewer.missing"));
  expect(message.closest("[data-inbox-file-scroll]")).not.toBeNull();
  expect(container.querySelector("[data-inbox-file-bar]")).toBeNull();
});

test("a direct file image URL keeps only a picture the task holds", () => {
  const file = (name: string) => ({ name, size: 8, revision: "a".repeat(64), at });
  const data = screenData(tree({ tasks: [dto({ files: [file("shots/a.png"), file("other/b.png")] })] }));
  history.replaceState(null, "", "/?task=T1&tab=files&path=shots%2F&image=shots%2Fa.png");
  render(<TestWorkspace data={data}><Workbench /></TestWorkspace>);
  expect(useViewStore.getState().image).toBe("shots/a.png");
  expect(useViewStore.getState().filePath).toEqual({ taskId: "T1", path: "shots/" });
  history.replaceState(null, "", "/?task=T1&tab=files&path=shots%2F&image=other%2Fgone.png");
  act(() => window.dispatchEvent(new PopStateEvent("popstate")));
  expect(useViewStore.getState().image).toBeNull();
  expect(new URL(location.href).searchParams.get("image")).toBeNull();
});

test("a diff opened over the Task's own body (About) stays open when the URL is read again", () => {
  history.replaceState(null, "", "/?task=T1&tab=about&view=T1%2Fdiffs%2Fa.diff");
  render(<TestWorkspace data={workspace()}><Workbench /></TestWorkspace>);
  expect([useViewStore.getState().reader.pane, useViewStore.getState().view]).toEqual(["about", "T1/diffs/a.diff"]);
  act(() => window.dispatchEvent(new PopStateEvent("popstate")));
  expect(useViewStore.getState().view).toBe("T1/diffs/a.diff");
  expect(new URL(location.href).searchParams.get("view")).toBe("T1/diffs/a.diff");
});

test("an image inside the Task files/ folder keeps its actual relative name", () => {
  const file = { name: "files/pic.png", size: 8, revision: "a".repeat(64), at };
  const data = screenData(tree({ tasks: [dto({ files: [file] })] }));
  history.replaceState(null, "", "/?task=T1&tab=files&path=files%2F&image=files%2Fpic.png");
  render(<TestWorkspace data={data}><Workbench /></TestWorkspace>);
  expect(useViewStore.getState().image).toBe("files/pic.png");
  expect(useViewStore.getState().filePath).toEqual({ taskId: "T1", path: "files/" });
});
