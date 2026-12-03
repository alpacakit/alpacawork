import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useMemo, type ReactNode } from "react";
import type { TurnHead, TurnJob, TurnSeat, TurnVerdict, TurnWork as Work } from "@alpacawork/contract";
import { runPhaseKey } from "@alpacawork/contract";
import { i18n, startI18n } from "@alpacawork/i18n";
import { I18nextProvider } from "react-i18next";
import { historyRows } from "@/domain/history-rows";
import type { ReportEvent } from "@/domain/report-events";

const read = vi.hoisted(() => ({ work: vi.fn() }));
vi.mock("@/state/view-store", async original => ({ ...await original<object>(), useNarrow: () => false }));
vi.mock("@/data/queries", async original => ({ ...await original<object>(), useWorkspaceInfo: () => "root" }));
vi.mock("@/features/reader/ReportBody", () => ({ ReportBody: ({ text }: { text: string }) => <span>{text}</span> }));
vi.mock("@/data/turns", async original => ({ ...await original<object>(), turnResources: {
  work: (...key: string[]) => ({ queryKey: ["turn", ...key], queryFn: async () => ({ work: await read.work() }), staleTime: Infinity, retry: false }),
  request: (_root: string, _task: string, _turn: string, id: string) => ({ queryKey: ["request", id], queryFn: async () => ({ text: `Whole instruction ${id}` }) }),
} }));
import { TurnFlow } from "@/features/reader/turns/TurnFlow";
import { VerdictHead } from "@/features/reader/turns/TurnVerdict";
import { TurnWork } from "@/features/reader/turns/TurnWork";
import { LivePerson, LiveRest, useLiveTurn } from "@/features/reader/turns/LiveWork";
import { FeedWords, Today, useFeedWords } from "@/features/reader/feed-context";

vi.stubGlobal("IntersectionObserver", undefined);
afterEach(() => { cleanup(); read.work.mockReset(); });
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

test("a row opened stays open and the same when work arrives above it", () => {
  const queries = client(), ui = (value: Work) => page(queries, <TurnFlow work={value} records={records} named={null} only={null} task={task} taskId="T1" turnKey="t" onFollow={none} />);
  const one = job("1", 1), { container, rerender } = render(ui(work([one])));
  const row = container.querySelector('[data-turn-job="1"]')!;
  fireEvent.click(row.querySelector('[data-turn-open="request"]')!);
  rerender(ui(work([one, job("2", 3)])));
  expect(container.querySelector('[data-turn-job="1"]')).toBe(row);
  expect(row.querySelector("[data-turn-whole]")).not.toBeNull();
});

test("a member's stop is drawn once and its standalone record stays when no job shows it", () => {
  const piece = job("1", 1);
  piece.ending = { run: "R1", at: at(2), outcome: { kind: "stopped", started: false, by: null, replaced: false } };
  const stopped = (id: string, minute: number): ReportEvent => ({ key: runPhaseKey(id, "finished"), id, at: at(minute),
    kind: "run_end", taskId: task.id, text: "stopped", description: null, mark: null, author: { kind: "member", profileKey: "fake" } });
  const rows = historyRows([stopped("R2", 3), stopped("R1", 2)], { id: task.id, parentId: null }, () => undefined);
  const { container } = render(page(client(), <TurnFlow work={work([piece])} records={rows} named={null} only={null}
    task={task} taskId={task.id} turnKey="t" onFollow={none} />));
  expect(container.querySelector('[data-turn-run="R1"]')).toBeTruthy();
  expect([...container.querySelectorAll("[data-turn-record]")].map(row => row.getAttribute("data-turn-record"))).toEqual([runPhaseKey("R2", "finished")]);
});

