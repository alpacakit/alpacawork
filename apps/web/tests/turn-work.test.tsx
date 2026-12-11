import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useMemo, useState, type ReactNode } from "react";
import type { TurnHead, TurnJob, TurnSeat, TurnVerdict, TurnWork as Work } from "@alpacawork/contract";
import { runPhaseKey } from "@alpacawork/contract";
import { i18n, startI18n } from "@alpacawork/i18n";
import { I18nextProvider } from "react-i18next";
import { historyRows } from "@/domain/history-rows";
import type { ReportEvent } from "@/domain/report-events";

const read = vi.hoisted(() => ({ work: vi.fn(), narrow: false }));
vi.mock("@/state/view-store", async original => ({ ...await original<object>(), useNarrow: () => read.narrow }));
vi.mock("@/data/queries", async original => ({ ...await original<object>(), useWorkspaceInfo: () => "root" }));
vi.mock("@/features/reader/ReportBody", () => ({ ReportBody: ({ text }: { text: string }) => <span>{text}</span> }));
vi.mock("@/data/turns", async original => ({ ...await original<object>(), turnResources: {
  work: (...key: string[]) => ({ queryKey: ["turn", ...key], queryFn: async () => ({ work: await read.work() }), staleTime: Infinity, retry: false }),
  request: (_root: string, _task: string, _turn: string, id: string) => ({ queryKey: ["request", id], queryFn: async () => ({ text: `Whole instruction ${id}` }) }),
} }));
import { TurnFlow } from "@/features/reader/turns/TurnFlow";
import { VerdictHead } from "@/features/reader/turns/TurnVerdict";
import { EVERYONE, HeldVerdicts, plainlyAdopted, TurnWork, type WorkOpen } from "@/features/reader/turns/TurnWork";
import { recordStreamedTurns, resolveTurnWork, useHistoryRendered, useStreamedTurn, useTaskStreamedTurns } from "@/data/turns";
import { LiveFlow, LiveOutcome, LiveRest, partAim, personKey, useLiveTurn, type LiveDisclosure, type LiveTurn } from "@/features/reader/turns/LiveWork";
import { receiveFullIndex } from "@/data/resources";
import { useViewStore } from "@/state/view-store";
import { projectedIndexSchema, type ProjectionVersion } from "@alpacawork/contract/control";
import { indexOf, tree } from "./fixtures";
import { AgentNames, FeedWords, Today, useFeedWords } from "@/features/reader/feed-context";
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
const head = (version: string, seats: number): TurnHead => ({ from: at(0), to: null, seats, version, live: false, reasons: [] });
const task = { id: "T1", title: "t", files: [] }, records: [] = [], none = () => undefined;
const t = ((key: string) => key) as never;
const client = () => new QueryClient();
const page = (queries: QueryClient, of: ReactNode, reader: ReturnType<typeof useFeedWords>["reader"] = t) => <QueryClientProvider client={queries}><FeedWords.Provider value={{ reader, ui: t, people: t, locale: "en" }}><Today.Provider value={0}>{of}</Today.Provider></FeedWords.Provider></QueryClientProvider>;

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
  const held = (verdicts: TurnVerdict[]) => {
    const queries = client();
    queries.setQueryData(["turn", "root", "T1", "t"], { work: { ...work([]), verdicts } });
    return render(page(queries, <HeldVerdicts task="T1" turn="t" head={head("1", 1)} />)).container;
  };
  expect(held([taken()]).querySelector("[data-turn-verdicts]")).toBeNull();
  cleanup();
  expect(held([taken({ code: "fix" })]).querySelector("[data-turn-verdicts]")).not.toBeNull();
});

test("a row opened stays open and the same when work arrives above it", () => {
  const queries = client(), ui = (value: Work) => page(queries, <TurnFlow work={value} records={records} named={null} task={task} taskId="T1" turnKey="t" onFollow={none} />);
  const one = job("1", 1), { container, rerender } = render(ui(work([one])));
  const row = container.querySelector('[data-turn-job="1"]')!;
  fireEvent.click(row.querySelector('[data-turn-open="request"]')!);
  rerender(ui(work([one, job("2", 3)])));
  expect(container.querySelector('[data-turn-job="1"]')).toBe(row);
  expect(row.querySelector("[data-turn-whole]")).not.toBeNull();
});

test("a closed row opens on a press anywhere on the ground it is lit on, not only on its button", () => {
  const { container } = render(page(client(), <TurnFlow work={work([job("1", 1)])} records={records} named={null} task={task} taskId="T1" turnKey="t" onFollow={none} />));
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
  const { container } = render(page(client(), <TurnFlow work={work([piece])} records={rows} named={null}
    task={task} taskId={task.id} turnKey="t" onFollow={none} />));
  expect(container.querySelector('[data-turn-run="R1"]')).toBeTruthy();
  expect([...container.querySelectorAll("[data-turn-record]")].map(row => row.getAttribute("data-turn-record"))).toEqual([runPhaseKey("R2", "finished")]);
});

