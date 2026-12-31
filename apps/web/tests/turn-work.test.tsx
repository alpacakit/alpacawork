import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useCallback, useMemo, useState, type ComponentProps, type ReactNode } from "react";
import type { TurnHead, TurnJob, TurnNote, TurnSeat, TurnVerdict, TurnWork as Work } from "@alpacawork/contract";
import { runPhaseKey } from "@alpacawork/contract";
import { i18n, startI18n } from "@alpacawork/i18n";
import { I18nextProvider } from "react-i18next";
import { historyRows } from "@/domain/history-rows";
import * as turnFlowLayout from "@/domain/turn-flow-layout";
import type { ReportEvent } from "@/domain/report-events";

const read = vi.hoisted(() => ({ work: vi.fn(), narrow: false }));
vi.mock("@/state/view-store", async original => ({ ...await original<object>(), useNarrow: () => read.narrow }));
vi.mock("@/data/queries", async original => ({ ...await original<object>(), useWorkspaceInfo: () => "root" }));
vi.mock("@/features/reader/ReportBody", () => ({ ReportBody: ({ text }: { text: string }) => <span>{text}</span> }));
vi.mock("@/data/turns", async original => ({ ...await original<object>(), turnResources: {
  work: (...key: string[]) => ({ queryKey: ["turn", ...key], queryFn: async () => ({ work: await read.work() }), staleTime: Infinity, retry: false }),
  request: (_root: string, _task: string, _turn: string, id: string) => ({ queryKey: ["request", id], queryFn: async () => ({ text: `Whole instruction ${id}` }) }),
} }));
vi.mock("@/features/automations/PassMarks", async original => ({ ...await original<object>(), RecordPassMarks: ({ record }: { record: string }) => <i data-marks-of={record} /> }));
import { TurnFlow } from "@/features/reader/turns/TurnFlow";
import { VerdictHead } from "@/features/reader/turns/TurnVerdict";
import { EVERYONE, HeldVerdicts, LastLiveTurn, plainlyAdopted, TurnWork, type TurnWorkProps, type WorkOpen } from "@/features/reader/turns/TurnWork";
import { LiveFlow, LiveOutcome, partAim, personKey, useLiveTurn, type LiveDisclosure, type LiveTurn } from "@/features/reader/turns/LiveWork";
import { FeedWords, Today, useFeedWords } from "@/features/reader/feed-context";
import { FeedChosenContext, FeedChosenStore, useTurnLiveDisclosure } from "@/features/reader/feed-chosen";
import { applyConnection } from "@/data/connection";

vi.stubGlobal("IntersectionObserver", undefined);
// A turn's work stands in a Task already open on a page that has its index, not one still opening.
beforeEach(() => applyConnection({ state: "live", fresh: true, writable: true }));
afterEach(() => { cleanup(); read.work.mockReset(); read.narrow = false; });
const at = (minute: number) => `2030-01-01T00:${String(minute).padStart(2, "0")}:00.000Z`;
const job = (id: string, minute: number): TurnJob => {
  const request = { id, at: at(minute), words: `do ${id}`, more: true, again: null, answers: null, asker: "o" };
  return { id, seat: "m", asker: "o", request, requests: [request], ending: null, report: null, verdicts: [], runs: [], skills: [], mcp: [], conversation: [], placed: null };
};
const seat = (key: string, role: TurnSeat["role"]): TurnSeat => ({ key, role, task: "T1", title: null, agent: "a", modelId: "m", effort: null, agents: 1, ms: 0, tokens: null, skills: [], mcp: [], anew: 0, compacted: 0, aim: null });
const work = (jobs: TurnJob[], version = "1"): Work => ({ version, ms: 0, toResult: true, tokens: null, seats: [seat("o", "owner"), seat("m", "member")], jobs, notes: [], working: [], verdicts: [] });
const head = (version: string, seats: number, number = 1): TurnHead => ({ number, from: at(0), to: null, seats, tokens: null, version, live: false, reasons: [] });
const task = { id: "T1", title: "t", files: [] }, records: [] = [], none = () => undefined;
const NO_ROW_STATES: ReadonlyMap<string, boolean> = new Map();
const t = ((key: string) => key) as never;
const client = () => new QueryClient();
function ChosenScope({ children }: { children: ReactNode }) {
  const [store] = useState(() => new FeedChosenStore("T1"));
  return <FeedChosenContext.Provider value={store}>{children}</FeedChosenContext.Provider>;
}
const page = (queries: QueryClient, of: ReactNode, reader: ReturnType<typeof useFeedWords>["reader"] = t) => <QueryClientProvider client={queries}><FeedWords.Provider value={{ reader, ui: t, people: t, locale: "en" }}><Today.Provider value={0}><ChosenScope>{of}</ChosenScope></Today.Provider></FeedWords.Provider></QueryClientProvider>;
function Flow(props: Omit<ComponentProps<typeof TurnFlow>, "openRows" | "onRowOpenChange" | "oldFirst" | "onOldFirstChange" | "seatFilter" | "jobsOnly" | "onFilterChange">) {
  const [oldFirst, setOldFirst] = useState(false);
  const [seatFilter, setSeatFilter] = useState<string | null>(null);
  const [jobsOnly, setJobsOnly] = useState(false);
  const [openRows, setOpenRows] = useState<ReadonlySet<string>>(() => new Set());
  return <TurnFlow {...props} openRows={openRows} onRowOpenChange={(key, open) => setOpenRows(prev => {
    const next = new Set(prev);
    if (open) next.add(key); else next.delete(key);
    return next;
  })} oldFirst={oldFirst} onOldFirstChange={setOldFirst} seatFilter={seatFilter} jobsOnly={jobsOnly}
    onFilterChange={next => { setSeatFilter(next.seatFilter); setJobsOnly(next.jobsOnly); }} />;
}

test("adopting says only that, however more work was asked after it; asking to go on never says adopted", () => {
  if (!i18n.isInitialized) startI18n();
  const verdict = { code: "adopted", cause: null, aspects: [], note: null, at: null, next: null, by: "asker" } as const;
  const queries = client(), reader = i18n.getFixedT("en", "reader");
  const ui = (code: TurnVerdict["code"], origin: TurnVerdict["origin"]) => <I18nextProvider i18n={i18n}>
    {page(queries, <VerdictHead verdict={{ ...verdict, code, aspects: [], origin }} ends={null} />, reader)}
  </I18nextProvider>;
  const { container, rerender } = render(ui("adopted", "request"));
  expect(container.textContent).toBe("adopted");
  rerender(ui("adopted", "review"));
  expect(container.textContent).toBe("adopted");
  rerender(ui("continue", "request"));
  expect(container.textContent).not.toContain("adopted");
});

test("a result taken as it is says so on its own row: no line of who took it stands under it, while a result sent back keeps its line", () => {
  const taken = (more: Partial<TurnVerdict> = {}): TurnVerdict => ({ code: "adopted", at: at(4), by: "coordinator", origin: "review", cause: null, aspects: [], note: null, next: null, ...more });
  expect(plainlyAdopted([taken(), taken({ by: "user" })])).toBe(true);
  expect(plainlyAdopted([])).toBe(false);
  expect(plainlyAdopted(undefined)).toBe(false);
  // Taken by a done report it leads on to: the line is the way there.
  expect(plainlyAdopted([taken({ origin: "own_done", source: "L1", actorTask: "T0" })])).toBe(false);
  expect(plainlyAdopted([taken(), taken({ code: "fix" })])).toBe(false);
  const held = (verdicts: TurnVerdict[], all = false) => {
    const queries = client();
    queries.setQueryData(["turn", "root", "T1", "t"], { work: { ...work([]), verdicts } });
    return render(page(queries, <HeldVerdicts task="T1" turn="t" head={head("1", 1)} all={all} />)).container;
  };
  expect(held([taken()]).querySelector("[data-turn-verdicts]")).toBeNull();
  cleanup();
  expect(held([taken()], true).querySelector("[data-turn-verdicts]")).not.toBeNull();
  cleanup();
  expect(held([taken({ code: "fix" })]).querySelector("[data-turn-verdicts]")).not.toBeNull();
});

test("a row opened stays open and the same when work arrives above it", () => {
  const queries = client(), ui = (value: Work) => page(queries, <Flow work={value} records={records} named={null} task={task} taskId="T1" turnKey="t" onFollow={none} />);
  const one = job("1", 1), { container, rerender } = render(ui(work([one])));
  const row = container.querySelector('[data-turn-job="1"]')!;
  fireEvent.click(row.querySelector('[data-turn-open="request"]')!);
  rerender(ui(work([one, job("2", 3)])));
  expect(container.querySelector('[data-turn-job="1"]')).toBe(row);
  expect(row.querySelector("[data-turn-whole]")).not.toBeNull();
});

test("a closed row opens on a press anywhere on the ground it is lit on, not only on its button", () => {
  const { container } = render(page(client(), <Flow work={work([job("1", 1)])} records={records} named={null} task={task} taskId="T1" turnKey="t" onFollow={none} />));
  const row = container.querySelector<HTMLElement>('[data-turn-job="1"]')!, open = row.querySelector('[data-turn-open="request"]')!;
  expect(row.className).toContain("data-opens:cursor-pointer");
  fireEvent.click(row);
  expect(open.getAttribute("aria-expanded")).toBe("true");
  // Open, a press on it no longer folds it: its words are being read.
  fireEvent.click(row);
  expect(open.getAttribute("aria-expanded")).toBe("true");
});

test("a member's stop is drawn once and its standalone record stays when no job shows it", () => {
  const piece = job("1", 1);
  piece.ending = { run: "R1", at: at(2), outcome: { kind: "stopped", started: false, by: null, replaced: false } };
  const stopped = (id: string, minute: number): ReportEvent => ({ key: runPhaseKey(id, "finished"), id, at: at(minute),
    kind: "run_end", taskId: task.id, text: "stopped", description: null, mark: null, author: { kind: "member", profileKey: "fake" } });
  const rows = historyRows([stopped("R2", 3), stopped("R1", 2)], { id: task.id, parentId: null }, () => undefined);
  const { container } = render(page(client(), <Flow work={work([piece])} records={rows} named={null}
    task={task} taskId={task.id} turnKey="t" onFollow={none} />));
  expect(container.querySelector('[data-turn-run="R1"]')).toBeTruthy();
  expect([...container.querySelectorAll("[data-turn-record]")].map(row => row.getAttribute("data-turn-record"))).toEqual([runPhaseKey("R2", "finished")]);
});

