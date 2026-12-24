import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ComponentProps } from "react";

vi.mock("@/data/queries", async original => ({ ...await original<object>(), useProjects: () => [], useWorkspaceInfo: () => "root" }));
import { api } from "@/data/resources";
import { CheckCatalogPanel } from "@/features/checks/CheckCatalogPanel";

function Catalog({ project, view }: Pick<ComponentProps<typeof CheckCatalogPanel>, "project" | "view">) {
  const [scope, setScope] = useState(view?.scope);
  return <CheckCatalogPanel project={project} view={{ ...view, scope }} onScopeChange={setScope} />;
}

const top = { projects: [], splitSuggested: false, checks: [],
  folders: [{ path: "Screens", when: "When a screen changes", project: "P1", count: 1 }] };
const found = { projects: [], splitSuggested: false, folders: [],
  checks: [{ id: "K7", project: "P1", path: "Screens/Phone", text: "Nothing runs off a phone's width", when: "When a phone screen changes" }] };

/** What `get` finds once it is there. */
const once = <T,>(get: () => T | null | undefined) => waitFor(() => get() ?? (() => { throw new Error("not there yet"); })());

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

test("the list's search asks once the typing rests, keeps the last list until the matches are read, and changes it all at once", async () => {
  // Each read answers when the test says, so what stands between asking and answering can be seen.
  const asked: { text: string; answer: (listed: unknown) => void }[] = [];
  vi.spyOn(api, "request").mockImplementation(url => new Promise(answer => {
    asked.push({ text: new URL(String(url), "http://x").searchParams.get("text") ?? "", answer });
  }) as never);
  const answer = async (text: string, listed: unknown) => {
    const read = await once(() => asked.find(each => each.text === text));
    asked.splice(asked.indexOf(read), 1);
    await act(async () => read.answer(listed));
  };
  // The top's list is not kept once the search has left it, so clearing the words reads it again.
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  const { container, queryByText } = render(<QueryClientProvider client={client}><Catalog project="P1" /></QueryClientProvider>);
  await answer("", top);
  await waitFor(() => expect(container.querySelector('[data-check-folder="Screens"]')).not.toBeNull());
  const field = container.querySelector<HTMLInputElement>('input[name="check-search"]')!;
  const path = () => queryByText("Screens/Phone", { exact: true });

  for (const typed of ["s", "sc", "scr"]) fireEvent.change(field, { target: { value: typed } });
  await waitFor(() => expect(asked.map(each => each.text)).toEqual(["scr"]));
  expect(container.querySelector('[data-check-folder="Screens"]')).not.toBeNull();
  await answer("scr", found);
  // The folder goes in the same drawing the matches come in.
  await waitFor(() => expect(path()).not.toBeNull());
  expect(container.querySelector('[data-check-folder="Screens"]')).toBeNull();

  fireEvent.change(field, { target: { value: "" } });
  await waitFor(() => expect(asked.map(each => each.text)).toEqual([""]));
  // Until the top is read, the matches stay as matches, each with its folder said under it.
  expect(path()).not.toBeNull();
  await answer("", top);
  await waitFor(() => expect(container.querySelector('[data-check-folder="Screens"]')).not.toBeNull());
  expect(container.querySelector('[data-check="K7"]')).toBeNull();
});