test("each instruction in the same job opens its own words, including a reply to a question", async () => {
  const piece = job("1", 1);
  piece.requests.push({ ...piece.requests[0]!, id: "joined", at: at(2), words: "Check the returned work",
    answers: { id: "question", title: "Check again?" } });
  const { container, findByText } = render(page(client(), <TurnFlow work={work([piece])} records={records} named={null} only={null}
    task={task} taskId="T1" turnKey="t" onFollow={none} />));
  const row = container.querySelector('[data-turn-job="1"]')!;
  const instructions = row.querySelectorAll<HTMLButtonElement>('[data-turn-open="request"]');
  expect(instructions).toHaveLength(2);
  fireEvent.click(instructions[0]!);
  expect(await findByText("Whole instruction joined")).toBeTruthy();
  fireEvent.click(instructions[1]!);
  expect(await findByText("Whole instruction 1")).toBeTruthy();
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
  const { getByText } = render(page(client(), <TurnFlow work={work([])} records={rows} named={null} only={null}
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
  const { container } = render(page(client(), <TurnFlow work={work([])} records={rows} named={null} only={null}
    task={task} taskId="T1" turnKey="t" onFollow={none} />));
  const said = (key: string) => container.querySelector(`[data-turn-record="${key}"]`)?.textContent ?? "";
  expect(said("carried")).toContain("reportFeed.row.kind.answer");
  expect(said("carried")).not.toContain("reportFeed.row.kind.request");
  expect(said("asked")).toContain("reportFeed.row.kind.request");
});

test("a turn somebody starts to work in after it was drawn is read, and read again once for another version", async () => {
  const queries = client(), ui = (value: TurnHead) => page(queries, <TurnWork turnKey="t" head={value} records={records} open={null} named={null} setOpen={none} task={task} onFollow={none} />);
  read.work.mockImplementation(async () => work([job("1", 1)], "2"));
  const { container, rerender } = render(ui(head("1", 0)));
  expect(read.work).not.toHaveBeenCalled();
  rerender(ui(head("2", 1)));
  await waitFor(() => expect(container.querySelector("[data-turn-everyone]")).not.toBeNull());
  expect(read.work).toHaveBeenCalledTimes(1);
  // A read again that fails leaves what was read standing.
  read.work.mockRejectedValue(new Error("later"));
  rerender(ui(head("3", 1)));
  await waitFor(() => expect(read.work).toHaveBeenCalledTimes(2));
  expect(container.querySelector("[data-turn-everyone]")).not.toBeNull();
});

test("while its owner has only begun, a turn's work says who and for how long nowhere: the working card does", async () => {
  const queries = client(), begun = { ...work([], "1"), seats: [seat("o", "owner")] };
  const ui = (version: string) => page(queries, <TurnWork turnKey="t" head={{ ...head(version, 1), live: true }} records={records} open={null} named={null} setOpen={none} task={task} onFollow={none} />);
  read.work.mockImplementation(async () => begun);
  const first = render(ui("1"));
  await waitFor(() => expect(first.container.querySelector("[data-turn-work]")?.childElementCount).toBe(0));
  // Come back to while it is still held, it is watched as any other.
  first.unmount();
  const { container, rerender } = render(ui("1"));
  // What can be opened comes as one line, still without who and for how long.
  read.work.mockImplementation(async () => ({ ...begun, version: "2", jobs: [job("1", 1)] }));
  rerender(ui("2"));
  await waitFor(() => expect(container.querySelector("[data-turn-everyone]")).not.toBeNull());
  expect(container.querySelector("[data-turn-seat]")).toBeNull();
});

test("a long list folds to its first rows, keeps whole what stands open in the rest, and its tally counts every row's marks", async () => {
  const back = { code: "fix" as const, cause: "shortfall" as const, aspects: [], note: null, at: null, next: null, by: "asker" as const, origin: "request" as const };
  const adopted = { ...back, code: "adopted" as const, cause: null, origin: "standalone" as const };
  const done = (id: string, of: string, verdict: TurnVerdict | null, next: TurnVerdict["next"] = null): TurnJob => ({ ...job(id, +id), seat: of, report: { run: `R${id}` as never, at: at(+id), receivedAt: at(+id), words: `done ${id}`, more: false, failure: null }, verdicts: verdict ? [{ ...verdict, next }] : [] });
  const members = ["m1", "m2", "m3", "m4", "m5"], set = vi.fn();
  // One sent back and taken in the end, and one taken at once.
  read.work.mockImplementation(async () => ({ ...work([done("1", "m1", back, { end: "adopted", at: at(3), job: "2", later: false, last: { end: "adopted", at: at(3) } } as never), done("2", "m1", adopted), done("3", "m5", adopted)]),
    seats: [seat("o", "owner"), ...members.map(key => seat(key, "member"))] }));
  const queries = client(), ui = (open: string | null) => page(queries, <TurnWork turnKey="t" head={head("1", 6)} records={records} open={open} named={null} setOpen={set} task={task} onFollow={none} />);
  const { container, rerender } = render(ui(null));
  await waitFor(() => expect(container.querySelector("[data-turn-more]")).not.toBeNull());
  const more = () => container.querySelector("[data-turn-more]")!, shown = () => [...container.querySelectorAll("[data-turn-seat]")].filter(each => !each.closest("[inert]")).length;
  expect(shown()).toBe(3);
  expect([...container.querySelectorAll("[data-turn-tally] > span > span:last-child")].map(each => each.textContent)).toEqual(["turns.tally.back", "turns.tally.adopted"]);
  fireEvent.click(more());
  expect(shown()).toBe(6);
  fireEvent.click(more());
  expect(shown()).toBe(3);
  // One of the folded rows, open: the list is whole, and folding it lets that row go. One of the first keeps it folded.
  rerender(ui("m5"));
  expect(shown()).toBe(6);
  fireEvent.click(more());
  expect(set).toHaveBeenCalledWith("t", null);
  rerender(ui("m1"));
  fireEvent.click(more());
  expect(shown()).toBe(3);
  // Closed by its own row, a row of the rest leaves the list as whole as it was read.
  rerender(ui("m5"));
  rerender(ui(null));
  expect(shown()).toBe(6);
});

test("in the card, two people on one seat each say what they were asked, and one that reported is done", async () => {
  const run = (id: string, placementId: string) => ({ id, placementId, taskId: "T1", activity: null }) as never;
  const asked = (id: string, minute: number, runs: string[], report: boolean): TurnJob => ({ ...job(id, minute), placement: `P${runs[0]!.slice(1)}`, runs: runs as never, report: report ? { run: runs[0] as never, at: at(minute + 1), receivedAt: at(minute + 1), words: `done ${id}`, more: false, failure: null } : null });
  read.work.mockImplementation(async () => work([asked("1", 1, ["R1"], false), asked("2", 2, ["R2"], false), asked("3", 3, ["R3"], true)]));
  const runs = [run("R1", "P1"), run("R2", "P2")] as never, turn = { turnKey: "t", head: { ...head("1", 2), live: true }, records, open: null, named: null, setOpen: none, task, onFollow: none };
  const below: never[] = [];
  function Card() {
    const live = useLiveTurn(turn, runs, below);
    return <>{(runs as { id: string }[]).map(each => <LivePerson key={each.id} run={each as never} live={live} name="n" time="t" context={null} words="">whole</LivePerson>)}<LiveRest live={live} /></>;
  }
  const { container } = render(page(client(), <Card />));
  await waitFor(() => expect([...container.querySelectorAll("[data-turn-aim]")].map(each => each.textContent)).toEqual(["do 1", "do 2"]));
  expect([...container.querySelectorAll("li [data-turn-seat]")]).toHaveLength(1);
  expect(container.textContent).toContain("done 3");
  // One opens by itself, with its own work alone.
  fireEvent.click(container.querySelectorAll<HTMLElement>("[data-working-person] > button")[1]!);
  expect([...container.querySelectorAll("[data-working-person]")].map(each => each.querySelector("button")!.getAttribute("aria-expanded"))).toEqual(["false", "true"]);
  expect([...container.querySelectorAll("[data-turn-job]")].map(each => (each as HTMLElement).dataset.turnJob)).toEqual(["2"]);
});

test("in the card, a person keeps what was sent back of them on another model, and stays open when done", async () => {
  const run = (id: string, placementId: string) => ({ id, placementId, taskId: "T1", activity: null }) as never;
  const back = { code: "fix" as const, cause: "shortfall" as const, aspects: [], note: null, at: null, next: null, by: "asker" as const, origin: "request" as const };
  const first = { ...job("1", 1), seat: "other", placement: "P1", report: { run: "R1" as never, at: at(2), receivedAt: at(2), words: "done 1", more: false, failure: null }, verdicts: [back] };
  const second = (done: boolean) => ({ ...job("2", 3), placement: "P1", runs: ["R2"] as never, report: done ? { run: "R2" as never, at: at(5), words: "done 2", more: false, failure: null } : null });
  const value = (done: boolean) => ({ ...work([first, second(done)], done ? "2" : "1"), seats: [seat("o", "owner"), seat("other", "member"), seat("m", "member")] });
  const none_: never[] = [];
  function Card({ done }: { done: boolean }) {
    const runs = useMemo(() => done ? [] : [run("R2", "P1")], [done]);
    const live = useLiveTurn({ turnKey: "t", head: { ...head(done ? "2" : "1", 3), live: true }, records, open: null, named: null, setOpen: none, task, onFollow: none }, runs as never, none_);
    return <>{(runs as { id: string }[]).map(each => <LivePerson key={each.id} run={each as never} live={live} name="n" time="t" context={null} words="">whole</LivePerson>)}<LiveRest live={live} /></>;
  }
  read.work.mockImplementation(async () => value(false));
  const queries = client(), { container, rerender } = render(page(queries, <Card done={false} />));
  await waitFor(() => expect(container.querySelector("[data-turn-outcome]")).not.toBeNull());
  expect(container.querySelectorAll("[data-turn-seat]")).toHaveLength(1);
  fireEvent.click(container.querySelector<HTMLElement>("[data-turn-seat]")!);
  expect([...container.querySelectorAll("[data-turn-job]")].map(each => (each as HTMLElement).dataset.turnJob).sort()).toEqual(["1", "2"]);
  read.work.mockImplementation(async () => value(true));
  rerender(page(queries, <Card done />));
  await waitFor(() => expect(container.textContent).toContain("done 2"));
  expect(container.querySelector("[data-turn-seat]")!.getAttribute("aria-expanded")).toBe("true");
  expect(container.querySelector("[data-turn-outcome]")).not.toBeNull();
  // Closed from inside, it is its own row that closes.
  fireEvent.click(container.querySelector<HTMLElement>('[aria-label="turns.closeSeat"]')!);
  expect(container.querySelector("[data-turn-seat]")!.getAttribute("aria-expanded")).toBe("false");
});

test("in the card, work with nothing said of it yet is held, and a Task below shows its own work", async () => {
  const bare = { ...job("1", 1), placement: "P1", request: null }, child = { ...job("2", 1), seat: "c", asker: "o", report: { run: "R2" as never, at: at(3), receivedAt: at(3), words: "done 2", more: false, failure: null } };
  read.work.mockImplementation(async () => ({ ...work([bare, child]), seats: [seat("o", "owner"), seat("m", "member"), { ...seat("c", "child"), task: "T2" }] }));
  const runs = [{ id: "R1", placementId: "P1", taskId: "T1", activity: null }] as never, below: never[] = [];
  function Card() {
    const live = useLiveTurn({ turnKey: "t", head: { ...head("1", 4), live: true }, records, open: null, named: null, setOpen: none, task, onFollow: none }, runs, below);
    return <LiveRest live={live} />;
  }
  const { container } = render(page(client(), <Card />));
  await waitFor(() => expect(container.textContent).toContain("done 2"));
  fireEvent.click(container.querySelector<HTMLElement>("[data-turn-seat]")!);
  expect([...container.querySelectorAll("[data-turn-job]")].map(each => (each as HTMLElement).dataset.turnJob).sort()).toEqual(["2"]);
});
