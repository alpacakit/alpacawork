/** Desktop follows documents in history. On a phone, the resource panel takes one history step. */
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
 expect(viewed()).toBe(phone ? null : 'T1/a.md');
 await go(1);await flush();
 expect(viewed()).toBe('T1/work/b.md');
 if (phone) {
  const tabs = document.querySelectorAll('[data-phone-panel-tabs] [role="tab"]');
  expect(Array.from(tabs, tab => [tab.textContent, tab.getAttribute('aria-selected')]))
   .toEqual([['a.md', 'false'], ['b.md', 'true']]);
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
const phoneTabs = () => Array.from(document.querySelectorAll('[data-phone-panel-tabs] [role="tab"]'),
 tab => [tab.textContent, tab.getAttribute('aria-selected')]);

test('opening a file again selects its existing phone tab', async () => {
 const mobile = narrowScreen(true);
 try {
  await openPhoneDocuments();
  openFile('a.md');
  openFile('b.md');
  openFile('a.md');
  expect(phoneTabs()).toEqual([['a.md', 'true'], ['b.md', 'false']]);
 } finally { mobile.restore(); }
});

test('closing a phone panel keeps that task’s tabs available to reopen', async () => {
 const mobile = narrowScreen(true);
 try {
  await openPhoneDocuments();
  openFile('a.md');
  fireEvent.click(document.querySelector('[data-phone-panel-back]')!);
  await waitFor(() => expect(viewed()).toBeNull());
  await open('T2');
  expect(document.querySelector('[data-phone-tabs-reopen]')).toBeNull();
  await open('T1');
  fireEvent.click(document.querySelector('[data-phone-tabs-reopen]')!);
  expect(phoneTabs()).toEqual([['a.md', 'true']]);
 } finally { mobile.restore(); }
});

test('control: cross-branch task link keeps the list scope over reload',async()=>{
 const data=screenData(tree({tasks:[dto({id:'T1'}),dto({id:'T2',parentId:'T1'}),dto({id:'T3'}),dto({id:'T4',parentId:'T3'})]}));
 const mount=()=>render(<TestWorkspace data={data}><Bootstrap/></TestWorkspace>);
 history.replaceState(null,'','/?project=P100');mount();await flush();await open('T2');await open('T4');const before=nav();cleanup();useViewStore.setState(useViewStore.getInitialState());mount();await flush();expect(nav()).toEqual(before);
});

test("the phone check detail opens one catalog over its sheet, from the check's own task's project", async () => {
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
      id: "C1", text, pass: "Pass", how: "self", path: null, version: 1, generation: 1, status: "unchecked", ngs: 0, events: [],
      source: { kind: "catalog", check: "K7", project, revision: 1, catalogRevision: 1 },
    }] }] });
    const seedCheck = (task: string, text: string, project: string) => {
      queryClient.setQueryData(resources.history(root, task).queryKey, { pages: [{ events: [], nextBefore: null, live: null, checklist: "1:" }], pageParams: [null] });
      queryClient.setQueryData(turnResources.checklist(root, task, "1:").queryKey, { of: "1:", checklist: checklist(text, project) });
    };
    const listedProjects: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
      const url = new URL(typeof input === "string" ? input : input instanceof Request ? input.url : String(input), location.origin);
      if (url.pathname.endsWith("/task/view")) {
        const task = url.searchParams.get("task")!;
        return Response.json(task === "T2" ? oldTask : viewsOf(served).find(view => view.task.id === task));
      }
      if (url.pathname.endsWith("checklist/list")) {
        const project = url.searchParams.get("project")!;
        listedProjects.push(project);
        return Response.json({ projects: [], folders: [{ path: "Screens", when: "When", project, count: 1 }], checks: [], splitSuggested: false });
      }
      if (url.pathname.endsWith("deliverable/get")) {
        const task = url.searchParams.get("task")!;
        return Response.json({ task, item: "C1", text: task === "T2" ? "Old check" : "Reader check", verdicts: [], now: { status: "unchecked", verdict: null }, asOf: null });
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
    // The overview gear still opens the catalog in the reader when no item panel stands over it.
    const gear = await waitFor(() => { const el = document.querySelector<HTMLButtonElement>("[data-check-catalog-open]"); expect(el).not.toBeNull(); return el!; });
    fireEvent.click(gear);
    await waitFor(() => expect(catalog()).not.toBeNull());
    expect(catalog()!.closest("[data-viewer-dock-sheet]")).toBeNull();
    expect(document.querySelectorAll("[data-check-catalog]")).toHaveLength(1);
    fireEvent.click(catalog()!.querySelector("button")!);
    await waitFor(() => expect(catalog()).toBeNull());

    // An unlisted task's check takes its project from that task's own read, reading its detail the first time.
    seedCheck("T2", "Old check", "P200");
    act(() => useViewStore.getState().setView("checklist:T2/C1", "task"));
    await waitFor(() => expect(document.querySelector("[data-phone-panel]")).not.toBeNull());
    await waitFor(() => expect(document.querySelector("[data-check-stage]")).not.toBeNull());
    const sourceBtn = await waitFor(() => { const el = document.querySelector<HTMLButtonElement>("[data-check-source-btn]"); expect(el).not.toBeNull(); return el!; });
    expect(document.querySelector("[data-check-meta-source]")?.textContent).toContain("This project");
    fireEvent.click(sourceBtn);
    await waitFor(() => expect(catalog()).not.toBeNull());
    expect(catalog()!.closest("[data-viewer-dock-sheet]")).not.toBeNull();
    expect(document.querySelectorAll("[data-check-catalog]")).toHaveLength(1);
    await waitFor(() => expect(listedProjects.at(-1)).toBe("P200"));
    expect(document.querySelector("[data-phone-tab]")?.closest("[inert]")).not.toBeNull();
    fireEvent.click(catalog()!.querySelector("button")!);
    await waitFor(() => expect(catalog()).toBeNull());
    expect(document.querySelector("[data-phone-tab]")?.closest("[inert]")).toBeNull();

    // The overview gear opens in the sheet too while another task's panel is open, for the gear's project.
    const backgroundGear = await waitFor(() => {
      const el = document.querySelector<HTMLButtonElement>("[data-phone-details] [data-check-catalog-open]");
      expect(el).not.toBeNull();
      return el!;
    });
    fireEvent.click(backgroundGear);
    await waitFor(() => expect(catalog()).not.toBeNull());
    expect(catalog()!.closest("[data-viewer-dock-sheet]")).not.toBeNull();
    expect(document.querySelectorAll("[data-check-catalog]")).toHaveLength(1);
    await waitFor(() => expect(listedProjects.at(-1)).toBe("P100"));
    expect(document.querySelector("[data-phone-tab]")?.closest("[inert]")).not.toBeNull();
    fireEvent.click(catalog()!.querySelector("button")!);
    await waitFor(() => expect(catalog()).toBeNull());
    expect(document.querySelector("[data-phone-tab]")?.closest("[inert]")).toBeNull();

    // A check the reader's own task owns draws one catalog in the sheet too, not a second one behind it.
    act(() => useViewStore.getState().setView("checklist:T1/C1", "task"));
    await waitFor(() => expect(document.querySelector("[data-check-stage]")?.textContent).toContain("Reader check"));
    const ownSource = await waitFor(() => { const el = document.querySelector<HTMLButtonElement>("[data-check-source-btn]"); expect(el).not.toBeNull(); return el!; });
    fireEvent.click(ownSource);
    await waitFor(() => expect(catalog()).not.toBeNull());
    expect(catalog()!.closest("[data-viewer-dock-sheet]")).not.toBeNull();
    expect(document.querySelectorAll("[data-check-catalog]")).toHaveLength(1);

    // Closing the panel keeps its frame for a moment; the catalog opens once, in the reader behind it.
    fireEvent.click(catalog()!.querySelector("button")!);
    await waitFor(() => expect(catalog()).toBeNull());
    act(() => useViewStore.getState().setView(null));
    const closingGear = document.querySelector<HTMLButtonElement>("[data-phone-details] [data-check-catalog-open]")!;
    await act(async () => { fireEvent.click(closingGear); await new Promise(r => setTimeout(r, 0)); });
    expect(document.querySelector("[data-viewer-dock-sheet]")).not.toBeNull();
    expect(document.querySelectorAll("[data-check-catalog]")).toHaveLength(1);
    expect(catalog()!.closest("[data-viewer-dock-sheet]")).toBeNull();
    fireEvent.click(catalog()!.querySelector("button")!);
    await waitFor(() => expect(catalog()).toBeNull());
  } finally { mobile.restore(); }
});
