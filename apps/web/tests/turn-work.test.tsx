import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { TurnHead, TurnJob, TurnSeat, TurnWork as Work } from "@alpacawork/contract";

const read = vi.hoisted(() => ({ work: vi.fn() }));
vi.mock("@/state/view-store", async original => ({ ...await original<object>(), useNarrow: () => false }));
vi.mock("@/data/queries", async original => ({ ...await original<object>(), useWorkspaceInfo: () => "root" }));
vi.mock("@/data/turns", () => ({ turnResources: {
  work: (...key: string[]) => ({ queryKey: ["turn", ...key], queryFn: read.work, staleTime: Infinity, retry: false }),
  request: () => ({ queryKey: ["request"], queryFn: async () => ({ text: "whole" }) }),
} }));
import { TurnFlow } from "@/features/reader/turns/TurnFlow";
import { TurnWork } from "@/features/reader/turns/TurnWork";
import { LivePerson, LiveRest, useLiveTurn } from "@/features/reader/turns/LiveWork";
import { FeedWords, Today } from "@/features/reader/feed-context";

vi.stubGlobal("IntersectionObserver", undefined);
afterEach(() => { cleanup(); read.work.mockReset(); });
const at = (minute: number) => `2030-01-01T00:${String(minute).padStart(2, "0")}:00.000Z`;
const job = (id: string, minute: number): TurnJob => ({ id, seat: "m", asker: "o", request: { id: `q${id}`, at: at(minute), words: `do ${id}`, more: true, again: null },
  report: null, verdict: null, next: null, runs: [], skills: [], mcp: [], conversation: [], placed: null });
const seat = (key: string, role: TurnSeat["role"]): TurnSeat => ({ key, role, task: "T1", title: null, agent: "a", modelId: "m", effort: null, agents: 1, ms: 0, tokens: null, skills: [], mcp: [], anew: 0, compacted: 0, aim: null });
const work = (jobs: TurnJob[], version = "1"): Work => ({ version, ms: 0, toResult: true, tokens: null, seats: [seat("o", "owner"), seat("m", "member")], jobs, notes: [], working: [], verdict: null, next: null });
const head = (version: string, seats: number): TurnHead => ({ from: at(0), to: null, seats, version, live: false, reasons: [] });
const task = { id: "T1", title: "t", files: [] }, records: [] = [], none = () => undefined;
const t = ((key: string) => key) as never;
const client = () => new QueryClient();
const page = (queries: QueryClient, of: ReactNode) => <QueryClientProvider client={queries}><FeedWords.Provider value={{ reader: t, ui: t, people: t, locale: "en" }}><Today.Provider value={0}>{of}</Today.Provider></FeedWords.Provider></QueryClientProvider>;

test("a row opened stays open and the same when work arrives above it", () => {
  const queries = client(), ui = (value: Work) => page(queries, <TurnFlow work={value} records={records} named={null} only={null} task={task} taskId="T1" turnKey="t" onFollow={none} />);
  const one = job("1", 1), { container, rerender } = render(ui(work([one])));
  const row = container.querySelector('[data-turn-job="1"]')!;
  fireEvent.click(row.querySelector('[data-turn-open="request"]')!);
  rerender(ui(work([one, job("2", 3)])));
  expect(container.querySelector('[data-turn-job="1"]')).toBe(row);
  expect(row.querySelector("[data-turn-whole]")).not.toBeNull();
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

test("in the card, two people on one seat each say what they were asked, and one that reported is done", async () => {
  const run = (id: string, placementId: string) => ({ id, placementId, taskId: "T1", activity: null }) as never;
  const asked = (id: string, minute: number, runs: string[], report: boolean): TurnJob => ({ ...job(id, minute), runs: runs as never, report: report ? { run: runs[0] as never, at: at(minute + 1), words: `done ${id}`, more: false, failure: null } : null });
  read.work.mockImplementation(async () => work([asked("1", 1, ["R1"], false), asked("2", 2, ["R2"], false), asked("3", 3, ["R3"], true)]));
  const people = { runsByTask: new Map([["T1", [run("R1", "P1"), run("R2", "P2"), run("R3", "P3")]]]) } as never;
  const runs = [run("R1", "P1"), run("R2", "P2")] as never, turn = { turnKey: "t", head: { ...head("1", 2), live: true }, records, open: null, named: null, setOpen: none, task, onFollow: none };
  const below: never[] = [];
  function Card() {
    const live = useLiveTurn(turn, runs, below, people);
    return <>{(runs as { id: string }[]).map(each => <LivePerson key={each.id} run={each as never} live={live} name="n" time="t" context={null} words="">whole</LivePerson>)}{live && <LiveRest live={live} ask={null} />}</>;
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