test("each instruction in the same job opens its own words, including a reply to a question", async () => {
  const piece = job("1", 1);
  piece.requests.push({ ...piece.requests[0]!, id: "joined", at: at(2), words: "Check the returned work",
    answers: { id: "question", title: "Check again?" } });
  const { container, findByText } = render(page(client(), <Flow work={work([piece])} records={records} named={null}
    task={task} taskId="T1" turnKey="t" onFollow={none} />));
  const rows = Array.from(container.querySelectorAll<HTMLElement>('[data-turn-piece="1"]'));
  expect(rows.map(row => row.dataset.turnJob)).toEqual(["joined", "1"]);
  const instructions = rows.map(row => row.querySelector<HTMLButtonElement>('[data-turn-open="request"]')!);
  expect(instructions[0]!.textContent).toContain("reportFeed.row.kind.answer");
  expect(instructions[1]!.textContent).toContain("reportFeed.row.kind.request");
  const heading = instructions[0]!.querySelector("[data-flow-first]")!.textContent;
  fireEvent.click(instructions[0]!);
  expect(await findByText("Whole instruction joined")).toBeTruthy();
  expect(instructions[0]!.querySelector("[data-flow-first]")!.textContent).toBe(heading);
  fireEvent.click(instructions[1]!);
  expect(await findByText("Whole instruction 1")).toBeTruthy();
});

test("a short request keeps its preview and opens to the assignment details", () => {
  const piece = job("short", 1);
  piece.requests[0]!.more = false;
  const fixture = globalThis as { wordsFit?: (element: HTMLElement) => boolean };
  fixture.wordsFit = element => element.textContent === "do short";
  try {
    const { container } = render(page(client(), <Flow work={work([piece])} records={records} named={null}
      task={task} taskId={task.id} turnKey="t" onFollow={none} />));
    const row = container.querySelector('[data-turn-job="short"]')!;
    expect(row.querySelector("[data-turn-preview]")?.textContent).toBe("do short");
    expect(row.querySelector("[data-turn-open]")).not.toBeNull();
  } finally {
    delete fixture.wordsFit;
  }
});

test("the band over the work offers only what changes it: no filter that keeps every row or none, no order for a glance of rows, no marks for one lane", async () => {
  const ui = (value: Work) => page(client(), <Flow work={value} records={records} named={null} task={task} taskId="T1" turnKey="t" onFollow={none} />);
  // The owner's own two steps: every choice keeps both, two rows are read in either order, and one lane needs no mark.
  const own = (id: string, minute: number) => ({ ...job(id, minute), seat: "o" });
  const alone = render(ui({ ...work([own("1", 1), own("2", 2)]), seats: [seat("o", "owner")] }));
  expect(alone.container.querySelector("[data-lane-head]")).toBeNull();
  expect(alone.container.querySelectorAll("[data-turn-job]")).toHaveLength(2);
  alone.unmount();
  // A reason and a job that only used tokens: "requests and results" would leave no request or result, so it is not offered.
  const used = { ...own("u", 2), at: at(2), request: null, requests: [] };
  const reason = { kind: "placed" as const, id: "p", at: at(1), seat: "o", code: "exception" as const, note: "why", modelId: null, effort: null };
  const quiet = render(ui({ ...work([used]), seats: [seat("o", "owner")], notes: [reason] }));
  expect(quiet.container.querySelector("[data-lane-head]")).toBeNull();
  quiet.unmount();
  // Two seats, each with their own rows, and more than a glance of them: every participant (including the owner) is
  // a choice in the single filter menu, the order turns, and both lanes are marked as non-interactive legend marks.
  const two = render(ui({ ...work([job("1", 1), { ...job("2", 2), seat: "n" }, job("3", 3), job("4", 4)]), seats: [seat("o", "owner"), seat("m", "member"), seat("n", "member")] }));
  expect(two.container.querySelector("[data-flow-order]")?.getAttribute("aria-label")).toBe("turns.order.toOld");
  expect(two.container.querySelectorAll("[data-lane-mark-of]").length).toBeGreaterThan(1);
  expect(two.container.querySelectorAll("button[data-lane-mark-of]")).toHaveLength(0);
  fireEvent.click(two.container.querySelector("[data-flow-filter]")!);
  const popup = await two.findByRole("dialog");
  const options = [...popup.querySelectorAll("[data-flow-filter-option]")].map(option => option.getAttribute("data-flow-filter-option"));
  expect(options).toEqual(["", "o", "m", "n"]);
});

test("newest first, a lane working now runs unbroken from its mark over the work down to Now; oldest first or with no marks it starts at Now", async () => {
  // The list sits at 100 and Now's words take 100..130, so Now is 15 down the drawing.
  const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const box = (top: number, height: number, width = 400) => ({ top, bottom: top + height, left: 0, right: width, width, height, x: 0, y: top, toJSON() {} });
    if (this.tagName === "OL") return box(100, 300);
    if (this.parentElement?.hasAttribute("data-flow-now")) return box(100, 30, 40);
    if (this.hasAttribute("data-flow-row")) return box(140, 60);
    if (this.hasAttribute("data-turn-flow")) return box(0, 800, 600);
    return box(0, 0, 0);
  });
  try {
    const live = (seat: string, run: string) => ({ seat, run, from: at(1), to: null });
    const ui = (value: Work) => page(client(), <Flow work={value} records={records} named={null} task={task} taskId="T1" turnKey="t" onFollow={none} />);
    const links = (root: HTMLElement) => [...root.querySelectorAll("[data-flow-head-link]")].map(line => [line.getAttribute("y1"), line.getAttribute("y2")]);
    const both = render(ui({ ...work([job("1", 1), { ...job("2", 2), seat: "o" }, job("3", 3), job("4", 4)]), working: [live("o", "R1"), live("m", "R2")] }));
    expect(both.container.querySelectorAll(".flow-head-bar")).toHaveLength(2);
    expect(links(both.container)).toEqual([["0", "15"], ["0", "15"]]);
    fireEvent.click(both.container.querySelector("[data-flow-order]")!);
    await waitFor(() => expect(both.container.querySelector("[data-flow-order]")?.getAttribute("aria-label")).toBe("turns.order.toNew"));
    expect(links(both.container)).toEqual([]);
    both.unmount();
    const alone = render(ui({ ...work([{ ...job("1", 1), seat: "o" }]), seats: [seat("o", "owner")], working: [live("o", "R1")] }));
    expect(alone.container.querySelector("[data-flow-now]")).not.toBeNull();
    expect(links(alone.container)).toEqual([]);
  } finally {
    rectSpy.mockRestore();
  }
});

test("the flow graph, its legend and a conversation's popup draw every bar and conversation mark in the graph's own colour, finished work too", async () => {
  const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const box = (top: number, height: number, width = 400) => ({ top, bottom: top + height, left: 0, right: width, width, height, x: 0, y: top, toJSON() {} });
    if (this.tagName === "OL") return box(100, 600);
    if (this.parentElement?.hasAttribute("data-flow-now")) return box(100, 30, 40);
    if (this.hasAttribute("data-flow-row")) return box(140 + 100 * [...this.parentElement!.querySelectorAll(":scope > [data-flow-row]")].indexOf(this), 60);
    if (this.hasAttribute("data-turn-flow")) return box(0, 800, 600);
    return box(0, 0, 0);
  });
  try {
    const conversation = [{ at: at(1), change: { change: "new" as const, because: "asked" as const } },
      { at: at(2), change: { change: "compacted" as const, beforeTokens: null, afterTokens: null, windowTokens: null } }];
    const value = { ...work([{ ...job("1", 1), runs: ["R1" as never], conversation }, job("9", 9)]),
      working: [{ seat: "o", run: "R2", from: at(1), to: at(4) }, { seat: "m", run: "R1", from: at(1), to: null }] };
    const { container } = render(page(client(), <Flow work={value} records={records} named={null} task={task} taskId="T1" turnKey="t" onFollow={none} />));
    // What a mark is painted in: `currentColor` is the colour set on its group.
    const inks = (root: ParentNode) => [...new Set([...root.querySelectorAll("[data-flow-bar], [data-flow-bar] ~ circle, [data-flow-cap], [data-flow-pinch] path, [data-flow-live], [data-flow-head-link]")].map(mark => {
      const paint = mark.getAttribute(mark.matches("circle:not([data-flow-live])") ? "fill" : "stroke");
      return paint === "currentColor" ? mark.closest<SVGElement>("[style]")?.style.color : paint;
    }))];
    const graph = container.querySelector("[data-flow-graph]")!;
    expect(["bar", "cap", "pinch", "live", "head-link"].map(part => graph.querySelectorAll(`[data-flow-${part}]`).length)).toEqual([2, 1, 1, 1, 1]);
    expect(inks(graph)).toEqual(["var(--flow-working)"]);
    fireEvent.click(container.querySelector("[data-flow-legend-open]")!);
    expect(inks(await waitFor(() => document.querySelector("[data-flow-legend]")!))).toEqual(["var(--flow-working)"]);
    fireEvent.click(container.querySelector("[data-flow-conversation]")!);
    const marked = [...document.querySelectorAll("[data-conversation-mark]")].map(mark => mark.classList);
    expect(marked.length).toBeGreaterThan(0);
    for (const classes of marked) expect([classes.contains("text-(--flow-working)"), classes.contains("text-muted")]).toEqual([true, false]);
  } finally {
    rectSpy.mockRestore();
  }
});

test("work that only used a skill, with no record of its own to sit under, says whose it is", () => {
  const used = { ...job("u", 2), at: at(2), request: null, requests: [], skills: ["alpacawork"] };
  const { container } = render(page(client(), <Flow work={work([job("1", 1), used])} records={records} named={null}
    task={task} taskId="T1" turnKey="t" onFollow={none} />));
  const note = container.querySelector("li[data-turn-note]:has([data-turn-used])")!;
  expect(note.textContent).toMatch(/party\.member.*turns\.skills alpacawork/);
});