test("each instruction in the same job opens its own words, including a reply to a question", async () => {
  const piece = job("1", 1);
  piece.requests.push({ ...piece.requests[0]!, id: "joined", at: at(2), words: "Check the returned work",
    answers: { id: "question", title: "Check again?" } });
  const { container, findByText } = render(page(client(), <TurnFlow work={work([piece])} records={records} named={null}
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
    const { container } = render(page(client(), <TurnFlow work={work([piece])} records={records} named={null}
      task={task} taskId={task.id} turnKey="t" onFollow={none} />));
    const row = container.querySelector('[data-turn-job="short"]')!;
    expect(row.querySelector("[data-turn-preview]")?.textContent).toBe("do short");
    expect(row.querySelector("[data-turn-open]")).not.toBeNull();
  } finally {
    delete fixture.wordsFit;
  }
});

test("the band over the work offers only what changes it: no filter that keeps every row or none, no order for a glance of rows, no marks for one lane", () => {
  const ui = (value: Work) => page(client(), <TurnFlow work={value} records={records} named={null} task={task} taskId="T1" turnKey="t" onFollow={none} />);
  // The owner's own two steps: every choice keeps both, two rows are read in either order, and one lane needs no mark.
  const own = (id: string, minute: number) => ({ ...job(id, minute), seat: "o" });
  const alone = render(ui({ ...work([own("1", 1), own("2", 2)]), seats: [seat("o", "owner")] }));
  expect(alone.container.querySelector("[data-lane-head]")).toBeNull();
  expect(alone.container.querySelectorAll("[data-turn-job]")).toHaveLength(2);
  alone.unmount();
  // A reason and a job that only used tokens: "requests and results" would leave no request or result, so it is not offered.
  const used = { ...own("u", 2), request: null, requests: [] };
  const reason = { kind: "placed" as const, id: "p", at: at(1), seat: "o", code: "exception" as const, note: "why", modelId: null, effort: null };
  const quiet = render(ui({ ...work([used]), seats: [seat("o", "owner")], notes: [reason] }));
  expect(quiet.container.querySelector("[data-lane-head]")).toBeNull();
  quiet.unmount();
  // Two seats, each with their own rows, and more than a glance of them: each seat is a choice, the order turns, and both lanes are marked.
  const two = render(ui({ ...work([job("1", 1), { ...job("2", 2), seat: "n" }, job("3", 3), job("4", 4)]), seats: [seat("o", "owner"), seat("m", "member"), seat("n", "member")] }));
  const options = [...two.container.querySelectorAll("option")].map(option => option.getAttribute("value"));
  expect(options).toEqual(["", "m", "n"]);
  expect(two.container.querySelector("[data-flow-order]")?.getAttribute("aria-label")).toBe("turns.order.toOld");
  expect(two.container.querySelectorAll("[data-lane-mark-of]").length).toBeGreaterThan(1);
  expect(two.container.querySelector("[data-lane-names]")).toBeNull();
});

test("work that only used a skill, with no record of its own to sit under, says whose it is", () => {
  const used = { ...job("u", 2), request: null, requests: [], skills: ["alpacawork"] };
  const { container } = render(page(client(), <TurnFlow work={work([job("1", 1), used])} records={records} named={null}
    task={task} taskId="T1" turnKey="t" onFollow={none} />));
  const note = container.querySelector("li[data-turn-note]:has([data-turn-used])")!;
  expect(note.textContent).toMatch(/party\.member.*turns\.skills alpacawork/);
});

test("a record says whom it went to where that seat has no lane in the work", () => {
  const child = { id: "T2", parentId: "T1", title: "Child work" };
  const event = (id: string, minute: number, values: Partial<ReportEvent> = {}): ReportEvent =>
    ({ key: id, id, at: at(minute), kind: "request", taskId: child.id, text: id, description: null, mark: null, by: "main", ...values });
  const rows = historyRows([event("asked", 5)], { id: "T1", parentId: null }, () => child);
  const { container } = render(page(client(), <TurnFlow work={work([])} records={rows} named={null}
    task={task} taskId="T1" turnKey="t" onFollow={none} />));
  expect(container.querySelector('[data-turn-record="asked"] [data-turn-to]')?.textContent).toContain("reportFeed.row.party.child T2");
});

test("the first request shows the worker’s model and mark, including a recorded change of agent", () => {
  const seats = [
    { ...seat("o", "owner"), agent: "claude", modelId: "opus", effort: "high" },
    { ...seat("m", "member"), agent: "codex", modelId: "anthropic/claude-opus-5", effort: "medium" },
  ];
  const queries = client();
  const flow = (piece: TurnJob) => page(queries, <TurnFlow work={{ ...work([piece]), seats }} records={records} named={null}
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
  const flow = render(page(client(), <TurnFlow work={{ ...work([job("1", 1)]), seats }} records={records} named={null} task={task} taskId="T1" turnKey="t" onFollow={none} />)).container;
  expect(flow.querySelector('[data-lane-mark-of="o"] [data-agent-mark]')?.getAttribute("data-agent-mark")).toBe("codex");
  cleanup();
  read.work.mockImplementation(async () => ({ ...work([job("1", 1)]), seats }));
  const { container } = render(page(client(), <TurnWork hang turnKey="t" head={head("1", 2)} records={records} open="@all" named={null} setOpen={vi.fn()} task={task} onFollow={none} />));
  await waitFor(() => expect(container.querySelector("[data-turn-seats]")).not.toBeNull());
  const mark = (key: string) => container.querySelector(`[data-turn-seat="${key}"] [data-turn-seat-model]`);
  expect(mark("o")?.querySelector("[data-agent-mark]")?.getAttribute("data-agent-mark")).toBe("codex");
  expect(mark("m")?.textContent).toContain("gpt-6.2-sol");
  expect(mark("m")?.querySelector("[data-agent-mark]")).toBeNull();
});

test("a mobile participant can filter the timeline without obscuring the request’s recipient", async () => {
  read.narrow = true;
  const value = { ...work([{ ...job("1", 1), placement: "first" }, { ...job("2", 2), placement: "second" }]),
    seats: [seat("o", "owner"), { ...seat("m", "member"), agents: 2 }] };
  const { container, getByRole, findByRole } = render(page(client(), <TurnFlow work={value} records={records} named={null}
    task={task} taskId={task.id} turnKey="t" onFollow={none} />));
  const trigger = getByRole("button", { name: "turns.flow.participants" });
  fireEvent.click(trigger);
  const popup = await findByRole("dialog");
  expect(popup.querySelectorAll("button[aria-pressed]")).toHaveLength(3);
  fireEvent.click(popup.querySelectorAll("button[aria-pressed]")[2]!);
  expect(container.querySelector('[data-turn-job="1"]')).toBeNull();
  expect(container.querySelector('[data-turn-job="2"] [data-turn-to]')).not.toBeNull();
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
  const { getByText } = render(page(client(), <TurnFlow work={work([])} records={rows} named={null}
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
  const { container } = render(page(client(), <TurnFlow work={work([])} records={rows} named={null}
    task={task} taskId="T1" turnKey="t" onFollow={none} />));
  const said = (key: string) => container.querySelector(`[data-turn-record="${key}"]`)?.textContent ?? "";
  expect(said("carried")).toContain("reportFeed.row.kind.answer");
  expect(said("carried")).not.toContain("reportFeed.row.kind.request");
  expect(said("asked")).toContain("reportFeed.row.kind.request");
});

test("a turn somebody starts to work in after it was drawn is read, and read again once for another version", async () => {
  const queries = client(), ui = (value: TurnHead) => page(queries, <TurnWork turnKey="t" head={value} records={records} open="@all" named={null} setOpen={none} task={task} onFollow={none} />);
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
  const ui = (version: string, open: string | null = null) => page(queries, <TurnWork turnKey="t" head={{ ...head(version, 1), live: true }} records={records} open={open} named={null} setOpen={none} task={task} onFollow={none} />);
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
  expect(container.querySelector("[data-turn-seat], [data-turn-work-head] [aria-hidden].grid")).toBeNull();
  expect(container.querySelector("[data-turn-work-head]")!.textContent).toBe("turns.work");
});

test("opened, a turn's work lists each agent's time and tokens on a line with nothing to press, its tally counts every row's marks, and everyone's work stands open under it", async () => {
  const back = { code: "fix" as const, cause: "shortfall" as const, aspects: [], note: null, at: null, next: null, by: "asker" as const, origin: "request" as const };
  const adopted = { ...back, code: "adopted" as const, cause: null, origin: "standalone" as const };
  const done = (id: string, of: string, verdict: TurnVerdict | null, next: TurnVerdict["next"] = null): TurnJob => ({ ...job(id, +id), seat: of, report: { run: `R${id}` as never, at: at(+id), receivedAt: at(+id), words: `done ${id}`, more: false, failure: null }, verdicts: verdict ? [{ ...verdict, next }] : [] });
  const members = ["m1", "m2", "m3", "m4", "m5"], set = vi.fn();
  // One sent back and taken in the end, and one taken at once.
  read.work.mockImplementation(async () => ({ ...work([done("1", "m1", back, { end: "adopted", at: at(3), job: "2", later: false, last: { end: "adopted", at: at(3) } } as never), done("2", "m1", adopted), done("3", "m5", adopted)]),
    tokens: 7200, seats: [seat("o", "owner"), ...members.map(key => ({ ...seat(key, "member"), ms: 60_000, tokens: 1200 }))] }));
  const queries = client(), ui = (open: string | null) => page(queries, <TurnWork hang turnKey="t" head={head("1", 6)} records={records} open={open} named={null} setOpen={set} task={task} onFollow={none} />);
  const { container, rerender } = render(ui(null));
  // Folded under its result, its head line is what a press opens, and it opens with everyone's work in it.
  await waitFor(() => expect(container.querySelector("[data-turn-work-head]")).not.toBeNull());
  expect(container.querySelector("[data-turn-work]")?.hasAttribute("data-turn-work-folded")).toBe(true);
  expect(container.querySelector("[data-turn-work-head]")?.textContent).not.toContain("turns.untilResult");
  // Folded, its head says how the reports were taken, all of them together.
  expect([...container.querySelectorAll("[data-turn-tally] > span > span:last-child")].map(each => each.textContent)).toEqual(["turns.tally.back", "turns.tally.adopted"]);
  fireEvent.click(container.querySelector("[data-turn-work-head]")!);
  expect(set).toHaveBeenCalledWith("t", "@all");
  rerender(ui("@all"));
  expect(container.querySelector("[data-turn-work]")?.hasAttribute("data-turn-work-folded")).toBe(false);
  // Every agent on a line of its own, nothing folded away and nothing in the list to press.
  const seats = [...container.querySelectorAll<HTMLElement>("[data-turn-seats] > [data-turn-seat]")];
  expect(seats.map(each => each.dataset.turnSeat).sort()).toEqual(["o", ...members].sort());
  expect(container.querySelector("[data-turn-seats] button, [data-turn-seats] [aria-expanded], [data-turn-more], [data-turn-everyone]")).toBeNull();
  expect(seats.find(each => each.dataset.turnSeat === "m2")!.textContent).toContain("1k");
  // Open, each seat says its own in words beside its name, and the head no longer sums them or says the time again: under
  // its result, that record says it. The tally stays in the head folded, so its lines stay where they were.
  const tally = container.querySelector<HTMLElement>("[data-turn-tally]")!;
  expect(tally).not.toBeNull();
  const tallyBody = tally.closest<HTMLElement>("[data-disclosure-body]")!;
  expect(tallyBody.getAttribute("data-open")).toBe("false");
  expect(tallyBody.getAttribute("aria-hidden")).toBe("true");
  expect(tallyBody.hasAttribute("inert")).toBe(true);
  expect(seats.find(each => each.dataset.turnSeat === "m1")!.querySelector("[data-turn-seat-tally]")?.textContent).toBe("turns.tally.backturns.tally.adopted");
  expect(container.querySelector("[data-turn-work-head]")?.textContent).not.toMatch(/turns\.(untilResult|untilLast|total)/);
  // Its seats' tokens together end the list: the head no longer says them.
  expect(container.querySelector("[data-turn-seats] > :last-child")?.hasAttribute("data-turn-seats-total")).toBe(true);
  expect(container.querySelector("[data-turn-seats-total]")?.textContent).toContain("7k");
  // Under the list, everyone's work stands open: its records are there to read.
  const flow = container.querySelector("[data-turn-flow-all]")!;
  expect(flow.previousElementSibling?.hasAttribute("data-turn-seats")).toBe(true);
  expect(flow.querySelectorAll("[data-turn-job]").length).toBeGreaterThan(0);
  // Open, its head line closes it, and only that line is lit when pointed at.
  expect(container.querySelector("[data-turn-work-head]")?.className).toContain("aria-expanded:hover:bg-(--card-hover)");
  fireEvent.click(container.querySelector("[data-turn-work-head]")!);
  expect(set).toHaveBeenLastCalledWith("t", null);
  // Where no result has come to hang it under, it is folded the same until a press opens it.
  const loose = render(page(queries, <TurnWork turnKey="t" head={head("1", 6)} records={records} open={null} named={null} setOpen={set} task={task} onFollow={none} />));
  await waitFor(() => expect(loose.container.querySelector("[data-turn-work-head]")?.getAttribute("aria-expanded")).toBe("false"));
  expect(loose.container.querySelector("[data-turn-work]")?.hasAttribute("data-turn-work-folded")).toBe(true);
  // With no record under which its time stands, its folded head line says it; hung under its result it does not.
  expect(loose.container.querySelector("[data-turn-work-head]")?.textContent).toContain("turns.untilResult");
});

/** A working person as the card shows one, reduced to what the turn gives it: what they were asked, what came of it, and its press. */
function Person({ run, live }: { run: { id: string; placementId: string }; live: LiveTurn }) {
  const key = personKey(run.placementId as never), part = live.now.get(run.id), aim = partAim(part);
  return <div data-working-person={run.placementId}><button type="button" data-turn-seat={key} aria-expanded={live.people.has(key)} onClick={event => live.toggle(key, event.currentTarget)}>
    {aim && <span data-turn-aim>{aim}</span>}{part && <LiveOutcome part={part} />}</button></div>;
}

test("in the card, two people on one seat each say what they were asked, and one that reported is done", async () => {
  const run = (id: string, placementId: string) => ({ id, placementId, taskId: "T1", activity: null }) as never;
  const asked = (id: string, minute: number, runs: string[], report: boolean): TurnJob => ({ ...job(id, minute), placement: `P${runs[0]!.slice(1)}`, runs: runs as never, report: report ? { run: runs[0] as never, at: at(minute + 1), receivedAt: at(minute + 1), words: `done ${id}`, more: false, failure: null } : null });
  const reported = { ...asked("3", 3, ["R3"], true), seat: "neon" };
  const later = { ...asked("4", 5, ["R4"], false), placement: reported.placement };
  read.work.mockImplementation(async () => ({
    ...work([asked("1", 1, ["R1"], false), asked("2", 2, ["R2"], false), reported, later]),
    seats: [seat("o", "owner"), { ...seat("m", "member"), agent: "codex", modelId: "gpt-6.2-sol" },
      { ...seat("neon", "member"), agent: "agy", modelId: "gemini-4-neon", effort: "high" }],
  }));
  const runs = [run("R1", "P1"), run("R2", "P2")] as never, turn = { turnKey: "t", head: { ...head("1", 2), live: true }, records, open: null, named: null, setOpen: none, task, onFollow: none };
  const below: never[] = [];
  function Card() {
    const live = useLiveTurn(turn, null, runs, below);
    return <>{(runs as { id: string }[]).map(each => <Person key={each.id} run={each as never} live={live} />)}<LiveRest live={live} /></>;
  }
  const { container } = render(page(client(), <Card />));
  await waitFor(() => expect([...container.querySelectorAll("[data-turn-aim]")].map(each => each.textContent)).toEqual(["do 1", "do 2"]));
  expect([...container.querySelectorAll("li [data-turn-seat]")]).toHaveLength(1);
  const done = container.querySelector("li [data-turn-seat]")!;
  expect(done.textContent).toContain("done 3");
  expect(done.querySelector("[data-agent-mark]")?.getAttribute("data-agent-mark")).toBe("agy");
  expect(done.querySelector("[data-agent-name]")?.textContent).toBe("gemini-4-neon");
  expect(done.querySelector("[data-agent-effort]")?.textContent).toBe("(high)");
  // One opens by itself, to its own words: what went to and from it is read in the turn's work, never per person.
  fireEvent.click(container.querySelectorAll<HTMLElement>("[data-working-person] > button")[1]!);
  expect([...container.querySelectorAll("[data-working-person]")].map(each => each.querySelector("button")!.getAttribute("aria-expanded"))).toEqual(["false", "true"]);
  expect(container.querySelector("[data-turn-flow], [data-turn-job]")).toBeNull();
});

test("in the card, a person keeps what was sent back of them on another model, and stays open when done", async () => {
  const run = (id: string, placementId: string) => ({ id, placementId, taskId: "T1", activity: null }) as never;
  const back = { code: "fix" as const, cause: "shortfall" as const, aspects: [], note: null, at: null, next: null, by: "asker" as const, origin: "request" as const };
  const first = { ...job("1", 1), seat: "other", placement: "P1", report: { run: "R1" as never, at: at(2), receivedAt: at(2), words: "done 1", more: false, failure: null }, verdicts: [back] };
  const second = (done: boolean) => ({ ...job("2", 3), placement: "P1", runs: ["R2"] as never, report: done ? { run: "R2" as never, at: at(5), receivedAt: at(5), words: "done 2", more: false, failure: null } : null });
  const value = (done: boolean) => ({ ...work([first, second(done)], done ? "2" : "1"), seats: [seat("o", "owner"), seat("other", "member"), seat("m", "member")] });
  const none_: never[] = [];
  function Card({ done }: { done: boolean }) {
    const runs = useMemo(() => done ? [] : [run("R2", "P1")], [done]);
    const live = useLiveTurn({ turnKey: "t", head: { ...head(done ? "2" : "1", 3), live: true }, records, open: null, named: null, setOpen: none, task, onFollow: none }, null, runs as never, none_);
    return <>{(runs as { id: string }[]).map(each => <Person key={each.id} run={each as never} live={live} />)}<LiveRest live={live} /></>;
  }
  read.work.mockImplementation(async () => value(false));
  const queries = client(), { container, rerender } = render(page(queries, <Card done={false} />));
  await waitFor(() => expect(container.querySelector("[data-turn-outcome]")).not.toBeNull());
  expect(container.querySelectorAll("[data-turn-seat]")).toHaveLength(1);
  fireEvent.click(container.querySelector<HTMLElement>("[data-turn-seat]")!);
  read.work.mockImplementation(async () => value(true));
  rerender(page(queries, <Card done />));
  await waitFor(() => expect(container.textContent).toContain("done 2"));
  expect(container.querySelector("[data-turn-seat]")!.getAttribute("aria-expanded")).toBe("true");
  // Open, its words stay above what came of it, as folded.
  const said = container.querySelector("li [data-working-said]")!, outcome = container.querySelector("li [data-turn-outcome]")!;
  expect(said.compareDocumentPosition(outcome) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(container.querySelector("[data-turn-flow]")).toBeNull();
});

test("in the card, a person done opens to their whole report only when it is cut, and a Task below that is done leads to it", async () => {
  const bare = { ...job("1", 1), placement: "P1", request: null }, report = (n: string) => ({ run: `R${n}` as never, at: at(3), receivedAt: at(3), words: `done ${n}`, more: false, failure: null });
  const child = { ...job("2", 1), seat: "c", asker: "o", report: report("2") }, member = { ...job("3", 1), seat: "m2", placement: "P3", report: report("3") };
  read.work.mockImplementation(async () => ({ ...work([bare, child, member]), seats: [seat("o", "owner"), seat("m", "member"), seat("m2", "member"), { ...seat("c", "child"), task: "T2" }] }));
  const runs = [{ id: "R1", placementId: "P1", taskId: "T1", activity: null }] as never, below: never[] = [];
  const followed: string[] = [];
  function Card() {
    const live = useLiveTurn({ turnKey: "t", head: { ...head("1", 4), live: true }, records, open: null, named: null, setOpen: none, task, onFollow: id => followed.push(id) }, null, runs, below);
    return <LiveRest live={live} />;
  }
  // The member's report is drawn two lines high where one is shown.
  const tall = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) { return this.textContent === "done 3" ? 40 : 0; });
  const high = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(() => 20);
  try {
    const { container } = render(page(client(), <Card />));
    await waitFor(() => expect(container.textContent).toContain("done 3"));
    const said = () => [...container.querySelectorAll<HTMLElement>("[data-working-said]")].find(each => each.textContent === "done 3")!;
    const row = said().closest<HTMLElement>("[data-turn-seat]")!;
    expect(row.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(row);
    // Its report's first sentence hands over to the body: drawn whole where it was while it folds away, then said once.
    await waitFor(() => expect(said().className).not.toContain("line-clamp-1"));
    await waitFor(() => expect(container.textContent!.split("done 3")).toHaveLength(2));
    // The Task's row has nothing to open: it is the way to the Task.
    const way = container.querySelector<HTMLElement>('[data-open-task="T2"]')!;
    expect(way.hasAttribute("aria-expanded")).toBe(false);
    fireEvent.click(way);
    await waitFor(() => expect(followed).toEqual(["T2"]));
    expect(container.querySelector("[data-turn-flow]")).toBeNull();
  } finally { tall.mockRestore(); high.mockRestore(); }
});

test("in the card, liveWork updates a member's report while detail reads are held and scopes open state per turn", () => {
  const run = (id: string, placementId: string) => ({ id, placementId, taskId: "T1", activity: null }) as never;
  const first = { ...job("1", 1), placement: "P1", runs: ["R1"] as never, report: { run: "R1" as never, at: at(2), receivedAt: at(2), words: "first reply", more: false, failure: null } };
  const secondRunning = { ...job("2", 3), placement: "P1", runs: ["R2"] as never, report: null };
  const secondDone = { ...secondRunning, report: { run: "R2" as never, at: at(4), receivedAt: at(4), words: "second reply", more: false, failure: null } };
  const otherTurnJob = { ...job("3", 5), placement: "P1", runs: ["R3"] as never, report: null };
  // Never resolves: simulates a turn detail fetch held across follow-up start and finish.
  read.work.mockImplementation(() => new Promise(() => {}));
  const none_: never[] = [];
  function Card({ turnKey, liveWork, runs }: { turnKey: string; liveWork: Work; runs: readonly { id: string; placementId: string }[] }) {
    const live = useLiveTurn({ turnKey, head: { ...head(liveWork.version, 2), live: true }, records, open: null, named: null, setOpen: none, task, onFollow: none }, liveWork, runs as never, none_);
    return <>{runs.map(each => <Person key={each.id} run={each} live={live} />)}<LiveRest live={live} /></>;
  }
  const queries = client();
  const { container, rerender } = render(page(queries, <Card turnKey="t1" liveWork={work([first, secondRunning], "v2")} runs={[run("R2", "P1")]} />));
  fireEvent.click(container.querySelector<HTMLElement>("[data-turn-seat]")!);
  expect(container.querySelector("[data-turn-seat]")!.getAttribute("aria-expanded")).toBe("true");
  // Follow-up ends while detail fetch is still pending: new report renders at once and stays expanded.
  rerender(page(queries, <Card turnKey="t1" liveWork={work([first, secondDone], "v3")} runs={[]} />));
  expect(container.textContent).toContain("second reply");
  expect(container.querySelector("[data-turn-seat]")!.getAttribute("aria-expanded")).toBe("true");
  // Opening a person in turn t1 does not carry over to the same person in turn t2.
  rerender(page(queries, <Card turnKey="t2" liveWork={work([otherTurnJob], "v4")} runs={[run("R3", "P1")]} />));
  expect(container.querySelector("[data-turn-seat]")!.getAttribute("aria-expanded")).toBe("false");
});

test("settled streamed turns bridge TurnWork without skeleton or stale reversion until detail HTTP catches up", () => {
  const v1 = work([job("1", 1)], "v1");
  const doneJob = { ...job("1", 1), report: { run: "R1" as never, at: at(2), receivedAt: at(2), words: "settled member reply", more: false, failure: null } };
  const v2 = work([doneJob], "v2");
  const v2Head = head("v2", 2);
  // Pure resolution: settled streamed v2 beats stale fetched v1 and unfetched detail, then yields to fetched v2.
  expect(resolveTurnWork({ historyHead: head("v1", 2), historyPv: 1, fetched: v1, fetchedPv: 1, streamed: { head: v2Head, work: v2, pv: 2 } }).work).toBe(v2);
  expect(resolveTurnWork({ historyHead: v2Head, historyPv: 3, fetched: v1, fetchedPv: 1, streamed: { head: v2Head, work: v2, pv: 2 } }).work).toBe(v2);
  const fullV2 = { ...v2, seats: v2.seats.map(s => ({ ...s, skills: ["alpacawork"] })) };
  expect(resolveTurnWork({ historyHead: v2Head, historyPv: 3, fetched: fullV2, fetchedPv: 3, streamed: { head: v2Head, work: v2, pv: 2 } }).work).toBe(fullV2);

  // Component handoff: detail read stays pending while TurnWork mounts with a settled streamed snapshot.
  read.work.mockImplementation(() => new Promise(() => {}));
  const queries = client();
  queries.setQueryData(["turn", "root", "T1", "t1"], { work: v1 });
  recordStreamedTurns(queries, "root", 2, [["T1", { key: "t1", head: v2Head, work: v2 }]]);
  const { container } = render(page(queries, <TurnWork turnKey="t1" head={v2Head} records={records} open={EVERYONE} named={null} setOpen={none} task={task} onFollow={none} />));
  expect(container.querySelector("[data-turn-work-wait]")).toBeNull();
  expect(container.textContent).toContain("settled member reply");
});

test("disclosure ownership preserves open member reports and flow details across last-Run handoff while honoring explicit fold and turn isolation", async () => {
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

  const tall = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.hasAttribute("data-working-said") ? 48 : 0;
  });
  const high = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(() => 20);
  try {
    function Harness({ active, turnKey }: { active: boolean; turnKey: string }) {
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
        people: () => openPeople,
        togglePerson: (tKey, key) => setChosen(now => {
          const copy = new Map(now);
          const full = personKeyOf(tKey, key);
          if (copy.get(full)) copy.delete(full); else copy.set(full, true);
          return copy;
        }),
        rowStates: () => rowStates,
        toggleReport: (tKey, rKey, person, currentlyOpen) => setChosen(now => {
          const copy = new Map(now);
          if (currentlyOpen) { copy.set(rowKey(tKey, rKey), false); copy.delete(personKeyOf(tKey, person)); }
          else { copy.set(rowKey(tKey, rKey), true); copy.set(personKeyOf(tKey, person), true); if (copy.get(workKey(tKey)) === false) copy.delete(workKey(tKey)); }
          return copy;
        }),
        moreDone: () => false,
        toggleMoreDone: () => {},
      };
      const live = useLiveTurn(
        active ? { turnKey, head: liveHead, historyPv: 2, records, open: explicit === true ? EVERYONE : null, rowStates, openPeople, onRowOpenChange, named: null, setOpen, task, onFollow: none } : null,
        active ? settledWork : null, [], [], disclosure,
      );
      if (active) return <><LiveRest live={live} /><LiveFlow live={live} ask={null} inTurn /></>;
      return <TurnWork turnKey={turnKey} head={finishedHead} historyHead={finishedHead} historyPv={2} records={records}
        open={explicit === true ? EVERYONE : null} explicitClosed={explicit === false}
        rowStates={rowStates} openPeople={openPeople} onRowOpenChange={onRowOpenChange}
        named={null} setOpen={setOpen} task={task} onFollow={none} />;
    }

    const queries = client();
    recordStreamedTurns(queries, "root", 2, [["T1", { key: "t1", head: finishedHead, work: settledWork }]]);
    const { container, rerender } = render(page(queries, <Harness active turnKey="t1" />));
    const doneBtn = container.querySelector<HTMLButtonElement>("[data-turn-seat]")!;
    expect(doneBtn.getAttribute("aria-expanded")).toBe("false");
    // Open member report in the working card: LiveFlow itself stays folded while still working.
    fireEvent.click(doneBtn);
    expect(doneBtn.getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector("[data-turn-everyone]")!.getAttribute("aria-expanded")).toBe("false");

    // Last Run finishes -> WorkingCard swaps to TurnWork: both TurnWork and the corresponding report remain open,
    // and the report body words render immediately on frame 0 even while runResult is still pending (zero missing frames).
    rerender(page(queries, <Harness active={false} turnKey="t1" />));
    const workHead = container.querySelector<HTMLButtonElement>("[data-turn-work-head]")!;
    const reportToggle = container.querySelector<HTMLButtonElement>('[data-turn-open="report"]')!;
    expect(workHead.getAttribute("aria-expanded")).toBe("true");
    expect(reportToggle.getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector("[data-turn-whole]")?.textContent).toContain("Detailed member finding");
    expect(container.querySelector("[data-turn-whole] [data-reading-anchor]")?.getAttribute("data-reading-anchor")).toBe("turn-row:t1:report:j-rep");

    // Closing the report row inside TurnWork keeps TurnWork itself open.
    fireEvent.click(reportToggle);
    expect(reportToggle.getAttribute("aria-expanded")).toBe("false");
    expect(workHead.getAttribute("aria-expanded")).toBe("true");

    // Reopen the report row, then explicitly fold TurnWork: explicit fold wins and stays folded.
    fireEvent.click(reportToggle);
    expect(reportToggle.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(workHead);
    expect(workHead.getAttribute("aria-expanded")).toBe("false");

    // Another turn remains isolated (folded) despite t1 disclosures.
    recordStreamedTurns(queries, "root", 2, [["T1", { key: "t2", head: finishedHead, work: settledWork }]]);
    rerender(page(queries, <Harness active={false} turnKey="t2" />));
    expect(container.querySelector<HTMLButtonElement>("[data-turn-work-head]")!.getAttribute("aria-expanded")).toBe("false");
  } finally {
    tall.mockRestore();
    high.mockRestore();
  }
});

test("atomic historyPv prevents TurnWork from reverting to stale v1 when history query proof advances ahead of deferred pages", () => {
  const v1Job: TurnJob = { ...job("j1", 1), report: { run: "R1" as never, at: at(2), receivedAt: at(2), words: "older report v1", more: false, failure: null } };
  const v2Job: TurnJob = { ...job("j1", 1), report: { run: "R1" as never, at: at(3), receivedAt: at(3), words: "final settled report v2", more: false, failure: null } };
  const v1 = work([v1Job], "v1"), v2 = work([v2Job], "v2");
  const v1Head = head("v1", 2), v2Head = head("v2", 2);
  read.work.mockImplementation(() => new Promise(() => {}));

  const queries = client();
  // Detail cache still holds v1, while settledTurns patch already delivered v2 at pv=2.
  queries.setQueryData(["turn", "root", "T1", "t1"], { work: v1 });
  recordStreamedTurns(queries, "root", 2, [["T1", { key: "t1", head: v2Head, work: v2 }]]);
  // Even if /api/task/history already resolved to pv=2 in QueryCache, the deferred frame renders v1 pages paired with historyPv=1.
  const { container, rerender } = render(page(queries, <TurnWork turnKey="t1" head={v1Head} historyHead={v1Head} historyPv={1} records={records} open={EVERYONE} named={null} setOpen={none} task={task} onFollow={none} />));
  expect(container.textContent).toContain("final settled report v2");
  expect(container.textContent).not.toContain("older report v1");

  // Once deferred pages catch up atomically (head=v2, historyPv=2), TurnWork still keeps v2 until /api/task/turns arrives.
  rerender(page(queries, <TurnWork turnKey="t1" head={v2Head} historyHead={v2Head} historyPv={2} records={records} open={EVERYONE} named={null} setOpen={none} task={task} onFollow={none} />));
  expect(container.textContent).toContain("final settled report v2");
  expect(container.textContent).not.toContain("older report v1");

  // When /api/task/turns finally delivers v2, the display remains seamless on v2 and the superseded streamed entry is released.
  queries.setQueryData(["turn", "root", "T1", "t1"], { work: v2 });
  function StreamedProbe() {
    const s = useStreamedTurn("root", "T1", "t1");
    return <span data-streamed-state>{s ? s.work.version : "released"}</span>;
  }
  rerender(page(queries, <><TurnWork turnKey="t1" head={v2Head} historyHead={v2Head} historyPv={2} records={records} open={EVERYONE} named={null} setOpen={none} task={task} onFollow={none} /><StreamedProbe /></>));
  expect(container.textContent).toContain("final settled report v2");
  expect(container.querySelector("[data-streamed-state]")!.textContent).toBe("released");
});

test("receiveFullIndex ingests same-generation settledTurns arrays without storing them on the cached index and drops them across generation changes", () => {
  const queries = client();
  const base = indexOf(tree());
  const settledWork1 = work([job("j-rec-1", 1)], "v-rec-1");
  const settledHead1 = head("v-rec-1", 2);
  const settledWork2 = work([job("j-rec-2", 2)], "v-rec-2");
  const settledHead2 = head("v-rec-2", 2);
  receiveFullIndex(queries, base);
  receiveFullIndex(queries, { ...base, rev: base.rev + 1, sourcePv: (base.sourcePv + 1) as ProjectionVersion }, {
    T2: [
      { key: "t-rec-1", head: settledHead1, work: settledWork1 },
      { key: "t-rec-2", head: settledHead2, work: settledWork2 },
    ],
  });
  const cached = queries.getQueryData(["index"]);
  expect(projectedIndexSchema.safeParse(cached).success).toBe(true);
  expect("settledTurns" in (cached as object)).toBe(false);

  function Probe({ turn }: { turn: string }) {
    const streamed = useStreamedTurn(base.root, "T2", turn);
    return <span data-probe>{streamed ? streamed.work.version : "none"}</span>;
  }
  const { container, rerender } = render(<QueryClientProvider client={queries}><Probe turn="t-rec-1" /></QueryClientProvider>);
  expect(container.querySelector("[data-probe]")!.textContent).toBe("v-rec-1");
  rerender(<QueryClientProvider client={queries}><Probe turn="t-rec-2" /></QueryClientProvider>);
  expect(container.querySelector("[data-probe]")!.textContent).toBe("v-rec-2");

  // Switching generation clears streamed turns and ignores any settledTurns from an older generation.
  receiveFullIndex(queries, { ...base, generation: "next-gen", rev: 1, sourcePv: 1 as ProjectionVersion }, { T2: [{ key: "t-old", head: settledHead1, work: settledWork1 }] });
  const afterReset = queries.getQueryData(["index"]);
  expect(projectedIndexSchema.safeParse(afterReset).success).toBe(true);
  rerender(<QueryClientProvider client={queries}><Probe turn="t-rec-1" /></QueryClientProvider>);
  expect(container.querySelector("[data-probe]")!.textContent).toBe("none");
  rerender(<QueryClientProvider client={queries}><Probe turn="t-old" /></QueryClientProvider>);
  expect(container.querySelector("[data-probe]")!.textContent).toBe("none");
});

test("StreamedTurnStore retains subscribed and active-task turns across 64+ other tasks and bulk index receipts, then releases once detail catches up or reader closes", () => {
  const queries = client();
  const base = indexOf(tree());
  const targetWork = work([job("j-open", 1)], "v-open");
  const targetHead = head("v-open", 2);

  // Bulk index places the open task first among 70 tasks before its component mounts -> must not evict before first render.
  const prevView = useViewStore.getState();
  useViewStore.setState({ selected: "T2", reader: { ...prevView.reader, open: true, address: null } });
  try {
    receiveFullIndex(queries, base);
    const bulkSettled: Record<string, Array<{ key: string; head: TurnHead; work: Work }>> = {
      T2: [{ key: "t-open", head: targetHead, work: targetWork }],
    };
    for (let i = 1; i <= 70; i++) {
      const id = `T${100 + i}`;
      bulkSettled[id] = [{ key: `t-other-${i}`, head: head(`v-other-${i}`, 2), work: work([job(`jo-${i}`, 1)], `v-other-${i}`) }];
    }
    receiveFullIndex(queries, { ...base, rev: base.rev + 1, sourcePv: (base.sourcePv + 1) as ProjectionVersion }, bulkSettled);

    function Watch({ taskId, turn, pin = true }: { taskId: string; turn: string; pin?: boolean }) {
      const one = useStreamedTurn(base.root, taskId, turn, pin);
      const all = useTaskStreamedTurns(base.root, taskId);
      return <span data-watch>{one ? `${one.work.version}:${all.size}` : "evicted"}</span>;
    }
    const { container, unmount } = render(<QueryClientProvider client={queries}><Watch taskId="T2" turn="t-open" pin /></QueryClientProvider>);
    expect(container.querySelector("[data-watch]")!.textContent).toBe("v-open:1");

    // 70 subsequent settled turns on other tasks never evict the actively watched turn.
    act(() => { useViewStore.setState({ selected: null, reader: { ...prevView.reader, open: false, address: null } }); });
    act(() => {
      for (let i = 1; i <= 70; i++) {
        const id = `T${200 + i}`;
        recordStreamedTurns(queries, base.root, base.sourcePv + 1 + i, [[id, { key: `t-later-${i}`, head: head(`v-later-${i}`, 2), work: work([job(`jl-${i}`, 1)], `v-later-${i}`) }]]);
      }
    });
    expect(container.querySelector("[data-watch]")!.textContent).toBe("v-open:1");

    // Once the reader unmounts and is no longer active, eviction prunes the now-unpinned oldest entry.
    unmount();
    act(() => {
      recordStreamedTurns(queries, base.root, base.sourcePv + 100, [["T271", { key: "t-later-71", head: head("v-later-71", 2), work: work([job("jl-71", 1)], "v-later-71") }]]);
    });
    const afterUnmount = render(<QueryClientProvider client={queries}><Watch taskId="T2" turn="t-open" pin={false} /></QueryClientProvider>);
    expect(afterUnmount.container.querySelector("[data-watch]")!.textContent).toBe("evicted");
    afterUnmount.unmount();
  } finally {
    useViewStore.setState({ selected: prevView.selected, reader: prevView.reader });
  }
});

test("heading-only list subscription and non-History panes do not pin 65 turns against another task's new report, and older pv never rolls back", () => {
  const queries = client();
  const base = indexOf(tree());
  const prevView = useViewStore.getState();
  useViewStore.setState({ selected: "T1", reader: { ...prevView.reader, open: true, pane: "task", address: null } });
  try {
    receiveFullIndex(queries, base);
    // Record 65 turns for T1 while History is booting; all 65 are protected until initial render completes.
    for (let i = 1; i <= 65; i++) {
      recordStreamedTurns(queries, base.root, i, [["T1", { key: `t-${i}`, head: head(`v-${i}`, 2), work: work([job(`j-${i}`, 1)], `v-${i}`) }]]);
    }

    function HeadingAndOneReader({ ready }: { ready: boolean }) {
      const all = useTaskStreamedTurns(base.root, "T1");
      const active = useStreamedTurn(base.root, "T1", "t-65", true);
      const other = useStreamedTurn(base.root, "T2", "t-other", false);
      useHistoryRendered(base.root, "T1", ready);
      return <span data-state>{`${all.size}:${active?.work.version ?? "none"}:${other?.work.version ?? "none"}`}</span>;
    }

    // Once History renders, heading-only turns become evictable while the actively read turn stays pinned.
    const view = render(<QueryClientProvider client={queries}><HeadingAndOneReader ready /></QueryClientProvider>);
    act(() => {
      recordStreamedTurns(queries, base.root, 66, [["T2", { key: "t-other", head: head("v-other", 2), work: work([job("j-o", 1)], "v-other") }]]);
    });
    expect(view.container.querySelector("[data-state]")!.textContent).toBe("63:v-65:v-other");

    // Reverse-order delivery with lower pv and a different version must never overwrite the newer snapshot.
    act(() => {
      recordStreamedTurns(queries, base.root, 10, [["T2", { key: "t-other", head: head("v-stale", 2), work: work([job("j-o", 1)], "v-stale") }]]);
    });
    expect(view.container.querySelector("[data-state]")!.textContent).toBe("63:v-65:v-other");

    // Leaving History for Files (even before any component renders) releases T1 protection immediately.
    view.unmount();
    act(() => {
      for (let i = 1; i <= 65; i++) {
        recordStreamedTurns(queries, base.root, 100 + i, [["T1", { key: `t-re-${i}`, head: head(`v-re-${i}`, 2), work: work([job(`jr-${i}`, 1)], `v-re-${i}`) }]]);
      }
      useViewStore.setState({ selected: "T1", reader: { ...prevView.reader, open: true, pane: "files", address: null } });
      recordStreamedTurns(queries, base.root, 200, [["T3", { key: "t-new", head: head("v-new", 2), work: work([job("j-n", 1)], "v-new") }]]);
    });
    function CheckT3() {
      const t3 = useStreamedTurn(base.root, "T3", "t-new", false);
      const t1 = useTaskStreamedTurns(base.root, "T1");
      return <span data-check>{`${t3?.work.version ?? "none"}:${t1.size}`}</span>;
    }
    const check = render(<QueryClientProvider client={queries}><CheckT3 /></QueryClientProvider>);
    expect(check.container.querySelector("[data-check]")!.textContent).toBe("v-new:63");
    check.unmount();
  } finally {
    useViewStore.setState({ selected: prevView.selected, reader: prevView.reader });
  }
});

test("transient detail fetch error keeps streamed turn body readable in TurnWork", async () => {
  const doneJob: TurnJob = { ...job("j-err", 1), report: { run: "R1" as never, at: at(2), receivedAt: at(2), words: "readable despite detail failure", more: false, failure: null } };
  const v2 = work([doneJob], "v2");
  const v2Head = head("v2", 2);
  read.work.mockRejectedValue(new Error("temporary 503"));

  const queries = client();
  recordStreamedTurns(queries, "root", 2, [["T1", { key: "t-err", head: v2Head, work: v2 }]]);
  const { container } = render(page(queries, <TurnWork turnKey="t-err" head={v2Head} historyHead={v2Head} historyPv={2} records={records} open={EVERYONE} named={null} setOpen={none} task={task} onFollow={none} />));
  await waitFor(() => expect(read.work).toHaveBeenCalled());
  expect(container.textContent).toContain("readable despite detail failure");
  expect(container.querySelector("[data-turn-work-wait]")).toBeNull();
});

test("dual-opened DoneRow and LiveFlow both keep reading anchors and hand off inner scroll from whichever surface the user read", async () => {
  const innerScroll = new WeakMap<Element, number>();
  const sTopGet = vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(function (this: Element) { return innerScroll.get(this) ?? 0; });
  const sTopSet = vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(function (this: Element, value: number) { innerScroll.set(this, value); });
  const cHeight = vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(function (this: Element) { return this.hasAttribute("data-turn-whole") ? 600 : 800; });
  const sHeight = vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) { return this.hasAttribute("data-turn-whole") ? 3000 : 2400; });
  try {
    const member = { ...seat("m", "member"), agent: "codex", modelId: "gpt-6.2-sol" };
    const reportJob: TurnJob = {
      ...job("j-rep", 1),
      seat: "m",
      placement: "PL1",
      report: { at: at(2), receivedAt: at(2), run: "R-dual" as never, words: "Long dual-open report summary", more: true, failure: null },
    };
    const settledWork: Work = { ...work([reportJob], "v-dual"), seats: [seat("o", "owner"), member] };
    const liveHead = { ...head("v-dual", 2), live: true };
    const finishedHead = { ...head("v-dual", 2), live: false };
    read.work.mockImplementation(() => new Promise(() => {}));

    function DualHarness({ active }: { active: boolean }) {
      const openPeople = useMemo(() => new Set(["@person:PL1"]), []);
      const rowStates = useMemo(() => new Map([["report:j-rep", true]]), []);
      const disclosure: LiveDisclosure = useMemo(() => ({
        people: () => openPeople,
        togglePerson: () => {},
        rowStates: () => rowStates,
        toggleReport: () => {},
        moreDone: () => false,
        toggleMoreDone: () => {},
      }), [openPeople, rowStates]);
      const live = useLiveTurn(
        active ? { turnKey: "t1", head: liveHead, historyPv: 2, records, open: EVERYONE, rowStates, openPeople, named: null, setOpen: none, task, onFollow: none } : null,
        active ? settledWork : null, [], [], disclosure,
      );
      return <div data-reader-content><ul data-report-feed>
        {active
          ? <li data-working-row=""><LiveRest live={live} /><LiveFlow live={live} ask={null} inTurn /></li>
          : <li data-work-row="t1"><TurnWork turnKey="t1" head={finishedHead} historyHead={finishedHead} historyPv={2} records={records} open={EVERYONE} rowStates={rowStates} openPeople={openPeople} named={null} setOpen={none} task={task} onFollow={none} /></li>}
      </ul></div>;
    }

    // Case A: Both DoneRow (upper) and LiveFlow (lower) are open; user reads/scrolls upper DoneRow to 1243px.
    const qA = client();
    recordStreamedTurns(qA, "root", 2, [["T1", { key: "t1", head: finishedHead, work: settledWork }]]);
    const viewA = render(page(qA, <DualHarness active />));
    const doneAnchor = viewA.container.querySelector<HTMLElement>("[data-live-person] [data-reading-anchor]");
    const flowAnchor = viewA.container.querySelector<HTMLElement>("[data-live-flow] [data-reading-anchor]");
    expect(doneAnchor?.dataset.readingAnchor).toBe("turn-row:t1:report:j-rep");
    expect(flowAnchor?.dataset.readingAnchor).toBe("turn-row:t1:report:j-rep");
    const doneBox = viewA.container.querySelector<HTMLElement>("[data-live-person] [data-turn-whole]")!;
    doneBox.scrollTop = 1243;
    doneBox.dispatchEvent(new Event("scroll", { bubbles: true }));
    viewA.rerender(page(qA, <DualHarness active={false} />));
    expect(viewA.container.querySelector<HTMLElement>("[data-work-row] [data-turn-whole]")!.scrollTop).toBe(1243);
    viewA.unmount();

    // Case B: Both DoneRow and LiveFlow are open; user reads/scrolls lower LiveFlow to 980px.
    const qB = client();
    recordStreamedTurns(qB, "root", 2, [["T1", { key: "t1", head: finishedHead, work: settledWork }]]);
    const viewB = render(page(qB, <DualHarness active />));
    const flowBox = viewB.container.querySelector<HTMLElement>("[data-live-flow] [data-turn-whole]")!;
    flowBox.scrollTop = 980;
    flowBox.dispatchEvent(new Event("scroll", { bubbles: true }));
    viewB.rerender(page(qB, <DualHarness active={false} />));
    expect(viewB.container.querySelector<HTMLElement>("[data-work-row] [data-turn-whole]")!.scrollTop).toBe(980);
    viewB.unmount();
  } finally {
    sTopGet.mockRestore(); sTopSet.mockRestore(); cHeight.mockRestore(); sHeight.mockRestore();
  }
});

