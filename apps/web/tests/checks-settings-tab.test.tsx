import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const projects = ["P1", "P2", "P3"].map(id => ({ id, title: `Project ${id}` }));
vi.mock("@/data/queries", async original => ({ ...await original<object>(), useProjects: () => projects, useWorkspaceInfo: () => "root" }));
import { api } from "@/data/resources";
import { ChecksSettingsTab } from "@/features/checks/ChecksSettingsTab";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

test("picking another project keeps the picker, the words searched and the scope, past a project with no check too", async () => {
  const asked: URL[] = [];
  vi.spyOn(api, "request").mockImplementation(url => {
    const read = new URL(String(url), "http://x");
    asked.push(read);
    const folders = read.searchParams.get("project") === "P2" ? [] : [{ path: "Screens", when: "When a screen changes", project: "P1", count: 1 }];
    return Promise.resolve({ projects: [], splitSuggested: false, checks: [], folders }) as never;
  });
  const { container } = render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ChecksSettingsTab /></QueryClientProvider>);
  const field = () => container.querySelector<HTMLInputElement>('input[name="check-search"]');
  const picker = container.querySelector("select")!;
  await waitFor(() => expect(container.querySelector('[data-check-folder="Screens"]')).not.toBeNull());
  fireEvent.click(container.querySelector('[data-seg="project"]')!);
  fireEvent.change(field()!, { target: { value: "screen" } });
  await waitFor(() => expect(asked.some(read => read.searchParams.get("text") === "screen")).toBe(true));

  fireEvent.change(picker, { target: { value: "P2" } });
  await waitFor(() => expect(container.querySelector("[data-checks-tour]")).not.toBeNull());
  expect(field()).toBeNull();
  // The same control, so a keyboard going through the projects keeps its place.
  expect(container.querySelector("select")).toBe(picker);

  fireEvent.change(picker, { target: { value: "P3" } });
  await waitFor(() => expect(field()?.value).toBe("screen"));
  await waitFor(() => expect(asked.some(read => ["project=P3", "text=screen", "scope=project"].every(part => read.search.includes(part)))).toBe(true));
});

test("picking another project changes the list once, with an opened check already open in it", async () => {
  const held: (() => void)[] = [];
  const check = (project: string) => ({ id: "K7", project: null, path: "Screens", text: `Check in ${project}`, when: "When a screen changes" });
  vi.spyOn(api, "request").mockImplementation(url => {
    const read = new URL(String(url), "http://x"), project = read.searchParams.get("project")!;
    const answer = read.pathname.endsWith("/checklist/get")
      ? { check: { ...check(project), pass: `Passes in ${project}`, how: "self", sourceTasks: [], revision: 1, catalogRevision: 1 } }
      : { projects: [], splitSuggested: false, checks: read.searchParams.get("under") ? [check(project)] : [],
        folders: read.searchParams.get("under") ? [] : [{ path: "Screens", when: "When a screen changes", project: null, count: 1 }] };
    return (project === "P1" ? Promise.resolve(answer) : new Promise(done => { held.push(() => done(answer)); })) as never;
  });
  const { container } = render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ChecksSettingsTab /></QueryClientProvider>);
  const words = () => container.textContent!;
  await waitFor(() => expect(container.querySelector('[data-check-folder="Screens"]')).not.toBeNull());
  fireEvent.click(container.querySelector('[data-check-folder="Screens"] button')!);
  await waitFor(() => expect(container.querySelector('[data-check="K7"]')).not.toBeNull());
  fireEvent.click(container.querySelector('[data-check="K7"] button')!);
  await waitFor(() => expect(words()).toContain("Passes in P1"));

  fireEvent.change(container.querySelector("select")!, { target: { value: "P3" } });
  // The lists come first, then the opened check: the last project's stay whole until both are here.
  await waitFor(() => expect(held.length).toBeGreaterThan(1));
  const lists = held.splice(0);
  lists.forEach(answer => answer());
  await waitFor(() => expect(held.length).toBe(1));
  expect(words()).toContain("Passes in P1");
  expect(words()).not.toContain("Check in P3");
  held.splice(0).forEach(answer => answer());
  await waitFor(() => expect(words()).toContain("Passes in P3"));
  expect(words()).not.toContain("in P1");
});