test("a record says whom it went to where that seat has no lane in the work", () => {
  const child = { id: "T2", parentId: "T1", title: "Child work" };
  const event = (id: string, minute: number, values: Partial<ReportEvent> = {}): ReportEvent =>
    ({ key: id, id, at: at(minute), kind: "request", taskId: child.id, text: id, description: null, mark: null, by: "main", ...values });
  const rows = historyRows([event("asked", 5)], { id: "T1", parentId: null }, () => child);
  const { container } = render(page(client(), <Flow work={work([])} records={rows} named={null}
    task={task} taskId="T1" turnKey="t" onFollow={none} />));
  expect(container.querySelector('[data-turn-record="asked"] [data-turn-to]')?.textContent).toContain("reportFeed.row.party.child T2");
});

test("what automations did with a record or a request is said on its row, closed or open", () => {
  const rows = historyRows([{ key: "noted", id: "noted", at: at(5), kind: "comment", taskId: "T1", text: "Noted", description: null, mark: null, by: "main" } as ReportEvent], { id: "T1", parentId: null }, () => undefined);
  const { container } = render(page(client(), <Flow work={work([job("asked", 1)])} records={rows} named={null}
    task={task} taskId="T1" turnKey="t" onFollow={none} />));
  expect([...container.querySelectorAll("[data-marks-of]")].map(each => each.getAttribute("data-marks-of")).sort()).toEqual(["asked", "noted"]);
});

test("the parent history gives titleless child records a heading from the state change or note", () => {
  const child = { id: "T2", parentId: "T1", title: "Child work" };
  const stopped: ReportEvent = { key: "stop", id: "stop", at: at(5), kind: "report", taskId: child.id,
    text: "", description: null, mark: null, by: "human", changed: "stopped", set: "stopped" };
  const progress: ReportEvent = { key: "progress", id: "progress", at: at(4), kind: "report", taskId: child.id,
    text: "", description: "Measured the baseline.\nThe details follow.", mark: null };
  const rows = historyRows([stopped, progress], { id: "T1", parentId: null }, () => child);
  const { container } = render(page(client(), <Flow work={work([])} records={rows} named={null}
    task={task} taskId="T1" turnKey="t" onFollow={none} />));
  expect(container.querySelector('[data-turn-record="stop"]')?.textContent).toContain("reportFeed.row.changedTo");
  expect(container.querySelector('[data-turn-record="progress"] [data-turn-preview]')?.textContent).toBe("Measured the baseline.");
});

test("a line its body takes over leaves in the look it had closed", () => {
  const still = { cancel() {}, finished: new Promise(() => {}), startTime: 0, currentTime: 0, playState: "running" };
  HTMLElement.prototype.animate = () => still as unknown as Animation;
  const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(20);
  try {
    const event: ReportEvent = { key: "progress", id: "progress", at: at(4), kind: "report", taskId: "T2",
      text: "", description: "Measured the baseline.\nThe details follow.", mark: null };
    const rows = historyRows([event], { id: "T1", parentId: null }, () => ({ id: "T2", parentId: "T1", title: "Child work" }));
    const { container } = render(page(client(), <Flow work={work([])} records={rows} named={null}
      task={task} taskId="T1" turnKey="t" onFollow={none} />));
    const line = () => container.querySelector("[data-turn-preview]")!;
    const closed = line().className;
    fireEvent.click(line().closest("button")!);
    expect(line().closest("[data-leaving]")).not.toBeNull();
    expect(line().className).toBe(closed);
  } finally {
    delete (HTMLElement.prototype as Partial<HTMLElement>).animate;
    height.mockRestore();
  }
});

test("the first request shows the worker’s model and mark, including a recorded change of agent", () => {
  const seats = [
    { ...seat("o", "owner"), agent: "claude", modelId: "opus", effort: "high" },
    { ...seat("m", "member"), agent: "codex", modelId: "anthropic/claude-opus-5", effort: "medium" },
  ];
  const queries = client();
  const flow = (piece: TurnJob) => page(queries, <Flow work={{ ...work([piece]), seats }} records={records} named={null}
    task={task} taskId={task.id} turnKey="t" onFollow={none} />);
  const { container, rerender } = render(flow(job("1", 1)));
  const row = container.querySelector('[data-turn-job="1"]')!;
  expect(row.querySelector('[data-agent-mark="claude"]')).toBeNull();
  const recipient = row.querySelector("[data-turn-to]");
  expect(recipient?.textContent).toContain("→ reportFeed.row.party.member");
  expect(recipient?.querySelector("[data-agent-name]")?.textContent).toBe("opus");
  expect(recipient?.querySelector("[data-agent-effort]")?.textContent).toBe("(medium)");
  expect(recipient?.querySelector("[data-agent-mark]")?.getAttribute("data-agent-mark")).toBe("codex");
  const retried = job("1", 1);
  retried.requests[0]!.initialAgent = { agent: "agy", modelId: "gemini-4-neon", effort: "high" };
  rerender(flow(retried));
  const original = container.querySelector("[data-turn-to]");
  expect(original?.querySelector("[data-agent-name]")?.textContent).toBe("gemini-4-neon");
  expect(original?.querySelector("[data-agent-effort]")?.textContent).toBe("(high)");
  expect(original?.querySelector("[data-agent-mark]")?.getAttribute("data-agent-mark")).toBe("agy");

  rerender(flow({ ...retried, report: { at: at(2), run: "R1" as never, words: "Checked", more: false, failure: null } }));
  const connected = container.querySelector('[data-turn-job="1"] [data-turn-to]');
  expect(connected?.textContent).toContain("gemini-4-neon(high)");
});

test("the timeline heading and the seat summary use the mark of the agent that ran", async () => {
  // The model names one maker and the agent another: the mark follows the agent. A seat with no agent recorded has no mark.
  const seats = [{ ...seat("o", "owner"), agent: "codex", modelId: "anthropic/claude-opus-5" }, { ...seat("m", "member"), agent: null, modelId: "openai/gpt-6.2-sol" }];
  const flow = render(page(client(), <Flow work={{ ...work([job("1", 1)]), seats }} records={records} named={null} task={task} taskId="T1" turnKey="t" onFollow={none} />)).container;
  expect(flow.querySelector('[data-lane-mark-of="o"] [data-agent-mark]')?.getAttribute("data-agent-mark")).toBe("codex");
  cleanup();
  read.work.mockImplementation(async () => ({ ...work([job("1", 1)]), seats }));
  const { container } = render(page(client(), <TurnWork embedded turnKey="t" head={head("1", 2)} records={records} open="@all" rowStates={NO_ROW_STATES} onRowOpenChange={none} named={null} setOpen={vi.fn()} task={task} onFollow={none} />));
  await waitFor(() => expect(container.querySelector("[data-turn-seats]")).not.toBeNull());
  const mark = (key: string) => container.querySelector(`[data-turn-seat="${key}"] [data-turn-seat-model]`);
  expect(mark("o")?.querySelector("[data-agent-mark]")?.getAttribute("data-agent-mark")).toBe("codex");
  expect(mark("m")?.textContent).toContain("gpt-6.2-sol");
  expect(mark("m")?.querySelector("[data-agent-mark]")).toBeNull();
});

test("a mobile participant can filter the timeline from the single filter menu without obscuring the request’s recipient", async () => {
  read.narrow = true;
  const value = { ...work([{ ...job("1", 1), placement: "first" }, { ...job("2", 2), placement: "second" }]),
    seats: [seat("o", "owner"), { ...seat("m", "member"), agents: 2 }] };
  const { container, getByRole, findByRole } = render(page(client(), <Flow work={value} records={records} named={null}
    task={task} taskId={task.id} turnKey="t" onFollow={none} />));
  // Only the filter button opens the menu; the lane legend is not a second filter trigger.
  expect(container.querySelectorAll("[data-lane-head] button:not([data-flow-legend-open])")).toHaveLength(1);
  const trigger = getByRole("button", { name: "turns.filter.label" });
  fireEvent.click(trigger);
  const popup = await findByRole("dialog");
  const options = popup.querySelectorAll("button[data-flow-filter-option]");
  expect(options).toHaveLength(4);
  fireEvent.click(popup.querySelector('button[data-flow-filter-option="placement:second"]')!);
  expect(container.querySelector('[data-turn-job="1"]')).toBeNull();
  expect(container.querySelector('[data-turn-job="2"] [data-turn-to]')).not.toBeNull();
  // Clearing the active filter brings all rows back.
  fireEvent.click(getByRole("button", { name: "turns.filter.clear" }));
  expect(container.querySelector('[data-turn-job="1"]')).not.toBeNull();
});

const jobBy = (id: string, minute: number, seatKey: string, asker: string): TurnJob => {
  const base = job(id, minute);
  return { ...base, seat: seatKey, asker, request: base.request ? { ...base.request, asker } : null,
    requests: base.requests.map(request => ({ ...request, asker })) };
};
const responsible = (id: string, seatKey: string): TurnNote =>
  ({ kind: "responsible", id, at: at(4), seat: seatKey, action: "released", placement: "P1", placed: null });