test("asking again for a folder that could not be read keeps it open on its failure until the read settles", async () => {
  const pending: ((listed: unknown) => void)[] = [];
  vi.spyOn(api, "request").mockImplementation(url => {
    const under = new URL(String(url), "http://x").searchParams.get("under");
    if (!under) return Promise.resolve(top) as never;
    return (pending.length ? new Promise(answer => pending.push(answer)) : (pending.push(() => {}), Promise.reject(new Error("down")))) as never;
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { container } = render(<QueryClientProvider client={client}><Catalog project="P1" /></QueryClientProvider>);
  const folder = await once(() => container.querySelector<HTMLElement>('[data-check-folder="Screens"]'));
  fireEvent.click(folder.querySelector("button")!);
  const retry = await once(() => folder.querySelector<HTMLButtonElement>("[data-read-failure] button"));
  fireEvent.click(retry);
  await waitFor(() => expect(pending).toHaveLength(2));
  expect(folder.querySelector("[data-read-failure]")).not.toBeNull();
  expect(folder.querySelector("[data-disclosure-clip]")!.parentElement!.hasAttribute("inert")).toBe(false);
  await act(async () => pending[1]!({ ...top, folders: [], checks: found.checks }));
  await waitFor(() => expect(folder.querySelector('[data-check="K7"]')).not.toBeNull());
});

test("choosing a registration scope asks the list for it and keeps it when the search words clear", async () => {
  const asked: URL[] = [];
  vi.spyOn(api, "request").mockImplementation(url => { asked.push(new URL(String(url), "http://x")); return Promise.resolve(top) as never; });
  const { container } = render(<QueryClientProvider client={new QueryClient()}><Catalog project="P1" /></QueryClientProvider>);
  await waitFor(() => expect(container.querySelector('[data-check-folder="Screens"]')).not.toBeNull());
  expect(asked[0]!.searchParams.get("scope")).toBeNull();
  const global = container.querySelector<HTMLButtonElement>('[data-seg="global"]')!;
  fireEvent.click(global);
  await waitFor(() => expect(asked.some(url => url.searchParams.get("scope") === "global")).toBe(true));
  expect(global.getAttribute("aria-current")).toBe("true");
  const field = container.querySelector<HTMLInputElement>('input[name="check-search"]')!;
  fireEvent.change(field, { target: { value: "scr" } });
  fireEvent.change(field, { target: { value: "" } });
  expect(global.getAttribute("aria-current")).toBe("true");
});

test("switching scope drops the previous scope's rows and folders before reading the new list", async () => {
  const pending: { params: URLSearchParams; answer: (listed: unknown) => void }[] = [];
  vi.spyOn(api, "request").mockImplementation(url => new Promise(answer => {
    pending.push({ params: new URL(String(url), "http://x").searchParams, answer });
  }) as never);
  const answer = async (match: (params: URLSearchParams) => boolean, listed: unknown) => {
    const read = await once(() => pending.find(entry => match(entry.params)));
    pending.splice(pending.indexOf(read), 1);
    await act(async () => read.answer(listed));
  };
  const allTop = { projects: [], splitSuggested: false, checks: [],
    folders: [{ path: "Screens", when: "When a screen changes", project: "P1", count: 2 }] };
  const openFolder = { projects: [], splitSuggested: false, folders: [],
    checks: [{ id: "K7", project: "P1", path: "Screens", text: "Old check", when: "When a screen changes" }] };
  const globalTop = { projects: [], splitSuggested: false, checks: [],
    folders: [{ path: "Global", when: "Global work", project: null, count: 1 }] };
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  const { container } = render(<QueryClientProvider client={client}><Catalog project="P1" /></QueryClientProvider>);
  await answer(params => !params.get("under") && !params.get("scope"), allTop);
  const folder = await once(() => container.querySelector<HTMLElement>('[data-check-folder="Screens"]'));
  fireEvent.click(folder.querySelector("button")!);
  await answer(params => params.get("under") === "Screens", openFolder);
  await waitFor(() => expect(container.querySelector('[data-check="K7"]')).not.toBeNull());

  fireEvent.click(container.querySelector<HTMLButtonElement>('[data-seg="global"]')!);
  // While the global list is read, the old scope's rows and folder are gone; no hidden folder is read for the new scope.
  await waitFor(() => expect(container.querySelector('[data-check="K7"]')).toBeNull());
  expect(container.querySelector('[data-check-folder="Screens"]')).toBeNull();
  expect(pending.some(entry => entry.params.get("scope") === "global" && entry.params.get("under") === "Screens")).toBe(false);
  await answer(params => params.get("scope") === "global" && !params.get("under"), globalTop);
  await waitFor(() => expect(container.querySelector('[data-check-folder="Global"]')).not.toBeNull());
});

test("switching scope keeps focus on the scope choice when the opened check appears again", async () => {
  const check = { id: "K7", project: "P1", path: "Screens", text: "The opened check", when: "When a screen changes" };
  vi.spyOn(api, "request").mockImplementation(url => {
    const request = new URL(String(url), "http://x");
    if (request.pathname.endsWith("/checklist/get")) return Promise.resolve({
      check: { ...check, pass: "The screen fits", how: "self", sourceTasks: [], revision: 1, catalogRevision: 1 },
    }) as never;
    if (!request.searchParams.get("under")) return Promise.resolve({ projects: [], splitSuggested: false, checks: [],
      folders: [{ path: "Screens", when: "When a screen changes", project: "P1", count: 1 }] }) as never;
    return Promise.resolve({ projects: [], splitSuggested: false, folders: [], checks: [check] }) as never;
  });
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  const { container } = render(<QueryClientProvider client={client}><Catalog project="P1" view={{ check: "K7", path: "Screens" }} /></QueryClientProvider>);
  const row = await once(() => container.querySelector<HTMLElement>('[data-check="K7"] button'));
  await waitFor(() => expect(document.activeElement).toBe(row));
  const project = container.querySelector<HTMLButtonElement>('[data-seg="project"]')!;
  project.focus();
  fireEvent.click(project);
  await waitFor(() => expect(container.querySelector('[data-check="K7"]')).not.toBeNull());
  expect(document.activeElement).toBe(project);
});

test("a hidden open child is not read for a new scope, and reopening its parent re-reads it in place", async () => {
  const asked: URL[] = [];
  let childReads = 0;
  let resolveChild: ((listed: unknown) => void) | null = null;
  const list = (folders: unknown[], checks: unknown[]) => ({ projects: [], splitSuggested: false, folders, checks });
  const childFolder = { path: "Parent/Child", when: "Child work", project: "P1", count: 1 };
  vi.spyOn(api, "request").mockImplementation(url => {
    const parsed = new URL(String(url), "http://x");
    asked.push(parsed);
    const under = parsed.searchParams.get("under");
    if (!under) return Promise.resolve(list([{ path: "Parent", when: "Parent work", project: "P1", count: 2 }], [])) as never;
    if (under === "Parent") return Promise.resolve(list([childFolder], [])) as never;
    childReads++;
    if (childReads === 1) return Promise.resolve(list([], [
      { id: "K7", project: "P1", path: "Parent/Child", text: "Child check", when: "Child work" }])) as never;
    return new Promise(answer => { resolveChild = answer; }) as never;
  });
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  const { container } = render(<QueryClientProvider client={client}><Catalog project="P1" /></QueryClientProvider>);
  const parent = await once(() => container.querySelector<HTMLElement>('[data-check-folder="Parent"]'));
  fireEvent.click(parent.querySelector("button")!);
  const child = await once(() => container.querySelector<HTMLElement>('[data-check-folder="Parent/Child"]'));
  fireEvent.click(child.querySelector("button")!);
  await waitFor(() => expect(container.querySelector('[data-check="K7"]')?.textContent).toContain("Child check"));
  expect(childReads).toBe(1);

  // Reopening the parent reads the open child again in place while its previous row stays drawn.
  fireEvent.click(parent.querySelector("button")!);
  await waitFor(() => expect(parent.querySelector("button")!.getAttribute("aria-expanded")).toBe("false"));
  fireEvent.click(parent.querySelector("button")!);
  await waitFor(() => expect(parent.querySelector("button")!.getAttribute("aria-expanded")).toBe("true"));
  await waitFor(() => expect(childReads).toBe(2));
  expect(container.querySelector('[data-check="K7"]')?.textContent).toContain("Child check");
  await act(async () => resolveChild!(list([], [
    { id: "K7", project: "P1", path: "Parent/Child", text: "Child check refreshed", when: "Child work" }])));
  await waitFor(() => expect(container.querySelector('[data-check="K7"]')?.textContent).toContain("Child check refreshed"));

  // While the parent is closed again, switching scope does not read the hidden open child for the new scope.
  fireEvent.click(parent.querySelector("button")!);
  await waitFor(() => expect(parent.querySelector("button")!.getAttribute("aria-expanded")).toBe("false"));
  fireEvent.click(container.querySelector<HTMLButtonElement>('[data-seg="global"]')!);
  await waitFor(() => expect(asked.some(url => url.searchParams.get("scope") === "global" && !url.searchParams.get("under"))).toBe(true));
  expect(childReads).toBe(2);
  expect(asked.some(url => url.searchParams.get("scope") === "global" && url.searchParams.get("under"))).toBe(false);
});

test("focusing the search field before the opened check arrives cancels focusing its row", async () => {
  const pending: { params: URLSearchParams; answer: (listed: unknown) => void }[] = [];
  vi.spyOn(api, "request").mockImplementation(url => new Promise(answer => {
    pending.push({ params: new URL(String(url), "http://x").searchParams, answer });
  }) as never);
  const answer = async (match: (params: URLSearchParams) => boolean, listed: unknown) => {
    const read = await once(() => pending.find(entry => match(entry.params)));
    pending.splice(pending.indexOf(read), 1);
    await act(async () => read.answer(listed));
  };
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  const { container } = render(<QueryClientProvider client={client}><Catalog project="P1" view={{ check: "K7", path: "Screens" }} /></QueryClientProvider>);
  const field = await once(() => container.querySelector<HTMLInputElement>('input[name="check-search"]'));
  field.focus();
  await answer(params => !params.get("under"), { projects: [], splitSuggested: false, checks: [],
    folders: [{ path: "Screens", when: "When a screen changes", project: "P1", count: 1 }] });
  await answer(params => params.get("under") === "Screens", { projects: [], splitSuggested: false, folders: [], checks: [
    { id: "K7", project: "P1", path: "Screens", text: "The opened check", when: "When a screen changes" }] });
  await once(() => container.querySelector('[data-check="K7"]'));
  expect(document.activeElement).toBe(field);
});

test("keeping an open folder while switching scope keeps it expanded and reads its new scope", async () => {
  const asked: URL[] = [];
  vi.spyOn(api, "request").mockImplementation(url => {
    const parsed = new URL(String(url), "http://x");
    asked.push(parsed);
    if (parsed.searchParams.get("under")) return Promise.resolve({ projects: [], splitSuggested: false, checks: [], folders: [] }) as never;
    return Promise.resolve({ projects: [], splitSuggested: false, checks: [],
      folders: [{ path: "Screens", when: "When a screen changes", project: "P1", count: 1 }] }) as never;
  });
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  const { container } = render(<QueryClientProvider client={client}><Catalog project="P1" /></QueryClientProvider>);
  const folder = await once(() => container.querySelector<HTMLElement>('[data-check-folder="Screens"]'));
  fireEvent.click(folder.querySelector("button")!);
  await waitFor(() => expect(folder.querySelector("button")!.getAttribute("aria-expanded")).toBe("true"));
  fireEvent.click(container.querySelector<HTMLButtonElement>('[data-seg="global"]')!);
  await waitFor(() => expect(container.querySelector('[data-check-folder="Screens"] button')!.getAttribute("aria-expanded")).toBe("true"));
  await waitFor(() => expect(asked.some(url => url.searchParams.get("under") === "Screens" && url.searchParams.get("scope") === "global")).toBe(true));
});

test("folds closed after opening at a check stay closed when switching scope", async () => {
  const asked: URL[] = [];
  const detail = { check: { id: "K7", project: "P1", path: "Screens", text: "The opened check", when: "When a screen changes",
    pass: "It holds", how: "self", sourceTasks: [], revision: 1, catalogRevision: 1 } };
  vi.spyOn(api, "request").mockImplementation(url => {
    const parsed = new URL(String(url), "http://x");
    asked.push(parsed);
    if (parsed.pathname.endsWith("/checklist/get")) return Promise.resolve(detail) as never;
    const under = parsed.searchParams.get("under");
    if (!under) return Promise.resolve({ projects: [], splitSuggested: false, checks: [],
      folders: [{ path: "Screens", when: "When a screen changes", project: "P1", count: 1 }] }) as never;
    return Promise.resolve({ projects: [], splitSuggested: false, folders: [], checks: [
      { id: "K7", project: "P1", path: "Screens", text: "The opened check", when: "When a screen changes" }] }) as never;
  });
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  const { container } = render(<QueryClientProvider client={client}><Catalog project="P1" view={{ check: "K7", path: "Screens" }} /></QueryClientProvider>);
  const row = await once(() => container.querySelector<HTMLButtonElement>('[data-check="K7"] button'));
  await waitFor(() => expect(row.getAttribute("aria-expanded")).toBe("true"));
  fireEvent.click(row);
  await waitFor(() => expect(row.getAttribute("aria-expanded")).toBe("false"));
  const detailReads = () => asked.filter(url => url.pathname.endsWith("/checklist/get")).length;
  const before = detailReads();
  fireEvent.click(container.querySelector<HTMLButtonElement>('[data-seg="project"]')!);
  await waitFor(() => expect(asked.some(url => url.searchParams.get("scope") === "project" && !url.searchParams.get("under"))).toBe(true));
  await waitFor(() => expect(container.querySelector('[data-check="K7"] button')).not.toBeNull());
  expect(container.querySelector('[data-check="K7"] button')!.getAttribute("aria-expanded")).toBe("false");
  expect(detailReads()).toBe(before);
  const folder = container.querySelector<HTMLElement>('[data-check-folder="Screens"]');
  fireEvent.click(folder!.querySelector("button")!);
  await waitFor(() => expect(folder!.querySelector("button")!.getAttribute("aria-expanded")).toBe("false"));
  fireEvent.click(container.querySelector<HTMLButtonElement>('[data-seg="global"]')!);
  await waitFor(() => expect(asked.some(url => url.searchParams.get("scope") === "global" && !url.searchParams.get("under"))).toBe(true));
  await waitFor(() => expect(container.querySelector('[data-check-folder="Screens"]')).not.toBeNull());
  expect(container.querySelector('[data-check-folder="Screens"] button')!.getAttribute("aria-expanded")).toBe("false");
  expect(container.querySelector('[data-check="K7"]')).toBeNull();
});

test("a closed folder does not read the detail of a check opened inside it when returning to its scope", async () => {
  const asked: URL[] = [];
  const detail = { check: { id: "K7", project: "P1", path: "Screens", text: "The opened check", when: "When a screen changes",
    pass: "It holds", how: "self", sourceTasks: [], revision: 1, catalogRevision: 1 } };
  vi.spyOn(api, "request").mockImplementation(url => {
    const parsed = new URL(String(url), "http://x");
    asked.push(parsed);
    if (parsed.pathname.endsWith("/checklist/get")) return Promise.resolve(detail) as never;
    const scope = parsed.searchParams.get("scope") ?? "all";
    const under = parsed.searchParams.get("under");
    if (!under) return Promise.resolve({ projects: [], splitSuggested: false, checks: [],
      folders: [{ path: "Screens", when: "When a screen changes", project: "P1", count: 1 }] }) as never;
    if (scope === "global") return Promise.resolve({ projects: [], splitSuggested: false, folders: [], checks: [] }) as never;
    return Promise.resolve({ projects: [], splitSuggested: false, folders: [], checks: [
      { id: "K7", project: "P1", path: "Screens", text: "The opened check", when: "When a screen changes" }] }) as never;
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { container } = render(<QueryClientProvider client={client}><Catalog project="P1" /></QueryClientProvider>);
  const folder = await once(() => container.querySelector<HTMLElement>('[data-check-folder="Screens"]'));
  fireEvent.click(folder.querySelector("button")!);
  await once(() => container.querySelector<HTMLButtonElement>('[data-check="K7"] button'));
  // Cache the global folder's empty read before opening the check in the all scope.
  const global = container.querySelector<HTMLButtonElement>('[data-seg="global"]')!;
  fireEvent.click(global);
  await waitFor(() => expect(asked.some(url => url.searchParams.get("scope") === "global" && url.searchParams.get("under") === "Screens")).toBe(true));
  fireEvent.click(container.querySelector<HTMLButtonElement>('[data-seg="all"]')!);
  const allRow = await once(() => container.querySelector<HTMLButtonElement>('[data-check="K7"] button'));
  fireEvent.click(allRow);
  const detailReads = () => asked.filter(url => url.pathname.endsWith("/checklist/get")).length;
  await waitFor(() => expect(detailReads()).toBe(1));
  fireEvent.click(container.querySelector<HTMLElement>('[data-check-folder="Screens"] button')!);
  await waitFor(() => expect(container.querySelector('[data-check-folder="Screens"] button')!.getAttribute("aria-expanded")).toBe("false"));
  fireEvent.click(global);
  await waitFor(() => expect(asked.some(url => url.searchParams.get("scope") === "global" && !url.searchParams.get("under"))).toBe(true));
  const allTopBefore = asked.filter(url => !url.searchParams.get("scope") && !url.searchParams.get("under")).length;
  fireEvent.click(container.querySelector<HTMLButtonElement>('[data-seg="all"]')!);
  await waitFor(() => expect(asked.filter(url => !url.searchParams.get("scope") && !url.searchParams.get("under")).length).toBeGreaterThan(allTopBefore));
  expect(detailReads()).toBe(1);
});

/** Two top folders with a check in each, and the panel's width as `widen` says. */
function twoFolders(width: number) {
  const box = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
  const watching = new Set<() => void>();
  vi.stubGlobal("ResizeObserver", class {
    told: () => void;
    constructor(tell: (entries: ResizeObserverEntry[]) => void) { this.told = () => tell([]); }
    observe() { watching.add(this.told); }
    unobserve() {}
    disconnect() { watching.delete(this.told); }
  });
  const widen = (to: number) => {
    box.mockReturnValue(new DOMRect(0, 0, to, 600));
    act(() => { for (const told of [...watching]) told(); });
  };
  widen(width);
  const row = (id: string, path: string) => ({ id, project: "P1", path, text: `The check ${id}`, when: `When ${path} changes` });
  const folder = (path: string) => ({ path, when: `When ${path} changes`, project: "P1", count: 1 });
  const listed = { projects: [], splitSuggested: false };
  vi.spyOn(api, "request").mockImplementation(url => {
    const { pathname, searchParams } = new URL(String(url), "http://x");
    if (pathname.endsWith("/checklist/get")) return Promise.resolve({ check: { ...row("K7", "Screens"), pass: "It holds", how: "self", sourceTasks: [], revision: 1, catalogRevision: 1 } }) as never;
    const under = searchParams.get("under");
    return Promise.resolve(under ? { ...listed, folders: [], checks: [row(under === "Code" ? "K1" : "K7", under)] }
      : { ...listed, checks: [], folders: [folder("Code"), folder("Screens")] }) as never;
  });
  return widen;
}

test("with room for both, the folder of the check asked for is read beside the folders, and picking another reads that one", async () => {
  twoFolders(900);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { container } = render(<QueryClientProvider client={client}><Catalog project="P1" view={{ check: "K7" }} /></QueryClientProvider>);
  const asked = await once(() => container.querySelector('[data-check="K7"] button'));
  await waitFor(() => expect(asked.getAttribute("aria-expanded")).toBe("true"));
  expect(container.querySelector('[data-check="K1"]')).toBeNull();
  fireEvent.click(container.querySelector('[data-check-folder-pick="Code"]')!);
  await waitFor(() => expect(container.querySelector('[data-check="K1"]')).not.toBeNull());
  expect(container.querySelector('[data-check="K7"]')).toBeNull();
});

test("the folder and the check being read stay when the panel widens and turns tight again", async () => {
  const widen = twoFolders(400);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { container } = render(<QueryClientProvider client={client}><Catalog project="P1" /></QueryClientProvider>);
  const check = (id: string) => container.querySelector(`[data-check="${id}"] button`);
  fireEvent.click(await once(() => container.querySelector('[data-check-folder="Screens"] button')));
  fireEvent.click(await once(() => check("K7")));
  // A folder opened and closed again is not the one being read.
  const code = container.querySelector('[data-check-folder="Code"] button')!;
  fireEvent.click(code);
  fireEvent.click(code);
  widen(900);
  await waitFor(() => expect(check("K7")?.getAttribute("aria-expanded")).toBe("true"));
  fireEvent.click(container.querySelector('[data-check-folder-pick="Code"]')!);
  await once(() => check("K1"));
  widen(400);
  await waitFor(() => expect(check("K1")).not.toBeNull());
  expect(container.querySelector('[data-check-folder="Screens"] button')?.getAttribute("aria-expanded")).toBe("false");
});