test("closed TurnWork rows prefetch near viewport without permanently pinning streamed turns once scrolled away", async () => {
  const callbacks: Array<{ cb: IntersectionObserverCallback; margin: string; targets: Element[] }> = [];
  const origIO = globalThis.IntersectionObserver;
  class FakeIO implements IntersectionObserver {
    readonly root = null;
    readonly rootMargin: string;
    readonly thresholds = [0];
    private record: { cb: IntersectionObserverCallback; margin: string; targets: Element[] };
    constructor(cb: IntersectionObserverCallback, init?: IntersectionObserverInit) {
      this.rootMargin = init?.rootMargin ?? "0px";
      this.record = { cb, margin: this.rootMargin, targets: [] };
      callbacks.push(this.record);
    }
    observe(target: Element) { this.record.targets.push(target); }
    unobserve() {}
    disconnect() {}
    takeRecords() { return []; }
  }
  globalThis.IntersectionObserver = FakeIO as unknown as typeof IntersectionObserver;
  const queries = client();
  const prevView = useViewStore.getState();
  useViewStore.setState({ selected: "T1", reader: { ...prevView.reader, open: true, pane: "task", address: null } });
  read.work.mockImplementation(() => new Promise(() => {}));
  try {
    for (let i = 1; i <= 65; i++) {
      recordStreamedTurns(queries, "root", i, [["T1", { key: `t-${i}`, head: head(`v-${i}`, 2), work: work([job(`j-${i}`, 1)], `v-${i}`) }]]);
    }
    function ClosedList() {
      useHistoryRendered("root", "T1", true);
      const all = useTaskStreamedTurns("root", "T1");
      const other = useStreamedTurn("root", "T2", "t-other", false);
      return <div data-reader-content>
        <span data-summary>{`${all.size}:${other?.work.version ?? "none"}`}</span>
        {Array.from({ length: 65 }, (_, idx) => (
          <TurnWork key={`t-${idx + 1}`} turnKey={`t-${idx + 1}`} head={head(`v-${idx + 1}`, 2)}
            records={records} open={null} named={null} setOpen={none} task={task} onFollow={none} />
        ))}
      </div>;
    }
    const { container, unmount } = render(page(queries, <ClosedList />));
    // Every closed row enters the 600px prefetch zone (triggering HTTP prefetch), then scrolls away (not intersecting).
    act(() => {
      for (const rec of callbacks) {
        if (rec.margin.includes("600px")) {
          rec.cb(rec.targets.map(target => ({ isIntersecting: true, target } as IntersectionObserverEntry)), {} as IntersectionObserver);
        }
      }
    });
    expect(read.work).toHaveBeenCalled();

    // Another task settles a new report: closed rows that were only prefetched must be evictable, keeping total bounded at 64.
    act(() => {
      recordStreamedTurns(queries, "root", 66, [["T2", { key: "t-other", head: head("v-other", 2), work: work([job("jo", 1)], "v-other") }]]);
    });
    expect(container.querySelector("[data-summary]")!.textContent).toBe("63:v-other");
    unmount();
  } finally {
    globalThis.IntersectionObserver = origIO;
    useViewStore.setState({ selected: prevView.selected, reader: prevView.reader });
  }
});