test("work details rows filter the timeline, combine with requests and results only, and clear from the empty state", async () => {
  const fixture: Work = {
    ...work([jobBy("1", 1, "m", "o"), jobBy("2", 2, "n", "o")], "v1"),
    tokens: 4000,
    seats: [seat("o", "owner"), seat("m", "member"), seat("n", "member"), seat("x", "member")],
    notes: [responsible("nm", "m"), responsible("nx", "x")],
  };
  read.work.mockImplementation(async () => fixture);
  const { container } = render(page(client(), <TurnWork embedded inTray turnKey="t" head={head("v1", 4)} records={records}
    open={EVERYONE} rowStates={NO_ROW_STATES} onRowOpenChange={none} named={null} setOpen={none} task={task} onFollow={none} />));
  await waitFor(() => expect(container.querySelector("[data-turn-seats]")).not.toBeNull());
  const row = (key: string) => container.querySelector<HTMLButtonElement>(`[data-turn-seat="${key}"] button`)!;
  const flowRows = () => container.querySelectorAll("[data-turn-flow] [data-flow-row]");
  const has = (id: string) => container.querySelector(`[data-turn-job="${id}"]`) !== null;

  // The agent list itself is the participant filter; there is no duplicate dropdown under it.
  expect(container.querySelector("[data-flow-filter]")).toBeNull();
  expect(container.querySelector("[data-flow-head-seats]")).not.toBeNull();
  expect(flowRows()).toHaveLength(4);
  expect(row("m").getAttribute("aria-pressed")).toBe("false");

  fireEvent.click(row("m"));
  expect(row("m").getAttribute("aria-pressed")).toBe("true");
  expect(has("1")).toBe(true);
  expect(has("2")).toBe(false);
  expect(container.querySelectorAll("[data-turn-note]")).toHaveLength(1);
  expect(container.querySelectorAll("[data-turn-note]")[0]!.getAttribute("data-flow-row")).toBe("note:nm");

  // Another row switches in one click; pressing the selected row clears it.
  fireEvent.click(row("n"));
  expect(row("m").getAttribute("aria-pressed")).toBe("false");
  expect(row("n").getAttribute("aria-pressed")).toBe("true");
  expect(has("1")).toBe(false);
  expect(has("2")).toBe(true);
  fireEvent.click(row("n"));
  expect(row("n").getAttribute("aria-pressed")).toBe("false");
  expect(flowRows()).toHaveLength(4);

  // Participant and requests/results filters combine with AND; the pill clears only the participant.
  fireEvent.click(row("m"));
  fireEvent.click(container.querySelector("[data-flow-jobs-toggle]")!);
  expect(container.querySelector("[data-flow-jobs-toggle]")!.getAttribute("aria-pressed")).toBe("true");
  expect(row("m").getAttribute("aria-pressed")).toBe("true");
  expect(has("1")).toBe(true);
  expect(container.querySelectorAll("[data-turn-note]")).toHaveLength(0);
  fireEvent.click(container.querySelector("[data-flow-seat-pill]")!);
  expect(container.querySelector("[data-flow-seat-pill]")).toBeNull();
  expect(container.querySelector("[data-flow-jobs-toggle]")!.getAttribute("aria-pressed")).toBe("true");
  expect(has("1")).toBe(true);
  expect(has("2")).toBe(true);
  expect(container.querySelectorAll("[data-turn-note]")).toHaveLength(0);

  // A participant with only a note leaves no row under requests/results only; the empty state clears both axes at once.
  fireEvent.click(row("x"));
  expect(flowRows()).toHaveLength(0);
  expect(container.querySelector("[data-flow-empty]")?.textContent).toContain("turns.filter.empty");
  fireEvent.click(container.querySelector("[data-flow-clear]")!);
  expect(container.querySelector("[data-flow-empty]")).toBeNull();
  expect(flowRows()).toHaveLength(4);
  expect(row("x").getAttribute("aria-pressed")).toBe("false");
  expect(container.querySelector("[data-flow-jobs-toggle]")!.getAttribute("aria-pressed")).toBe("false");
});

