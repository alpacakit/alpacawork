/** Desktop follows documents in history. Phone resource switches also use the browser history. */
import { beforeAll, beforeEach, afterEach, expect, test, vi } from 'vitest';
import { act, cleanup, render, fireEvent, waitFor } from '@testing-library/react';
import { startI18n } from '@alpacawork/i18n';
import type { TaskChecklistView } from '@alpacawork/contract';
import { useUrlBootstrap } from '../src/state/bootstrap';
import { useViewStore } from '../src/state/view-store';
import { queryClient } from '../src/data/query-client';
import { resources } from '../src/data/resources';
import { turnResources } from '../src/data/turns';
import { Workbench } from '../src/features/shell/Workbench';
import { usePhoneTabs } from '../src/features/inbox/phone-tabs';
import { TestWorkspace, dto, screenData, tree, at, narrowScreen, viewsOf } from './fixtures';
function Bootstrap(){useUrlBootstrap();return null;}
// The file text is asynchronous; the navigation check starts when its real link can be pressed.
const documentLink=async(name:string)=>waitFor(()=>{const link=document.querySelector<HTMLElement>(`:is([data-viewer], [data-inbox-file-scroll]) a[title="${name}"]`);expect(link).toBeTruthy();return link!;});
const viewed=()=>new URL(location.href).searchParams.get('view');
const flush=async()=>act(async()=>{await new Promise(r=>setTimeout(r,30));});
const go=async(count:number)=>act(async()=>{const done=new Promise<void>(r=>addEventListener('popstate',()=>r(),{once:true}));history.go(count);await done;});
const open=async(id:string)=>{act(()=>useViewStore.getState().openTask(id,{reader:true}));await flush();};
const nav=()=>({url:location.search, selected:useViewStore.getState().selected, path:useViewStore.getState().filePath});
beforeAll(()=>startI18n());
beforeEach(()=>{queryClient.clear();history.replaceState(null,'','/');const s=(window as any)._sessionHistory;s._entries=[s.currentEntry];s._currentIndex=0;useViewStore.setState(useViewStore.getInitialState());usePhoneTabs.setState(usePhoneTabs.getInitialState());Element.prototype.getAnimations=()=>[];});
afterEach(()=>{cleanup();queryClient.clear();vi.restoreAllMocks();vi.unstubAllGlobals();});
for(const phone of [false,true])test(`a document link A -> B follows the ${phone ? 'phone panel' : 'desktop viewer'} history`,async()=>{
 const mobile=narrowScreen(phone);
 try{
 const f=(name:string)=>({name,size:10,revision:'r1',at});const data=screenData(tree({tasks:[dto({id:'T1',files:[f('a.md'),f('work/b.md')]})]}));
 vi.spyOn(globalThis,'fetch').mockImplementation(async(input)=>{await new Promise(resolve=>setTimeout(resolve,200));return new Response(String(input).includes('a.md')?'[B](work/b.md)':'Second file');});
 render(<TestWorkspace data={data}><Workbench/></TestWorkspace>);await flush();await open('T1');
 act(()=>useViewStore.getState().openTaskFile('T1','a.md'));await flush();
 fireEvent.click(await documentLink('work/b.md'));await flush();
 expect(viewed()).toBe('T1/work/b.md');
 await go(-1);await flush();
 expect(viewed()).toBe('T1/a.md');
 await go(1);await flush();
 expect(viewed()).toBe('T1/work/b.md');
 if (phone) {
  expect(placed()?.textContent).toBe('b.md');
  openMenu(PANEL_ROW);
  expect(listed()).toEqual([['a.md', null], ['b.md', 'page']]);
 }
 }finally{mobile.restore();}
});

async function openPhoneDocuments() {
 const files = ['a.md', 'b.md'].map(name => ({ name, size: 5, revision: 'r1', at }));
 const data = screenData(tree({ tasks: [dto({ id: 'T1', files }), dto({ id: 'T2', files })] }));
 vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('File text'));
 render(<TestWorkspace data={data}><Workbench /></TestWorkspace>);
 await flush();
 await open('T1');
}

const openFile = (path: string, owner = 'T1') =>
 act(() => useViewStore.getState().openTaskFile(owner, path));
