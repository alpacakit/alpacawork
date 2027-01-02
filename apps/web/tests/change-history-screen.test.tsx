import type { HistoryDetail, HistoryEntry, HistoryList, HistoryRestorePlan } from "@alpacawork/contract";
import { QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { startI18n } from "@alpacawork/i18n";
import { useConnection } from "../src/data/connection";
import { queryClient } from "../src/data/query-client";
import { WorkspaceContext, createWorkspaceStore } from "../src/data/workspace-store";
import { formatClock } from "../src/domain/time";
import { updateTabFilters } from "@/features/change-history/tab-places";
import { chooseBesideScope, chosenScopes } from "@/features/inbox/beside-scope";
import { BesideScopeSwitch } from "@/features/inbox/BesideScopeSwitch";
import { ChangesCardBody } from "@/features/change-history/ChangesCard";
import { TaskChangesTab } from "@/features/change-history/TaskChangesTab";
import { ChangeHistoryFace } from "../src/features/change-history/ChangeHistoryFace";
import { ChangeHistoryList } from "../src/features/change-history/ChangeHistoryList";
import { groupEntriesByDay, linesAcrossDays } from "../src/features/change-history/grouping";
import { ChangeGroupSettings } from "../src/features/change-history/ChangeGroupSettings";
import { EntryFiles } from "../src/features/change-history/EntryFiles";
import { GroupRows } from "../src/features/change-history/GroupRows";
import { ChangeHistoryRowDetail } from "../src/features/change-history/ChangeHistoryRowDetail";
import { restoreAttemptKey } from "../src/features/change-history/data";
import { changeLink } from "@/features/coordinator/open-change";
import { openChangeHistory } from "../src/features/change-history/open";
import { ChangeLines } from "../src/features/automations/ChangeLines";
import { deskModel } from "../src/features/inbox/desk-tabs";
import { OverviewStrip } from "../src/features/inbox/OverviewStrip";
import { openInboxChanges } from "../src/features/inbox/state";
import { usePhoneTabs } from "../src/features/inbox/phone-tabs";
import { Toaster } from "../src/components/ui/toaster";
import { TooltipProvider } from "../src/features/inbox/ui/tooltip";
import { Workbench } from "../src/features/shell/Workbench";
import { useDialogStore } from "../src/state/dialog-store";
import { useViewStore } from "../src/state/view-store";
import { TestWorkspace, dto, narrowScreen, screenData, tree } from "./fixtures";

beforeAll(() => startI18n());

beforeEach(() => {
  queryClient.clear();
  localStorage.clear();
  sessionStorage.clear();
  history.replaceState(null, "", "/?face=changes");
  useViewStore.setState({ ...useViewStore.getInitialState(), changes: {} });
  useDialogStore.setState(useDialogStore.getInitialState());
  const desk = deskModel("changes");
  desk.store.setState(desk.store.getInitialState(), true);
  desk.preferences.remove();
  usePhoneTabs.setState(usePhoneTabs.getInitialState(), true);
  chosenScopes.remove();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function nowOffset(hoursAgo: number, daysAgo = 0): number {
  const date = new Date();
  date.setDate(date.getDate() - daysAgo);
  date.setHours(Math.max(0, date.getHours() - hoursAgo), 15, 0, 0);
  return date.getTime();
}

const choose = (filter: string, value: string) => {
  fireEvent.click(document.querySelector(`[data-filter="${filter}"]`)!);
  fireEvent.click(document.querySelector(`[data-filter-menu="${filter}"] [data-filter-choice="${value}"]`)!);
};

const sampleEntries: HistoryEntry[] = [
  {
    seq: 105,
    at: nowOffset(0, 0),
    target: { kind: "check", id: "K18" },
    project: "P1",
    title: "Require clean error handling",
    action: "updated",
    actor: "user",
    task: "T1",
    taskTitle: null,
    madeBy: null, writers: [],
    minor: false,
    workCopy: null, git: null,
    files: null, fileNames: [], changes: null, unread: null, check: null, reason: null,
  },
  {
    seq: 104,
    at: nowOffset(1, 0),
    target: { kind: "automation", id: "A14" },
    project: "P1",
    title: "Daily triage",
    action: "updated",
    actor: "user",
    task: "T1",
    taskTitle: null,
    madeBy: null, writers: [],
    minor: true,
    workCopy: null, git: null,
    files: null, fileNames: [], changes: null, unread: null, check: null, reason: null,
  },
  {
    seq: 103,
    at: nowOffset(2, 0),
    target: { kind: "policy", id: "P1" },
    project: "P1",
    title: "Project policy",
    action: "updated",
    actor: "user",
    task: null,
    taskTitle: null,
    madeBy: null, writers: [],
    minor: true,
    workCopy: null, git: null,
    files: null, fileNames: [], changes: null, unread: null, check: null, reason: null,
  },
  {
    seq: 102,
    at: nowOffset(3, 0),
    target: { kind: "git", id: "https://github.com/alpacakit/alpacawork/pull/315" },
    project: "P1",
    title: "Add change history API",
    action: "merged",
    actor: "user",
    task: "T1",
    taskTitle: null,
    madeBy: null, writers: [],
    minor: false,
    workCopy: null, git: { url: "https://github.com/alpacakit/alpacawork/pull/315", merged: true, titled: true, branch: "feature/change-history", deliverable: { id: "D42", version: 2, part: "diff" } },
    files: null, fileNames: [], changes: null, unread: null, check: null, reason: null,
  },
  ...Array.from({ length: 22 }, (_, index): HistoryEntry => ({
    seq: 90 - index,
    at: new Date(
      new Date().getFullYear(),
      new Date().getMonth(),
      new Date().getDate() - 1,
      18,
      59 - index,
      0,
    ).getTime(),
    target: { kind: "check", id: `K${30 + index}` },
    project: "P1",
    title: `Yesterday check ${index + 1}`,
    action: "updated",
    actor: "user",
    task: null,
    taskTitle: null,
    madeBy: null, writers: [],
    minor: false,
    workCopy: null, git: null,
    files: null, fileNames: [], changes: null, unread: null, check: null, reason: null,
  })),
];

const detailsBySeq: Record<number, HistoryDetail> = {
  105: {
    entry: sampleEntries[0]!,
    changes: [{ label: "pass", before: "Old criteria", after: "New criteria" }],
    undo: "ready", laterRestorable: 2,
    affectedProjects: ["P1"],
  },
  104: {
    entry: sampleEntries[1]!,
    changes: [{ label: "savedVersion", before: "2", after: "3",
      beforeSavedAt: "2026-12-18T05:15:00.000Z", afterSavedAt: "2026-12-18T06:30:00.000Z" }],
    undo: "ready", laterRestorable: 2,
  },
  102: {
    entry: sampleEntries[3]!,
    changes: [],
    laterRestorable: 2,
  },
};

function makeWorkspace() {
  return screenData(
    tree({
      tasks: [
        dto({ id: "P1", kind: "project", title: "Project Alpha" }),
        dto({ id: "T1", parentId: "P1", title: "Root task" }),
      ],
    }),
  );
}

/** Gives the opened change's place back to the list. */
const backToList = () => fireEvent.keyDown(document, { key: "Escape" });

/** Opens a change from the list, going back to the list first when another is open. */
function openChange(seq: number) {
  if (document.querySelector("[data-head-marks]")) backToList();
  fireEvent.click(document.querySelector(`[data-change-line="${seq}"]`)!);
}

function MountedFace() {
  const place = useViewStore((state) => state.changes ?? {});
  return <ChangeHistoryFace place={place} />;
}

/** The tab beside a task, on the change its address would hold. */
function OpenTab() {
  const [seq, setSeq] = useState<number>();
  return <TaskChangesTab task="T1" seq={seq} onMove={(to) => setSeq(to.seq)} current />;
}

describe("ChangeHistoryFace screen behavior", () => {
  test("a task's changes offer undoing one, not restoring to a point, which would undo other tasks' changes", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      return jsonResponse(url.includes("/api/change-history/105") ? detailsBySeq[105] : { entries: sampleEntries.slice(0, 1), nextBefore: null, through: null });
    });
    render(<TestWorkspace data={makeWorkspace()}><OpenTab /></TestWorkspace>);
    fireEvent.click(document.querySelector('[data-seg="task"]')!);
    await waitFor(() => expect(document.querySelector('[data-change-line="105"]')).toBeTruthy());
    openChange(105);
    await waitFor(() => expect(document.querySelector('[data-change-restore-undo="105"]')).toBeTruthy());
    expect(document.querySelector("[data-change-restore-point]")).toBeNull();
    expect(document.querySelector('[data-change-point-blocked="task"]')?.textContent).toContain("Task");
    // Let go of where it is asked for, the change stays open and offers it.
    fireEvent.click(document.querySelector('[data-change-point-blocked="task"] [data-seg="all"]')!);
    await waitFor(() => expect(document.querySelector('[data-change-restore-point="105"]')).toBeTruthy());
  });

  test("narrowing to the task or its project leaves the kind and the search as they were chosen", async () => {
    const asked: URLSearchParams[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input), "http://localhost");
      if (url.pathname.endsWith("/api/change-history")) asked.push(url.searchParams);
      return jsonResponse({ entries: sampleEntries, nextBefore: null, through: null });
    });
    updateTabFilters("changes", { kind: "check", q: "phone" });
    render(<TestWorkspace data={makeWorkspace()}><OpenTab /></TestWorkspace>);
    const last = () => Object.fromEntries(["kind", "q", "taskTree", "taskProject"].map((key) => [key, asked.at(-1)?.get(key)]));
    const chosen = { kind: "check", q: "phone" };
    await waitFor(() => expect(last()).toEqual({ ...chosen, taskTree: "T1", taskProject: null }));
    fireEvent.click(document.querySelector('[data-seg="project"]')!);
    await waitFor(() => expect(last()).toEqual({ ...chosen, taskTree: null, taskProject: "P100" }));
    fireEvent.click(document.querySelector('[data-seg="all"]')!);
    await waitFor(() => expect(last()).toEqual({ ...chosen, taskTree: null, taskProject: null }));
    fireEvent.click(document.querySelector('[data-seg="task"]')!);
    await waitFor(() => expect(last()).toEqual({ ...chosen, taskTree: "T1", taskProject: null }));
    // A card that leads to the rest of its list is not answered by what the tab was narrowed to.
    act(() => { updateTabFilters("changes", { group: 1 }); });
    await waitFor(() => expect(asked.at(-1)?.get("group")).toBe("1"));
    act(() => openInboxChanges("T1", undefined, "git"));
    await waitFor(() => expect([asked.at(-1)?.get("group"), last()]).toEqual([null, { kind: "git", q: null, taskTree: "T1", taskProject: null }]));
    act(() => { updateTabFilters("changes", { kind: undefined }); });
  });

  test.each([["tab", <OpenTab />], ["card", <><BesideScopeSwitch task="T1" content="changes" /><ChangesCardBody task="T1" /></>]])("what a %s shows waits in place for another scope's answer", async (_, shown) => {
    let answer = () => {};
    const line = (id: string, task: string): HistoryEntry => ({ ...sampleEntries[0]!, seq: task === "T1" ? 1 : 2, at: nowOffset(0, 1), task, target: { kind: "check", id }, title: `Rule ${id}` });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input), "http://localhost"), ofProject = url.searchParams.has("taskProject");
      if (ofProject) await new Promise<void>((resolve) => { const before = answer; answer = () => { before(); resolve(); }; });
      const entries = [ofProject ? line("K2", "T2") : line("K1", "T1")];
      return jsonResponse(url.pathname.endsWith("/summary") ? { lines: 1, settings: 1, git: 0, latest: entries } : { entries, nextBefore: null, through: null });
    });
    render(<TestWorkspace data={makeWorkspace()}>{shown}</TestWorkspace>);
    await screen.findByText(/Rule K1/);
    fireEvent.click(document.querySelector('[data-seg="project"]')!);
    expect(document.querySelector('[data-seg="project"]')!.getAttribute("aria-current")).toBe("true");
    expect(screen.queryByText(/Rule K1/)).not.toBeNull();
    act(() => answer());
    await screen.findByText(/Rule K2/);
    expect(screen.queryByText(/Rule K1/)).toBeNull();
  });

  test.each([["settings", ["K1", "K2", "K3"], ["K4", "K5"]], ["git", ["#1", "#2", "#3"], ["#4", "#5"]]])("an Overview card shows the latest three %s and unfolds the others in place", async (kind, first, rest) => {
    const entries = Array.from({ length: 5 }, (_, index): HistoryEntry[] => {
      const base = { ...sampleEntries[0]!, at: nowOffset(0, index + 1), task: "T1" }, number = index + 1;
      const work: HistoryEntry = { ...base, seq: 100 - index * 2, target: { kind: "git", id: `https://github.com/example/app/pull/${number}` }, title: `PR #${number}`, action: "merged" };
      return kind === "git" ? [work] : [work, { ...base, seq: 99 - index * 2, target: { kind: "check", id: `K${number}` }, title: `Rule K${number}` }];
    }).flat();
    const settings = entries.filter((entry) => entry.target.kind !== "git");
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input), "http://localhost");
      if (url.pathname.endsWith("/summary")) return jsonResponse({ lines: entries.length, settings: settings.length, git: 5, latest: settings.slice(0, 3) });
      const asked = url.searchParams.get("kind");
      return jsonResponse({ entries: entries.filter((entry) => !asked || entry.target.kind === asked), nextBefore: null, through: null });
    });
    chooseBesideScope("changes", "task");
    render(<TestWorkspace data={makeWorkspace()}><ChangesCardBody task="T1" /></TestWorkspace>);
    const rows = () => [...document.querySelectorAll("[data-change-line]")].map((row) => /K\d|#\d/.exec(row.textContent)?.[0]);
    await waitFor(() => expect(rows()).toEqual(first));
    fireEvent.click(document.querySelector("[data-widget-more]")!);
    await waitFor(() => expect(rows()).toEqual([...first, ...rest]));
  });

  test("a line coming in above leaves the lines there as they were, not drawn anew", () => {
    const entry = (seq: number): HistoryEntry => ({ ...sampleEntries[0]!, seq, minor: false });
    const list = (seqs: number[]) => {
      const entries = seqs.map(entry);
      const listQuery = { entries, data: { pages: [] }, isPending: false, isError: false, hasNextPage: false,
        isFetchingNextPage: false, isFetchNextPageError: false, fetchNextPage: vi.fn(), refetch: vi.fn() } as unknown as ComponentProps<typeof ChangeHistoryList>["listQuery"];
      return <TestWorkspace data={makeWorkspace()}><ChangeHistoryList listQuery={listQuery} dayGroups={groupEntriesByDay(entries)} openSeq={null}
        onOpen={() => {}} onOpenView={() => {}} narrowed={false} empty={{ title: "none" }} /></TestWorkspace>;
    };
    const { rerender } = render(list([2, 1]));
    const there = document.querySelector('[data-change-line="1"]');
    expect(there).toBeTruthy();
    rerender(list([3, 2, 1]));
    expect(document.querySelector('[data-change-line="1"]')).toBe(there);
  });

  test("an opened day stands while a new change is read, and says when one cannot be", async () => {
    const entry = (seq: number): HistoryEntry => ({ ...sampleEntries[0]!, seq });
    const day = (seqs: number[]) => <TestWorkspace data={makeWorkspace()}>
      <ChangeHistoryRowDetail shown={[...seqs].reverse().map(entry)} relatedEntries={[]}
        onSelectEntry={() => {}} onRequestRestore={() => {}} onOpenView={() => {}} />
    </TestWorkspace>;
    let answer!: (response: Response) => void;
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const seq = Number(/change-history\/(\d+)/.exec(String(input instanceof Request ? input.url : input))?.[1]);
      if (seq === 303) return new Promise((resolve) => { answer = resolve; });
      return Promise.resolve(jsonResponse({ entry: entry(seq), changes: [{ label: "pass", before: `v${seq}`, after: `v${seq + 1}` }], undo: "ready" }));
    });
    const { rerender } = render(day([302, 301]));
    const shown = await waitFor(() => { const found = document.querySelector("[data-change-detail]"); expect(found?.textContent).toContain("v303"); return found; });
    rerender(day([303, 302, 301]));
    await waitFor(() => expect(answer).toBeTruthy());
    expect(document.querySelector("[data-change-detail]"), "the same content, not a loading frame").toBe(shown);
    await act(async () => answer(jsonResponse({ error: { code: "invalid", message: "unreadable", retry: "fix" } }, 400)));
    await waitFor(() => expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy());
  });

  test("a line opened among the changes of a run leaves the others open, and leads to another change wherever that one is", async () => {
    const entry = (seq: number): HistoryEntry => ({ ...sampleEntries[0]!, seq, at: nowOffset(0) - seq, target: { kind: "check", id: `K${seq}` } });
    // More lines than stand at first, so the last ones are folded away.
    const entries = [1, 2, 3, 4, 5, 6, 7].map(entry);
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const seq = Number(/change-history\/(\d+)/.exec(String(input instanceof Request ? input.url : input))?.[1]);
      return jsonResponse({ entry: entry(seq), changes: [], undo: "ready", relatedEntries: [entry(seq === 1 ? 7 : 99)] });
    });
    render(<TestWorkspace data={makeWorkspace()}><ChangeLines lines={linesAcrossDays(entries)} automation="A1" /></TestWorkspace>);
    const line = (seq: number) => document.querySelector<HTMLElement>(`[data-change-line="${seq}"][aria-expanded]`);
    const open = () => [...document.querySelectorAll("[data-change-line][aria-expanded=true]")].map((each) => Number(each.getAttribute("data-change-line")));
    const related = (seq: number) => waitFor(() => { const row = document.querySelector<HTMLElement>(`[data-change-related-entry="${seq}"]`); expect(row).toBeTruthy(); return row!; });

    expect(line(7)).toBeNull();
    fireEvent.click(line(2)!);
    fireEvent.click(line(1)!);
    expect(open()).toEqual([1, 2]);
    fireEvent.click(await related(7));
    expect(open()).toEqual([1, 2, 7]);
    expect(document.activeElement).toBe(line(7));

    fireEvent.click(await related(99));
    expect(useViewStore.getState()).toMatchObject({ changes: {}, beside: "change-list?chSeq=99" });
  });

  test("lists 4 kinds, folds today's minor changes, opens one in the list's place, and loads the next server page", async () => {
    const firstPage: HistoryList = { entries: sampleEntries.slice(0, 10), nextBefore: "85:85", through: null };
    const secondPage: HistoryList = { entries: sampleEntries.slice(10), nextBefore: null, through: null };
    const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/change-history/105")) return jsonResponse(detailsBySeq[105]);
      if (url.includes("/api/change-history/104")) return jsonResponse(detailsBySeq[104]);
      if (url.includes("/api/change-history/102")) return jsonResponse(detailsBySeq[102]);
      if (url.includes("/api/change-history?")) {
        if (url.includes("before=85")) return jsonResponse(secondPage);
        return jsonResponse(firstPage);
      }
      return jsonResponse({ error: { code: "not_found", message: "missing", retry: "fix" } }, 404);
    });

    render(
      <TestWorkspace data={makeWorkspace()}>
        <MountedFace />
      </TestWorkspace>,
    );

    await waitFor(() => expect(document.querySelector('[data-change-line="105"]')).toBeTruthy());

    expect(document.querySelector("[data-change-history-face] h2")).toBeNull();

    // Today's consecutive minor entries (104, 103) are folded behind a toggle.
    expect(document.querySelector('[data-change-line="104"]')).toBeNull();
    const minorToggle = document.querySelector<HTMLButtonElement>("[data-change-fold] button")!;
    expect(minorToggle).toBeTruthy();
    fireEvent.click(minorToggle);
    expect(document.querySelector('[data-change-line="104"]')).toBeTruthy();
    expect(document.querySelector('[data-change-line="103"]')).toBeTruthy();

    // A check opens onto its diff and the affected projects, with the list gone until it is asked back.
    openChange(105);
    await waitFor(() => expect(document.querySelector('[data-change-detail="105"]')).toBeTruthy());
    const passRow = document.querySelector('[data-change-detail="105"] [data-change-diff-row="pass"]');
    expect(passRow?.querySelector("del")?.textContent).toContain("Old");
    expect(passRow?.querySelector("ins")?.textContent).toContain("New");
    expect(passRow?.textContent).toContain("criteria");
    expect(document.querySelector("[data-change-affected-projects]")).toBeTruthy();
    expect(document.querySelector('[data-change-line="103"]')).toBeNull();

    openChange(104);
    await waitFor(() => {
      const row = document.querySelector('[data-change-detail="104"] [data-change-diff-row="savedVersion"]');
      expect(row?.textContent).toContain("Version 2");
      expect(row?.textContent).toContain(formatClock("2026-12-18T06:30:00.000Z"));
    });
    expect(document.querySelector("[data-change-said]")?.textContent, "a save that changed nothing else is the change itself").toBe("Changed: Saved version");
    expect(document.querySelector("[data-change-saved-version]"), "and is told once").toBeNull();
    expect(screen.getByRole("button", { name: "About “Saved version”" }), "what a saved version is for stays beside its name").toBeTruthy();
    expect(document.querySelector("[data-change-state]")?.textContent).toBe("Changed");

    // A Git line lists its references, each a way to its page.
    openChange(102);
    await waitFor(() => expect(document.querySelector('[data-change-git-ref="102"] a[data-change-git-url]')).toBeTruthy());
    const externalLink = document.querySelector<HTMLAnchorElement>("a[data-change-git-url]");
    expect(externalLink?.href).toBe("https://github.com/alpacakit/alpacawork/pull/315");
    expect(externalLink?.textContent).toContain("Add change history API");
    expect(externalLink?.closest("li")?.textContent).toContain("PR #315 · Merged");
    // Its branch and the deliverable it was recorded from stay within reach.
    expect(document.querySelector("[data-change-branch]")?.textContent).toBe("Branch feature/change-history");
    expect(document.querySelector('[data-change-git-ref="102"] [data-change-git-deliverable="D42"]')).toBeTruthy();
    await waitFor(() => expect(document.querySelector('[data-change-restore-point="102"]')).toBeTruthy());

    // Back in the list, the rest of the changes are one press away.
    backToList();
    fireEvent.click(document.querySelector("[data-change-load-more]")!);
    await waitFor(() => expect(document.querySelectorAll('[data-change-line]')).toHaveLength(26));
    expect(fetcher.mock.calls.some(([call]) => String(call).includes("before=85"))).toBe(true);
  });

  test("work in Git whose detail cannot be read keeps its references, says so, and reads again on request", async () => {
    let fails = true;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (!url.includes("/api/change-history/102")) return jsonResponse({ entries: sampleEntries, nextBefore: null, through: null });
      return fails ? new Response("{}", { status: 404 }) : jsonResponse(detailsBySeq[102]);
    });
    render(<TestWorkspace data={makeWorkspace()}><OpenTab /></TestWorkspace>);
    fireEvent.click(document.querySelector('[data-seg="all"]')!);
    await waitFor(() => expect(document.querySelector('[data-change-line="102"]')).toBeTruthy());
    openChange(102);
    await waitFor(() => expect(document.querySelector("[data-read-failure]")?.textContent).toContain("Could not load change details"));
    expect(document.querySelector('[data-change-git-ref="102"]')).toBeTruthy();
    fails = false;
    fireEvent.click(document.querySelector("[data-read-failure] button")!);
    await waitFor(() => expect(document.querySelector("[data-change-restore-point]")).toBeTruthy());
  });

  test("a list stays while its next answer is on the way, and changes once", async () => {
    let answer!: (response: Response) => void;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      return url.includes("from=") ? new Promise<Response>((resolve) => { answer = resolve; }) : jsonResponse({ entries: sampleEntries, nextBefore: null, through: null });
    });
    render(<TestWorkspace data={makeWorkspace()}><MountedFace /></TestWorkspace>);
    await waitFor(() => expect(document.querySelector("[data-change-line]")).toBeTruthy());
    const shown = () => document.querySelector("[data-change-days]")?.textContent, before = shown();
    choose("change-day", "yesterday");
    await waitFor(() => expect(answer).toBeTypeOf("function"));
    expect(shown()).toBe(before);
    await act(async () => answer(jsonResponse({ entries: sampleEntries.slice(0, 1), nextBefore: null, through: null })));
    await waitFor(() => expect(document.querySelectorAll("[data-change-line]")).toHaveLength(1));
  });

  test("a filter on one day reads that day to its end, one on a kind stops at the page it was given", async () => {
    const past = sampleEntries.slice(4).map((entry) => ({ ...entry, unread: entry.seq }));
    const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("before=")) return jsonResponse({ entries: past.slice(6), nextBefore: null, through: null });
      return jsonResponse({ entries: past.slice(0, 6), nextBefore: `${past[5]!.at}:${past[5]!.seq}`, through: null });
    });
    render(
      <TestWorkspace data={makeWorkspace()}>
        <MountedFace />
      </TestWorkspace>,
    );
    const readOn = () => fetcher.mock.calls.some(([call]) => String(call).includes("before="));
    await waitFor(() => expect(document.querySelector("[data-change-load-more]")).toBeTruthy());
    choose("change-view", "kind:check");
    await waitFor(() => expect(document.querySelectorAll("[data-change-line]")).toHaveLength(6));
    expect(readOn()).toBe(false);
    // The day its page ends in may hold more unread than was read of it.
    expect([...document.querySelectorAll("[data-change-day-unread]")].at(-1)?.textContent).toMatch(/以上|\+/);
    choose("change-day", "yesterday");
    await waitFor(() => expect(readOn()).toBe(true));
    await waitFor(() => expect(document.querySelectorAll("[data-change-line]")).toHaveLength(22));
    expect(document.querySelector("[data-change-load-more]")).toBeNull();
  });

  test("a related change opens from its top, and going back finds the list on the change last read", async () => {
    const [today, yesterday] = [sampleEntries[3]!, sampleEntries[4]!].map((entry) => ({ ...entry, task: "T1" }));
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/change-history?")) return jsonResponse({ entries: [today, yesterday], nextBefore: null, through: null });
      return jsonResponse({ ...detailsBySeq[102], entry: url.includes("/90") ? yesterday : today });
    });
    render(
      <TestWorkspace data={makeWorkspace()}>
        <MountedFace />
      </TestWorkspace>,
    );
    await waitFor(() => expect(document.querySelector('[data-change-line="102"]')).toBeTruthy());
    const area = document.querySelector("[data-change-timeline-scroll]")!;
    area.scrollTop = 240;
    openChange(102);
    expect(area.scrollTop).toBe(0);
    const related = await waitFor(() => { const found = document.querySelector('[data-change-related-entry="90"]'); expect(found).toBeTruthy(); return found!; });
    area.scrollTop = 500;
    fireEvent.click(related);
    await waitFor(() => expect(document.querySelector('[data-change-opened="90"]')).toBeTruthy());
    expect(area.scrollTop).toBe(0);
    // The change gone on to is the one the list comes back on.
    backToList();
    expect(document.activeElement).toBe(document.querySelector('[data-change-line="90"]'));
    area.scrollTop = 240;
    openChange(102);
    backToList();
    expect(area.scrollTop).toBe(240);
    expect(document.activeElement).toBe(document.querySelector('[data-change-line="102"]'));
  });

  test("an opened change alone is read, and the list reads all it shows at once", async () => {
    const entries = sampleEntries.slice(0, 4).map((entry) => ({ ...entry, minor: false, unread: entry.target.kind === "git" ? null : entry.seq }));
    const read: unknown[] = [], marks = [{ seq: 104, mark: 104 }, { seq: 103, mark: 103 }];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/change-history/read")) { read.push(JSON.parse(String(init?.body))); return jsonResponse({ read: marks }); }
      if (url.includes("/api/change-history?")) return jsonResponse({ entries, nextBefore: null, through: 110 });
      return jsonResponse({ ...detailsBySeq[105], entry: { ...detailsBySeq[105]!.entry, unread: 105 } });
    });
    render(<TestWorkspace data={makeWorkspace()}><MountedFace /><Toaster /></TestWorkspace>);
    await waitFor(() => expect([...document.querySelectorAll("[data-change-line][data-unread]")].map((row) => row.getAttribute("data-change-line"))).toEqual(["105", "104", "103"]));
    expect(read).toEqual([]);
    openChange(105);
    await waitFor(() => expect(read).toEqual([{ marks: [105] }]));
    backToList();
    fireEvent.click(document.querySelector("[data-change-read-all]")!);
    await waitFor(() => expect(read).toHaveLength(2));
    expect(read[1]).toEqual({ list: {}, through: 110 });
    // Pressed by mistake, it puts back exactly what it had read.
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(read[2]).toEqual({ unread: marks }));
  });

  test("followed files are read as they were drawn, not as the list knows them since", async () => {
    const read: unknown[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (String(input).includes("/api/change-history/read")) { read.push(JSON.parse(String(init?.body))); return jsonResponse({ read: [{ seq: 105, mark: 7 }] }); }
      return jsonResponse({ files: [], more: 0, excluded: 0, times: [], unread: 7 });
    });
    render(<TestWorkspace data={makeWorkspace()}><EntryFiles entry={{ ...sampleEntries[0]!, unread: 9 }} group={undefined} /></TestWorkspace>);
    await waitFor(() => expect(read).toEqual([{ marks: [7] }]));
  });

  test("a reply brings the exclusion rules into focus and closes back to the filtered list", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
      if (String(input).includes("/exclusions")) return jsonResponse({ revision: 3, rules: "*.log" });
      if (String(input).includes("change-groups")) return jsonResponse({ groups: [] });
      return jsonResponse({ entries: [], nextBefore: null, through: null });
    });
    const filters = { day: "today", q: "notes" };
    useViewStore.setState({ changes: filters });
    render(<TestWorkspace data={makeWorkspace()}><MountedFace /></TestWorkspace>);
    act(() => changeLink({ kind: "setting", area: "exclusions", project: null }).open());
    await waitFor(() => expect(document.activeElement?.id).toBe("change-exclusions"));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(useViewStore.getState().changes).toEqual(filters);
    expect(document.querySelector("[data-change-group-dialog]")).toBeNull();
  });

  test("a file left out from its own change is taken back by the rule alone, and rules typed are saved when the dialog closes", async () => {
    const written: [string, unknown][] = [];
    const path = "/w/notes/a.tsv";
    let rules = { revision: 3, rules: "*.log" };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (init?.method === "POST" && url.includes("/exclusions/")) {
        const change = JSON.parse(String(init.body)) as { rule?: string; rules?: string };
        written.push([url.split("/").at(-1)!, change]);
        rules = { revision: rules.revision + 1, rules: change.rules ?? `${rules.rules}\n${change.rule}` };
        return jsonResponse(rules);
      }
      if (url.includes("/exclusions")) return jsonResponse(rules);
      return jsonResponse({ files: [{ path, name: "a.tsv", before: "1", after: "2" }], more: 0, excluded: 2, times: [], unread: null });
    });
    render(<TestWorkspace data={makeWorkspace()}><EntryFiles entry={sampleEntries[0]!} group={undefined} /><Toaster /></TestWorkspace>);
    await waitFor(() => expect(document.querySelector("[data-change-files-excluded]")?.textContent).toMatch(/2/));
    fireEvent.click(document.querySelector(`[data-change-exclude="${path}"]`)!);
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(written).toEqual([["add", { rule: path }], ["set", { rules: "*.log", expectedRevision: 4 }]]));
    cleanup();

    const settings = render(<TestWorkspace data={makeWorkspace()}><ChangeGroupSettings groups={[]} first={1} onClose={() => {}} /></TestWorkspace>);
    const field = await waitFor(() => { const box = document.querySelector<HTMLTextAreaElement>('[name="change-exclusions"]'); expect(box?.value).toBe("*.log"); return box!; });
    fireEvent.change(field, { target: { value: "*.log\ncache/" } });
    settings.unmount();
    await waitFor(() => expect(written.at(-1)).toEqual(["set", { rules: "*.log\ncache/", expectedRevision: 5 }]));
  });

  test("EntryFiles shows withheld secret and size notices inside UnifiedFileDiff without exposing content or prose toggle", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      jsonResponse({
        files: [
          { path: "/w/.env", name: ".env", before: null, after: null, withheld: "secret" },
          { path: "/w/dump.bin", name: "dump.bin", before: null, after: null, withheld: "size" },
        ],
        more: 0,
        excluded: 0,
        times: [],
        unread: null,
      }),
    );
    const { container } = render(<TestWorkspace data={makeWorkspace()}><EntryFiles entry={sampleEntries[0]!} group={undefined} /></TestWorkspace>);
    await waitFor(() => expect(container.querySelectorAll("[data-diff-section]")).toHaveLength(2));
    expect(container.textContent).toContain("It holds secrets, so its content is not shown or kept");
    expect(container.textContent).toContain("Too large or not text, so its content is not shown");
    expect(container.querySelector('[data-diff-header] [data-view-mark=source]')).toBeNull();
  });

  test("EntryFiles keeps a collapsed file closed when watched files update or reorder", async () => {
    type TestHistoryFile = {
      path: string;
      name: string;
      before: string | null;
      after: string | null;
      withheld?: "secret" | "size";
    };
    let payload: {
      files: TestHistoryFile[];
      more: number;
      excluded: number;
      times: [];
      unread: null;
    } = {
      files: [
        { path: "/w/.env", name: ".env", before: null, after: null, withheld: "secret" },
        { path: "/w/SKILL.md", name: "SKILL.md", before: "old\n", after: "new\n" },
      ],
      more: 0,
      excluded: 0,
      times: [],
      unread: null,
    };
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => jsonResponse(payload));
    const entry = sampleEntries[0]!;
    const { container } = render(
      <TestWorkspace data={makeWorkspace()}><EntryFiles entry={entry} group={1} /></TestWorkspace>,
    );
    await waitFor(() => expect(container.querySelectorAll("[data-diff-section]")).toHaveLength(2));
    const envHead = () => container.querySelector<HTMLButtonElement>('[data-diff-section="/w/.env"] > button[data-diff-file-head]');
    expect(envHead()?.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(envHead()!);
    expect(envHead()?.getAttribute("aria-expanded")).toBe("false");

    // Simulate a live watched update inserting a new file before .env and editing SKILL.md.
    payload = {
      ...payload,
      files: [
        { path: "/w/A_FIRST.md", name: "A_FIRST.md", before: null, after: "# Added\n" },
        { path: "/w/.env", name: ".env", before: null, after: null, withheld: "secret" as const },
        { path: "/w/SKILL.md", name: "SKILL.md", before: "old\n", after: "newer\n" },
      ],
    };
    await queryClient.invalidateQueries();
    await waitFor(() => expect(container.querySelectorAll("[data-diff-section]")).toHaveLength(3));
    expect(envHead()?.getAttribute("aria-expanded")).toBe("false");
  });

  test("rules typed are kept until they are saved: over someone else's save, over one's own still being made, and after a failure", async () => {
    let rules = { revision: 3, rules: "a" }, fails = false;
    let sending: Promise<void> | undefined;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      if (init?.method !== "POST") return jsonResponse(rules);
      if (fails) return jsonResponse({ error: { code: "internal", message: "no" } }, 500);
      const change = JSON.parse(String(init.body)) as { rules: string; expectedRevision: number };
      await sending;
      if (change.expectedRevision !== rules.revision) return jsonResponse({ error: { code: "conflict", message: "changed" } }, 409);
      rules = { revision: rules.revision + 1, rules: change.rules };
      return jsonResponse(rules);
    });
    const open = async () => {
      const view = render(<TestWorkspace data={makeWorkspace()}><ChangeGroupSettings groups={[]} first={1} onClose={() => {}} /></TestWorkspace>);
      const field = await waitFor(() => { const box = document.querySelector<HTMLTextAreaElement>('[name="change-exclusions"]:enabled'); expect(box).toBeTruthy(); return box!; });
      return { ...view, field, type: (value: string) => { fireEvent.change(field, { target: { value } }); fireEvent.blur(field); } };
    };
    const unsaved = (why: string) => waitFor(() => expect(document.querySelector(`[data-change-exclusions-unsaved="${why}"]`)).toBeTruthy());
    const press = () => fireEvent.click(document.querySelector("[data-change-exclusions-save]")!);

    let shown = await open();
    rules = { revision: 4, rules: "theirs" };
    shown.type("mine");
    await unsaved("changed");
    expect(document.querySelector("[data-saved-elsewhere]")?.textContent).toBe("theirs");
    shown.unmount();
    shown = await open();
    expect(shown.field.value, "what was typed is there when the dialog opens again").toBe("mine");
    expect(rules.rules, "nothing is written over unasked").toBe("theirs");
    press();
    await waitFor(() => expect(rules.rules).toBe("mine"));

    let sent = () => {};
    sending = new Promise((done) => { sent = done; });
    shown.type("mine\nb");
    shown.type("mine\nb\nc");
    sent();
    await waitFor(() => expect(rules.rules).toBe("mine\nb\nc"));
    expect(document.querySelector("[data-change-exclusions-unsaved]")).toBeNull();

    fails = true;
    fireEvent.change(shown.field, { target: { value: "late" } });
    shown.unmount();
    await waitFor(() => expect(vi.mocked(fetch).mock.lastCall?.[1]?.method).not.toBe("POST"));
    shown = await open();
    await unsaved("failed");
    expect(shown.field.value).toBe("late");
    fails = false;
    press();
    await waitFor(() => expect(rules.rules).toBe("late"));

    act(() => useConnection.setState({ offline: true }));
    shown.type("offline");
    await unsaved("failed");
    act(() => useConnection.setState({ offline: false }));
    press();
    await waitFor(() => expect(rules.rules).toBe("offline"));
  });

  test("a card that cannot tell whether an earlier day is unread says so and asks again", async () => {
    let fails = true;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => !String(input).includes("/unread?")
      ? jsonResponse({ entries: [{ ...sampleEntries[0]!, at: Date.now() }], nextBefore: null, through: null })
      : fails ? jsonResponse({ error: { code: "internal", message: "no" } }, 500) : jsonResponse({ unread: true }));
    render(<TestWorkspace data={makeWorkspace()}><GroupRows task="T1" group={1} onOpen={() => {}} /></TestWorkspace>);
    const retry = await waitFor(() => { const button = document.querySelector<HTMLElement>("[data-read-failure] button"); expect(button).toBeTruthy(); return button!; });
    fails = false;
    fireEvent.click(retry);
    await waitFor(() => expect(document.querySelector("[data-group-earlier]")?.getAttribute("aria-label")).toMatch(/unread/i));
    expect(document.querySelector("[data-read-failure]")).toBeNull();
  });

  test("a card whose later page fails says so and reads it again", async () => {
    let fails = true;
    const entry = { ...sampleEntries[0]!, at: Date.now() };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/unread?")) return jsonResponse({ unread: false });
      if (!url.includes("before=")) return jsonResponse({ entries: [entry], nextBefore: "9:9", through: null });
      return fails ? jsonResponse({ error: { code: "internal", message: "no" } }, 500) : jsonResponse({ entries: [{ ...entry, seq: 1, target: { kind: "check", id: "K1" } }], nextBefore: null, through: null });
    });
    render(<TestWorkspace data={makeWorkspace()}><GroupRows task="T1" group={1} onOpen={() => {}} /></TestWorkspace>);
    const retry = await waitFor(() => { const button = document.querySelector<HTMLElement>("[data-read-failure] button"); expect(button).toBeTruthy(); return button!; });
    fails = false;
    fireEvent.click(retry);
    await waitFor(() => expect(document.querySelectorAll("[data-group-row]")).toHaveLength(2));
  });

  test("a group's card counts what the reader asked for on a day that holds nothing else", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => jsonResponse(String(input).includes("/unread?") ? { unread: false }
      : { entries: [{ ...sampleEntries[0]!, actor: "human", unread: 1, at: Date.now() }], nextBefore: null, through: null }));
    const strip = <OverviewStrip task="T1" widgets={[{ key: "group-1", icon: "sliders", rows: [], rest: [], folded: [], summary: { lines: [], rest: [] } }]} fresh={() => 0} peek={false} busy={false} onOpen={() => {}} />;
    render(<TestWorkspace data={makeWorkspace()}><TooltipProvider><GroupRows task="T1" group={1} onOpen={() => {}} />{strip}</TooltipProvider></TestWorkspace>);
    await waitFor(() => expect(document.querySelector("[data-group-own]")?.textContent).toMatch(/1/));
    expect(document.querySelector("[data-group-unread]")?.textContent).toMatch(/1/);
    expect(document.querySelector("[data-strip-figure]")?.textContent).toBe("1");
    expect(document.querySelector("[data-group-row]")).toBeNull();
    fireEvent.click(document.querySelector("[data-group-own]")!);
    expect(document.querySelectorAll("[data-group-row]")).toHaveLength(1);
  });

  test("opens detail tabs while the search and the opened change stay behind them", async () => {
    const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/change-history/105")) return jsonResponse(detailsBySeq[105]);
      if (url.includes("/api/change-history?")) return jsonResponse({ entries: sampleEntries.slice(0, 4), nextBefore: null, through: null });
      // Check catalog endpoints return minimal valid payloads.
      if (url.includes("checklist/list")) return jsonResponse({ folders: [], checks: [] });
      if (url.includes("checklist/get")) {
        return jsonResponse({
          check: {
            id: "K18",
            project: "P1",
            path: "",
            text: "Require clean error handling",
            when: "Always",
            pass: "New criteria",
            how: { kind: "review" },
            sourceTasks: [],
            auto: false,
            global: false,
          },
        });
      }
      return jsonResponse({}, 404);
    });

    render(
      <TestWorkspace data={makeWorkspace()}>
        <Workbench />
      </TestWorkspace>,
    );

    await waitFor(() => expect(document.querySelector('[data-change-line="105"]')).toBeTruthy());

    expect(document.querySelector('[data-desk-tab="changes"] [role="tab"]')).toBeTruthy();
    expect(document.querySelector("[data-change-history-face] h2")).toBeNull();

    // Enter a search query and open change 105.
    const searchInput = document.querySelector<HTMLInputElement>("[data-change-search]")!;
    fireEvent.change(searchInput, { target: { value: "error" } });
    // The search applies after a pause in the typing and draws the timeline anew: the steps below start from its rows.
    await waitFor(() => expect(fetcher.mock.calls.some(([call]) => String(call).includes("q=error"))).toBe(true));
    await waitFor(() => expect(document.querySelector('[data-change-line="105"]')).toBeTruthy());
    openChange(105);
    await waitFor(() => expect(document.querySelector('[data-change-open-target="105"]')).toBeTruthy());

    // Opening check K18 in a separate tab inside Change History.
    fireEvent.click(document.querySelector('[data-change-open-target="105"]')!);
    await waitFor(() => expect(document.querySelector('[data-beside-tab="check-catalog"]')).toBeTruthy());

    // The workspace keeps the opened change mounted when a linked tab opens.
    expect(document.querySelector('[data-change-detail="105"]')).toBeTruthy();

    // The detail is one of the workspace tabs and closes with the workspace's Escape behavior.
    const detailTab = '[data-desk-slot] [data-inbox-tab="check-catalog"] [role="tab"]';
    expect(document.querySelector(detailTab)?.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(document.querySelector(detailTab)).toBeNull());
    expect(document.querySelector('[data-change-detail="105"]')).toBeTruthy();
    backToList();
    expect(document.querySelector<HTMLInputElement>("[data-change-search]")?.value).toBe("error");
  });

  test("restore drawer renders typed statuses, excludes Git from count, handles conflict re-plan, and applies restore", async () => {
    let planCount = 0;
    let applyCount = 0;

    const makePlan = (token: string): HistoryRestorePlan => ({
      request: { seq: 105, mode: "point" },
      token,
      items: [
        {
          entry: sampleEntries[0]!,
          changes: [{ label: "pass", before: "Old criteria", after: "New criteria" }],
          status: "ready",
          expected: 105,
        },
        {
          entry: sampleEntries[1]!,
          changes: [{ label: "trigger", before: JSON.stringify({ when: { on: [{ event: "schedule", where: { cron: "0 9 * * *" } }], filter: null }, timezone: "UTC" }), after: JSON.stringify({ when: { on: [{ event: "schedule", where: { cron: "0 10 * * *" } }], filter: null }, timezone: "UTC" }) }],
          status: "changed-later",
          expected: 104,
        },
        {
          entry: sampleEntries[2]!,
          changes: [{ label: "policy", before: "v1", after: "v2" }],
          status: "project-gone",
          expected: 103,
        },
      ],
      git: [sampleEntries[3]!],
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/change-history/105")) return jsonResponse(detailsBySeq[105]);
      if (url.includes("/api/change-history/restore-plan")) {
        planCount += 1;
        return jsonResponse(makePlan(`tok-${planCount}`));
      }
      if (url.includes("/api/change-history/restore")) {
        applyCount += 1;
        const body = JSON.parse(String(init?.body ?? "{}")) as { token?: string; reason?: string };
        expect(body.reason).toBe("");
        if (applyCount === 1) {
          expect(body.token).toBe("tok-1");
          return jsonResponse(
            { error: { code: "conflict", message: "Changed meanwhile", retry: "reread" } },
            409,
          );
        }
        expect(body.token).toBe("tok-2");
        return jsonResponse({ restored: [105] });
      }
      if (url.includes("/api/change-history?")) {
        return jsonResponse({ entries: sampleEntries.slice(0, 4), nextBefore: null, through: null });
      }
      return jsonResponse({}, 404);
    });

    render(
      <TestWorkspace data={makeWorkspace()}>
        <MountedFace />
      </TestWorkspace>,
    );

    await waitFor(() => expect(document.querySelector('[data-change-line="105"]')).toBeTruthy());

    expect(document.querySelector("[data-change-history-face] h2")).toBeNull();
    openChange(105);
    await waitFor(() => expect(document.querySelector('[data-change-restore-point="105"]')).toBeTruthy());

    // Open restore drawer.
    fireEvent.click(document.querySelector('[data-change-restore-point="105"]')!);
    await waitFor(() => expect(document.querySelector('[data-restore-item="105"]')).toBeTruthy());

    // What else changed since the point is the reader's to choose; a Git reference is separate and has no checkbox.
    const readyCheckbox = document.querySelector<HTMLInputElement>('[data-restore-item="105"] input[type="checkbox"]')!;
    expect(readyCheckbox.checked).toBe(false);
    expect(document.querySelector<HTMLButtonElement>("[data-change-restore-submit]")!.disabled).toBe(true);
    fireEvent.click(readyCheckbox);
    expect(document.querySelector("[data-change-restore-git]")).toBeTruthy();
    expect(document.querySelector("[data-change-restore-git] input")).toBeNull();

    // Expand minor items inside drawer and verify changed-later and unsupported checkboxes are disabled.
    const minorBtn = document.querySelector<HTMLButtonElement>("[data-change-restore-minor] button")!;
    fireEvent.click(minorBtn);
    const laterBox = document.querySelector<HTMLInputElement>('[data-restore-item="104"] input[type="checkbox"]')!;
    const goneBox = document.querySelector<HTMLInputElement>('[data-restore-item="103"] input[type="checkbox"]')!;
    expect(laterBox.disabled).toBe(true);
    expect(goneBox.disabled).toBe(true);

    // First submit returns 409 conflict -> displays conflict banner and re-fetches restore-plan (tok-2).
    fireEvent.click(document.querySelector('[data-change-restore-submit]')!);
    await waitFor(() => expect(document.querySelector("[data-change-restore-conflict]")).toBeTruthy());
    await waitFor(() => expect(planCount).toBe(2));

    // Second submit uses tok-2 and succeeds, closing the drawer.
    await waitFor(() => expect(readyCheckbox.checked).toBe(false));
    fireEvent.click(readyCheckbox);
    fireEvent.click(document.querySelector('[data-change-restore-submit]')!);
    await waitFor(() => expect(document.querySelector("[data-change-restore-drawer]")).toBeNull());
    expect(applyCount).toBe(2);
  });

  test("the history of one item narrows scope and allows returning to all items", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      jsonResponse({ entries: sampleEntries.slice(0, 1), nextBefore: null, through: null }),
    );

    render(
      <TestWorkspace data={makeWorkspace()}>
        <MountedFace />
      </TestWorkspace>,
    );

    act(() => {
      openChangeHistory({ kind: "check", target: "K18" });
    });

    await waitFor(() =>
      expect(document.querySelector("[data-change-target-scope]")?.textContent).toContain(
        "K18 · Require clean error handling",
      ),
    );

    fireEvent.click(document.querySelector("[data-change-clear-target]")!);
    await waitFor(() => expect(document.querySelector("[data-change-target-scope]")).toBeNull());
    expect(useViewStore.getState().changes?.target).toBeUndefined();
    expect(useViewStore.getState().changes?.kind).toBeUndefined();
  });

  test("phone startup menu stays intact before workspace index arrives and navigates to change history once ready", async () => {
    const narrow = narrowScreen(true);
    try {
      history.replaceState(null, "", "/");
      useViewStore.setState(useViewStore.getInitialState());
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url.includes("/api/change-history?")) {
          return jsonResponse({ entries: sampleEntries.slice(0, 2), nextBefore: null, through: null });
        }
        return jsonResponse({ automations: [], cursor: null });
      });

      const view = render(
        <QueryClientProvider client={queryClient}>
          <WorkspaceContext value={null}>
            <TooltipProvider>
              <Workbench />
            </TooltipProvider>
          </WorkspaceContext>
        </QueryClientProvider>,
      );

      // Opening the bar menu while index is still missing must not throw "Workspace index is missing".
      const menuTrigger = document.querySelector<HTMLButtonElement>("[data-bar-menu-trigger]")!;
      expect(menuTrigger).toBeTruthy();
      fireEvent.click(menuTrigger);
      await waitFor(() => expect(document.querySelector("[data-bar-menu]")).toBeTruthy());
      expect(document.querySelector("[data-bar-menu-faces-skeleton]")).toBeTruthy();
      expect(document.querySelector('[data-bar-menu] [data-skeleton="rows"]')).toBeTruthy();

      // Once the workspace index arrives, the menu upgrades in place and lets the user open Change History.
      const workspace = makeWorkspace();
      workspace.seed();
      const store = createWorkspaceStore(workspace);
      view.rerender(
        <QueryClientProvider client={queryClient}>
          <WorkspaceContext value={store}>
            <TooltipProvider>
              <Workbench />
            </TooltipProvider>
          </WorkspaceContext>
        </QueryClientProvider>,
      );

      await waitFor(() => expect(document.querySelector('[data-bar-menu] [data-face="changes"]')).toBeTruthy());
      fireEvent.click(document.querySelector<HTMLButtonElement>('[data-bar-menu] [data-face="changes"]')!);
      await waitFor(() => expect(document.querySelector('[data-change-line="105"]')).toBeTruthy());
      expect(useViewStore.getState().changes).not.toBeNull();
    } finally {
      narrow.restore();
    }
  });

  test("restore apply reuses opId and pinned restore identity on retry after dropped response, and mints new opId when selection, token, or workspace changes", async () => {
    let planCount = 0;
    let restoreCalls = 0;
    const sent: Array<{ opId: string | null; restoreId: string | null; token: string; seqs: number[] }> = [];

    const makeTwoReadyPlan = (token: string): HistoryRestorePlan => ({
      request: { seq: 105, mode: "point" },
      token,
      items: [
        {
          entry: sampleEntries[0]!,
          changes: [{ label: "pass", before: "Old criteria", after: "New criteria" }],
          status: "ready",
          expected: 105,
        },
        {
          entry: { ...sampleEntries[1]!, minor: false },
          changes: [{ label: "trigger", before: JSON.stringify({ when: { on: [{ event: "schedule", where: { cron: "0 9 * * *" } }], filter: null }, timezone: "UTC" }), after: JSON.stringify({ when: { on: [{ event: "schedule", where: { cron: "0 10 * * *" } }], filter: null }, timezone: "UTC" }) }],
          status: "ready",
          expected: 104,
        },
      ],
      git: [],
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/change-history/105")) return jsonResponse(detailsBySeq[105]);
      if (url.includes("/api/change-history/restore-plan")) {
        planCount += 1;
        return jsonResponse(makeTwoReadyPlan(`tok-${planCount}`));
      }
      if (url.includes("/api/change-history/restore")) {
        restoreCalls += 1;
        const headers = new Headers(init?.headers);
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          token: string;
          items: Array<{ seq: number; expected: number }>;
        };
        sent.push({
          opId: headers.get("X-Alpacawork-Op-Id"),
          restoreId: headers.get("X-Alpacawork-Restore-Id"),
          token: body.token,
          seqs: body.items.map((item) => item.seq),
        });
        if (restoreCalls === 1 || restoreCalls === 3) {
          throw new TypeError("Failed to fetch");
        }
        if (restoreCalls === 2) {
          return jsonResponse({ restored: [105, 104] });
        }
        if (restoreCalls === 4) {
          return jsonResponse(
            { error: { code: "conflict", message: "Changed meanwhile", retry: "reread" } },
            409,
          );
        }
        return jsonResponse({ restored: [105, 104] });
      }
      if (url.includes("/api/change-history?")) {
        return jsonResponse({ entries: sampleEntries.slice(0, 4), nextBefore: null, through: null });
      }
      return jsonResponse({}, 404);
    });

    render(
      <TestWorkspace data={makeWorkspace()}>
        <MountedFace />
      </TestWorkspace>,
    );

    await waitFor(() => expect(document.querySelector('[data-change-line="105"]')).toBeTruthy());
    openChange(105);
    await waitFor(() => expect(document.querySelector('[data-change-restore-point="105"]')).toBeTruthy());

    // 1) Open drawer (tok-1), first submit drops response, retry with same selection reuses opId + restoreId and reads accepted result.
    fireEvent.click(document.querySelector('[data-change-restore-point="105"]')!);
    await waitFor(() => expect(document.querySelector('[data-restore-item="104"]')).toBeTruthy());
    for (const seq of [105, 104]) fireEvent.click(document.querySelector(`[data-restore-item="${seq}"] input[type="checkbox"]`)!);
    fireEvent.change(document.querySelector("[data-change-restore-drawer] [data-change-reason-input]")!, { target: { value: "Restore both settings" } });

    fireEvent.click(document.querySelector("[data-change-restore-submit]")!);
    await waitFor(() => expect(document.querySelector("[data-change-restore-error]")).toBeTruthy());

    fireEvent.click(document.querySelector("[data-change-restore-submit]")!);
    await waitFor(() => expect(document.querySelector("[data-change-restore-drawer]")).toBeNull());
    expect(sent).toHaveLength(2);
    expect(sent[0]!.opId).toBeTruthy();
    expect(sent[0]!.restoreId).toBeTruthy();
    expect(sent[1]!.opId).toBe(sent[0]!.opId);
    expect(sent[1]!.restoreId).toBe(sent[0]!.restoreId);

    // 2) Reopen drawer (new plan tok-2): new opId; after drop, changing selection mints another opId; 409 conflict replans (tok-3) with new opId.
    fireEvent.click(document.querySelector('[data-change-restore-point="105"]')!);
    await waitFor(() => expect(planCount).toBe(2));
    await waitFor(() => expect(document.querySelector('[data-restore-item="104"]')).toBeTruthy());
    for (const seq of [105, 104]) fireEvent.click(document.querySelector(`[data-restore-item="${seq}"] input[type="checkbox"]`)!);
    fireEvent.change(document.querySelector("[data-change-restore-drawer] [data-change-reason-input]")!, { target: { value: "Restore the selected settings" } });

    fireEvent.click(document.querySelector("[data-change-restore-submit]")!);
    await waitFor(() => expect(document.querySelector("[data-change-restore-error]")).toBeTruthy());
    expect(sent[2]!.token).toBe("tok-2");
    expect(sent[2]!.opId).not.toBe(sent[1]!.opId);

    // Uncheck item 104 so selection changes -> distinct operation id.
    const item104Box = document.querySelector<HTMLInputElement>('[data-restore-item="104"] input[type="checkbox"]')!;
    fireEvent.click(item104Box);
    fireEvent.click(document.querySelector("[data-change-restore-submit]")!);
    await waitFor(() => expect(document.querySelector("[data-change-restore-conflict]")).toBeTruthy());
    await waitFor(() => expect(planCount).toBe(3));
    expect(sent[3]!.seqs).toEqual([105]);
    expect(sent[3]!.opId).not.toBe(sent[2]!.opId);

    // After conflict replan (tok-3), applying uses yet another opId and succeeds.
    await waitFor(() => expect(document.querySelector<HTMLInputElement>('[data-restore-item="105"] input[type="checkbox"]')!.checked).toBe(false));
    fireEvent.click(document.querySelector('[data-restore-item="105"] input[type="checkbox"]')!);
    fireEvent.click(document.querySelector("[data-change-restore-submit]")!);
    await waitFor(() => expect(document.querySelector("[data-change-restore-drawer]")).toBeNull());
    expect(sent[4]!.token).toBe("tok-3");
    expect(sent[4]!.opId).not.toBe(sent[3]!.opId);

    // Workspace change also produces a distinct operation identity even with identical payload.
    const samePayload = {
      seq: 105,
      mode: "point" as const,
      token: "tok-3",
      reason: "Restore the selected settings",
      items: [{ seq: 105, expected: 105 }],
    };
    expect(restoreAttemptKey("/workspace-a", samePayload)).not.toBe(
      restoreAttemptKey("/workspace-b", samePayload),
    );
    expect(restoreAttemptKey("/workspace-a", samePayload)).not.toBe(
      restoreAttemptKey("/workspace-a", { ...samePayload, reason: "A different reason" }),
    );
  });

  test("phone opens detail tabs in the shared bottom docked sheet, preserves timeline state when collapsed, and reopens via the pill", async () => {
    const narrow = narrowScreen(true);
    try {
      const phoneEntries: HistoryEntry[] = [
        sampleEntries[0]!,
        sampleEntries[1]!,
        sampleEntries[3]!,
        {
          seq: 101,
          at: nowOffset(4, 0),
          target: { kind: "check", id: "K19" },
          project: "P1",
          title: "Verify payment webhook",
          action: "created",
          actor: "user",
          task: "T1",
          taskTitle: null,
          madeBy: null, writers: [],
          minor: false,
          workCopy: null, git: null,
          files: null, fileNames: [], changes: null, unread: null, check: null, reason: null,
        },
      ];
      const gitWithRawUrl: HistoryDetail = {
        entry: sampleEntries[3]!,
        changes: [],
        laterRestorable: 2,
      };
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url.includes("/api/change-history/105")) return jsonResponse(detailsBySeq[105]);
        if (url.includes("/api/change-history/104")) return jsonResponse(detailsBySeq[104]);
        if (url.includes("/api/change-history/102")) return jsonResponse(gitWithRawUrl);
        if (url.includes("/api/change-history/101")) {
          return jsonResponse({ entry: phoneEntries[3]!, changes: [], undo: "unchanged", laterRestorable: 2 });
        }
        if (url.includes("/api/change-history?")) {
          return jsonResponse({ entries: phoneEntries, nextBefore: null, through: null });
        }
        if (url.includes("checklist/list")) return jsonResponse({ folders: [], checks: [] });
        if (url.includes("checklist/get")) {
          return jsonResponse({
            check: {
              id: "K18",
              project: "P1",
              path: "",
              text: "Require clean error handling",
              when: "Always",
              pass: "New criteria",
              how: { kind: "review" },
              sourceTasks: [],
              auto: false,
              global: false,
            },
          });
        }
        if (url.includes("automations/")) {
          return jsonResponse({ automation: { id: "A14", name: "Daily triage", status: "draft", versions: [] } });
        }
        return jsonResponse({}, 404);
      });

      render(
        <TestWorkspace data={makeWorkspace()}>
          <Workbench />
        </TestWorkspace>,
      );

      await waitFor(() => expect(document.querySelector('[data-change-line="105"]')).toBeTruthy());
      // Phone uses the bottom docked sheet rather than a top tab bar inside the face.
      expect(document.querySelector("[data-change-history-face] [data-inbox-tabbar]")).toBeNull();

      // Wait for the search to settle before exercising the detail tabs in the filtered timeline.
      const searchInput = document.querySelector<HTMLInputElement>("[data-change-search]")!;
      fireEvent.change(searchInput, { target: { value: "checklist" } });
      await waitFor(() => expect(new URL(location.href).searchParams.get("chQ")).toBe("checklist"));
      await waitFor(() => expect(document.querySelector('[data-change-line="102"]')).toBeTruthy());
      openChange(102);
      await waitFor(() => expect(document.querySelector('[data-change-git-ref="102"]')?.textContent).toContain("PR #315"));

      // A reference shows only what is known of it, and leads to its page rather than to a tab here.
      expect(document.querySelector("[data-phone-tabs-reopen]")).toBeNull();

      // Each target opens in the shared bottom docked sheet, and the opened change remains once it is collapsed.
      for (const seq of [105, 104, 101]) {
        backToList();
        await waitFor(() => expect(document.querySelector(`[data-change-line="${seq}"]`)).toBeTruthy());
        openChange(seq);
        await waitFor(() => expect(document.querySelector(`[data-change-open-target="${seq}"]`)).toBeTruthy());
        fireEvent.click(document.querySelector(`[data-change-open-target="${seq}"]`)!);
        await waitFor(() => expect(document.querySelector('[data-viewer-dock-sheet][data-open]')).toBeTruthy());
        if (seq !== 101) {
          fireEvent.click(document.querySelector<HTMLButtonElement>('[data-viewer-dock-sheet][data-open] [data-phone-panel-close]')!);
          await waitFor(() => expect(document.querySelector('[data-viewer-dock-sheet][data-open]')).toBeNull());
          expect(document.querySelector(`[data-change-detail="${seq}"]`)).toBeTruthy();
          expect(document.querySelector("[data-phone-tabs-reopen]")).toBeTruthy();
        }
      }

      const phoneTabs = document.querySelectorAll('[data-viewer-dock-sheet][data-open] [data-phone-panel-tabs] [role="tab"]');
      expect(phoneTabs).toHaveLength(3);

      // Collapsing and clicking the reopen pill restores the active tab sheet.
      fireEvent.click(document.querySelector<HTMLButtonElement>('[data-viewer-dock-sheet][data-open] [data-phone-panel-close]')!);
      await waitFor(() => expect(document.querySelector('[data-viewer-dock-sheet][data-open]')).toBeNull());
      fireEvent.click(document.querySelector<HTMLButtonElement>("[data-phone-tabs-reopen]")!);
      await waitFor(() => expect(document.querySelector('[data-viewer-dock-sheet][data-open]')).toBeTruthy());
    } finally {
      narrow.restore();
    }
  });

  test("restore drawer expands single minor undo directly and explains creation undo, code diffs, limits, and automation saved vs live versions", async () => {
    const minorUndoPlan: HistoryRestorePlan = {
      request: { seq: 104, mode: "undo" },
      token: "tok-minor",
      items: [
        {
          entry: sampleEntries[1]!,
          changes: [
            { label: "savedVersion", before: "2", after: "1" },
            { label: "limits", before: JSON.stringify({ perDay: 2, aiCallsPerDay: 20, tasksPerRun: 0, timeoutMinutes: 10, valueWithinSeconds: null, waitForPrevious: true, cooldownMinutes: 0, until: null, timezone: "UTC" }), after: JSON.stringify({ perDay: 1, aiCallsPerDay: 20, tasksPerRun: 0, timeoutMinutes: 10, valueWithinSeconds: null, waitForPrevious: true, cooldownMinutes: 0, until: null, timezone: "UTC" }) },
            { label: "code", before: JSON.stringify([{ path: "main.ts", source: "const hour = 10;\n" }]), after: JSON.stringify([{ path: "main.ts", source: "const hour = 9;\n" }]) },
          ],
          status: "ready",
          expected: 104,
          liveVersion: "1",
        },
      ],
      git: [],
    };
    const pointUnselectedPlan: HistoryRestorePlan = {
      request: { seq: 105, mode: "point" },
      token: "tok-point",
      items: [
        {
          entry: { ...sampleEntries[0]!, action: "created" },
          changes: [{ label: "text", before: "Require clean error handling", after: null }],
          status: "ready",
          expected: 105,
        },
        {
          entry: { ...sampleEntries[1]!, minor: false },
          changes: [{ label: "liveVersion", before: "2", after: "1" }],
          status: "live-version",
          expected: 104,
          liveVersion: "2",
        },
      ],
      git: [],
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/change-history/104")) return jsonResponse(detailsBySeq[104]);
      if (url.includes("/api/change-history/105")) return jsonResponse(detailsBySeq[105]);
      if (url.includes("/api/change-history/restore-plan")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { seq?: number };
        return jsonResponse(body.seq === 104 ? minorUndoPlan : pointUnselectedPlan);
      }
      if (url.includes("/api/change-history?")) {
        return jsonResponse({ entries: sampleEntries.slice(0, 4), nextBefore: null, through: null });
      }
      return jsonResponse({}, 404);
    });

    render(
      <TestWorkspace data={makeWorkspace()}>
        <MountedFace />
      </TestWorkspace>,
    );

    await waitFor(() => expect(document.querySelector('[data-change-line="105"]')).toBeTruthy());
    fireEvent.click(document.querySelector("[data-change-fold] button")!);
    openChange(104);
    await waitFor(() => expect(document.querySelector('[data-change-restore-undo="104"]')).toBeTruthy());

    // 1) Single minor undo is NOT folded behind a minor accordion.
    fireEvent.click(document.querySelector('[data-change-restore-undo="104"]')!);
    await waitFor(() => expect(document.querySelector('[data-restore-item="104"]')).toBeTruthy());
    expect(document.querySelector("[data-change-restore-minor]")).toBeNull();
    const restoreVersionRow = document.querySelector('[data-restore-item="104"] [data-restore-diff-row="savedVersion"]');
    expect(restoreVersionRow?.querySelector("del")?.textContent).toContain("Version 2");
    expect(restoreVersionRow?.querySelector("ins")?.textContent).toContain("Version 1");
    const restoreLimitsRow = document.querySelector('[data-restore-diff-row="limits"]');
    expect(restoreLimitsRow?.textContent).toContain("Runs: Up to");
    expect(restoreLimitsRow?.querySelector("del")?.textContent).toBe("2");
    expect(restoreLimitsRow?.querySelector("ins")?.textContent).toBe("1");
    expect(document.querySelector("[data-restore-live-note]")?.textContent).toContain("Version 1");

    // Code diff starts collapsed with a concise summary and expands into UnifiedFileDiff on click.
    expect(document.querySelector('[data-change-diff-row="code"] [data-unified-diff]')).toBeNull();
    fireEvent.click(document.querySelector('[data-change-diff-row="code"] [data-diff-collapse]')!);
    await waitFor(() => expect(document.querySelector('[data-change-diff-row="code"] [data-unified-diff]')).toBeTruthy());
    expect(document.querySelector('[data-change-diff-row="code"] [data-unified-diff]')?.textContent).toContain("const hour = 10;");

    // Close drawer and open point restore where ready item starts unchecked.
    fireEvent.click(document.querySelector("[data-change-restore-drawer] footer button")!);
    await waitFor(() => expect(document.querySelector("[data-change-restore-drawer]")).toBeNull());

    openChange(105);
    await waitFor(() => expect(document.querySelector('[data-change-restore-point="105"]')).toBeTruthy());
    fireEvent.click(document.querySelector('[data-change-restore-point="105"]')!);

    await waitFor(() => expect(document.querySelector("[data-change-restore-select-hint]")).toBeTruthy());
    expect(document.querySelector('[data-restore-item="105"] [data-restore-effect-note]')?.textContent).toContain("removes this check");
    expect(document.querySelector('[data-restore-item="104"] [data-restore-status-hint]')?.textContent).toContain("Switching the running version cannot be undone here");
  });
  test("shows recorded, missing and restricted reasons in details; links same-operation rows, model rules and folders", async () => {
    const at = nowOffset(0, 0);
    const modelKey = { kind: "order" as const, project: "P1", coordinator: false, work: "W4", target: null };
    const customEntries: HistoryEntry[] = [
      { seq: 201, at, target: { kind: "check", id: "K18" }, project: "P1", title: "Check A", action: "updated", actor: "user", task: null, taskTitle: null, madeBy: null, writers: [], minor: false, workCopy: null, git: null, files: null, fileNames: [], changes: null, unread: null, check: null, reason: null },
      { seq: 202, at: at - 1000, target: { kind: "policy", id: "P1" }, project: "P1", title: "Project Alpha", action: "restored", actor: "user", task: null, taskTitle: null, madeBy: null, writers: [], minor: false, workCopy: null, git: null, files: null, fileNames: [], changes: null, unread: null, check: null, reason: null },
      { seq: 203, at: at - 2000, target: { kind: "check", id: "K19" }, project: "P1", title: "Restricted check", action: "updated", actor: "user", task: null, taskTitle: null, madeBy: null, writers: [], minor: false, workCopy: null, git: null, files: null, fileNames: [], changes: null, unread: null, check: null, reason: null },
      { seq: 204, at: at - 3000, target: { kind: "model-rule", id: JSON.stringify(modelKey) }, project: "P1", title: "Release review", action: "updated", actor: "user", task: null, taskTitle: null, madeBy: null, writers: [], minor: false, workCopy: null, git: null, files: null, fileNames: [], changes: null, unread: null, check: null, reason: null },
      { seq: 205, at: at - 4000, target: { kind: "check", id: "K20" }, project: "P1", title: "Legacy check", action: "updated", actor: "user", task: null, taskTitle: null, madeBy: null, writers: [], minor: false, workCopy: null, git: null, files: null, fileNames: [], changes: null, unread: null, check: null, reason: null },
      { seq: 206, at: at - 5000, target: { kind: "check", id: "/guides" }, project: "P1", title: "Guides folder", action: "updated", actor: "user", task: null, taskTitle: null, madeBy: null, writers: [], minor: false, workCopy: null, git: null, files: null, fileNames: [], changes: null, unread: null, check: null, reason: null },
    ];
    const customDetails: Record<number, HistoryDetail> = {
      201: {
        entry: customEntries[0]!,
        changes: [{ label: "pass", before: "Old criteria", after: "New criteria" }],
        undo: "ready", laterRestorable: 2,
        reason: { status: "recorded", source: "user", text: "Keep the old procedure" },
        relatedEntries: [customEntries[1]!],
      },
      202: {
        entry: customEntries[1]!,
        changes: [{ label: "policy", before: "Old policy", after: "New policy" }],
        undo: "ready", laterRestorable: 2,
        reason: { status: "recorded", source: "user", text: "Keep the old procedure" },
        relatedEntries: [customEntries[0]!],
      },
      203: {
        entry: customEntries[2]!,
        changes: [{ label: "pass", before: "A", after: "B" }],
        undo: "ready", laterRestorable: 2,
        reason: { status: "restricted" },
      },
      204: {
        entry: customEntries[3]!,
        changes: [{ label: "modelOrder", before: "Astra → Neon", after: "Neon → Astra" }],
        undo: "settings", laterRestorable: 2,
        reason: { status: "recorded", source: "user", text: "Prefer Japanese review" },
        modelKey,
      },
      205: {
        entry: customEntries[4]!,
        changes: [{ label: "pass", before: "A", after: "B" }],
        undo: "ready", laterRestorable: 2,
      },
      206: {
        entry: customEntries[5]!,
        changes: [{ label: "path", before: "guides", after: "old-guides" }],
        undo: "folder", laterRestorable: 2,
        reason: { status: "recorded", source: "system", text: "Moved the folder" },
      },
    };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const detail = /\/api\/change-history\/(\d+)/.exec(url);
      if (detail) return jsonResponse(customDetails[Number(detail[1])]);
      if (url.includes("/api/change-history?")) return jsonResponse({ entries: customEntries, nextBefore: null, through: null });
      return jsonResponse({}, 404);
    });

    render(
      <TestWorkspace data={makeWorkspace()}>
        <MountedFace />
      </TestWorkspace>,
    );
    await waitFor(() => expect(document.querySelector('[data-change-line="201"]')).toBeTruthy());
    expect(document.querySelector('[data-change-line="204"]')?.textContent).toContain("Model assignment updated");
    // Reasons stay out of the timeline rows.
    expect(document.querySelector("[data-change-timeline-scroll]")?.textContent).not.toContain("Keep the old procedure");

    openChange(201);
    await waitFor(() => expect(document.querySelector('[data-change-detail="201"] [data-change-reason-text]')).toBeTruthy());
    expect(document.querySelector("[data-change-reason-text]")?.textContent).toContain("Keep the old procedure");
    // A change of the same operation opens in its place.
    const related = document.querySelector<HTMLButtonElement>('[data-change-same-operation] [data-change-related-entry="202"]')!;
    expect(related).toBeTruthy();
    fireEvent.click(related);
    await waitFor(() => expect(document.querySelector('[data-change-detail="202"] [data-change-diff-row="policy"]')).toBeTruthy());
    expect(document.querySelector('[data-change-detail="202"]')?.textContent).toContain("Keep the old procedure");

    // Restricted and missing reasons say different things.
    openChange(203);
    await waitFor(() => expect(document.querySelector('[data-change-detail="203"] [data-change-reason-none="restricted"]')).toBeTruthy());
    expect(document.querySelector("[data-change-detail=\"203\"] [data-change-reason-none=restricted]")?.textContent).toContain("access restrictions");
    openChange(205);
    await waitFor(() => expect(document.querySelector('[data-change-detail="205"] [data-change-reason-none="missing"]')).toBeTruthy());
    expect(document.querySelector("[data-change-detail=\"205\"]")?.textContent).toContain("No reason was given");
    expect(document.querySelector("[data-change-detail=\"205\"] [data-change-reason-none=restricted]")).toBeNull();

    // Model rule detail has its target, new field labels, no individual undo, and points to model settings.
    openChange(204);
    await waitFor(() => expect(document.querySelector('[data-change-detail="204"] [data-change-applies-to]')).toBeTruthy());
    const modelDetail = document.querySelector('[data-change-detail="204"]')!;
    expect(modelDetail.textContent).toContain("Prefer Japanese review");
    // The work row is named, not shown as its internal ID.
    expect(modelDetail.querySelector("[data-change-applies-to]")?.textContent).toBe("Project Alpha › Release review");
    expect(modelDetail.querySelector("[data-change-said]")?.textContent).toBe("Changed: Models to use");
    expect(modelDetail.querySelector('[data-change-restore-undo="204"]')).toBeNull();
    fireEvent.click(modelDetail.querySelector('[data-change-open-target="204"]')!);
    expect(useDialogStore.getState().settings).toMatchObject({ kind: "project", project: "P1", tab: "models" });
    act(() => useDialogStore.getState().closeSettings());

    // A folder (target ID starting with /) opens in the check list and says why it is not undone here.
    openChange(206);
    await waitFor(() => expect(document.querySelector('[data-change-detail="206"] [data-change-reason-text]')).toBeTruthy());
    expect(document.querySelector('[data-change-detail="206"] [data-change-restore-undo="206"]')).toBeNull();
    expect(document.querySelector('[data-change-detail="206"] [data-change-undo-blocked="folder"]')).not.toBeNull();
    expect(document.querySelector('[data-change-detail="206"] [data-change-open-target="206"]')).not.toBeNull();
  });

  /** Opens one change in the history and gives its page, once the change is read. */
  async function opened(part: Partial<HistoryEntry>, detail: Partial<HistoryDetail> = {}) {
    const entry: HistoryEntry = { ...sampleEntries[0]!, task: null, ...part };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes("/files")) return jsonResponse({ files: [], more: 0, excluded: 0, times: [], unread: null });
      if (/change-history\/\d+/.test(url)) return jsonResponse({ entry, changes: [], laterRestorable: 0, ...detail });
      return jsonResponse({ entries: [entry], nextBefore: null, through: null });
    });
    render(<TestWorkspace data={makeWorkspace()}><MountedFace /></TestWorkspace>);
    await waitFor(() => expect(document.querySelector(`[data-change-line="${entry.seq}"]`)).toBeTruthy());
    openChange(entry.seq);
    return waitFor(() => { const page = document.querySelector<HTMLElement>("[data-change-opened]:has([data-change-what])"); expect(page).toBeTruthy(); return page!; });
  }
  const what = (page: HTMLElement) => [page.querySelector("[data-change-what] h3")?.textContent, page.querySelector("[data-change-said]")?.textContent];
  const follows = (first: Element | null, second: Element | null) => !!first && !!second && !!(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
  const why = { status: "recorded", source: "user", text: "Because" } as const;

  test("an opened change says which part changed, shows it, and only then says why", async () => {
    const page = await opened({}, { reason: why, changes: [{ label: "pass", before: "Old", after: "New" }, { label: "when", before: "Then", after: "Now" }] });
    expect(what(page)).toEqual(["What changed", "Changed: Applies when, Pass criteria"]);
    expect(follows(page.querySelector("[data-change-said]"), page.querySelector("[data-change-diff-list]"))).toBe(true);
    expect(follows(page.querySelector("[data-change-diff-list]"), page.querySelector("[data-change-reason]"))).toBe(true);
    // Of several, each is still named over its own values.
    expect(page.querySelector('[data-change-diff-row="pass"]')?.textContent).toContain("Pass criteria");
  });

  test("the one part that changed is named once", async () => {
    const page = await opened({}, { changes: [{ label: "pass", before: "Old", after: "New" }] });
    expect(page.textContent?.match(/Pass criteria/g)).toHaveLength(1);
  });

  test("what was created or removed is headed so, and keeps the names of its settings", async () => {
    const page = await opened({ action: "created" }, { changes: [{ label: "pass", before: null, after: "New" }] });
    expect(what(page)).toEqual(["What was created", undefined]);
    expect(page.querySelector('[data-change-diff-row="pass"]')?.textContent).toContain("Pass criteria");
  });

  test("a change alpacawork made gives its reason where every reason stands, and no maker", async () => {
    const page = await opened({ target: { kind: "automation", id: "A1" }, actor: "deploy" }, { reason: { status: "recorded", source: "system", text: "builtin_update" }, changes: [{ label: "instructions", before: "Old", after: "New" }] });
    expect(page.querySelector("[data-change-made]")).toBeNull();
    expect(page.querySelector("[data-change-reason] [data-change-reason-text]")?.textContent).toBe("An app update changed the default");
  });

  test.each([
    [["SKILL.md", "notes.md"], 2, "Changed: SKILL.md, notes.md"],
    [["a.md", "b.md", "c.md", "d.md"], 4, "Changed: 4 files"],
    // The names stop short of the count, or two folders hold the same one.
    [["SKILL.md", "SKILL.md"], 2, "Changed: 2 files"],
    [["a.md"], 2, "Changed: 2 files"],
  ])("a skill names a few changed files and counts many: %j of %i", async (fileNames, files, said) => {
    const page = await opened({ target: { kind: "skill", id: "/skills/one" }, fileNames, files });
    expect(what(page)).toEqual(["What changed", said]);
    expect(page.querySelector("[data-change-detail]")?.firstElementChild?.hasAttribute("data-change-what"), "nothing stands before it").toBe(true);
    expect(follows(page.querySelector("[data-change-said]"), page.querySelector("[data-change-reason-none=files]"))).toBe(true);
    expect(follows(page.querySelector("[data-change-reason-none=files]"), page.querySelector("[data-change-place]"))).toBe(true);
  });

  test("an automation stopped shows that no version runs, not the version it stopped as if it were put to run", async () => {
    const page = await opened({ target: { kind: "automation", id: "A1" }, action: "deactivated" }, { changes: [{ label: "liveVersion", before: "3", after: null }] });
    const row = page.querySelector('[data-change-diff-row="liveVersion"]')!;
    expect(row.querySelector("del")?.textContent).toContain("Version 3");
    expect(row.querySelector("ins")?.textContent).toBe("(none)");
  });

  test("text that a setting had not had is marked as added, where the thing itself is not new", async () => {
    const page = await opened({}, { changes: [{ label: "command", before: null, after: "pnpm test:web" }] });
    expect(page.querySelector('[data-change-diff-row="command"]')?.textContent).toContain("Added");
  });

  test("files alpacawork and others changed the same day say why once, beside alpacawork's own time", async () => {
    const page = await opened({ target: { kind: "file", id: "/notes/one.md" }, actor: "deploy", writers: [{ actor: "user", task: "T1", taskTitle: "Root task", madeBy: null }] });
    expect(page.querySelector("[data-change-reason]")).toBeNull();
  });

  test("an automation put to run names its version as the part that changed, explained beside that name", async () => {
    const page = await opened({ target: { kind: "automation", id: "A1" }, action: "activated" }, { changes: [{ label: "liveVersion", before: "1", after: "2" }] });
    expect(what(page)).toEqual(["What changed", "Changed: Running version"]);
    expect(page.querySelector("[data-change-said] + *")?.getAttribute("aria-label")).toBe("About “Running version”");
  });

  test("a change inside an automation's result, whose row cuts a name short, names the thing as well", async () => {
    const entry: HistoryEntry = { ...sampleEntries[0]!, title: "Names <b>&amp; symbols</b>" };
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => jsonResponse({ entry, changes: [{ label: "pass", before: "Old", after: "New" }], laterRestorable: 0 }));
    render(<TestWorkspace data={makeWorkspace()}><ChangeLines lines={linesAcrossDays([entry])} automation="A1" /></TestWorkspace>);
    fireEvent.click(document.querySelector('[data-change-line="105"]')!);
    await waitFor(() => expect(document.querySelector("[data-change-said]")?.textContent).toBe("Changed in “Names <b>&amp; symbols</b>”: Pass criteria"));
  });

});