test("PC lane headings pick or clear any participant including one outside the agent list; phone keeps marks inert and renders the active pill inline", async () => {
  const fixture: Work = { ...work([jobBy("j1", 1, "m", "o"), jobBy("j2", 2, "m", "c")], "v1"),
    seats: [seat("o", "owner"), seat("m", "member"), seat("c", "coordinator")] };
  read.work.mockImplementation(async () => fixture);
  const view = () => page(client(), <TurnWork embedded inTray turnKey="t" head={head("v1", 2)} records={records}
    open={EVERYONE} rowStates={NO_ROW_STATES} onRowOpenChange={none} named={null} setOpen={none} task={task} onFollow={none} />);
  const desktop = render(view());
  await waitFor(() => expect(desktop.container.querySelector("[data-turn-seats]")).not.toBeNull());
  const has = (root: HTMLElement, id: string) => root.querySelector(`[data-turn-job="${id}"]`) !== null;
  // The coordinator lane is selectable even though the agent list above has no row for it.
  const lane = desktop.container.querySelector<HTMLButtonElement>('button[data-lane-mark-of="c"]')!;
  expect(lane).not.toBeNull();
  expect(lane.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(lane);
  expect(lane.getAttribute("aria-pressed")).toBe("true");
  expect(has(desktop.container, "j1")).toBe(false);
  expect(has(desktop.container, "j2")).toBe(true);
  expect(desktop.container.querySelector("[data-flow-seat-pill]")).not.toBeNull();
  expect(desktop.container.querySelector("[data-lane-head]")?.hasAttribute("data-seat-active")).toBe(true);
  expect(desktop.container.querySelector("[data-turn-seats]")?.hasAttribute("data-seat-filter")).toBe(true);
  fireEvent.click(desktop.container.querySelector("[data-flow-seat-pill]")!);
  expect(desktop.container.querySelector("[data-flow-seat-pill]")).toBeNull();
  expect(desktop.container.querySelector("[data-lane-head]")?.hasAttribute("data-seat-active")).toBe(false);
  expect(has(desktop.container, "j1")).toBe(true);
  desktop.unmount();

  read.narrow = true;
  const phone = render(view());
  await waitFor(() => expect(phone.container.querySelector("[data-turn-seats]")).not.toBeNull());
  expect(phone.container.querySelectorAll("button[data-lane-mark-of]")).toHaveLength(0);
  expect(phone.container.querySelectorAll("[data-lane-mark-of]").length).toBeGreaterThan(1);
  expect(phone.container.querySelector(".flow-seats")?.getAttribute("aria-hidden")).toBe("true");
  expect(phone.container.querySelector("[data-flow-seat-pill]")).toBeNull();
  fireEvent.click(phone.container.querySelector<HTMLButtonElement>('[data-turn-seat="m"] button')!);
  const controls = phone.container.querySelector("[data-flow-controls]");
  expect(controls).not.toBeNull();
  expect(controls!.querySelector("[data-flow-seat-pill]")).not.toBeNull();
  expect(phone.container.querySelector("[data-lane-head]")?.hasAttribute("data-seat-active")).toBe(true);
  fireEvent.click(controls!.querySelector("[data-flow-seat-pill]")!);
  expect(phone.container.querySelector("[data-flow-seat-pill]")).toBeNull();
  expect(phone.container.querySelector("[data-lane-head]")?.hasAttribute("data-seat-active")).toBe(false);
});

test("two placements of one model keep the aggregate row figures, uniform role marks, and choose all or one lane consistently", async () => {
  const pillsSeat = { ...seat("m", "member"), agents: 2, ms: 120_000, tokens: 1000 };
  const thirdSeat = { ...seat("n", "member"), agents: 1, ms: 30_000, tokens: 500 };
  const fixture: Work = { ...work([{ ...job("1", 1), placement: "P1" }, { ...job("2", 2), placement: "P2" }, { ...jobBy("3", 3, "n", "o"), placement: "P3" }], "v1"),
    seats: [seat("o", "owner"), pillsSeat, thirdSeat] };
  read.work.mockImplementation(async () => fixture);
  const { container } = render(page(client(), <TurnWork embedded inTray turnKey="t" head={head("v1", 4)} records={records}
    open={EVERYONE} rowStates={NO_ROW_STATES} onRowOpenChange={none} named={null} setOpen={none} task={task} onFollow={none} />));
  await waitFor(() => expect(container.querySelector("[data-turn-seats]")).not.toBeNull());
  const row = container.querySelector<HTMLButtonElement>('[data-turn-seat="m"] button')!;
  const thirdRow = container.querySelector<HTMLButtonElement>('[data-turn-seat="n"] button')!;
  const has = (id: string) => container.querySelector(`[data-turn-job="${id}"]`) !== null;
  // All member rows keep the uniform role mark (never a jumping lane number) and multi-agent rows keep aggregate counts once.
  expect(row.textContent).toContain("turns.people");
  expect(row.textContent).toContain("1k");
  expect(row.textContent).not.toContain("2k");
  expect(row.querySelector('[data-icon="member"]')).not.toBeNull();
  expect(thirdRow.querySelector('[data-icon="member"]')).not.toBeNull();
  expect(container.querySelectorAll("[data-turn-seats] > [data-turn-seat]")).toHaveLength(3);
  expect(container.querySelector('button[data-lane-mark-of="placement:P1"]')?.textContent).toContain("1");
  expect(container.querySelector('button[data-lane-mark-of="placement:P2"]')?.textContent).toContain("2");
  expect(container.querySelector('button[data-lane-mark-of="placement:P3"]')?.textContent).toContain("3");

  // Hovering a lane sets attention; clicking an agent row clears that attention cleanly on filter change.
  const laneThree = container.querySelector<HTMLButtonElement>('button[data-lane-mark-of="placement:P3"]')!;
  fireEvent.pointerEnter(laneThree, { pointerType: "mouse" });
  expect(container.querySelector(".flow-dim")).not.toBeNull();
  fireEvent.click(row);
  expect(container.querySelector(".flow-dim")).toBeNull();
  expect(row.getAttribute("aria-pressed")).toBe("true");
  expect(has("1")).toBe(true);
  expect(has("2")).toBe(true);
  expect(has("3")).toBe(false);
  // Narrowing to one lane keeps the parent row active and shows the role glyph in the pill without duplicating the number.
  const laneOne = container.querySelector<HTMLButtonElement>('button[data-lane-mark-of="placement:P1"]')!;
  fireEvent.click(laneOne);
  expect(laneOne.getAttribute("aria-pressed")).toBe("true");
  expect(row.getAttribute("aria-pressed")).toBe("true");
  expect(container.querySelector('[data-flow-seat-pill] [data-icon="member"]')).not.toBeNull();
  expect(has("1")).toBe(true);
  expect(has("2")).toBe(false);
  fireEvent.click(row);
  expect(row.getAttribute("aria-pressed")).toBe("false");
  expect(has("1")).toBe(true);
  expect(has("2")).toBe(true);
  expect(has("3")).toBe(true);
  expect(container.querySelector("[data-flow-seat-pill]")).toBeNull();
});

test("a timeline without an agent list keeps the dropdown filter for both axes", async () => {
  const fixture: Work = { ...work([jobBy("1", 1, "m", "o"), jobBy("2", 2, "n", "o")], "v1"),
    seats: [seat("o", "owner"), seat("m", "member"), seat("n", "member")], notes: [responsible("nm", "m")] };
  const { container, findByRole } = render(page(client(), <Flow work={fixture} records={records} named={null}
    task={task} taskId="T1" turnKey="t" onFollow={none} />));
  const has = (id: string) => container.querySelector(`[data-turn-job="${id}"]`) !== null;
  fireEvent.click(container.querySelector("[data-flow-filter]")!);
  const first = await findByRole("dialog");
  fireEvent.click(first.querySelector('button[data-flow-filter-option="@jobs"]')!);
  expect(container.querySelectorAll("[data-turn-note]")).toHaveLength(0);
  expect(has("1")).toBe(true);
  expect(has("2")).toBe(true);
  fireEvent.click(container.querySelector("[data-flow-filter]")!);
  const second = await findByRole("dialog");
  fireEvent.click(second.querySelector('button[data-flow-filter-option="m"]')!);
  expect(has("1")).toBe(true);
  expect(has("2")).toBe(false);
  fireEvent.click(container.querySelector('button[aria-label="turns.filter.clear"]')!);
  expect(has("1")).toBe(true);
  expect(has("2")).toBe(true);
  expect(container.querySelectorAll("[data-turn-note]")).toHaveLength(1);
});

test("the diagram shows the same question closure as History and says when the answer has no receiving Run", () => {
  const child = { id: "T2", parentId: "T1", title: "Child work" };
  const event = (id: string, minute: number, kind: ReportEvent["kind"], values: Partial<ReportEvent> = {}): ReportEvent =>
    ({ key: id, id, at: at(minute), kind, taskId: child.id, text: id, description: null, mark: null, ...values });
  const rows = historyRows([
    event("response", 6, "answer", { answers: "question", recipient: null, by: "human" }),
    event("question", 5, "question", { askedTo: "user" }),
    event("closed", 2, "withdrawn"),
    event("withdrawn", 1, "question", { askedTo: "user", released: "withdrawn" }),
  ], { id: "T1", parentId: null }, () => child);
  const { getByText } = render(page(client(), <Flow work={work([])} records={rows} named={null}
    task={task} taskId="T1" turnKey="t" onFollow={none} />));
  expect(getByText("reportFeed.row.end.answered")).toBeTruthy();
  expect(getByText("reportFeed.row.end.closed.withdrawn")).toBeTruthy();
  expect(getByText("turns.answerNotReceived")).toBeTruthy();
});

test("a record in the work says the word its History row says: a request that carries an answer is an answer", () => {
  const child = { id: "T2", parentId: "T1", title: "Child work" };
  const event = (id: string, minute: number, values: Partial<ReportEvent> = {}): ReportEvent =>
    ({ key: id, id, at: at(minute), kind: "request", taskId: child.id, text: id, description: null, mark: null, by: "main", ...values });
  const rows = historyRows([event("carried", 6, { answers: "question" }), event("asked", 5)], { id: "T1", parentId: null }, () => child);
  const { container } = render(page(client(), <Flow work={work([])} records={rows} named={null}
    task={task} taskId="T1" turnKey="t" onFollow={none} />));
  const said = (key: string) => container.querySelector(`[data-turn-record="${key}"]`)?.textContent ?? "";
  expect(said("carried")).toContain("reportFeed.row.kind.answer");
  expect(said("carried")).not.toContain("reportFeed.row.kind.request");
  expect(said("asked")).toContain("reportFeed.row.kind.request");
});

test("a turn somebody starts to work in after it was drawn is read, and read again once for another version", async () => {
  const queries = client(), ui = (value: TurnHead) => page(queries, <TurnWork turnKey="t" head={value} records={records} open="@all" rowStates={NO_ROW_STATES} onRowOpenChange={none} named={null} setOpen={none} task={task} onFollow={none} />);
  read.work.mockImplementation(async () => work([job("1", 1)], "2"));
  const { container, rerender } = render(ui(head("1", 0)));
  expect(read.work).not.toHaveBeenCalled();
  rerender(ui(head("2", 1)));
  await waitFor(() => expect(container.querySelector("[data-turn-flow-all]")).not.toBeNull());
  expect(read.work).toHaveBeenCalledTimes(1);
  // A read again that fails leaves what was read standing.
  read.work.mockRejectedValue(new Error("later"));
  rerender(ui(head("3", 1)));
  await waitFor(() => expect(read.work).toHaveBeenCalledTimes(2));
  expect(container.querySelector("[data-turn-flow-all]")).not.toBeNull();
});

test("while its owner has only begun, a turn's work says who and for how long nowhere: the working card does", async () => {
  const queries = client(), begun = { ...work([], "1"), seats: [seat("o", "owner")] };
  const ui = (version: string, open: string | null = null) => page(queries, <TurnWork turnKey="t" head={{ ...head(version, 1), live: true }} records={records} open={open} rowStates={NO_ROW_STATES} onRowOpenChange={none} named={null} setOpen={none} task={task} onFollow={none} />);
  read.work.mockImplementation(async () => begun);
  const first = render(ui("1"));
  await waitFor(() => expect(first.container.querySelector("[data-turn-work]")?.childElementCount).toBe(0));
  // Come back to while it is still held, it is watched as any other.
  first.unmount();
  const { container, rerender } = render(ui("1"));
  // What can be opened comes as its head line, and opened it is the work alone, still without who and for how long.
  read.work.mockImplementation(async () => ({ ...begun, version: "2", jobs: [job("1", 1)] }));
  rerender(ui("2"));
  await waitFor(() => expect(container.querySelector("[data-turn-work-head]")).not.toBeNull());
  rerender(ui("2", "@all"));
  await waitFor(() => expect(container.querySelector("[data-turn-flow]")).not.toBeNull());
  expect(container.querySelector("[data-turn-seat], [data-turn-seat-columns]")).toBeNull();
  expect(container.querySelector("[data-turn-work-head]")!.textContent).toBe("turns.work");
});

test("embedded and standalone work keep their totals when opened and label the seat columns in the body", async () => {
  const back = { code: "fix" as const, cause: "shortfall" as const, aspects: [], note: null, at: null, next: null, by: "asker" as const, origin: "request" as const };
  const adopted = { ...back, code: "adopted" as const, cause: null, origin: "standalone" as const };
  const done = (id: string, of: string, verdict: TurnVerdict | null, next: TurnVerdict["next"] = null): TurnJob => ({ ...job(id, +id), seat: of, report: { run: `R${id}` as never, at: at(+id), receivedAt: at(+id), words: `done ${id}`, more: false, failure: null }, verdicts: verdict ? [{ ...verdict, next }] : [] });
  const members = ["m1", "m2", "m3", "m4", "m5"], set = vi.fn();
  // One sent back and taken in the end, and one taken at once.
  read.work.mockImplementation(async () => ({ ...work([done("1", "m1", back, { end: "adopted", at: at(3), job: "2", later: false, last: { end: "adopted", at: at(3) } } as never), done("2", "m1", adopted), done("3", "m5", adopted)]),
    tokens: 7200, seats: [seat("o", "owner"), ...members.map(key => ({ ...seat(key, "member"), ms: 60_000, tokens: 1200 }))] }));
  const queries = client(), ui = (open: string | null, embedded = true) => page(queries, <TurnWork embedded={embedded} inTray={embedded} figures={<span data-embedded-figures>1m · 7k</span>} turnKey="t" head={head("1", 6)} records={records} open={open} rowStates={NO_ROW_STATES} onRowOpenChange={none} named={null} setOpen={set} task={task} onFollow={none} />);
  const { container, rerender } = render(ui(null));
  // Folded under its result, its head line is what a press opens, and it opens with everyone's work in it.
  await waitFor(() => expect(container.querySelector("[data-turn-work-head]")).not.toBeNull());
  expect(container.querySelector("[data-turn-work]")?.hasAttribute("data-fold-surface")).toBe(false);
  expect(container.querySelector("[data-turn-work]")?.hasAttribute("data-turn-work-folded")).toBe(true);
  expect(container.querySelector("[data-embedded-figures]")?.textContent).toBe("1m · 7k");
  expect(container.querySelector("[data-turn-work-head]")?.textContent).not.toContain("turns.untilResult");
  // Folded, its head says how the reports were taken, all of them together.
  expect([...container.querySelectorAll("[data-turn-tally] > span > span:last-child")].map(each => each.textContent)).toEqual(["turns.tally.back", "turns.tally.adopted"]);
  expect(container.querySelector("[data-turn-tally]")?.closest("[inert]")).toBeNull();
  const summary = container.querySelector("[data-turn-work-head]")?.textContent;
  expect(container.querySelector("[data-turn-seat-columns]")).toBeNull();
  fireEvent.click(container.querySelector("[data-turn-work-head]")!);
  expect(set).toHaveBeenCalledWith("t", "@all");
  rerender(ui("@all"));
  expect(container.querySelector("[data-turn-work]")?.hasAttribute("data-turn-work-folded")).toBe(false);
  expect(container.querySelector("[data-embedded-figures]")?.textContent).toBe("1m · 7k");
  // Every agent on a line of its own, with no folded rows left in the list; under a timeline each row is its filter button.
  const seats = [...container.querySelectorAll<HTMLElement>("[data-turn-seats] > [data-turn-seat]")];
  expect(seats.map(each => each.dataset.turnSeat).sort()).toEqual(["o", ...members].sort());
  expect(container.querySelector("[data-turn-seats] [aria-expanded], [data-turn-more], [data-turn-everyone]")).toBeNull();
  expect(seats.every(each => each.querySelector('button[aria-pressed="false"]'))).toBe(true);
  expect(container.querySelector("[data-turn-seats-total] button")).toBeNull();
  expect(seats.find(each => each.dataset.turnSeat === "m2")!.textContent).toContain("1k");
  // The summary stays put and the list labels the two columns above the seat figures.
  const openedHead = container.querySelector("[data-turn-work-head]")!;
  expect(openedHead.textContent).toBe(summary);
  expect(container.querySelector("[data-turn-seats] > :first-child")?.textContent).toBe("turns.columns.timeturns.columns.tokens");
  expect(seats.find(each => each.dataset.turnSeat === "m1")!.querySelector("[data-turn-seat-tally]")?.textContent).toBe("turns.tally.backturns.tally.adopted");
  expect(container.querySelector("[data-turn-work-head]")?.textContent).not.toMatch(/turns\.(untilResult|untilLast|total)/);
  // The seat list ends with their total.
  expect(container.querySelector("[data-turn-seats] > :last-child")?.hasAttribute("data-turn-seats-total")).toBe(true);
  expect(container.querySelector("[data-turn-seats-total]")?.textContent).toContain("7k");
  // Under the list, everyone's work stands open: its records are there to read.
  const flow = container.querySelector("[data-turn-flow-all]")!;
  expect(flow.previousElementSibling?.hasAttribute("data-turn-seats")).toBe(true);
  expect(flow.querySelectorAll("[data-turn-job]").length).toBeGreaterThan(0);
  // Embedded in a result card, its head line opens and closes it, and lights when pointed at.
  expect(container.querySelector("[data-turn-work-head]")?.className).toContain("band-lit");
  fireEvent.click(container.querySelector("[data-turn-work-head]")!);
  expect(set).toHaveBeenLastCalledWith("t", null);
  // Where no result has come to embed it in, it stands on its own and folds the same until a press opens it.
  const loose = render(ui(null, false));
  await waitFor(() => expect(loose.container.querySelector("[data-turn-work-head]")?.getAttribute("aria-expanded")).toBe("false"));
  expect(loose.container.querySelector("[data-turn-work]")?.hasAttribute("data-turn-work-folded")).toBe(true);
  expect(loose.container.querySelector("[data-turn-work-head]")?.className).toContain("band-lit");
  const looseSummary = () => loose.container.querySelector("[data-turn-work-head]")?.textContent;
  const folded = looseSummary();
  expect(folded).toContain("turns.untilResult");
  expect(folded).toContain("turns.total");
  expect(folded).toContain("turns.tally.back");
  loose.rerender(ui("@all", false));
  expect(looseSummary()).toBe(folded);
  expect(loose.container.querySelector("[data-turn-seat-columns]")?.textContent).toBe("turns.columns.timeturns.columns.tokens");
});

/** A working person as the card shows one, reduced to what the turn gives it: what they were asked, what came of it, and its press. */
function Person({ run, live }: { run: { id: string; placementId: string }; live: LiveTurn }) {
  const key = personKey(run.placementId as never), part = live.now.get(run.id), aim = partAim(part, run.id as never), open = live.people.has(key);
  return <div data-working-person={run.placementId}><button type="button" data-turn-seat={key} aria-expanded={open} onClick={event => live.toggle(key, event.currentTarget)}>
    {aim && <span data-turn-aim>{aim.words}</span>}{part && <LiveOutcome part={part} open={open} />}</button></div>;
}

test("in the card, active people on one seat each say what they were asked, finished members are omitted, and active open state is scoped per turn", async () => {
  const run = (id: string, placementId: string) => ({ id, placementId, taskId: "T1", activity: null }) as never;
  const back = { code: "fix" as const, cause: "shortfall" as const, aspects: [], note: null, at: null, next: null, by: "asker" as const, origin: "request" as const };
  const asked = (id: string, minute: number, runs: string[], report: boolean): TurnJob => ({ ...job(id, minute), placement: `P${runs[0]!.slice(1)}`, runs: runs as never, report: report ? { run: runs[0] as never, at: at(minute + 1), receivedAt: at(minute + 1), words: `done ${id}`, more: false, failure: null } : null });
  const prior = { ...job("0", 0), seat: "other", placement: "P1", report: { run: "R0" as never, at: at(1), receivedAt: at(1), words: "done 0", more: false, failure: null }, verdicts: [back] };
  const reported = { ...asked("3", 3, ["R3"], true), seat: "neon" };
  const otherTurnJob = { ...job("9", 9), placement: "P1", runs: ["R9"] as never, report: null };
  const activeWork: Work = {
    ...work([prior, asked("1", 1, ["R1"], false), asked("2", 2, ["R2"], false), reported], "v1"),
    seats: [seat("o", "owner"), seat("other", "member"), { ...seat("m", "member"), agent: "codex", modelId: "gpt-6.2-sol" },
      { ...seat("neon", "member"), agent: "agy", modelId: "gemini-4-neon", effort: "high" }],
  };
  // Never resolves: verifies liveWork populates active parts without waiting on detail reads.
  read.work.mockImplementation(() => new Promise(() => {}));
  function Card({ turnKey, liveWork, runs }: { turnKey: string; liveWork: Work; runs: readonly { id: string; placementId: string }[] }) {
    const live = useLiveTurn({ turnKey, head: { ...head(liveWork.version, 3), live: true }, records, open: null, rowStates: NO_ROW_STATES, onRowOpenChange: none, named: null, setOpen: none, task, onFollow: none }, liveWork, runs as never, useTurnLiveDisclosure(turnKey));
    return <>{runs.map(each => <Person key={each.id} run={each} live={live} />)}<span data-live-now-size>{live.now.size}</span></>;
  }
  const queries = client();
  const { container, rerender } = render(page(queries, <Card turnKey="t1" liveWork={activeWork} runs={[run("R1", "P1"), run("R2", "P2")]} />));
  // Only active runs appear in live.now; finished member P3 is excluded.
  expect(container.querySelector("[data-live-now-size]")?.textContent).toBe("2");
  expect([...container.querySelectorAll("[data-turn-aim]")].map(each => each.textContent)).toEqual(["do 1", "do 2"]);
  // Sent-back history across models stays hidden until the active person's row is opened.
  expect(container.querySelector("[data-turn-outcome]")).toBeNull();
  fireEvent.click(container.querySelectorAll<HTMLElement>("[data-working-person] > button")[0]!);
  expect([...container.querySelectorAll("[data-working-person]")].map(each => each.querySelector("button")!.getAttribute("aria-expanded"))).toEqual(["true", "false"]);
  expect(container.querySelector("[data-turn-outcome]")).not.toBeNull();
  // Opening a person in turn t1 does not carry over to the same person in turn t2.
  rerender(page(queries, <Card turnKey="t2" liveWork={work([otherTurnJob], "v2")} runs={[run("R9", "P1")]} />));
  expect(container.querySelector("[data-turn-seat]")!.getAttribute("aria-expanded")).toBe("false");
});

test("a person's row says what the Run it shows was asked, not a request waiting behind it or one of another Run", () => {
  read.work.mockImplementation(() => new Promise(() => {}));
  const of = (id: string, minute: number, run: string): TurnJob => ({ ...job(id, minute), placement: "P1", runs: [run] as never, report: null });
  const liveWork = work([of("1", 1, "R1"), of("2", 2, "R2")], "v1");
  function Card({ id }: { id: string }) {
    const live = useLiveTurn({ turnKey: "t1", head: { ...head("v1", 2), live: true }, records, open: null, rowStates: NO_ROW_STATES, onRowOpenChange: none, named: null, setOpen: none, task, onFollow: none }, liveWork, [{ id, placementId: "P1" }] as never, useTurnLiveDisclosure("t1"));
    return <Person run={{ id, placementId: "P1" }} live={live} />;
  }
  const queries = client(), { container, rerender } = render(page(queries, <Card id="R1" />));
  const aim = () => container.querySelector("[data-turn-aim]")?.textContent;
  // R2 waits for R1 to end.
  expect(aim()).toBe("do 1");
  rerender(page(queries, <Card id="R2" />));
  expect(aim()).toBe("do 2");
  // Its request is of an earlier turn.
  rerender(page(queries, <Card id="R0" />));
  expect(aim()).toBeUndefined();
});

test("LiveFlow shows report count and error mark scoped to this turn, hides badge at zero, surfaces read failures, and links child tasks", async () => {
  const reported = (id: string, minute: number, seatKey: string, failure: NonNullable<TurnJob["report"]>["failure"] = null): TurnJob => ({
    ...job(id, minute),
    seat: seatKey,
    report: { run: `R${id}` as never, at: at(minute + 1), receivedAt: at(minute + 1), words: `done ${id}`, more: false, failure },
  });
  const childSeat = { ...seat("c", "child"), task: "T2" };
  const followed: string[] = [];
  function FlowCard({ liveWork, open = null }: { liveWork: Work | null; open?: WorkOpen }) {
    const [curOpen, setCurOpen] = useState<WorkOpen>(open);
    const [rowStates, setRowStates] = useState<ReadonlyMap<string, boolean>>(() => new Map());
    const onRowOpenChange = useCallback((_turn: string, key: string, next: boolean) => {
      setRowStates(prev => { const copy = new Map(prev); copy.set(key, next); return copy; });
    }, []);
    const live = useLiveTurn(
      { turnKey: "t1", head: { ...head(liveWork?.version ?? "1", 3), live: true }, records, open: curOpen, rowStates, onRowOpenChange, named: null, setOpen: (_k, next) => setCurOpen(next), task, onFollow: id => followed.push(id) },
      liveWork, [], useTurnLiveDisclosure("t1"),
    );
    return <LiveFlow live={live} ask={null} inTurn />;
  }
  const queries = client();

  // Zero reports (request only): exchange row is shown without a report-count badge.
  const zeroWork: Work = { ...work([job("1", 1)], "v0"), seats: [seat("o", "owner"), seat("m", "member")] };
  const { container, rerender } = render(page(queries, <FlowCard liveWork={zeroWork} />));
  expect(container.querySelector("[data-turn-everyone]")).not.toBeNull();
  expect(container.querySelector("[data-live-flow-reports]")).toBeNull();

  // Two normal reports (one member, one child): badge displays count without failed flag, and opening reveals clickable child task link.
  const twoWork: Work = { ...work([reported("1", 1, "m"), reported("2", 2, "c")], "v1"), seats: [seat("o", "owner"), seat("m", "member"), childSeat] };
  rerender(page(queries, <FlowCard liveWork={twoWork} />));
  const badge = container.querySelector("[data-live-flow-reports]")!;
  expect(badge.textContent).toBe("turns.live.reports");
  expect(badge.hasAttribute("data-live-flow-failed")).toBe(false);
  fireEvent.click(container.querySelector("[data-turn-everyone]")!);
  fireEvent.click(container.querySelector<HTMLButtonElement>('[data-turn-piece="2"] [data-turn-open="report"]')!);
  const childLink = container.querySelector<HTMLButtonElement>('[data-open-task="T2"]')!;
  fireEvent.click(childLink);
  expect(followed).toEqual(["T2"]);

  // Failed report: badge switches to error state with accessible failed-count text.
  const failWork: Work = { ...work([reported("1", 1, "m", { reason: "exit" })], "v2"), seats: [seat("o", "owner"), seat("m", "member")] };
  rerender(page(queries, <FlowCard liveWork={failWork} />));
  const failBadge = container.querySelector("[data-live-flow-reports]")!;
  expect(failBadge.hasAttribute("data-live-flow-failed")).toBe(true);
  expect(failBadge.textContent).toContain("turns.live.reportsFailed");

  // Unloaded work with read failure: LiveFlow renders ReadFailure.
  cleanup();
  read.work.mockRejectedValue(new Error("offline"));
  const errView = render(page(client(), <FlowCard liveWork={null} />));
  await waitFor(() => expect(errView.container.textContent).toContain("turns.workUnread"));
});

test("disclosure ownership preserves open LiveFlow reports and inner scroll across last-Run handoff while honoring explicit fold, turn isolation, and not auto-opening from active people", async () => {
  const innerScroll = new WeakMap<Element, number>();
  const sTopGet = vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(function (this: Element) { return innerScroll.get(this) ?? 0; });
  const sTopSet = vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(function (this: Element, value: number) { innerScroll.set(this, value); });
  const cHeight = vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(function (this: Element) { return this.hasAttribute("data-turn-whole") ? 600 : 800; });
  const sHeight = vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) { return this.hasAttribute("data-turn-whole") ? 3000 : 2400; });
  try {
    const memberJob: TurnJob = {
      ...job("j-rep", 1),
      placement: "P1",
      runs: ["R1"] as never,
      report: { run: "R1" as never, at: at(2), receivedAt: at(2), words: "Detailed member finding ".repeat(6).trim(), more: true, failure: null },
    };
    const settledWork = work([memberJob], "v2");
    const liveHead: TurnHead = { ...head("v2", 2), live: true };
    const finishedHead: TurnHead = { ...head("v2", 2), live: false };
    read.work.mockImplementation(() => new Promise(() => {}));

    function Harness({ active, turnKey, expandPersonOnly = false }: { active: boolean; turnKey: string; expandPersonOnly?: boolean }) {
      const [chosen, setChosen] = useState<ReadonlyMap<string, boolean>>(() => new Map());
      const workKey = (tKey: string) => `turn:${tKey}\n${EVERYONE}`;
      const rowKey = (tKey: string, rKey: string) => `turn-row:${tKey}\n${rKey}`;
      const personKeyOf = (tKey: string, pKey: string) => `live-person:${tKey}\n${pKey}`;
      const explicit = chosen.get(workKey(turnKey));
      const rowStates = useMemo(() => {
        const prefix = `turn-row:${turnKey}\n`;
        const map = new Map<string, boolean>();
        for (const [k, v] of chosen) if (k.startsWith(prefix)) map.set(k.slice(prefix.length), v);
        return map;
      }, [chosen, turnKey]);
      const openPeople = useMemo(() => {
        const prefix = `live-person:${turnKey}\n`;
        const set = new Set<string>();
        for (const [k, v] of chosen) if (v && k.startsWith(prefix)) set.add(k.slice(prefix.length));
        return set;
      }, [chosen, turnKey]);
      const setOpen = (tKey: string, next: WorkOpen) => setChosen(now => {
        const copy = new Map(now);
        copy.set(workKey(tKey), next !== null);
        return copy;
      });
      const onRowOpenChange = (tKey: string, rKey: string, nextOpen: boolean) => setChosen(now => {
        const copy = new Map(now);
        copy.set(rowKey(tKey, rKey), nextOpen);
        if (!nextOpen && copy.get(workKey(tKey)) === undefined) copy.set(workKey(tKey), true);
        if (nextOpen && copy.get(workKey(tKey)) === false) copy.delete(workKey(tKey));
        return copy;
      });
      const disclosure: LiveDisclosure = {
        people: openPeople,
        togglePerson: key => setChosen(now => {
          const copy = new Map(now);
          const full = personKeyOf(turnKey, key);
          if (copy.get(full)) copy.delete(full); else copy.set(full, true);
          return copy;
        }),
      };
      const live = useLiveTurn(
        active ? { turnKey, head: liveHead, records, open: explicit === true ? EVERYONE : null, rowStates, onRowOpenChange, named: null, setOpen, task, onFollow: none } : null,
        active ? settledWork : null, expandPersonOnly ? [{ id: "R1", placementId: "P1", taskId: "T1", activity: null } as never] : [], disclosure,
      );
      return <LastLiveTurn.Provider value={{ key: "t1", head: liveHead, work: settledWork }}><div data-reader-content><ul data-report-feed>
        {active
          ? <li data-working-row="">{expandPersonOnly && <Person run={{ id: "R1", placementId: "P1" }} live={live} />}<LiveFlow live={live} ask={null} inTurn /></li>
          : <li data-work-row={turnKey}><TurnWork turnKey={turnKey} head={finishedHead} records={records}
              open={explicit === true ? EVERYONE : null} explicitClosed={explicit === false}
              rowStates={rowStates} onRowOpenChange={onRowOpenChange}
              named={null} setOpen={setOpen} task={task} onFollow={none} /></li>}
      </ul></div></LastLiveTurn.Provider>;
    }

    // Open LiveFlow and its report row, scroll inside it, then hand off to settled TurnWork.
    const queries = client();
    const { container, rerender, unmount } = render(page(queries, <Harness active turnKey="t1" />));
    fireEvent.click(container.querySelector("[data-turn-everyone]")!);
    fireEvent.click(container.querySelector<HTMLButtonElement>('[data-turn-open="report"]')!);
    const flowAnchor = container.querySelector<HTMLElement>("[data-live-flow] [data-reading-anchor]");
    expect(flowAnchor?.dataset.readingAnchor).toBe("turn-row:t1:report:j-rep");
    const flowBox = container.querySelector<HTMLElement>("[data-live-flow] [data-turn-whole]")!;
    flowBox.scrollTop = 980;
    flowBox.dispatchEvent(new Event("scroll", { bubbles: true }));

    rerender(page(queries, <Harness active={false} turnKey="t1" />));
    const workHead = container.querySelector<HTMLButtonElement>("[data-turn-work-head]")!;
    const reportToggle = container.querySelector<HTMLButtonElement>('[data-turn-open="report"]')!;
    expect(workHead.getAttribute("aria-expanded")).toBe("true");
    expect(reportToggle.getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector("[data-turn-whole]")?.textContent).toContain("Detailed member finding");
    expect(container.querySelector<HTMLElement>("[data-work-row] [data-turn-whole]")!.scrollTop).toBe(980);

    // Closing the report row inside TurnWork keeps TurnWork itself open; explicitly folding TurnWork wins.
    fireEvent.click(reportToggle);
    expect(reportToggle.getAttribute("aria-expanded")).toBe("false");
    expect(workHead.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(reportToggle);
    fireEvent.click(workHead);
    expect(workHead.getAttribute("aria-expanded")).toBe("false");

    // Another turn remains isolated (folded) despite t1 disclosures.
    queries.setQueryData(["turn", "root", "T1", "t2"], { work: settledWork });
    rerender(page(queries, <Harness active={false} turnKey="t2" />));
    expect(container.querySelector<HTMLButtonElement>("[data-turn-work-head]")!.getAttribute("aria-expanded")).toBe("false");
    unmount();

    // Expanding an active person alone does NOT auto-open TurnWork when the turn ends.
    const q2 = client();
    const view2 = render(page(q2, <Harness active turnKey="t1" expandPersonOnly />));
    fireEvent.click(view2.container.querySelector<HTMLElement>("[data-working-person] > button")!);
    view2.rerender(page(q2, <Harness active={false} turnKey="t1" expandPersonOnly />));
    expect(view2.container.querySelector<HTMLButtonElement>("[data-turn-work-head]")!.getAttribute("aria-expanded")).toBe("false");
    view2.unmount();
  } finally {
    sTopGet.mockRestore(); sTopSet.mockRestore(); cHeight.mockRestore(); sHeight.mockRestore();
  }
});