/** What the row over an opened item says, and the opened items its menu holds. */
const PANEL_ROW = '[data-viewer-dock-sheet][data-open] [data-phone-nav]';
const placed = () => document.querySelector<HTMLElement>(`${PANEL_ROW} [data-phone-placed]`);
const openMenu = (row: string) => fireEvent.click(document.querySelector(`${row} [data-phone-more]`)!);
const closeListed = (kind: string, last = false) => fireEvent.click([...document.querySelectorAll(`[data-phone-other-tab="${kind}"] ~ [data-phone-close-tab]`)].at(last ? -1 : 0)!);
const listed = () => Array.from(document.querySelectorAll('[data-phone-other-tab]'), tab => [tab.textContent, tab.getAttribute('aria-current')]);

test('opening a file again selects its existing phone tab', async () => {
 const mobile = narrowScreen(true);
 try {
  await openPhoneDocuments();
  openFile('a.md');
  openFile('b.md');
  openFile('a.md');
  expect(placed()?.textContent).toBe('a.md');
  openMenu(PANEL_ROW);
  expect(listed()).toEqual([['a.md', 'page'], ['b.md', null]]);
 } finally { mobile.restore(); }
});

test('leaving a phone panel for History keeps the item in the task’s row, and closing it there opens nothing', async () => {
 const mobile = narrowScreen(true);
 try {
  await openPhoneDocuments();
  const kept = () => document.querySelector<HTMLElement>('[data-reader-header] [data-phone-placed]');
  const toHistory = async () => {
   fireEvent.click(document.querySelector(`${PANEL_ROW} [data-reader-entry="task"]`)!);
   await waitFor(() => expect(viewed()).toBeNull());
  };
  openFile('a.md');
  await toHistory();
  await open('T2');
  expect(kept()).toBeNull();
  await open('T1');
  fireEvent.click(kept()!);
  expect(placed()?.textContent).toBe('a.md');
  expect(placed()?.getAttribute('aria-current')).toBe('page');
  openFile('b.md');
  await toHistory();
  openMenu('[data-reader-header]');
  closeListed('file', true);
  await waitFor(() => expect(kept()?.textContent).toBe('a.md'));
  expect(viewed()).toBeNull();
 } finally { mobile.restore(); }
});

test('control: cross-branch task link keeps the list scope over reload',async()=>{
 const data=screenData(tree({tasks:[dto({id:'T1'}),dto({id:'T2',parentId:'T1'}),dto({id:'T3'}),dto({id:'T4',parentId:'T3'})]}));
 const mount=()=>render(<TestWorkspace data={data}><Bootstrap/></TestWorkspace>);
 history.replaceState(null,'','/?project=P100');mount();await flush();await open('T2');await open('T4');const before=nav();cleanup();useViewStore.setState(useViewStore.getInitialState());mount();await flush();expect(nav()).toEqual(before);
});