test("re-delivered settled turn carrying a newer global sourcePv releases once History and detail match its version, while stale History or detail keeps holding it", () => {
  const v10 = work([job("j10", 1)], "v10");
  const v11 = work([{ ...job("j11", 1), report: { run: "R11" as never, at: at(2), receivedAt: at(2), words: "settled v11 body", more: false, failure: null } }], "v11");
  const v10Head = head("v10", 2);
  const v11Head = head("v11", 2);
  read.work.mockImplementation(() => new Promise(() => {}));

  function Probe({ turn }: { turn: string }) {
    const s = useStreamedTurn("root", "T1", turn);
    return <span data-streamed-state>{s ? s.work.version : "released"}</span>;
  }

  // Case 1: History and HTTP detail already match v11 (at task pv=11), then reconnect re-delivers the same turn at global pv=12.
  const q1 = client();
  q1.setQueryData(["turn", "root", "T1", "t1"], { work: v11 });
  recordStreamedTurns(q1, "root", 12, [["T1", { key: "t1", head: v11Head, work: v11 }]]);
  const r1 = render(page(q1, <><TurnWork turnKey="t1" head={v11Head} historyHead={v11Head} historyPv={11} records={records} open={EVERYONE} named={null} setOpen={none} task={task} onFollow={none} /><Probe turn="t1" /></>));
  expect(r1.container.textContent).toContain("settled v11 body");
  expect(r1.container.querySelector("[data-streamed-state]")!.textContent).toBe("released");
  r1.unmount();

  // Case 2: History is caught up to v11 (pv=11), but HTTP detail is still stale v10 -> must KEEP holding streamed v11.
  const q2 = client();
  q2.setQueryData(["turn", "root", "T1", "t1"], { work: v10 });
  recordStreamedTurns(q2, "root", 12, [["T1", { key: "t1", head: v11Head, work: v11 }]]);
  const r2 = render(page(q2, <><TurnWork turnKey="t1" head={v11Head} historyHead={v11Head} historyPv={11} records={records} open={EVERYONE} named={null} setOpen={none} task={task} onFollow={none} /><Probe turn="t1" /></>));
  expect(r2.container.textContent).toContain("settled v11 body");
  expect(r2.container.querySelector("[data-streamed-state]")!.textContent).toBe("v11");
  r2.unmount();

  // Case 3: HTTP detail is v11, but History head is still stale v10 (pv=10) -> must KEEP holding streamed v11.
  const q3 = client();
  q3.setQueryData(["turn", "root", "T1", "t1"], { work: v11 });
  recordStreamedTurns(q3, "root", 12, [["T1", { key: "t1", head: v11Head, work: v11 }]]);
  const r3 = render(page(q3, <><TurnWork turnKey="t1" head={v10Head} historyHead={v10Head} historyPv={10} records={records} open={EVERYONE} named={null} setOpen={none} task={task} onFollow={none} /><Probe turn="t1" /></>));
  expect(r3.container.textContent).toContain("settled v11 body");
  expect(r3.container.querySelector("[data-streamed-state]")!.textContent).toBe("v11");
  r3.unmount();
});