// Compile-time guard: useLiveTurn requires a caller-owned single-turn LiveDisclosure.
void (() => {
  const _check = () =>
    // @ts-expect-error disclosure is required (no internal fallback disclosure state)
    useLiveTurn(null, null, []);
  return _check;
});

test("work details stage rows across frames until all mount, release DOM when folded, and preserve open row and order on reopen", async () => {
  vi.useFakeTimers();
  try {
    const jobs = Array.from({ length: 30 }, (_, index) => job(`j${index + 1}`, index + 1));
    const queries = client();
    queries.setQueryData(["turn", "root", "T1", "t-long"], { work: work(jobs, "v-long") });
    function LongHarness() {
      const [open, setOpen] = useState<WorkOpen | false>(null);
      const [rowStates, setRowStates] = useState<ReadonlyMap<string, boolean>>(NO_ROW_STATES);
      const onRowOpenChange = useCallback((_turn: string, rowKey: string, nextOpen: boolean) => {
        setRowStates(prev => {
          const next = new Map(prev);
          next.set(rowKey, nextOpen);
          return next;
        });
      }, []);
      return <TurnWork turnKey="t-long" head={head("v-long", 2)} records={records}
        open={typeof open === "string" ? open : null} explicitClosed={open === false}
        rowStates={rowStates} onRowOpenChange={onRowOpenChange}
        named={null} setOpen={(_turn, next) => setOpen(next ?? false)} task={task} onFollow={none} />;
    }
    const { container } = render(page(queries, <LongHarness />));

    // Folded: no flow rows are mounted.
    expect(container.querySelectorAll("[data-flow-row]").length).toBe(0);

    // Open: only the opening chunk mounts on the first frame, not all 30 rows.
    const headButton = container.querySelector<HTMLButtonElement>("[data-turn-work-head]")!;
    fireEvent.click(headButton);
    const initialCount = container.querySelectorAll("[data-flow-row]").length;
    expect(initialCount).toBeGreaterThan(0);
    expect(initialCount).toBeLessThan(30);

    // Next committed frame appends one chunk without mounting everything at once.
    await act(() => vi.advanceTimersByTimeAsync(20));
    const afterOneFrame = container.querySelectorAll("[data-flow-row]").length;
    expect(afterOneFrame).toBeGreaterThan(initialCount);
    expect(afterOneFrame).toBeLessThan(30);

    // Subsequent frames finish mounting every row so in-page find reaches the entire flow.
    for (let step = 0; step < 4; step++) await act(() => vi.advanceTimersByTimeAsync(25));
    expect(container.querySelectorAll("[data-flow-row]").length).toBe(30);

    // Open a row past the initial chunk, switch sort order, then fold: DOM releases when folded.
    const deepRow = container.querySelectorAll<HTMLElement>("[data-flow-row]")[initialCount + 5]!;
    const deepKey = deepRow.dataset.flowRow!;
    fireEvent.click(deepRow.querySelector<HTMLButtonElement>('[data-turn-open="request"]')!);
    expect(deepRow.querySelector<HTMLButtonElement>('[data-turn-open="request"]')!.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(container.querySelector<HTMLButtonElement>("[data-flow-order]")!);
    expect(container.querySelector<HTMLButtonElement>("[data-flow-order]")!.textContent).toBe("turns.order.old");

    fireEvent.click(headButton);
    expect(container.querySelectorAll("[data-flow-row]").length).toBe(0);

    // Reopen: preserved order and the previously opened deep row mount immediately on frame 1.
    fireEvent.click(headButton);
    expect(container.querySelector<HTMLButtonElement>("[data-flow-order]")!.textContent).toBe("turns.order.old");
    const restored = container.querySelector<HTMLElement>(`[data-flow-row="${deepKey}"]`);
    expect(restored).not.toBeNull();
    expect(restored!.querySelector<HTMLButtonElement>('[data-turn-open="request"]')!.getAttribute("aria-expanded")).toBe("true");
  } finally {
    vi.useRealTimers();
  }
});

test("staged flow measurement skips pre-measure graph layout and sub-pixel transform jitter while tracking real height changes", async () => {
  vi.useFakeTimers();
  const OriginalResizeObserver = globalThis.ResizeObserver;
  const callbacks: ResizeObserverCallback[] = [];
  class FakeResizeObserver {
    private cb: ResizeObserverCallback;
    constructor(cb: ResizeObserverCallback) { this.cb = cb; callbacks.push(cb); }
    observe() {}
    unobserve() {}
    disconnect() {
      const i = callbacks.indexOf(this.cb);
      if (i !== -1) callbacks.splice(i, 1);
    }
  }
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);

  let rowHeight = 60;
  let jitter = 0;
  const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.tagName === "OL") {
      const count = this.querySelectorAll(":scope > [data-flow-row]").length;
      return { top: 100, bottom: 100 + count * rowHeight, left: 0, right: 400, width: 400, height: count * rowHeight, x: 0, y: 100, toJSON() {} };
    }
    if (this.hasAttribute("data-flow-row")) {
      const rows = [...(this.parentElement?.querySelectorAll(":scope > [data-flow-row]") ?? [])];
      const index = Math.max(0, rows.indexOf(this));
      const top = 100 + index * rowHeight;
      const bottom = top + rowHeight + (index === 0 ? jitter : 0);
      return { top, bottom, left: 0, right: 400, width: 400, height: bottom - top, x: 0, y: top, toJSON() {} };
    }
    if (this.hasAttribute("data-turn-flow")) {
      return { top: 0, bottom: 800, left: 0, right: 600, width: 600, height: 800, x: 0, y: 0, toJSON() {} };
    }
    return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0, toJSON() {} };
  });
  const layoutSpy = vi.spyOn(turnFlowLayout, "layoutTurnFlow");
  try {
    const jobs = Array.from({ length: 18 }, (_, i) => job(`j${i + 1}`, i + 1));
    const queries = client();
    const { container } = render(page(queries, <Flow work={work(jobs, "v-stage")} records={records} named={null}
      task={task} taskId="T1" turnKey="t-stage" onFollow={none} />));

    // Opening chunk (10 rows): initial empty pass + first measured layout pass.
    expect(container.querySelectorAll("[data-flow-row]").length).toBe(10);
    expect(container.querySelector("[data-flow-graph]")?.getAttribute("height")).toBe(String(10 * 60));
    const afterInitial = layoutSpy.mock.calls.length;

    // Next chunk (10 -> 18 rows): layout runs once after DOM measurement, never on the stale pre-measure render.
    await act(() => vi.advanceTimersByTimeAsync(25));
    expect(container.querySelectorAll("[data-flow-row]").length).toBe(18);
    expect(container.querySelector("[data-flow-graph]")?.getAttribute("height")).toBe(String(18 * 60));
    expect(layoutSpy.mock.calls.length).toBe(afterInitial + 1);

    // Sub-pixel float32 transform rounding noise during compositor folds must not trigger a redraw.
    jitter = 0.0001220703125;
    await act(async () => { for (const cb of [...callbacks]) cb([], {} as ResizeObserver); });
    expect(layoutSpy.mock.calls.length).toBe(afterInitial + 1);

    // Real row height change (e.g. content-visibility settling from 60px to 58px) still updates the graph.
    jitter = 0;
    rowHeight = 58;
    await act(async () => { for (const cb of [...callbacks]) cb([], {} as ResizeObserver); });
    expect(container.querySelector("[data-flow-graph]")?.getAttribute("height")).toBe(String(18 * 58));
    expect(layoutSpy.mock.calls.length).toBe(afterInitial + 2);
  } finally {
    layoutSpy.mockRestore();
    rectSpy.mockRestore();
    vi.stubGlobal("ResizeObserver", OriginalResizeObserver);
    vi.useRealTimers();
  }
});