test("the phone check opens a catalog tab for the source task’s project", async () => {
  const mobile = narrowScreen(true);
  try {
    const served = tree({ tasks: [dto({ id: "T1", title: "Reader task" }), dto({ id: "P200", kind: "project", title: "Other" })] });
    const data = screenData(served);
    const root = data.info.root;
    // A finished task outside the list, in another project, whose detail is read the first time its check opens.
    const oldTask = viewsOf(tree({
      tasks: [dto({ id: "P200", kind: "project", title: "Other" }), dto({ id: "T2", title: "Old check task", lifecycle: "archived" })],
      projectIds: { T2: "P200" },
    })).find(view => view.task.id === "T2")!;
    const summary = { unchecked: 1, ok: 0, ng: 0, excluded: 0 };
    const checklist = (text: string, project: string): TaskChecklistView => ({ summary, senders: {}, groups: [{ path: null, summary, items: [{
      id: "C1", text, pass: "Pass", how: "self", path: "Screens", version: 1, generation: 1, status: "unchecked", ngs: 0, events: [],
      source: { kind: "catalog", check: project === "P200" ? "K7" : "K1", project, revision: 1, catalogRevision: 1 },
    }] }] });
    const seedCheck = (task: string, text: string, project: string) => {
      queryClient.setQueryData(resources.history(root, task).queryKey, { pages: [{ events: [], nextBefore: null, live: null, checklist: "1:" }], pageParams: [null] });
      queryClient.setQueryData(turnResources.checklist(root, task, "1:").queryKey, { of: "1:", checklist: checklist(text, project) });
    };
    const listedProjects: string[] = [];
    let releaseCheck!: () => void;
    const checkRead = new Promise<void>(resolve => { releaseCheck = resolve; });
    const check = { id: "K7", path: "Screens", project: "P200", text: "Old check", when: "When" };
    const requestedChecks: Array<{ project: string | null; check: string | null }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
      const url = new URL(typeof input === "string" ? input : input instanceof Request ? input.url : String(input), location.origin);
      if (url.pathname.endsWith("/task/view")) {
        const task = url.searchParams.get("task")!;
        return Response.json(task === "T2" ? oldTask : viewsOf(served).find(view => view.task.id === task));
      }
      if (url.pathname.endsWith("checklist/list")) {
        const project = url.searchParams.get("project")!;
        listedProjects.push(project);
        const inFolder = url.searchParams.get("under") === check.path;
        const checks = project === check.project && inFolder ? [check] : [];
        const folders = project === check.project && !inFolder ? [{ path: check.path, when: check.when, project, count: 1 }] : [];
        return Response.json({ projects: [], folders, checks, splitSuggested: false });
      }
      if (url.pathname.endsWith("/checklist/get")) {
        requestedChecks.push({ project: url.searchParams.get("project"), check: url.searchParams.get("check") });
        await checkRead;
        return Response.json({ check: { ...check, pass: "Pass", how: "self", sourceTasks: ["T2"], revision: 1, catalogRevision: 1 } });
      }
      if (url.pathname.endsWith("deliverable/get")) {
        const task = url.searchParams.get("task")!;
        return Response.json({ task, item: "C1", text: task === "T2" ? "Old check" : "Reader check", verdicts: [], now: { status: "unchecked", verdict: null }, through: 0, asOf: null });
      }
      if (url.pathname.endsWith("task/checklist/timeline")) {
        const task = url.searchParams.get("task")!;
        return Response.json({ task, item: "C1", runs: {}, entries: [] });
      }
      if (url.pathname.endsWith("task/checklist")) {
        const task = url.searchParams.get("task")!;
        return Response.json(checklist(task === "T2" ? "Old check" : "Reader check", task === "T2" ? "P200" : "P100"));
      }
      return new Response("File text");
    });
    const catalog = () => document.querySelector<HTMLElement>("[data-check-catalog]");
    render(<TestWorkspace data={data}><Workbench /></TestWorkspace>);
    await flush();
    seedCheck("T1", "Reader check", "P100");
    act(() => useViewStore.getState().openTask("T1", { reader: true }));
    act(() => useViewStore.getState().setReaderSummary(true));
    await flush();
    const activeCatalog = `${PANEL_ROW} [data-inbox-tab="check-catalog"][data-active]`;
    const gear = await waitFor(() => {
      const el = document.querySelector<HTMLButtonElement>("[data-phone-details] [data-check-catalog-open]");
      expect(el).not.toBeNull();
      return el!;
    });
    fireEvent.click(gear);
    await waitFor(() => expect(catalog()?.closest('[data-phone-panel="check-catalog"]')).toBeTruthy());
    expect(document.querySelector(activeCatalog)).not.toBeNull();
    expect(listedProjects.at(-1)).toBe("P100");
    openMenu(PANEL_ROW);
    closeListed('check-catalog');
    await waitFor(() => expect(viewed()).toBeNull());

    // An unlisted task's check takes its project from that task's own read.
    seedCheck("T2", "Old check", "P200");
    act(() => useViewStore.getState().setView("checklist:T2/C1", "task"));
    const sourceBtn = await waitFor(() => {
      const el = document.querySelector<HTMLButtonElement>("[data-check-source-btn]");
      expect(el).not.toBeNull();
      return el!;
    });
    expect(document.querySelector("[data-check-registration]")?.textContent).toBe("Other");
    fireEvent.click(sourceBtn);
    await waitFor(() => {
      expect(listedProjects.at(-1)).toBe("P200");
      expect(requestedChecks).toContainEqual({ project: "P200", check: "K7" });
    });
    await act(async () => { releaseCheck(); });
    await waitFor(() => expect(catalog()?.querySelector('[data-check="K7"] [data-check-detail]')).not.toBeNull());
    expect(document.querySelector(activeCatalog)).not.toBeNull();
    expect(document.querySelectorAll("[data-check-catalog]")).toHaveLength(1);
    openMenu(PANEL_ROW);
    expect(listed()).toHaveLength(2);
    closeListed('check-catalog');
    await waitFor(() => expect(viewed()).toBe("checklist:T2/C1"));
    expect(document.querySelector("[data-check-stage]")?.textContent).toContain("Old check");
  } finally { mobile.restore(); }
});