test("handoff prefers the last live snapshot over a stale cached turn, then keeps the fetched turn on later refreshes", async () => {
  const earlyCached: Work = { ...work([], "v1"), seats: [seat("o", "owner")] };
  const member = seat("m", "member");
  const liveReport: TurnJob = {
    ...job("j-live", 1),
    seat: "m",
    report: { at: at(2), receivedAt: at(2), run: "R-live" as never, words: "Live member report", more: false, failure: null },
  };
  const finishedReport: TurnJob = {
    ...liveReport,
    report: { at: at(2), receivedAt: at(2), run: "R-live" as never, words: "Finished member report", more: false, failure: null },
  };
  const lastLiveWork: Work = { ...work([liveReport], "v3"), seats: [seat("o", "owner"), member] };
  const finishedWork: Work = { ...work([finishedReport], "v4"), seats: [seat("o", "owner"), member] };
  const lastLive = { key: "t1", head: { ...head("v3", 2), live: true }, work: lastLiveWork };

  let resolveFetch: ((value: Work) => void) | null = null;
  read.work.mockImplementation(() => new Promise<Work>(resolve => { resolveFetch = resolve; }));

  const queries = client();
  queries.setQueryData(["turn", "root", "T1", "t1"], { work: earlyCached });
  const rowStates = new Map<string, boolean>([["report:j-live", true]]);

  const view = render(page(queries, <LastLiveTurn.Provider value={lastLive}>
    <TurnWork turnKey="t1" head={{ ...head("v4", 2), live: false }} records={records}
      open={EVERYONE} rowStates={rowStates} onRowOpenChange={none} named={null} setOpen={none} task={task} onFollow={none} />
  </LastLiveTurn.Provider>));

  // Before the finished detail arrives, LastLiveTurn beats the stale early-turn cache.
  expect(view.container.querySelector("[data-turn-work-head]")?.getAttribute("aria-expanded")).toBe("true");
  expect(view.container.textContent).toContain("Live member report");

  // Once the finished detail lands, TurnWork switches to it and retires LastLiveTurn.
  await act(async () => { resolveFetch?.(finishedWork); });
  await waitFor(() => expect(view.container.textContent).toContain("Finished member report"));

  // A subsequent refresh (e.g. a verdict advancing head.version) keeps the fetched finished detail rather than reverting to LastLiveTurn.
  read.work.mockImplementation(() => new Promise(() => {}));
  view.rerender(page(queries, <LastLiveTurn.Provider value={lastLive}>
    <TurnWork turnKey="t1" head={{ ...head("v5", 2), live: false }} records={records}
      open={EVERYONE} rowStates={rowStates} onRowOpenChange={none} named={null} setOpen={none} task={task} onFollow={none} />
  </LastLiveTurn.Provider>));
  expect(view.container.textContent).toContain("Finished member report");
  expect(view.container.textContent).not.toContain("Live member report");
});

// Compile-time guard: TurnWorkProps requires both rowStates and onRowOpenChange together (single caller-owned row state).
void (() => {
  const base = { turnKey: "t", head: head("1", 1), records, open: null as WorkOpen, named: null, setOpen: none, task, onFollow: none };
  // @ts-expect-error rowStates cannot be passed without onRowOpenChange
  const _missingHandler: TurnWorkProps = { ...base, rowStates: NO_ROW_STATES };
  // @ts-expect-error onRowOpenChange cannot be passed without rowStates
  const _missingStates: TurnWorkProps = { ...base, onRowOpenChange: none };
  // @ts-expect-error neither rowStates nor onRowOpenChange can be omitted
  const _missingBoth: TurnWorkProps = { ...base };
  return [_missingHandler, _missingStates, _missingBoth];
});
