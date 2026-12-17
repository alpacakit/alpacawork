import { snapshotJson, SERVED } from './conversation-fixture';
import { serverPatch } from './receipt-fixture';
import { setConversationState } from './conversation-fixture';
import { beforeAll, afterEach, expect, onTestFinished, test, vi } from "vitest";
import { Profiler, type ComponentProps } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import { firstReportMedia, reportEvent, reportTone } from "../src/domain/report-events";
import { reasonedTurn } from "../src/domain/lead";
import { ContextPage,ReportFeed } from "../src/features/reader/ReportFeed";
import { TurnReason } from "../src/features/reader/TurnReason";
import { WaitingReportActions } from "../src/features/reader/WaitingReportActions";
import { useDraftStore } from "../src/features/forms/draft-store";
import { answersIn,documentSchema } from "../src/features/coordinator/editor/document";
import { useViewStore } from "../src/state/view-store";
import { useConversation } from "../src/features/coordinator/coordinator";
import { useDialogStore } from "../src/state/dialog-store";
import { Reader } from "../src/features/reader/Reader";
import { useHistoryEvent } from "../src/state/history-event";
import { TaskAbout } from "../src/features/reader/TaskAbout";
import { at,decideItem,dto,historyFixture,indexOf,logEntry,questionFixture,run,screenData,taskFixture,TestWorkspace,tree,userBall,valuesView } from "./fixtures";
import { queryClient } from "../src/data/query-client";
import { receivePatch, resources } from "../src/data/resources";
import { LiveReaderPeopleContext, useLiveReaderPeople } from "../src/data/queries";
import { readIndex, readQuery } from "../src/data/read-model";
import { historyProtection } from "../src/data/history-window";
import { markdownMediumId } from "../src/domain/markdown";
import { turnResources } from "../src/data/turns";
import { historyCursor, type TurnWork } from "@alpacawork/contract";
import { automationInputNote } from "@alpacawork/contract/automation";
/** Where a jump in the column goes: the row it brings into view (the glide itself is scroll-report's). */
const jump = vi.hoisted(() => ({ to: (_target: HTMLElement, _block?: string) => {} }));
/** Steps as the server lists them once the lead's row is opened. */
const listedSteps = (steps: { id: string; tool: string; kind: "command"; text: string; state: "running" | "done" }[]) => ({
  total: steps.length, version: steps.length, complete: true, generation: 1,
  steps: steps.map((step, n) => ({ n, id: step.id, tool: step.tool, kind: step.kind, text: step.text, more: 0, about: null, state: step.state, changed: n + 1 })) });
// Every step of a Run, as the server reads them from its output once the lead's row is opened.
const runSteps = vi.hoisted(() => ({ of: (_run: string): Promise<unknown> => new Promise(() => {}) }));
vi.mock("../src/data/run-steps", () => ({ readRunSteps: (run: string) => runSteps.of(run), readRunStep: () => new Promise(() => {}) }));
vi.mock("../src/features/reader/scroll-report", () => ({
  scrollReport: (target: HTMLElement, block: string, landed?: () => void) => { jump.to(target, block); landed?.(); },
}));

beforeAll(() => startI18n());
afterEach(cleanup);

/** T1's responsible, idle: a report it writes is a card on the column's rail. */
const idle = (id = "P1", taskId = "T1") => ({ id, taskId, agentId: `A${id}`, profileKey: "codex", responsible: true,
  active: true, revision: 1, startedAt: at, endedAt: null, headRunId: null,
  runtime: { displayState: "idle" as const, reason: null, sourceRunIds: [], runningCount: 0, queuedCount: 0,
    since: null } });

/** What a row says of who it was between, as a screen reader hears it, and its kind. */
const said = (row: Element | null) => `${row?.querySelector("[data-row-said]")?.textContent ?? ""} · ${row?.querySelector("[data-row-kind]")?.textContent ?? ""}`;

test("live updates keep an older report mounted while History refreshes", async () => {
  queryClient.clear();
  const value = tree({ tasks: [dto()] });
  const data = screenData(value);
  const index = indexOf(value);
  const key = resources.history(index.root, "T1").queryKey;
  const page = { events: historyFixture([{ id: "Lolder", kind: "comment", title: "Older report" }]), nextBefore: null, live: null };
  let release: ((response: Response) => void) | undefined;
  const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise(resolve => { release = resolve; }));
  const phases: string[] = [];
  render(<TestWorkspace data={data}><Profiler id="reports" onRender={(_id, phase) => phases.push(phase)}>
    <ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} />
  </Profiler></TestWorkspace>);
  act(() => queryClient.setQueryData(key, { pages: [page], pageParams: [null] }));
  const row = await waitFor(() => {
    const found = document.querySelector('[data-report-key="log:T1:Lolder"]');
    expect(found, [...document.querySelectorAll('[data-report-key]')].map(item => item.getAttribute('data-report-key')).join(',')).not.toBeNull();
    return found!;
  });
  const keyed = { upsert: {}, remove: [] };
  act(() => receivePatch(queryClient, { rev: index.rev + 1, generation: index.generation, sourcePv: 1 as never,
    tasks: { upsert: [{ ...index.tasks[0]!, hash: "b".repeat(64) }], remove: [] }, placements: { upsert: [], remove: [] },
    runs: { upsert: [], remove: [] }, home: { upsert: [], remove: [] }, liveTurnStarts: keyed, counts: { closed: keyed, home: keyed, tasks: keyed, children: keyed },
    requiredPv: { view: keyed, files: keyed, history: { upsert: { T1: 1 as never }, remove: [] }, page: keyed, search: keyed }, meta: {} }));
  expect(row.isConnected).toBe(true);
  expect(document.querySelector('[data-report-key="log:T1:Lolder"]')).toBe(row);
  expect(phases.filter(phase => phase === "mount")).toHaveLength(1);
  await waitFor(() => expect(fetcher).toHaveBeenCalled());
  release!(new Response(snapshotJson({ generation: "a", sourcePv: 1, events: page.events, hasOlder: false, live: null, oldestKey: historyCursor(page.events[0]!) })));
  await waitFor(() => expect(queryClient.getQueryState(key)?.fetchStatus).toBe("idle"));
  expect(document.querySelector('[data-report-key="log:T1:Lolder"]')).toBe(row);
  fetcher.mockRestore();
});
function LiveReportFeed(props: ComponentProps<typeof ReportFeed>) {
  return <LiveReaderPeopleContext value={useLiveReaderPeople(props.task.id)}><ReportFeed {...props} /></LiveReaderPeopleContext>;
}

test("the working card hands off to finished work details without a blank paint", async () => {
  queryClient.clear();
  const turnKey = "D1";
  const events = historyFixture([
    { id: "L1", kind: "comment", title: "Earlier report" },
    { id: turnKey, kind: "dialogue", title: "Check the parser", turn: { key: turnKey, part: "ask" } },
  ]);
  const head = { number: 1, from: at, to: null, seats: 1, tokens: null, version: "v1", live: true, reasons: [] };
  const words = "The requested check passed";
  const work: TurnWork = {
    version: head.version, ms: 500, toResult: true, tokens: null, notes: [], working: [], verdicts: [],
    seats: [{ key: "owner", role: "owner", task: "T1", title: null, agent: "codex", modelId: null, effort: null, agents: 1,
      ms: 500, tokens: null, skills: [], mcp: [], anew: 0, compacted: 0, aim: null }],
    jobs: [{ id: "R1", seat: "owner", asker: null, request: null, requests: [],
      report: { run: "R1" as never, at, words, more: false, failure: null }, ending: null,
      verdicts: [], runs: ["R1" as never], skills: [], mcp: [], conversation: [], placed: null }],
  };
  const values = { placements: [workingPlacement("P1")], history: { T1: events } };
  const active = tree({ ...values, runs: [run("R1", { state: "running", endedAt: null })] });
  const base = screenData(active), index = indexOf(active);
  const key = resources.history(index.root, "T1").queryKey;
  const detailKey = turnResources.work(index.root, "T1", turnKey).queryKey;
  const before = { ...base, seed: () => {
    base.seed();
    queryClient.setQueryData(key, { pages: [{ events, nextBefore: null, turns: { [turnKey]: head }, live: { key: turnKey, head, work } }], pageParams: [null] });
  } };
  let reply: ((answer: Response) => void) | undefined;
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(input => String(input).includes("/api/task/history")
    ? new Promise(resolve => { reply = resolve; }) : new Promise(() => {}));
  onTestFinished(() => fetch.mockRestore());
  const afterCard: string[] = [];
  let watching = false;
  const workDetail = () => document.querySelector(`[data-work-row="${turnKey}"] [data-turn-work-head]`);
  const view = (data: typeof base) => <TestWorkspace data={data}><Profiler id="history" onRender={() => {
    if (watching && !document.querySelector("[data-working-row]")) afterCard.push(workDetail() ? "work" : "blank");
  }}><LiveReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></Profiler></TestWorkspace>;
  const { container } = render(view(before));
  const card = container.querySelector("[data-working-row]");
  const report = container.querySelector('[data-report-key="log:T1:L1"]');
  expect(card).not.toBeNull();
  expect(report).not.toBeNull();
  await waitFor(() => expect(queryClient.getQueryState(detailKey)?.fetchStatus).toBe("fetching"));

  const patch = serverPatch(index, [], { view: ["T1"], history: ["T1"] });
  patch.runs.remove = ["R1"];
  watching = true;
  act(() => receivePatch(queryClient, patch));
  await waitFor(() => expect(reply).toBeDefined());
  expect(container.querySelector("[data-working-row]")).toBe(card);
  expect(container.querySelector("[data-working-row] [data-working-person]")).not.toBeNull();

  reply!(new Response(snapshotJson({ generation: index.generation, sourcePv: patch.sourcePv, events,
    turns: { [turnKey]: { ...head, version: "v2", live: false } }, live: null, oldestKey: historyCursor(events.at(-1)!), hasOlder: false })));
  await waitFor(() => expect(container.querySelector("[data-working-row]")).toBeNull());
  expect(afterCard[0]).toBe("work");
  expect(container.querySelector("[data-turn-work-wait]")).toBeNull();
  expect(container.querySelector('[data-report-key="log:T1:L1"]')).toBe(report);
  expect(queryClient.getQueryState(detailKey)).toMatchObject({ fetchStatus: "fetching", data: undefined });
  fireEvent.click(workDetail()!);
  expect(container.querySelector(`[data-work-row="${turnKey}"]`)?.textContent).toContain(words);
});

test("a Run still working shows its latest note while History catches up with a Run that finished", async () => {
  queryClient.clear();
  onTestFinished(() => queryClient.clear());
  const events = historyFixture([{ id: "L1", kind: "comment", title: "Earlier report" }]);
  const values = { placements: [workingPlacement("P1"), workingPlacement("P2")], history: { T1: events } };
  const first = run("R1", { state: "running", endedAt: null });
  const second = run("R2", { placementId: "P2", state: "running", endedAt: null, activity: note("Checking the output") });
  const active = tree({ ...values, runs: [first, second] });
  const before = screenData(active), index = indexOf(active);
  const key = resources.history(index.root, "T1").queryKey;
  let reply: ((answer: Response) => void) | undefined;
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(input => String(input).includes("/api/task/history")
    ? new Promise(resolve => { reply = resolve; }) : new Promise(() => {}));
  onTestFinished(() => fetch.mockRestore());
  const view = (data: typeof before) => <TestWorkspace data={data}>
    <LiveReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} />
  </TestWorkspace>;
  const { container } = render(view(before));
  const firstRow = container.querySelector('[data-working-run="R1"]');
  const secondNote = () => container.querySelector('[data-working-run="R2"] [data-working-note]')?.textContent;
  expect(firstRow).not.toBeNull();
  expect(secondNote()).toBe("Checking the output");

  const patch = serverPatch(index, [], { view: ["T1"], history: ["T1"] });
  patch.runs.remove = ["R1"];
  act(() => receivePatch(queryClient, patch));
  await waitFor(() => expect(reply).toBeDefined());
  const activity = index.runs.find(run => run.id === "R2")!.activity!;
  const next = serverPatch(readIndex(queryClient)!, []);
  next.runs.activity = { R2: { ...activity, note: { at, text: "Found the mismatch" } } };
  act(() => receivePatch(queryClient, next));
  await waitFor(() => expect(secondNote()).toBe("Found the mismatch"));
  expect(container.querySelector('[data-working-run="R1"]')).toBe(firstRow);

  reply!(new Response(snapshotJson({ generation: index.generation, sourcePv: patch.sourcePv,
    events, live: null, oldestKey: historyCursor(events[0]!), hasOlder: false })));
  await waitFor(() => expect(queryClient.getQueryState(key)?.fetchStatus).toBe("idle"));
  await waitFor(() => expect(container.querySelector('[data-working-run="R1"]')).toBeNull());
  expect(secondNote()).toBe("Found the mismatch");
});

/** For one test; the language goes back after it. */
async function inEnglish() {
  const was = i18n.language;
  await i18n.changeLanguage("en");
  onTestFinished(async () => { await i18n.changeLanguage(was); });
}

test("a report keeps its plain title and Markdown description as separate fields", () => {
  const event = historyFixture([{ id: "L1", kind: "comment", title: "## **New view** [ready](plan.md)",
    summary: "A short update.\n![Red box: review point](review.png)" }])[0]!;
  const report = reportEvent(event, () => null);
  expect(report).toMatchObject({ text: event.title, description: event.summary });
  expect(firstReportMedia(report.description!)).toBe("review.png");
});

test("a hold and its restoration say only which state who set; what they recorded opens below", async () => {
  await inEnglish();
  // As History has them: the question, the hold the user set, and the Coordinator taking it up again.
  const data = screenData(tree({ tasks: [dto({ state: "doing" })], history: { T1: historyFixture([
    { id: "Lback", kind: "changed", at: "2026-09-24T09:20:00Z", state: "doing", by: "main", title: "Preview URL", summary: "Now" },
    { id: "Lhold", kind: "changed", at: "2026-09-24T09:10:00Z", state: "held", by: "human", title: "Preview URL", summary: "Later" },
    { id: "Lask", kind: "question", open: true, title: "Preview URL", summary: "Please review" }]) } }));
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  const line = (key: string) => document.querySelector(`[data-report-key="${key}"] [data-row-words]`)?.textContent;
  const name = (key: string) => said(document.querySelector(`[data-report-key="${key}"]`));
  expect([name("log:T1:Lhold"), line("log:T1:Lhold")]).toEqual(["From You to Owner · Change", "Set to On hold"]);
  expect([name("log:T1:Lback"), line("log:T1:Lback")]).toEqual(["From Coordinator to Owner · Change", "Set to In progress"]);
  fireEvent.click(document.querySelector<HTMLElement>('[data-report-key="log:T1:Lhold"] button')!);
  expect(document.querySelector('[data-report-key="log:T1:Lhold"]')?.textContent).toContain("Later");
});

test("a dialogue with the Coordinator is two rows: your words, and right above them its reply, which opens as Markdown", async () => {
  await inEnglish();
  onTestFinished(() => useViewStore.setState(useViewStore.getInitialState()));
  const data = screenData(tree({ tasks: [dto()], history: { T1: historyFixture([{ id: "turn-1", kind: "dialogue",
    title: "Have the fictional catalog cards been checked?", summary: "## Check results\n\n**Sample card** was read." }]) } }));
  useViewStore.setState(useViewStore.getInitialState());
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  const words = document.querySelector<HTMLElement>('[data-report-key="dialogue:T1:turn-1"]')!;
  const reply = document.querySelector<HTMLElement>('[data-reply-of="dialogue:T1:turn-1"]')!;
  // The reply is the Coordinator's row right above your words, and took them up.
  expect(reply.nextElementSibling).toBe(words);
  expect(said(reply)).toBe("From Coordinator to You · Reply");
  expect(said(words)).toBe("From You to Coordinator · Request");
  // Your words go to the Coordinator, its reply to you: neither head names who it went to, and the rail says it.
  expect([...words.querySelectorAll("[data-row-ends] [data-row-end]")].map(end => end.getAttribute("data-row-end"))).toEqual(["you"]);
  // Each row's line is its own party's, your words' all the way down.
  expect(reply.className).toContain("--party-coordinator");
  expect(words.className).toContain("--party-you");
  // With no report yet, the reply is the newest thing written to the task, so it stands open whole; your words stay one line.
  expect(reply.querySelector("button[aria-expanded]")?.getAttribute("aria-expanded")).toBe("true");
  expect(within(reply).getByRole("heading", { name: "Check results" })).toBeTruthy();
  expect(within(reply).getByText("Sample card").tagName).toBe("STRONG");
  expect(reply.textContent).not.toContain("Have the fictional catalog cards been checked?");
  expect(words.querySelector("button[aria-expanded]")?.getAttribute("aria-expanded")).toBe("false");
  expect(words.querySelector("[data-row-words]")?.textContent).toBe("Have the fictional catalog cards been checked?");
  expect(words.textContent).not.toContain("Check results");
  // Folded, the reply's first line is its words; opened, your words are said whole, and the address is the dialogue's.
  fireEvent.click(reply.querySelector("button[aria-expanded]")!);
  await waitFor(() => expect(reply.querySelector("[data-row-words]")?.textContent).toBe("Check results"));
  expect([...reply.querySelectorAll("[data-row-ends] [data-row-end]")].map(end => end.getAttribute("data-row-end"))).toEqual(["coordinator"]);
  expect(useViewStore.getState().event).toBeNull();
  fireEvent.click(words.querySelector("button[aria-expanded]")!);
  await waitFor(() => expect(words.querySelector("[data-row-said-words]")?.textContent).toBe("Have the fictional catalog cards been checked?"));
  expect(useViewStore.getState().event).toBe("dialogue:T1:turn-1");
  expect(reply.querySelector("button[aria-expanded]")?.getAttribute("aria-expanded")).toBe("false");
});

test("what the Coordinator asked for your words is a row above them that reads its own words and leads to the other Task", async () => {
  await inEnglish();
  const followed: string[] = [];
  const turn = (part: "ask" | "covered") => ({ key: "D1", part });
  const data = screenData(tree({ tasks: [dto({ title: "Parent" }), dto({ id: "T2", parentId: "T1", title: "Child" })], history: { T1: historyFixture([
    { id: "R2", kind: "request", taskId: "T2", fromChild: true, at: "2026-09-24T15:00:30Z", by: "main", message: "D1", turn: turn("covered"),
      title: "Skip the read when the field is empty", summary: "Skip the read when the field is empty.\n\nKeep the count at 0." },
    { id: "R1", kind: "request", at: "2026-09-24T15:00:20Z", by: "main", message: "D1", turn: turn("covered"), title: "Show nothing for an empty search",
      summary: "> An empty search shows everything\n\nShow nothing for an empty search." },
    { id: "D1", kind: "dialogue", at: "2026-09-24T15:00:00Z", title: "An empty search shows everything", summary: "I asked both Tasks.", turn: turn("ask") }]) } }));
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={id => followed.push(id)} /></TestWorkspace>);
  const reply = await waitFor(() => document.querySelector<HTMLElement>('li[data-reply-of$=":D1"]')!);
  // No row of its own: the reply to your words tells each request on a slip, the newest first, as the conversation does.
  expect(document.querySelector('[data-report-key$=":R1"], [data-report-key$=":R2"]')).toBeNull();
  const slip = (id: string) => reply.querySelector<HTMLElement>(`[data-row-slips] [data-slip-records$=":${id}"]`)!;
  expect([...reply.querySelectorAll("[data-row-slips] [data-slip-records]")].map(each => each.getAttribute("data-slip-records")!.split(":").at(-1))).toEqual(["R2", "R1"]);
  // The room under the slips is the reply's own, inside its ground, as deep as under a row's words (RECORD_HEAD's 10px
  // and the line's own 2px): as a margin it left the ground, which ended on the slip's edge.
  expect(reply.querySelector("[data-row-slips]")!.className).toContain("pb-3");
  expect(reply.querySelector("[data-row-slips]")!.className).not.toContain("mb-");
  // One to the Task being read names its owner, as its rows do; one to another Task names that Task.
  expect(slip("R1").querySelector("button[aria-expanded]")?.textContent).toBe("Request sent to owner");
  expect(slip("R2").querySelector("button[aria-expanded]")?.textContent).toBe("Request sent to T2");
  // The slip stands with the reply closed, and opens under itself all that was asked; the reply stays as it was.
  const replyOpen = reply.querySelector(":scope > article > [data-record] button[aria-expanded]")?.getAttribute("aria-expanded");
  fireEvent.click(slip("R2").querySelector("button[aria-expanded]")!);
  await waitFor(() => expect(slip("R2").querySelector("[data-disclosure-body]")?.textContent).toContain("Keep the count at 0."));
  expect(reply.querySelector(":scope > article > [data-record] button[aria-expanded]")?.getAttribute("aria-expanded")).toBe(replyOpen);
  // A request to another Task leads there; one asked of this Task has no way there.
  fireEvent.click(slip("R2").querySelector("[data-handoff-open-task]")!);
  expect(followed).toEqual(["T2"]);
  fireEvent.click(slip("R1").querySelector("button[aria-expanded]")!);
  await waitFor(() => expect(slip("R1").querySelector("[data-disclosure-body]")?.textContent).toContain("Show nothing for an empty search."));
  expect(slip("R1").querySelector("[data-handoff-open-task]")).toBeNull();
  // Nothing in History leads to "the work that followed" any more.
  expect(document.querySelector("[data-instruction-work]")).toBeNull();
});

test("what the Coordinator passed on with no reply to tell it yet stands on the reply's slip, whose line names the owner of the Task being read", async () => {
  await inEnglish();
  onTestFinished(() => useViewStore.setState(useViewStore.getInitialState()));
  const turn = (part: "ask" | "covered") => ({ key: "D4", part });
  const data = screenData(tree({ tasks: [dto()], history: { T1: historyFixture([
    { id: "R4", kind: "request", at: "2026-09-24T15:00:20Z", by: "main", message: "D4", turn: turn("covered"), title: "Show nothing for an empty search", summary: "Show nothing for an empty search." },
    { id: "D4", kind: "dialogue", at: "2026-09-24T15:00:00Z", title: "An empty search shows everything", turn: turn("ask") }]) } }));
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  // The reply's row stands before the reply is written: what was passed on is its slip, so nothing moves when it arrives.
  const reply = await waitFor(() => document.querySelector<HTMLElement>('[data-reply-of$=":D4"]')!);
  expect(document.querySelector('[data-report-key$=":R4"]')).toBeNull();
  expect(reply.querySelector("[data-row-slips] [data-slip-records$=':R4'] button[aria-expanded]")?.textContent).toBe("Request sent to owner");
});

test("an address naming what the Coordinator passed on lands on its reply's slip, opened", async () => {
  await inEnglish();
  onTestFinished(() => useViewStore.setState(useViewStore.getInitialState()));
  const turn = (part: "ask" | "covered") => ({ key: "D9", part });
  const history = historyFixture([
    { id: "R9", kind: "request", at: "2026-09-24T15:00:20Z", by: "main", message: "D9", turn: turn("covered"), title: "Show nothing for an empty search", summary: "Show nothing for an empty search." },
    { id: "D9", kind: "dialogue", at: "2026-09-24T15:00:00Z", title: "An empty search shows everything", summary: "I asked the Task.", turn: turn("ask") }]);
  const value = tree({ tasks: [dto()], history: { T1: history } });
  const data = screenData(value);
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  const historyQuery = readQuery(queryClient, resources.history(value.root, "T1").queryKey)!;
  const slip = await waitFor(() => document.querySelector<HTMLElement>('li[data-reply-of$=":D9"] [data-slip-records$=":R9"]')!);
  expect(slip.querySelector("button[aria-expanded]")?.getAttribute("aria-expanded")).toBe("false");
  const address = slip.getAttribute("data-slip-records");
  // Closed, it is no place of its own; the address of what it tells lands on it all the same.
  expect(slip.getAttribute("data-folded-report")).toBeNull();
  act(() => useViewStore.getState().setEvent(address));
  await waitFor(() => expect(slip.querySelector("button[aria-expanded]")?.getAttribute("aria-expanded")).toBe("true"));
  expect(slip.getAttribute("data-folded-report")).toBe(address);
  // Even after the URL moves off the address, the opened slip still keeps its records in the History window.
  act(() => useViewStore.getState().setEvent(null));
  expect(historyProtection(historyQuery)).toEqual({ kind: "through", cursor: historyCursor(history[0]!) });
  act(() => useViewStore.getState().setEvent(address));
  // What was told can be copied, as its row could be.
  expect(slip.querySelector("[data-disclosure-body] button[aria-label]")).not.toBeNull();
  // Closed by hand, the same address named again opens it again.
  fireEvent.click(slip.querySelector("button[aria-expanded]")!);
  await waitFor(() => expect(slip.querySelector("button[aria-expanded]")?.getAttribute("aria-expanded")).toBe("false"));
  expect(useViewStore.getState().event).toBeNull();
  expect(historyProtection(historyQuery)).toBeUndefined();
  act(() => useViewStore.getState().setEvent(address));
  await waitFor(() => expect(slip.querySelector("button[aria-expanded]")?.getAttribute("aria-expanded")).toBe("true"));
});

test("the same request passed on of two of your messages is told on each reply; a repeat's address opens its slip, and closing it leaves the address", async () => {
  await inEnglish();
  onTestFinished(() => useViewStore.setState(useViewStore.getInitialState()));
  const turn = (key: string, part: "ask" | "covered") => ({ key, part });
  const ask = { title: "Show nothing for an empty search", summary: "Show nothing for an empty search." };
  const data = screenData(tree({ tasks: [dto()], history: { T1: historyFixture([
    // The requests stand one after another, both messages said before them: only what they were passed on of tells them apart.
    { id: "R7", kind: "request", at: "2026-09-24T15:00:40Z", by: "main", message: "D7", turn: turn("D7", "covered"), ...ask },
    { id: "R6", kind: "request", at: "2026-09-24T15:00:30Z", by: "main", message: "D7", turn: turn("D7", "covered"), ...ask },
    { id: "R5", kind: "request", at: "2026-09-24T15:00:20Z", by: "main", message: "D5", turn: turn("D5", "covered"), ...ask },
    { id: "D7", kind: "dialogue", at: "2026-09-24T15:00:10Z", title: "Still everything", summary: "I asked again.", turn: turn("D7", "ask") },
    { id: "D5", kind: "dialogue", at: "2026-09-24T15:00:00Z", title: "An empty search shows everything", summary: "I asked the Task.", turn: turn("D5", "ask") }]) } }));
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  const slip = (id: string) => document.querySelector<HTMLElement>(`li[data-reply-of$=":${id}"] [data-slip-records]`);
  await waitFor(() => expect(slip("D5")).not.toBeNull());
  // Each reply tells what it passed on; a repeat within one message is told on the same slip.
  const records = (id: string) => slip(id)!.dataset.slipRecords!.split(" ").map(key => key.replace(/^.*:/, ""));
  expect(records("D5")).toEqual(["R5"]);
  expect(records("D7")).toEqual(["R7", "R6"]);
  const press = () => slip("D7")!.querySelector<HTMLElement>("button[aria-expanded]")!;
  const address = slip("D7")!.dataset.slipRecords!.split(" ")[1]!;
  act(() => useViewStore.getState().setEvent(address));
  await waitFor(() => expect(press().getAttribute("aria-expanded")).toBe("true"));
  fireEvent.click(press());
  await waitFor(() => expect(press().getAttribute("aria-expanded")).toBe("false"));
  expect(useViewStore.getState().event).toBeNull();
});

test("a turn's work is the owner's row under its report, folded; it opens for an address into it", async () => {
  await inEnglish();
  onTestFinished(() => useViewStore.setState(useViewStore.getInitialState()));
  const turn = (part: "ask" | "covered" | "work" | "result") => ({ key: "D1", part });
  const events = historyFixture([
    { id: "E1", kind: "report", at: "2026-09-24T15:09:00Z", title: "Empty searches show nothing", summary: "Done.", turn: turn("result") },
    { id: "W1", kind: "comment", at: "2026-09-24T15:05:00Z", title: "Reading the search code", turn: turn("work") },
    { id: "R1", kind: "request", at: "2026-09-24T15:00:20Z", by: "main", message: "D1", turn: turn("covered"), title: "Show nothing for an empty search", summary: "Show nothing for an empty search." },
    { id: "D1", kind: "dialogue", at: "2026-09-24T15:00:00Z", title: "An empty search shows everything", summary: "I asked the Task.", turn: turn("ask") }]);
  const head = { number: 1, from: "2026-09-24T15:00:00Z", to: null, seats: 1, tokens: null, version: "1", live: false, reasons: [] };
  const seat = { key: "o", role: "owner", task: "T1", title: null, agent: "claude", modelId: null, effort: null, agents: 1, ms: 1000, tokens: null, skills: [], mcp: [], anew: 0, compacted: 0, aim: null };
  const work = { version: "1", ms: 1000, toResult: true, tokens: null, seats: [seat], jobs: [], notes: [], working: [], verdicts: [] };
  const show = (event: string | null) => {
    cleanup();
    act(() => useViewStore.getState().setEvent(event));
    const base = screenData(tree({ tasks: [dto()], placements: [idle()], runs: [run("R9", { modelId: "opus", effort: "high" })] }));
    const data = { ...base, seed: () => { base.seed();
      queryClient.setQueryData(resources.history(base.info.root, "T1").queryKey, { pages: [{ events, nextBefore: null, live: null, turns: { D1: head } }], pageParams: [null] });
      queryClient.setQueryData(turnResources.work(base.info.root, "T1", "D1").queryKey, { work } as never); } };
    render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
    return () => document.querySelector<HTMLElement>('[data-turn-work="D1"]');
  };
  // The owner's row between the reply that passed your words on and the report it produced, folded.
  let box = show(null);
  await waitFor(() => expect(box()?.getAttribute("data-turn-work-shown")).toBe("false"));
  const row = box()!.closest<HTMLElement>("li[data-work-row]")!;
  expect(box()!.closest("[data-report-key]")).toBeNull();
  expect(row.previousElementSibling?.getAttribute("data-report-key")).toBe("log:T1:E1");
  expect(row.nextElementSibling?.getAttribute("data-reply-of")).toBe("dialogue:T1:D1");
  expect(said(row)).toBe("Owner opus(high): · Work");
  expect(row.querySelector("[data-rail-time] time")?.getAttribute("dateTime")).toBe("2026-09-24T15:00:20Z");
  // Its head names the owner's model folded and open alike: what it opens names each seat's model too, but the head
  // never drops it.
  const headModel = () => box()?.closest("li[data-work-row]")?.querySelector("[data-row-name] [data-row-end] [data-row-agent]")?.textContent ?? null;
  expect(headModel()).toBe("opus(high)");
  // Folded, a press anywhere on the work's row opens it, so pointed at anywhere its box's head lights, as it does
  // pointed at open: no ground of the row's own half behind the box, no layer. Its box keeps its own ground.
  const workRecord = row.querySelector<HTMLElement>("[data-record]")!;
  expect(workRecord.dataset.opens).toBe("true");
  expect(workRecord.className).toContain("group/work");
  expect(row.querySelector("[data-turn-work-head]")?.className).toContain("group-data-opens/work:group-hover/work:bg-(--card-hover)");
  expect(workRecord.className).not.toContain("bg-row-pointed");
  expect(box()!.className).not.toContain("bg-transparent");
  expect(workRecord.className).not.toMatch(/isolate|z-1|\[&_/);
  expect(document.querySelector("[data-row-ground]")).toBeNull();
  // Its work's box ends where the ground does (no margin of its own at the sides or under it), on a ground that is not
  // see-through (--work-frame, opaque in either theme).
  expect(box()!.className).not.toMatch(/(^| )m[bx]-/);
  expect(box()!.className).toContain("bg-work-frame");
  // The work took up the reply, as the request it passed on, and the report the work; the reply does not name them.
  const instruction = row.nextElementSibling!;
  expect([...instruction.querySelectorAll("[data-row-ends] [data-row-end]")].map(end => end.getAttribute("data-row-end"))).toEqual(["coordinator"]);
  // The report, standing open, goes to you as a report does: its head names only the owner, as it does closed.
  const report = row.previousElementSibling!;
  expect(report.querySelector("button[aria-expanded]")?.getAttribute("aria-expanded")).toBe("true");
  expect([...report.querySelectorAll("button[aria-expanded] [data-row-ends] [data-row-end]")].map(end => end.getAttribute("data-row-end"))).toEqual(["self"]);
  // Open, the reply's head still names who it came from, where it did closed, nothing under the head says it a second
  // time, and no way leads to the work from it.
  fireEvent.click(instruction.querySelector("button[aria-expanded]")!);
  expect([...instruction.querySelectorAll("button[aria-expanded] [data-row-ends] [data-row-end]")].map(end => end.getAttribute("data-row-end"))).toEqual(["coordinator"]);
  expect(instruction.querySelectorAll("[data-row-end]")).toHaveLength(1);
  expect(document.querySelector("[data-row-parties], [data-instruction-work]")).toBeNull();
  // An address of a record of the work opens it too.
  box = show("log:T1:W1");
  await waitFor(() => expect(box()?.getAttribute("data-turn-work-shown")).toBe("true"));
  expect(headModel()).toBe("opus(high)");
  // Open, the row keeps its ground when pointed at: what is in it is read, not pressed.
  expect(box()!.closest("[data-record]")!.hasAttribute("data-opens")).toBe(false);
  // A press on the row's head words, not only on the box's head line, opens it.
  box = show(null);
  await waitFor(() => expect(box()?.getAttribute("data-turn-work-shown")).toBe("false"));
  fireEvent.click(box()!.closest("li[data-work-row]")!.querySelector("[data-row-kind]")!);
  await waitFor(() => expect(box()?.getAttribute("data-turn-work-shown")).toBe("true"));
});

test("report disclosures use the shared composited fold wrapper and arrow transition on the base motion step", () => {
  // The Coordinator's answer to a question, quoting the user: the newest words written, so it stands open.
  const data = screenData(tree({ tasks: [dto()], history: { T1: historyFixture([{ id: "Lmotion", kind: "answer", by: "main",
    title: "Motion report", summary: "An expanding body" }]) } }));
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  const row = document.querySelector('[data-report-key="log:T1:Lmotion"]')!;
  const body = row.querySelector<HTMLElement>("[data-disclosure-body]")!;
  const button = row.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
  const arrow = button.querySelector("[data-icon='down']")!;
  expect(body.className).not.toContain("transition-[height]");
  expect(body.querySelector("[data-disclosure-clip]")).not.toBeNull();
  expect(arrow.getAttribute("class")).toContain("duration-(--motion-base)");
  // The newest thing you wrote stands open while no report has come; fold it to see it open again.
  fireEvent.click(button);
  expect(body.getAttribute("data-open")).toBe("false");
  expect(body.hasAttribute("inert")).toBe(true);
  fireEvent.click(button);
  expect(body.getAttribute("data-open")).toBe("true");
  expect(body.hasAttribute("inert")).toBe(false);
  expect(arrow.getAttribute("class")).toContain("rotate-180");
});

test("jumping to an older report scrolls after the open card has finished shrinking", () => {
  const data = screenData(tree({ tasks: [dto()], placements: [idle()], history: { T1: historyFixture([
    { id: "Lnew", kind: "review", at: "2026-10-10T11:00:00Z", state: "waiting", title: "Newest report", summary: "A long body" },
    { id: "Lold", kind: "comment", at: "2026-10-10T10:00:00Z", title: "Older report", summary: "Older body" }]) } }));
  useHistoryEvent.getState().pick("", null);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const frame = vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => { callback(0); return 1; });
  const scroll = vi.fn();
  jump.to = scroll;
  try {
    render(<TestWorkspace data={data}><div data-reader-content><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></div></TestWorkspace>);
    expect(document.querySelector('[data-report-key="log:T1:Lnew"] button[aria-expanded]')?.getAttribute("aria-expanded")).toBe("true");
    act(() => useHistoryEvent.getState().pick("T1", "log:T1:Lold"));
    act(() => vi.advanceTimersByTime(199));
    expect(scroll).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(scroll).toHaveBeenCalledOnce();
  } finally {
    jump.to = () => {};
    frame.mockRestore();
    vi.useRealTimers();
    useHistoryEvent.getState().pick("", null);
  }
});

test("a new report that is the user's turn, arriving while the column is read below its top and History is still reading, is brought to its heading", async () => {
  const asked = { id: "Lask", kind: "question" as const, open: false, at: "2026-10-10T10:00:00Z", title: "Which font?", summary: "A or B" };
  const reported = { id: "Lreport", kind: "review" as const, at: "2026-10-10T11:00:00Z", state: "waiting" as const, title: "Done", summary: "A long body" };
  const feed = (events: Parameters<typeof historyFixture>[0], ball: ReturnType<typeof userBall> | null) => {
    const data = screenData(tree({ tasks: [taskFixture({ state: ball ? "waiting" : "doing", ball })], placements: [idle()], history: { T1: historyFixture(events) } }));
    return <TestWorkspace data={data}><div data-reader-content ref={area => { if (area) Object.defineProperty(area, "scrollTop", { value: 400, configurable: true }); }}>
      <ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></div></TestWorkspace>;
  };
  const scroll = vi.fn();
  jump.to = scroll;
  // History is read again and that read never ends: what the feed draws meanwhile is what it holds.
  const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise(() => {}));
  try {
    const view = render(feed([asked], null));
    await waitFor(() => expect(document.querySelector('[data-report-key="log:T1:Lask"]')).not.toBeNull());
    act(() => { void queryClient.invalidateQueries({ queryKey: ["task-history"] }); });
    view.rerender(feed([reported, asked], userBall("review", "Lreport", at)));
    // The column goes to the start of the report's row: its heading, at the top of what is read.
    await waitFor(() => expect(scroll).toHaveBeenCalledWith(document.querySelector('li[data-report-key="log:T1:Lreport"]'), "start"));
  } finally {
    jump.to = () => {};
    fetcher.mockRestore();
  }
});

test("a collapsed report thumbnail uses the same image path rule as the description", () => {
  expect(firstReportMedia("![Image](my image.png)")).toBe("my image.png");
  expect(firstReportMedia("```\n![Hidden](missing.png)\n```\n![Image](my image.png)")).toBe("my image.png");
  expect(firstReportMedia("`![Hidden](missing.png)` ![Image](my image.png)")).toBe("my image.png");
  expect(firstReportMedia("# ![Heading image](heading.png)\n| ![Table image](table.png) |")).toBe("heading.png");
});

test("a child's end of work in its parent's History is a marked card with its own task ID", () => {
  const child = historyFixture([{ id: "L2", kind: "report", taskId: "T2", fromChild: true, at: "2026-10-10T13:00:00Z",
    state: "done", title: "New child report", summary: "![Check point](image.png)" }])[0]!;
  expect(reportEvent(child, () => null)).toEqual(expect.objectContaining({ key: "log:T2:L2", kind: "report", sourceTaskId: "T2",
    mark: { kind: "report", tone: "done" } }));
});

test("a child's urgent report says Urgent beside whose it is, as its parent's column draws it; a child's review does not", async () => {
  await inEnglish();
  const data = screenData(tree({ tasks: [dto({ title: "Parent" }), dto({ id: "T2", parentId: "T1", title: "Child" })], history: { T1: historyFixture([
    { id: "L3", kind: "urgent", taskId: "T2", fromChild: true, at: "2026-10-10T13:00:00Z", title: "Production is down", summary: "Please check now" },
    { id: "L2", kind: "review", taskId: "T2", fromChild: true, at: "2026-10-10T12:00:00Z", state: "waiting", title: "Please review" }]) } }));
  const follow = vi.fn();
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={follow} /></TestWorkspace>);
  const urgent = document.querySelector<HTMLElement>('[data-report-key="log:T2:L3"]')!;
  expect(urgent.querySelector("[data-row-kind]")?.textContent).toBe("Urgent");
  expect(urgent.textContent).toContain("Production is down");
  const whose = urgent.querySelector<HTMLElement>("article [data-disclosure-body] button")!;
  expect(whose.textContent).toContain("T2");
  fireEvent.click(whose);
  expect(follow).toHaveBeenCalledWith("T2");
  expect(document.querySelector('[data-report-key="log:T2:L2"]')).not.toBeNull();
  expect(document.querySelector('[data-report-key="log:T2:L2"] [data-urgent]')).toBeNull();
});

test("a child's report image resolves against the child's Task and opens the modal", async () => {
  const child = dto({ id: "T2", parentId: "T1", state: "waiting", files: [{ name: "child image.png", size: 8, revision: "rev1", at }] });
  const data = screenData(tree({ tasks: [dto(), child], placements: [idle("P2", "T2")], history: { T1: historyFixture([{ id: "L2",
    kind: "review", taskId: "T2", fromChild: true, state: "waiting", title: "Child report", summary: "![Child image](child image.png)" }]) } }));
  useViewStore.setState({ ...useViewStore.getInitialState() });
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  const image = await waitFor(() => screen.getByRole("img", { name: "Child image" }));
  expect(image.getAttribute("src")).toContain("T2");
  fireEvent.click(image.closest("button")!);
  expect(await screen.findByRole("dialog", { name: "Child image" })).toBeTruthy();
});

test("the report column gallery includes child images in visible order", async () => {
  const parent = dto({ files: [
    { name: "parent.png", size: 8, revision: "p", at },
    { name: "parent.png", size: 8, revision: "later-duplicate", at },
    { name: "plain.txt", size: 8, revision: "text", at },
  ] });
  const child = dto({ id: "T2", parentId: "T1", state: "done", files: [{ name: "child.png", size: 8, revision: "c", at }] });
  // The parent's History: its own comment, and its child's end of work (a child's comment is read in the child's own).
  const data = screenData(tree({ tasks: [parent, child], placements: [idle("P1", "T1"), idle("P2", "T2")], history: { T1: historyFixture([
    { id: "Lc", kind: "report", taskId: "T2", fromChild: true, at: "2026-10-10T13:00:00Z", state: "done", title: "Child report", summary: "![Child image](child.png)" },
    { id: "Lp", kind: "comment", at: "2026-10-10T12:00:00Z", title: "Parent report", summary: "![Parent image](parent.png) ![Missing](missing.png) ![Text](plain.txt)" }]) } }));
  useViewStore.setState({ ...useViewStore.getInitialState() });
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  const childRow = document.querySelector<HTMLElement>('[data-report-key="log:T2:Lc"]')!;
  expect(childRow).toBeTruthy();
  const disclosure = childRow.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
  if (disclosure.getAttribute("aria-expanded") === "false") fireEvent.click(disclosure);
  const childImage = await waitFor(() => within(childRow).getByRole("button", { name: "Child image" }));
  fireEvent.click(childImage);
  expect(await screen.findByText("1 of 2")).toBeTruthy();
  expect(screen.getByRole("dialog", { name: "Child image" }).querySelector("[data-image-slider-large]")?.getAttribute("src")).toContain("T2");
  fireEvent.click(screen.getByRole("button", { name: /Next image/ }));
  expect(screen.getByText("2 of 2")).toBeTruthy();
  const parentSrc = screen.getByRole("dialog", { name: "Parent image" }).querySelector("[data-image-slider-large]")?.getAttribute("src");
  expect(parentSrc).toContain("T1");
  // Duplicate names still select the first revision; missing and non-media files add no gallery entries.
  expect(parentSrc).toContain("&v=p");
  expect(parentSrc).not.toContain("later-duplicate");
});

test("the oldest of 51 reports remains in the report column", async () => {
  const logs = Array.from({ length: 51 }, (_, at) => logEntry({ id: `L${at + 1}`, kind: "reported",
    at: new Date(Date.UTC(2026, 9, 1, 0, at)).toISOString(), title: at === 0 ? "Oldest report" : `Report ${at + 1}`,
    actor: { kind: "placement", placementId: "P1" } }));
  const data = screenData(tree({ tasks: [dto({ log: logs })],
    history: { T1: historyFixture(logs.map(log => ({ id: log.id, kind: "comment" as const, at: log.at, title: log.title! })).reverse()) } }));
  // The opened view holds only its newest records; the column is History's.
  const task = { ...data.tasks[0]!, logs: logs.slice(-50) };
  render(<TestWorkspace data={data}><ReportFeed task={task} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  // The rows below the first screen are drawn right after it.
  expect(await screen.findByText(/Oldest report/)).toBeTruthy();
  expect(document.querySelectorAll("[data-report-key]")).toHaveLength(51);
  expect(screen.queryByRole("button", { name: /All records/i })).toBeNull();
});


test("each instruction opens its complete Markdown in the report column without a duplicate request section", async () => {
  await inEnglish();
  // Opening a row remembers it as the shown event; later tests start with nothing open.
  onTestFinished(() => useViewStore.setState(useViewStore.getInitialState()));
  // A message from the chat box is often one long paragraph, so its first line is all of it.
  const paragraph = "Here is a fictional catalog idea." + "Could each imaginary plant have a picture?".repeat(8);
  // History's rows of the instructions sent to T1's responsible (a send-back among them) and of a dialogue about T1.
  const data = screenData(tree({ tasks: [dto()], history: { T1: historyFixture([
    { id: "D1", kind: "dialogue", at: "2026-09-24T13:00:00Z", title: "Observations on the sample catalog", summary: "Details" },
    { id: "Q5", kind: "request", at: "2026-09-24T12:30:00Z", by: "human", title: paragraph, summary: paragraph },
    { id: "Q3", kind: "request", at: "2026-09-24T11:00:00Z", by: "human", title: "Sent back", summary: "# Sent back\n\n**Full send-back text**" },
    { id: "Q2", kind: "request", at: "2026-09-24T10:00:00Z", by: "human", title: "Later instruction", summary: "# Later instruction\n\n**Full later text**" },
    { id: "Q1", kind: "request", by: "human", title: "First instruction", summary: "# First instruction\n\n**Full first text**" }]) } }));
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  const long = document.querySelector('[data-report-key="request:Q5"]')! as HTMLElement;
  const longHead = long.querySelector("[data-row-words]")!;
  expect(longHead.textContent).toBe(paragraph);
  expect(longHead.className).toContain("line-clamp-2");
  fireEvent.click(long.querySelector("button[aria-expanded]")!);
  // The first line is the body's: open, it is said once. Its words fold away as the body opens, hidden from reading.
  expect(long.querySelector("[data-row-said-lines]:not([aria-hidden=true])")).toBeNull();
  await waitFor(() => expect(long.querySelector("[data-row-said-lines]")).toBeNull());
  expect(said(long)).toBe("From You to Owner · Request");
  expect(within(long).getByText(paragraph)).toBeTruthy();
  for (const [id, line, text] of [["Q1", "First instruction", "Full first text"], ["Q2", "Later instruction", "Full later text"],
    ["Q3", "Sent back", "Full send-back text"]] as const) {
    const row = document.querySelector(`[data-report-key="request:${id}"]`)! as HTMLElement;
    const head = row.querySelector("[data-row-words]")!;
    expect(row.querySelector("button[aria-expanded]")?.getAttribute("aria-expanded")).toBe("false");
    // Closed, an instruction is up to two lines, as every row is.
    expect(head.textContent).toBe(line);
    expect(head.className).toContain("line-clamp-2");
    fireEvent.click(row.querySelector("button[aria-expanded]")!);
    expect(row.querySelector("button[aria-expanded]")?.getAttribute("aria-expanded")).toBe("true");
    expect(within(row).getByText(text).tagName).toBe("STRONG");
    // Open, the body says it once: the row names only who sent it, its words hidden from reading as they fold away.
    expect(row.querySelector("[data-row-said-lines]:not([aria-hidden=true])")).toBeNull();
    await waitFor(() => expect(row.querySelector("[data-row-said-lines]")).toBeNull());
    expect(said(row)).toBe("From You to Owner · Request");
  }
  // The dialogue is the newest thing written and no report has come, so its reply stands open; your words under it are up to two lines.
  const dialogue = document.querySelector<HTMLElement>('[data-report-key="dialogue:T1:D1"]')!;
  expect(document.querySelector('[data-reply-of="dialogue:T1:D1"] button[aria-expanded]')?.getAttribute("aria-expanded")).toBe("true");
  expect(dialogue.querySelector("button[aria-expanded]")?.getAttribute("aria-expanded")).toBe("false");
  expect(dialogue.querySelector("[data-row-words]")?.className).toContain("line-clamp-2");
  // Your words stand in ink at rest already, so a glance down the column follows what you said.
  expect(dialogue.querySelector("[data-row-words]")?.className).toMatch(/(^| )text-ink( |$)/);
  expect(document.querySelector("[data-report-start]")).toBeNull();
  expect(document.querySelector("[data-all-records]")).toBeNull();
});

test("the same report in a row is one row that counts them and reads the older on opening; another body keeps its row", async () => {
  await inEnglish();
  onTestFinished(() => useViewStore.setState(useViewStore.getInitialState()));
  const repeat = (id: string, minute: number, summary: string) => ({ id, kind: "comment" as const, at: `2026-09-24T09:0${minute}:00Z`, state: "doing" as const, title: "Progress so far", summary });
  const data = screenData(tree({ tasks: [dto()], history: { T1: historyFixture([
    repeat("L4", 4, "Same body"), repeat("L3", 3, "Same body"), repeat("L2", 2, "Same body"), repeat("L1", 1, "Another body")]) } }));
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  expect([...document.querySelectorAll("[data-report-key]")].map(row => row.getAttribute("data-report-key"))).toEqual(["log:T1:L4", "log:T1:L1"]);
  const row = document.querySelector<HTMLElement>('[data-report-key="log:T1:L4"]')!;
  expect(row.querySelector("[data-row-times]")?.textContent).toBe("×3");
  fireEvent.click(within(row).getByRole("button", { name: "Show 2 earlier" }));
  expect([...row.querySelectorAll("[data-folded-report]")].map(each => each.getAttribute("data-folded-report"))).toEqual(["log:T1:L3", "log:T1:L2"]);
  expect(within(row).getAllByText("Same body")).toHaveLength(3);
  const other = document.querySelector<HTMLElement>('[data-report-key="log:T1:L1"]')!;
  expect(other.querySelector("[data-row-words]")?.textContent).toBe("Same title as above, different content");
  fireEvent.click(other.querySelector("button[aria-expanded]")!);
  expect(within(other).getByText("Progress so far")).toBeTruthy();
  expect(within(other).getByText("Another body")).toBeTruthy();
  // A row's words keep their ink while the pointer passes over it or it is lit: its time, whose it is, what it says.
  // Opening another row leaves this one open, so it is folded first.
  fireEvent.click(row.querySelector("button[aria-expanded]")!);
  for (const part of ["[data-rail-time]", "[data-row-name]", "[data-row-words]"])
    expect(document.querySelector<HTMLElement>(`[data-report-key="log:T1:L4"] ${part}`)!.className).not.toMatch(/group-(hover|data-lit)\/row:text-/);
});

test("the same words to someone else or with another note keep a row each, each opening its own note", async () => {
  await inEnglish();
  const asked = (id: string, minute: number, extra: object) => ({ id, kind: "request" as const, at: `2026-09-24T09:0${minute}:00Z`, by: "human" as const, title: "Fix the colour", summary: "Fix the colour", ...extra });
  const data = screenData(tree({ tasks: [dto()], history: { T1: historyFixture([
    asked("Q3", 3, { note: { title: "Make it red", description: "Red, please" } }), asked("Q2", 2, { note: { title: "Make it blue", description: "Blue, please" } }),
    asked("Q1", 1, { recipient: { role: "member", profileKey: "codex" } }), asked("Q0", 0, { recipient: { role: "owner", profileKey: "claude" } })]) } }));
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  expect([...document.querySelectorAll("[data-report-key]")].map(row => row.getAttribute("data-report-key"))).toEqual(["request:Q3", "request:Q2", "request:Q1", "request:Q0"]);
  expect(said(document.querySelector('[data-report-key="request:Q1"]'))).toBe("From You to Member · Request");
  const older = document.querySelector<HTMLElement>('[data-report-key="request:Q2"]')!;
  fireEvent.click(older.querySelector("button[aria-expanded]")!);
  expect(within(older).getByText("Blue, please")).toBeTruthy();
});

test("a send-back with no body keeps its one-line title when it is the shown event", async () => {
  await inEnglish();
  onTestFinished(() => useViewStore.setState(useViewStore.getInitialState()));
  const data = screenData(tree({ tasks: [dto()], history: { T1: historyFixture([{ id: "Lback", kind: "request",
    at: "2026-09-24T12:00:00Z", by: "human", title: "Restore the sample caption" }]) } }));
  useViewStore.getState().setEvent("request:Lback");
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  // Every row opens: the shown event opens it, its title once in its head, which still says who sent it.
  const row = document.querySelector<HTMLElement>('[data-report-key="request:Lback"]')!;
  expect(row.querySelector("button[aria-expanded]")?.getAttribute("aria-expanded")).toBe("true");
  expect([...row.querySelectorAll("[data-row-words]")].map(each => each.textContent)).toEqual(["Restore the sample caption"]);
  expect(row.querySelector("button[aria-expanded] [data-row-ends]")?.textContent).toContain("You");
});

/**
 * Who sent a row, as recorded (you on the screen, or the Coordinator through the command), with its first line:
 * instructions and send-backs, the Coordinator's confirmation and answer, and a dialogue with it.
 */
function senderRows() {
  const data = screenData(tree({ tasks: [dto()], history: { T1: historyFixture([
    { id: "L9", kind: "answer", at: "2026-09-24T16:00:00Z", by: "main", title: "1-Option1" },
    { id: "D8", kind: "dialogue", at: "2026-09-24T15:00:00Z", title: "Review results for the fictional catalog" },
    { id: "L6", kind: "confirm", at: "2026-09-24T13:00:00Z", by: "main", state: "done" },
    { id: "L5", kind: "request", at: "2026-09-24T12:30:00Z", by: "main", title: "Restore the sample caption", summary: "Restore the sample caption" },
    { id: "Q4", kind: "request", at: "2026-09-24T12:00:00Z", by: "main", title: "Finish the sample illustration", summary: "Finish the sample illustration\n\nReason" },
    { id: "Q3", kind: "request", at: "2026-09-24T11:00:00Z", by: "main", title: "Include the sample card", summary: "Include the sample card" },
    { id: "Q2", kind: "request", at: "2026-09-24T10:00:00Z", by: "human", title: "Fix the mark position", summary: "\n## Fix the mark position\n\nReason" },
    { id: "Q1", kind: "request", at: "2026-09-24T09:00:00Z", by: "human", title: "First instruction", summary: "# First instruction\n\nBody" }]) } }));
  const view = render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  const words = Object.fromEntries([...document.querySelectorAll("[data-report-key]")]
    .map(row => [row.getAttribute("data-report-key"), `${said(row)} ${row.querySelector("[data-row-words]")?.textContent ?? ""}`]));
  // The rows themselves start the column; no "no reports yet" note stands above them.
  const note = document.querySelector("[data-report-feed] > [data-message]");
  const floor = document.querySelectorAll("[data-task-row], [data-files-row]").length;
  view.unmount();
  expect(note).toBeNull();
  // The column ends with its oldest instruction: the task itself is Context, under the title.
  expect(floor).toBe(0);
  return words;
}

test("review instructions use the same row label as other instructions, with their sender named", async () => {
  await inEnglish();
  expect(senderRows()).toEqual({
    "request:Q1": "From You to Owner · Request First instruction",
    "request:Q2": "From You to Owner · Request Fix the mark position",
    "request:Q3": "From Coordinator to Owner · Request Include the sample card",
    "request:Q4": "From Coordinator to Owner · Request Finish the sample illustration",
    // The newest instruction stands open: its body says its words.
    "request:L5": "From Coordinator to Owner · Request ",
    "log:T1:L6": "From Coordinator to Owner · Review Set to Done",
    "dialogue:T1:D8": "From You to Coordinator · Request Review results for the fictional catalog",
    "log:T1:L9": "From Coordinator to Owner · Answer Option1",
  });

});

test("your words to the Coordinator open like any row whose words are its body, and read whole", async () => {
  await inEnglish();
  onTestFinished(() => useViewStore.setState(useViewStore.getInitialState()));
  const words = "Can the failure notice be read aloud?\nIt should also cover the card company's reason.";
  const data = screenData(tree({ tasks: [dto()], history: { T1: historyFixture([
    { id: "D9", kind: "dialogue", at: "2026-09-24T15:00:00Z", title: words },
    { id: "Q1", kind: "request", at: "2026-09-24T09:00:00Z", by: "human", title: "First instruction", summary: "# First instruction\n\nBody" }]) } }));
  const view = render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  try {
    const row = document.querySelector('[data-report-key="dialogue:T1:D9"]')!;
    const head = row.querySelector<HTMLButtonElement>("article > [data-record] > div > button[aria-expanded]")!;
    expect(head.getAttribute("aria-expanded")).toBe("false");
    expect(row.querySelector("[data-row-words]")?.className).toContain("line-clamp-2");
    fireEvent.click(head);
    expect(head.getAttribute("aria-expanded")).toBe("true");
    expect(row.querySelector("[data-disclosure-body]")?.textContent).toContain("It should also cover the card company's reason.");
    // With no reply yet, the words are said once: the closed line gives way to the body.
    await waitFor(() => expect(row.querySelector("[data-row-words]")).toBeNull());
  } finally { view.unmount(); }
});

test("Context holds the task's facts and body; the column does not end with them, even with no other row", async () => {
  await inEnglish();
  const data = screenData(tree({ tasks: [dto()] }));
  const task = { ...data.tasks[0]!, values: valuesView({ goal: "Illustrate the sample catalog", policy: ["Keep the sample numbering stable"], notes: "User note\nSecond line" }) };
  const view = render(<TestWorkspace data={data}><ReportFeed task={task} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  expect(document.querySelectorAll("[data-report-feed] li")).toHaveLength(0);
  expect(screen.queryByText("User note")).toBeNull();
  view.unmount();
  render(<TestWorkspace data={data}><ContextPage task={task} onFollow={() => {}} /></TestWorkspace>);
  // The context is the text the server renders from the values, in the schema's order, drawn as Markdown; shipped headings read in the screen's language.
  expect(screen.getByRole("heading", { name: "Goal" })).toBeTruthy();
  expect(screen.getByText("Illustrate the sample catalog")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Policy" })).toBeTruthy();
  expect(screen.getByText("Keep the sample numbering stable")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Notes" })).toBeTruthy();
  expect(screen.getByText(/User note/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Copy" })).toBeTruthy();
});

test("until a report comes, the newest thing you or the Coordinator wrote stands open; the owner's report then takes its place", async () => {
  await inEnglish();
  onTestFinished(() => useViewStore.setState(useViewStore.getInitialState()));
  const runs = [run("R9", { state: "failed", reason: "exit", startedAt: "2026-09-24T11:15:00Z", endedAt: "2026-09-24T11:20:00Z" })];
  // Newer rows that are not words to read do not take the place: a dialogue of the user's words alone, a hold, a failed Run.
  const written = historyFixture([
    { id: "R9", kind: "error", at: "2026-09-24T11:20:00Z", title: "exit" },
    { id: "Lheld", kind: "changed", at: "2026-09-24T11:10:00Z", state: "held", by: "main", title: "On hold", summary: "Review later" },
    { id: "D3", kind: "dialogue", at: "2026-09-24T11:00:00Z", title: "Reviewed" },
    { id: "Q2", kind: "request", at: "2026-09-24T10:00:00Z", by: "main", title: "Next instruction", summary: "Next instruction\n\nDetails" },
    { id: "Q1", kind: "request", at: "2026-09-24T09:00:00Z", by: "human", title: "First instruction", summary: "First instruction" }]);
  const feed = (events: typeof written) => {
    const data = screenData(tree({ tasks: [dto({ body: "- ゴール: Illustrate the sample catalog" })], placements: [idle()], runs, history: { T1: events } }));
    return <TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>;
  };
  const expanded = (key: string) => document.querySelector(`[data-report-key="${key}"] button[aria-expanded]`)?.getAttribute("aria-expanded");
  const view = render(feed(written));
  expect(screen.queryByText("No reports yet")).toBeNull();
  expect(document.querySelector('[data-report-key="log:T1:Lheld"]')).not.toBeNull();
  expect(document.querySelector('[data-report-key="dialogue:T1:D3"]')).not.toBeNull();
  expect(document.querySelector('[data-report-key="run:R9:finished"]')).not.toBeNull();
  expect([expanded("request:Q2"), expanded("request:Q1")]).toEqual(["true", "false"]);
  // A row you opened stays as you left it; the untouched one folds when the owner's report comes in.
  fireEvent.click(document.querySelector('[data-report-key="request:Q1"] button[aria-expanded]')!);
  // The press also named Q1 as the URL's event; drop it, so only the press keeps Q1 open.
  act(() => useViewStore.getState().setEvent(null));
  view.rerender(feed([...historyFixture([{ id: "Lreport", kind: "comment", at: "2026-09-24T12:00:00Z", state: "doing",
    title: "Investigated", summary: "Result" }]), ...written]));
  expect([expanded("log:T1:Lreport"), expanded("request:Q2"), expanded("request:Q1")]).toEqual(["true", "false", "true"]);
});

test("no facts stand beside the column: they are on the Context page", async () => {
  await inEnglish();
  const data = screenData(tree({ tasks: [dto({ body: "- ゴール: Illustrate the sample catalog\n- 方針: Keep the sample numbering stable\n\n## 本文\nUser note" })] }));
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  expect(screen.queryByRole("heading", { name: "Approach" })).toBeNull();
  expect(screen.queryByText("Keep the sample numbering stable")).toBeNull();
});

test("a task without a goal still has its text on the Context page", async () => {
  await inEnglish();
  const data = screenData(tree({ tasks: [dto({ body: "Note only" })] }));
  render(<TestWorkspace data={data}><ContextPage task={data.tasks[0]!} onFollow={() => {}} /></TestWorkspace>);
  expect(screen.getByRole("heading", { name: "Notes" })).toBeTruthy();
  expect(screen.getByText("Note only")).toBeTruthy();
});

test("the failed run's row opens close for that run only", () => {
  const data = screenData(tree({ runs: [run("R1", { state: "needs_review", reason: "manager_lost", endedAt: at })],
    history: { T1: historyFixture([{ id: "R1", kind: "error", title: "manager_lost" }]) } }));
  useDialogStore.setState({ dialog: null });
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  const row = document.querySelector('[data-report-key="run:R1:finished"]')! as HTMLElement;
  fireEvent.click(within(row).getByRole("button", { name: /Close|Close/ }));
  expect(useDialogStore.getState().dialog).toMatchObject({ kind: "run", runId: "R1" });
});

const workingPlacement = (id: string) => ({ id, taskId: "T1", agentId: `A${id}`, profileKey: "codex", responsible: id === "P1",
  active: true, revision: 1, startedAt: at, endedAt: null, headRunId: id === "P1" ? "R1" : `R${id.slice(1)}`,
  runtime: { displayState: "running" as const, reason: null, sourceRunIds: [], runningCount: 1, queuedCount: 0,
    since: at } });
const note = (text: string) => ({ at, kind: "tool_start" as const, toolName: "Bash", doing: null, note: { at, text }, context: null, steps: [] });

test("the working row heads the report column with the responsible person's time, words and model, each other person a row", async () => {
  await inEnglish();
  const long = "Fixed the parser so a long note is read in full when the row is opened. ".repeat(4).trim();
  const data = screenData(tree({ placements: [workingPlacement("P1"), workingPlacement("P2"), workingPlacement("P3")], runs: [
    run("R9", { state: "succeeded", usage: { run: { input: 1000, cacheRead: 0, cacheWrite: 0, output: 200 }, includesEarlier: false } }),
    // It has taken steps to list, so its row has more to open whatever the words measure here.
    run("R1", { state: "running", endedAt: null, modelId: "opus", effort: "high", activity: { ...note(long), stepsStarted: 2 } }),
    run("R2", { placementId: "P2", state: "running", endedAt: null, agent: "opencode", modelId: "gpt-6.1-sol", effort: "high", activity: note("member words") }),
    run("R3", { placementId: "P3", state: "running", endedAt: null })] }));
  useViewStore.getState().openTask("T1", { reader: true });
  useDialogStore.setState({ dialog: null });
  render(<TestWorkspace data={data}><Reader mode="embedded" /></TestWorkspace>);
  await waitFor(() => expect(document.querySelector("[data-working-row]")).not.toBeNull());
  const row = document.querySelector<HTMLElement>("[data-working-row]")!;
  // The top of the column, above every report; the input's line no longer repeats it.
  expect(row.parentElement!.firstElementChild).toBe(row);
  expect(document.querySelector("[data-task-action-slot]")?.textContent ?? "").not.toContain(long.slice(0, 20));
  // The lead's words in two lines with their model; each other person in a row of their own.
  const people = () => [...row.querySelectorAll<HTMLElement>("[data-working-person]")];
  expect(people().map(person => person.dataset.workingPerson)).toEqual(["P1", "P2", "P3"]);
  const words = people()[0]!.querySelector<HTMLElement>("[data-working-note]")!;
  expect(words.textContent).toBe(long);
  expect(words.className).toContain("line-clamp-2");
  expect(people()[0]!.querySelector("[data-working-model]")?.textContent).toBe("opus(high)");
  expect(people()[1]!.querySelector("[data-working-note]")?.textContent).toBe("member words");
  // Under the words, one work line says what the lead is at; tokens and stop are left to other places.
  expect(people()[0]!.querySelectorAll("[data-work-line]")).toHaveLength(1);
  expect(row.textContent).not.toMatch(/tokens|1\.2k/);
  expect(within(row).queryByRole("button", { name: /Stop/ })).toBeNull();
  // Its head is the press; a pointer's press on its words opens it too.
  const toggle = row.querySelector<HTMLElement>("[data-working-here] button[aria-expanded]")!;
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(words);
  // Open: the words whole; nobody else's open with them.
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(words.className).not.toContain("line-clamp-2");
  expect(people()[1]!.querySelector("[data-working-model]")?.textContent).toBe("gpt-6.1-sol(high)");
  // Each person's model wears the mark of the agent that runs it, not one guessed from the model's name.
  expect(people()[1]!.querySelector("[data-working-model] [data-agent-mark]")?.getAttribute("data-agent-mark")).toBe("opencode");
  // A person whose words are whole and who has run nothing has nothing more to open: their row is not pressable.
  expect(people()[1]!.querySelector("button[aria-expanded]")).toBeNull();
  expect(people()[1]!.className).not.toContain("cursor-pointer");
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
});

test("the working row keeps a selection of its words and lists the others by person", async () => {
  await inEnglish();
  const data = screenData(tree({ placements: [workingPlacement("P1"), workingPlacement("P2")], runs: [
    run("R1", { state: "running", endedAt: null, activity: { ...note("lead words"), stepsStarted: 2 } }),
    // Two moving Runs of one member are one person.
    run("R2", { placementId: "P2", state: "running", endedAt: null }),
    run("R3", { placementId: "P2", state: "queued", endedAt: null })] }));
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  const row = document.querySelector<HTMLElement>("[data-working-row]")!;
  expect([...row.querySelectorAll<HTMLElement>("[data-working-person]")].map(person => person.dataset.workingPerson)).toEqual(["P1", "P2"]);
  const toggle = row.querySelector<HTMLElement>("[data-working-here] button[aria-expanded]")!;
  const words = row.querySelector<HTMLElement>("[data-working-note]")!;
  const range = document.createRange();
  range.selectNodeContents(words);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  fireEvent.click(words);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  window.getSelection()!.removeAllRanges();
  fireEvent.click(words);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
});

test("the work going on stands at the top of its turn, as the owner's row the reply hands up to", async () => {
  await inEnglish();
  const turn = (part: "ask" | "covered") => ({ key: "D1", part });
  const events = historyFixture([
    { id: "R1", kind: "request", at: "2026-09-24T08:50:20Z", by: "main", message: "D1", turn: turn("covered"), title: "Find why snippets are not saved", summary: "Find why snippets are not saved." },
    { id: "D1", kind: "dialogue", at: "2026-09-24T08:50:00Z", title: "Snippets are not saved", summary: "I asked the Task.", turn: turn("ask") }]);
  const head = { number: 1, from: "2026-09-24T08:50:00Z", to: null, seats: 1, tokens: null, version: "1", live: true, reasons: [] };
  const base = screenData(tree({ placements: [workingPlacement("P1")], runs: [run("R1", { state: "running", endedAt: null, activity: note("lead words") })] }));
  const data = { ...base, seed: () => { base.seed();
    queryClient.setQueryData(resources.history(base.info.root, "T1").queryKey, { pages: [{ events, nextBefore: null, live: null, turns: { D1: head } }], pageParams: [null] }); } };
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  const card = await waitFor(() => document.querySelector<HTMLElement>("li[data-turn] li[data-working-row]")!);
  // Nothing of it stands over the turns: it is the top of its turn, and the reply under it, which passed your words on, was taken up by it.
  expect(document.querySelectorAll("[data-working-row]")).toHaveLength(1);
  expect(card.parentElement!.firstElementChild).toBe(card);
  expect(card.nextElementSibling?.getAttribute("data-reply-of")).toBe("dialogue:T1:D1");
  expect(card.nextElementSibling!.querySelector("[data-row-toward]")).toBeNull();
  // Its line runs the whole card, in the colour of work going on as the mark is, with the row's room after it.
  expect(card.className).toContain("[--tint:var(--working)]");
  // Its mark is the dot every row has on the rail, in that colour, with nothing cut out round it.
  const mark = card.querySelector<HTMLElement>("[data-live-mark]")!;
  expect(mark.querySelector("[data-icon]")?.getAttribute("data-icon")).toBe("dot");
  expect(mark.getAttribute("class")).toContain("text-(--tint)");
  expect(mark.getAttribute("class")).toContain("bg-transparent");
  expect(card.querySelector(":scope > [data-rail-line]")?.className).toContain("inset-y-0");
  expect(card.className).toMatch(/(^| )pb-1( |$)/);
  // That it is at work and for how long, the card says; nothing over the turn says it again.
  expect(card.closest("li[data-turn]")!.querySelector("[data-turn-head]")).toBeNull();
  expect(card.querySelector("[data-working-person]")).not.toBeNull();
  // Its way to the whole work is the work's details, not the words the rows under it already say.
  await waitFor(() => expect(card.querySelector("[data-live-flow]")?.textContent ?? "").not.toContain("Snippets are not saved"));
});

const placedOn = (id: string, taskId: string) => ({ ...workingPlacement(id), taskId, responsible: true, headRunId: null });
const minutesAgo = (minutes: number) => new Date(Date.parse(at) - minutes * 60_000).toISOString();

test("the working row goes on with the children at work, a grandchild's work on its child's line, folded or not", async () => {
  await inEnglish();
  const followed: string[] = [];
  // A grandchild started last: its work is its child's, and the child started latest comes first.
  const data = screenData(tree({ tasks: [dto(), dto({ id: "T2", parentId: "T1", title: "Child two" }), dto({ id: "T3", parentId: "T2", title: "Grandchild three" }),
    dto({ id: "T4", parentId: "T1", title: "Child four" })],
  placements: [workingPlacement("P1"), placedOn("P2", "T2"), placedOn("P3", "T3"), placedOn("P4", "T4")], runs: [
    run("R1", { state: "running", endedAt: null, activity: note("lead words") }),
    run("R2", { taskId: "T2", placementId: "P2", state: "running", endedAt: null, startedAt: minutesAgo(30) }),
    run("R3", { taskId: "T3", placementId: "P3", state: "running", endedAt: null, startedAt: minutesAgo(5) }),
    run("R4", { taskId: "T4", placementId: "P4", state: "running", endedAt: null, startedAt: minutesAgo(20), modelId: "opus", effort: "high" })] }));
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks.find(task => task.id === "T1")!} people={data.people} onFollow={id => followed.push(id)} /></TestWorkspace>);
  const row = document.querySelector<HTMLElement>("[data-working-row]")!;
  const lines = () => [...row.querySelectorAll<HTMLElement>("[data-child-work]")].map(line => line.dataset.childWork);
  // This Task's own people first, then the first Task below; the rest behind one toggle.
  expect(row.querySelector("[data-working-person]")).not.toBeNull();
  expect(lines()).toEqual(["T4"]);
  const more = row.querySelector<HTMLElement>("[data-working-more]")!;
  expect(more.textContent).toBe("Show 1 more subtask");
  fireEvent.click(more);
  expect(lines()).toEqual(["T4", "T2"]);
  expect(row.querySelector('[data-child-work="T2"] [data-child-work-others]')).not.toBeNull();
  expect(row.querySelector('[data-child-work="T4"] [data-child-work-model]')?.textContent).toBe("opus(high)");
  // A Task has nothing to open in the card: its line is the way to it, and a press goes there.
  const line = row.querySelector<HTMLElement>('[data-child-work="T2"] > button')!;
  expect(line.hasAttribute("aria-expanded")).toBe(false);
  fireEvent.click(line);
  await waitFor(() => expect(followed).toEqual(["T2"]));
});

test("each working person's steps open with their own row, read only then; the others stay on their latest one's line", async () => {
  await inEnglish();
  const steps = (who: string) => [1, 2].map(n => ({ id: `${who}${n}`, at, tool: "Bash", kind: "command" as const, text: `${who} step ${n}`,
    more: 0, about: null, state: n === 2 ? "running" as const : "done" as const, result: null }));
  const asked: string[] = [];
  runSteps.of = async run => { asked.push(run); return listedSteps(steps(run === "R1" ? "lead" : "member")); };
  const data = screenData(tree({ placements: [workingPlacement("P1"), workingPlacement("P2")], runs: [
    run("R1", { state: "running", endedAt: null, activity: { ...note("lead words"), steps: steps("lead"), stepsStarted: 2 } }),
    run("R2", { placementId: "P2", state: "running", endedAt: null, activity: { ...note("member words"), steps: steps("member"), stepsStarted: 2 } })] }));
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  const lead = document.querySelector<HTMLElement>('[data-working-person="P1"]')!, member = document.querySelector<HTMLElement>('[data-working-person="P2"]')!;
  // Folded, each says their latest step; no one's steps are read until their own row is opened.
  expect(lead.querySelector("[data-work-line]")?.textContent).toContain("lead step 2");
  expect(member.querySelector("[data-work-line]")?.textContent).toContain("member step 2");
  expect(asked).toEqual([]);
  fireEvent.click(lead);
  await waitFor(() => expect(lead.querySelector("[data-run-steps=open]")?.textContent).toContain("lead step 1"));
  expect(lead.querySelector("[data-work-line]")?.textContent).toContain("2 steps so far");
  expect(asked).toEqual(["R1"]);
  expect(member.querySelector("[data-run-steps=open]")).toBeNull();
  fireEvent.click(member);
  await waitFor(() => expect(member.querySelector("[data-run-steps=open]")?.textContent).toContain("member step 1"));
  expect(asked).toEqual(["R1", "R2"]);
  // Each person's steps open on their own: the lead's stay open beside the member's.
  expect(lead.querySelector("[data-run-steps=open]")?.textContent).toContain("lead step 1");
});

test("an opened list stays while the latest steps the activity carries are none, as long as the Run has taken steps", async () => {
  await inEnglish();
  runSteps.of = async () => listedSteps([{ id: "a", tool: "Bash", kind: "command", text: "pnpm test", state: "running" }]);
  const activity = (steps: number) => ({ ...note("lead words"), stepEvents: 1, stepsStarted: 2, steps: steps ? [{ id: "a", at, tool: "Bash", kind: "command" as const,
    text: "pnpm test", more: 0, about: null, state: "running" as const, result: null }] : [] });
  const data = (steps: number) => screenData(tree({ placements: [workingPlacement("P1")], runs: [
    run("R1", { state: "running", endedAt: null, activity: activity(steps) })] }));
  const first = data(1);
  const { rerender } = render(<TestWorkspace data={first}><ReportFeed task={first.tasks[0]!} people={first.people} onFollow={() => {}} /></TestWorkspace>);
  fireEvent.click(document.querySelector<HTMLElement>("[data-working-person]")!);
  await waitFor(() => expect(document.querySelector("[data-run-steps=open]")?.textContent).toContain("pnpm test"));
  // An unreadable line left the activity's latest steps empty; the Run's steps are still there to read.
  const after = data(0);
  rerender(<TestWorkspace data={after}><ReportFeed task={after.tasks[0]!} people={after.people} onFollow={() => {}} /></TestWorkspace>);
  expect(document.querySelector("[data-run-steps=open]")?.textContent).toContain("pnpm test");
});

test("a working person who has run nothing yet says on the work line what they last did", async () => {
  await inEnglish();
  const data = screenData(tree({ placements: [workingPlacement("P1")], runs: [
    run("R1", { state: "running", endedAt: null, activity: { at, kind: "tool_start" as const, toolName: "Bash", doing: null, note: null, context: null, steps: [] } })] }));
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  expect(document.querySelector("[data-working-note]")).toBeNull();
  expect(document.querySelector("[data-work-line]")?.textContent).toContain("Bash");
});

test("a step taken after the screen's clock last ticked is still said, and no words leave no empty band", async () => {
  await inEnglish();
  const step = (activity: object | null) => screenData(tree({ placements: [workingPlacement("P1")],
    runs: [run("R1", { state: "running", endedAt: null, activity: activity as never })] }));
  const soon = { at: new Date(Date.now() + 20_000).toISOString(), kind: "tool_start" as const, toolName: "Bash", doing: null, note: null, context: null, steps: [] };
  const data = step(soon);
  const { unmount } = render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  expect(document.querySelector("[data-work-line]")?.textContent).toContain("Bash");
  unmount();
  const quiet = step(null);
  render(<TestWorkspace data={quiet}><ReportFeed task={quiet.tasks[0]!} people={quiet.people} onFollow={() => {}} /></TestWorkspace>);
  expect(document.querySelector("[data-working-person]")).toBeTruthy();
  expect(document.querySelector("[data-working-note]")).toBeNull();
});

test("Context says no token count, however many a task's Runs used", async () => {
  await inEnglish();
  const data = screenData(tree({ placements: [workingPlacement("P1")], runs: [
    run("R9", { state: "succeeded", usage: { run: { input: 1000, cacheRead: 0, cacheWrite: 0, output: 200 }, includesEarlier: false } }),
    run("R1", { state: "running", endedAt: null })] }));
  render(<TestWorkspace data={data}><TaskAbout task={data.tasks[0]!} onFollow={() => {}} /></TestWorkspace>);
  expect(document.querySelector("[data-task-about]")?.textContent).not.toMatch(/token|1\.2k/i);
});

test("no working row while nothing runs", () => {
  const data = screenData(tree({ placements: [workingPlacement("P1")], runs: [run("R1", { state: "succeeded" }), run("R2", { state: "queued", startedAt: null, endedAt: null })] }));
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  expect(document.querySelector("[data-working-row]")).toBeNull();
});

test("an opened report aligns its description under its complete title and keeps a spaced image when closed", async () => {
  const task = dto({ files: [{ name: "my image.png", size: 8, revision: "rev1", at }] });
  const data = screenData(tree({ tasks: [task], placements: [idle()], history: { T1: historyFixture([{ id: "L2", kind: "comment",
    at: "2026-10-10T13:00:00Z", state: "doing",
    title: "A deliberately long first line. It remains the full authored headline even after the first sentence.",
    summary: "The body starts under the headline.\n\n![Image](my image.png)" }]) } }));
  useViewStore.setState(useViewStore.getInitialState());
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  const headline = await screen.findByText(/A deliberately long first line/);
  const button = headline.closest("button")!;
  expect(headline.textContent).toContain("even after the first sentence");
  expect(button.className).toContain("focus-visible:outline-2");
  expect(button.closest("article")?.contains(screen.getByText("The body starts under the headline."))).toBe(true);
  fireEvent.click(button);
  expect(button.closest("article")?.querySelector("[data-disclosure-body][data-open='false']")?.getAttribute("inert")).toBe("");
  expect(button.querySelector("img")?.getAttribute("src")).toContain("my%20image.png");
});

test("a title-only report is shown once and remains plain text", () => {
  const report = "A full report in one line. It continues after the first sentence without an invented headline.";
  const data = screenData(tree({ tasks: [dto()], placements: [idle()],
    history: { T1: historyFixture([{ id: "L3", kind: "comment", state: "doing", title: report }]) } }));
  useViewStore.setState(useViewStore.getInitialState());
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  // Nothing under its words but who wrote it, which is what it opens to: though the newest report, it does not stand open. A row's weight says only what is yours to do.
  const words = screen.getByText(report);
  expect(words.className).toContain("font-normal");
  expect(words.closest("button")?.getAttribute("aria-expanded")).toBe("false");
  expect(screen.getAllByText(report)).toHaveLength(1);
});

test("an open question stands pinned by History's open, whoever's turn it is; only the one the user's turn waits on takes its colour", () => {
  const [older, newer, closed] = historyFixture([
    { id: "Q1", kind: "question", title: "Which one?", at: "2026-10-10T10:00:00Z" },
    { id: "Q2", kind: "question", title: "One more", at: "2026-10-10T11:00:00Z" },
    { id: "Q0", kind: "question", open: false, title: "Previous question", at: "2026-10-10T09:00:00Z" }]);
  // The ball names Q2: Q1 is open too, and stays pinned with its own choices, in the quiet colour.
  const turn = () => "Q2";
  expect(reportEvent(older!, turn)).toMatchObject({ pinned: true, question: "Q1", mark: { tone: "quiet" } });
  expect(reportEvent(newer!, turn)).toMatchObject({ pinned: true, question: "Q2", mark: { tone: "turn" } });
  // A closed question is not pinned and offers no choices, even while a ball not yet read again still names it.
  const shut = reportEvent(closed!, () => "Q0");
  expect(shut.pinned).toBeUndefined(); expect(shut.question).toBeUndefined();
});

test("the choices drawn are those of the question the record is, by its ID; a question asked of the parent offers none", () => {
  const data = screenData(tree({ tasks: [taskFixture({ state: "doing", ball: userBall("question", "Q1", at, { questionId: "Q1" }) })],
    questions: [questionFixture({ id: "Q1", decide: [decideItem("Storage location", [["OptionA", "Local"], ["OptionB", "Shared"]])] }),
      questionFixture({ id: "Q2", decide: [decideItem("Color", [["OptionC", "Blue"], ["OptionD", "Red"]])] }),
      questionFixture({ id: "Q3", destination: { kind: "task", taskId: "T2" }, decide: [decideItem("Approach", [["OptionE", "Hurry"]])] })] }));
  const shown = (question: string) => {
    const { unmount } = render(<TestWorkspace data={data}><WaitingReportActions task={data.tasks[0]!} question={question} onFollow={() => {}} /></TestWorkspace>);
    const names = [...document.querySelectorAll("[data-waiting-report-actions] [role=group] button")].map(button => button.textContent);
    unmount();
    return names;
  };
  // Each question's own choices, then Other.
  expect(shown("Q2")).toEqual(["OptionC", "OptionD", "Other"]);
  expect(shown("Q1")).toEqual(["OptionA", "OptionB", "Other"]);
  expect(shown("Q3")).toEqual([]);
  expect(document.querySelector("[data-waiting-report-actions]")).toBeNull();
});

// Each question ends with Other (or is answered by writing); Recommended sits on its own button with why under it.
test("each question ends with Other, or Write an answer when it has no choices; no Stop unless it offers one; Recommended sits in its button, with why under its choice", () => {
  const data = screenData(tree({ tasks: [taskFixture({ state: "doing", ball: userBall("question", "Q1", at, { questionId: "Q1" }) })],
    questions: [questionFixture({ id: "Q1", decide: [decideItem("Storage location", [["OptionA", "Local"], ["OptionB", "Shared", "Everyone reads it"]],
      { decide_note: "Both keep a copy" }), decideItem("Anything else")] })] }));
  render(<TestWorkspace data={data}><WaitingReportActions task={data.tasks[0]!} question="Q1" onFollow={() => {}} /></TestWorkspace>);
  const names = (n: string) => [...document.querySelectorAll(`[data-question="${n}"] [role=group] button`)].map(button => button.textContent);
  expect(names("1")).toEqual(["OptionA", "OptionBRecommended", "Other"]);
  expect(names("2")).toEqual(["Write an answer"]);
  expect(document.querySelector('[data-question="2"]')?.hasAttribute("data-written")).toBe(true);
  expect(document.querySelector("[data-recommended]")?.closest("button")?.textContent).toContain("OptionB");
  // Why it is recommended reads once, under its own choice (the structure's reason, not a line of the note).
  const why = [...document.querySelectorAll<HTMLElement>("[data-recommended-why]")];
  expect(why.map(each => each.textContent)).toEqual(["Everyone reads it"]);
  expect(within(why[0]!.parentElement!).getByRole("button").textContent).toBe("OptionBRecommended");
  // The note reads as written, after the choices.
  const note = within(document.querySelector<HTMLElement>('[data-question="1"]')!).getByText("Both keep a copy");
  expect(note.compareDocumentPosition(document.querySelector('[data-question="1"] [role=group]')!) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  expect(document.querySelector("[data-waiting-report-actions]")?.textContent).not.toMatch(/Stop|中止/);
});

test("a question that says what stopping means offers Stop after its choices, answered `<n>-stop`; Other is answered `<n>-other`", async () => {
  const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(snapshotJson({
    id: "report-stop", nextLaunch: { agent: 'claude', values: {} }, ...SERVED, busy: false, admitted: {}, cancelled: [], turns: [],
  })));
  onTestFinished(() => { fetcher.mockRestore(); setConversationState(useConversation.getInitialState()); });
  const data = screenData(tree({ tasks: [taskFixture({ state: "doing", ball: userBall("question", "Q1", at, { questionId: "Q1" }) })],
    questions: [questionFixture({ id: "Q1", decide: [decideItem("Storage location", [["OptionA", "Local"]], { decide_stop: "Nothing is stored and the task ends" }),
      decideItem("Color", [["Blue"]])] })] }));
  render(<TestWorkspace data={data}><WaitingReportActions task={data.tasks[0]!} question="Q1" onFollow={() => {}} /></TestWorkspace>);
  const group = (n: string) => document.querySelector<HTMLElement>(`[data-question="${n}"] [role=group]`)!;
  const names = (n: string) => within(group(n)).getAllByRole("button").map(button => button.textContent);
  // Stop stands between the question's own choices and Other, only where the question offers it.
  expect(names("1")).toEqual(["OptionA", "Stop", "Other"]);
  expect(names("2")).toEqual(["Blue", "Other"]);
  const stop = within(group("1")).getByRole("button", { name: /^Stop/ });
  // It is marked as stopping the task, and what stopping means here reads under it.
  expect(stop.querySelector('[aria-label="Stops the task if chosen"]')).toBeTruthy();
  expect(stop.parentElement!.textContent).toContain("Nothing is stored and the task ends");
  expect(document.querySelector("[data-recommended]")).toBeNull();
  const answers = () => {
    const entry = Object.values(useDraftStore.getState().entries).find(each => each.values.doc?.includes("answerLabel"));
    return entry ? answersIn(documentSchema.parse(JSON.parse(entry.values.doc!)), "T1") : [];
  };
  fireEvent.click(stop);
  await waitFor(() => expect(answers()).toEqual([{ question: "Q1", task: "T1", n: "1", name: "Stop", answer: "1-stop" }]));
  expect(stop.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(within(group("2")).getByRole("button", { name: "Other" }));
  await waitFor(() => expect(answers().map(answer => answer.answer)).toEqual(["1-stop", "2-other"]));
});

test("a question's choice, read from what was fixed when it was asked, goes into the instruction composer naming that question", async () => {
  // Choosing also opens the real composer, whose focus handoff reads its conversation.
  // Supply that boundary; a relative URL cannot reach a server in jsdom.
  const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(snapshotJson({
    id: "report-choice", nextLaunch: { agent: 'claude', values: {} }, ...SERVED, busy: false, admitted: {}, cancelled: [], turns: [],
  })));
  onTestFinished(() => { fetcher.mockRestore(); setConversationState(useConversation.getInitialState()); });
  // T1 asks the user L2; its values say something else now, but the choices are those fixed when it asked.
  const asking = taskFixture({ state: "doing", values: { notes: "## 問い\n### 1 Rewritten question\n#### OptionX\nAnother option" },
    log: [logEntry({ id: "L2", kind: "asked", askedTo: null, title: "Choose an option", description: "Which one?", actor: { kind: "placement", placementId: "P1" } })],
    ball: userBall("question", "L2", at, { questionId: "L2" }) });
  const data = screenData(tree({ tasks: [asking], questions: [questionFixture({ id: "L2", title: "Choose an option",
    decide: [decideItem("Which one?", [["OptionA", "Proceed"], ["OptionB", "Restore"]])] })] }));
  render(<TestWorkspace data={data}><WaitingReportActions task={data.tasks[0]!} question="L2" onFollow={() => {}} /></TestWorkspace>);
  expect(screen.queryByRole("button", { name: "OptionX" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "OptionA" }));
  const drafted = () => Object.values(useDraftStore.getState().entries).find(entry => entry.values.doc?.includes("1-OptionA"));
  await waitFor(() => expect(drafted()).toBeTruthy());
  expect(answersIn(documentSchema.parse(JSON.parse(drafted()!.values.doc!)), "T1"))
    .toEqual([{ question: "L2", task: "T1", n: "1", name: "OptionA", answer: "1-OptionA" }]);
  await waitFor(() => expect(useConversation.getState().conversation?.id).toBe("report-choice"));
  expect(fetcher).toHaveBeenCalledOnce();
  expect(fetcher.mock.calls[0]![0]).toBe("/api/coordinator");
});

// Two open questions of one Task both have a first question with OptionA; choosing one is not choosing the other.
test("the same choice of two open questions of a Task is chosen, shown chosen and kept apart by the question it answers", async () => {
  const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(snapshotJson({
    id: "two-questions", nextLaunch: { agent: 'claude', values: {} }, ...SERVED, busy: false, admitted: {}, cancelled: [], turns: [],
  })));
  onTestFinished(() => { fetcher.mockRestore(); setConversationState(useConversation.getInitialState()); });
  const data = screenData(tree({ tasks: [taskFixture({ state: "doing", ball: userBall("question", "Q2", at, { questionId: "Q2" }) })],
    questions: [questionFixture({ id: "Q1", decide: [decideItem("Storage location", [["OptionA", "Local"], ["OptionB", "Shared"]])] }),
      questionFixture({ id: "Q2", decide: [decideItem("Color", [["OptionA", "Blue"], ["OptionB", "Red"]])] })] }));
  render(<TestWorkspace data={data}>{["Q1", "Q2"].map(question => <div key={question} data-for={question}>
    <WaitingReportActions task={data.tasks[0]!} question={question} onFollow={() => {}} /></div>)}</TestWorkspace>);
  const choice = (question: string) => document.querySelector<HTMLButtonElement>(`[data-for="${question}"] [role=group] button`)!;
  const answers = () => {
    const entry = Object.values(useDraftStore.getState().entries).find(each => each.values.doc?.includes("1-OptionA"));
    return entry ? answersIn(documentSchema.parse(JSON.parse(entry.values.doc!)), "T1").map(answer => answer.question) : [];
  };
  fireEvent.click(choice("Q1"));
  await waitFor(() => expect(answers()).toEqual(["Q1"]));
  expect(choice("Q1").getAttribute("aria-pressed")).toBe("true");
  expect(choice("Q2").getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(choice("Q2"));
  await waitFor(() => expect(answers()).toEqual(["Q1", "Q2"]));
  expect(choice("Q1").getAttribute("aria-pressed")).toBe("true");
  expect(choice("Q2").getAttribute("aria-pressed")).toBe("true");
});

test("a waiting report with an estimate uses its saved title, description and log ID once", () => {
  const saved = logEntry({ id: "Lestimate", kind: "reported", toState: "waiting",
    title: "Ready for review", description: "The work and checks are complete.", estimateMinutes: 1,
    actor: { kind: "placement", placementId: "P1" } });
  const task = dto({ state: "waiting", log: [saved] });
  const placement = { id: "P1", taskId: "T1", agentId: "A1", profileKey: "codex", responsible: true,
    active: true, revision: 1, startedAt: at, endedAt: null, headRunId: "R1", runtime: {
      displayState: "idle" as const, reason: null, sourceRunIds: [], runningCount: 0, queuedCount: 0,
      since: null } };
  const data = screenData(tree({ tasks: [task], placements: [placement],
    balls: { T1: userBall("review", saved.id, saved.at, { aboutRunId: "R1" }) }, runs: [run("R1")],
    history: { T1: historyFixture([{ id: "Lestimate", kind: "review", at: saved.at, state: "waiting", title: "Ready for review",
      summary: "The work and checks are complete." }]) } }));
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  const report = document.querySelector('[data-report-key="log:T1:Lestimate"]')!;
  expect(report).toBeTruthy();
  expect(report.textContent).toContain("Ready for review");
  expect(report.textContent).toContain("The work and checks are complete.");
  // A review with no questions is discussed in the coordinator; its report has no choice buttons.
  expect(report.querySelector("[data-waiting-report-actions]")).toBeNull();
  // The turn it waits on is the report itself: no row is made up for it.
  expect(document.querySelectorAll("[data-report-key]")).toHaveLength(1);
});

test("an unavailable responsible seat asks to check both placement and launch settings", async () => {
  await inEnglish();
  render(<TurnReason turn={reasonedTurn(userBall("blocked", "B1", at, { code: "responsible_missing" }))!} />);
  const text = screen.getByText(/Could not start the request to the owner/).textContent ?? "";
  expect(text).toContain("owner assignment");
  expect(text).toContain("launch profile");
  expect(text).toContain("resend the instruction");
});

test("the title and its tabs stay on every pane: History, Context and Files, the one shown marked; each opens as a step Back comes back from", async () => {
  await inEnglish();
  const title = "The task's own title";
  const data = screenData(tree({ deliverableCounts: { T1: 3 }, tasks: [dto({ title, files: [{ name: "a.png", size: 8, revision: "rev1", at }, { name: "work/b.md", size: 8, revision: "rev2", at }] })] }));
  useViewStore.setState(useViewStore.getInitialState());
  useViewStore.getState().openTask("T1", { reader: true });
  render(<TestWorkspace data={data}><Reader mode="embedded" /></TestWorkspace>);
  const header = document.querySelector<HTMLElement>(".reader-header")!;
  expect(within(header).queryByRole("button", { name: /Context|Files/ })).toBeNull();
  const content = document.querySelector<HTMLElement>("[data-reader-content]")!;
  // The reports end with no floor of their own.
  expect(content.querySelectorAll("[data-task-row], [data-files-row]")).toHaveLength(0);
  const entries = await waitFor(() => {
    const found = [...content.querySelectorAll<HTMLElement>("[data-head-title] [data-reader-entries] button")];
    expect(found.map(button => button.getAttribute("aria-label") ?? button.textContent)).toEqual(["History", "Context", "Files 3", "Figures"]);
    return found;
  });
  expect(entries[0]!.getAttribute("aria-current")).toBe("page");
  fireEvent.click(entries[1]!);
  expect(useViewStore.getState().reader.pane).toBe("about");
  await waitFor(() => expect(document.querySelector("[data-task-about]")).not.toBeNull());
  // The head writes no title on a page either.
  expect(header.textContent).not.toContain(title);
  fireEvent.click(within(header).getByRole("button", { name: "Back" }));
  expect(useViewStore.getState().reader.pane).toBe("task");
  fireEvent.click(await waitFor(() => content.querySelector<HTMLElement>('[data-reader-entry="files"]')!));
  expect(useViewStore.getState().reader.pane).toBe("files");
  await waitFor(() => expect(content.querySelector("[data-files-disclosure]")?.textContent).toMatch(/2$/));
  // The title and the tabs stay, the files marked; History goes back to the reports.
  expect(content.querySelector("[data-head-title] h2")!.textContent).toBe(title);
  expect(content.querySelector('[data-reader-entry="files"]')!.getAttribute("aria-current")).toBe("page");
  expect(header.textContent).not.toContain(title);
  fireEvent.click(content.querySelector<HTMLElement>('[data-reader-entry="task"]')!);
  expect(useViewStore.getState().reader.pane).toBe("task");
});

test("the reading column owns the title; the working row shows progress without a stop control", async () => {
  await inEnglish();
  const task = dto({ title: "A task to check that a long title spanning several lines scrolls together with its body" });
  const placement = { id: "P1", taskId: "T1", agentId: "A1", profileKey: "codex", responsible: true,
    active: true, revision: 1, startedAt: at, endedAt: null, headRunId: "R1",
    runtime: { displayState: "running" as const, reason: null, sourceRunIds: ["R1"], runningCount: 1, queuedCount: 0,
      since: at } };
  const data = screenData(tree({ tasks: [task], placements: [placement], runs: [run("R1", { state: "running", endedAt: null })] }));
  useViewStore.setState(useViewStore.getInitialState());
  useViewStore.getState().openTask("T1", { reader: true });
  render(<TestWorkspace data={data}><Reader mode="embedded" /></TestWorkspace>);
  const header = document.querySelector<HTMLElement>(".reader-header")!;
  const content = document.querySelector<HTMLElement>("[data-reader-content]")!;
  expect(within(content).getByText(task.title)).toBeTruthy();
  expect(header.textContent).not.toContain(task.title);
  expect(within(header).queryByRole("button", { name: "Context" })).toBeNull();
  await waitFor(() => expect(content.querySelector("[data-working-row]")).not.toBeNull());
  const row = content.querySelector<HTMLElement>("[data-working-row]")!;
  expect(within(row).queryByRole("button", { name: "Stop…" })).toBeNull();
  // Nor anywhere else on the reader (its corner of moves shows only while a review is awaited).
  expect(within(header).queryByRole("button", { name: "Stop…" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Stop…" })).toBeNull();
});

test("Context starts with the task's facts, without a heading that repeats the entry's name", async () => {
  await inEnglish();
  const data = screenData(tree({ tasks: [dto()] }));
  render(<TestWorkspace data={data}><TaskAbout task={{ ...data.tasks[0]!, values: valuesView({ goal: "Illustrate the sample catalog" }) }} onFollow={() => {}} /></TestWorkspace>);
  expect(screen.queryByRole("heading", { name: "Context" })).toBeNull();
  expect(document.querySelector("[data-task-context]")?.textContent).toMatch(/^GoalIllustrate the sample catalog/);
});

test("Context opens with when the task was created and last changed, not who asked for it", async () => {
  await inEnglish();
  const data = screenData(tree({ tasks: [dto({ userRequested: true })], requestedByUser: { T1: { at: "2026-09-24T09:00:00Z" } } }));
  const task = data.tasks[0]!;
  const { unmount } = render(<TestWorkspace data={data}><TaskAbout task={{ ...task, createdAt: "2026-09-24T09:00:00Z", updatedAt: "2026-09-25T10:30:00Z" }} onFollow={() => {}} /></TestWorkspace>);
  const dates = document.querySelector("[data-task-dates]")!;
  expect(document.querySelector("[data-task-about]")?.firstElementChild).toBe(dates);
  expect(dates.textContent).toMatch(/^Created .*\d\d:\d\d · Updated .*\d\d:\d\d$/);
  expect(document.querySelector("[data-task-created]")?.getAttribute("datetime")).toBe("2026-09-24T09:00:00Z");
  expect(document.querySelector("[data-task-updated]")?.getAttribute("datetime")).toBe("2026-09-25T10:30:00Z");
  expect(document.querySelector("[data-task-about]")?.textContent).not.toContain("Your request");
  unmount();
  render(<TestWorkspace data={data}><TaskAbout task={{ ...task, createdAt: "2026-09-24T09:00:00Z", updatedAt: "2026-09-24T09:00:00Z" }} onFollow={() => {}} /></TestWorkspace>);
  expect(document.querySelector("[data-task-dates]")?.textContent).toMatch(/^Created .*\d\d:\d\d$/);
  expect(document.querySelector("[data-task-updated]")).toBeNull();
});

test("Context does not list a parent's children: the task tree does", async () => {
  await inEnglish();
  const data = screenData(tree({ tasks: [dto({ userRequested: true }), dto({ id: "T2", parentId: "T1", title: "A child" })],
    children: { T1: { live: 1, finished: 0, states: { todo: 1, doing: 0, error: 0, waiting: 0, held: 0, done: 0, stopped: 0 }, runningBelow: 0, below: 1 } } }));
  render(<TestWorkspace data={data}><TaskAbout task={data.tasks.find(task => task.id === "T1")!} onFollow={() => {}} /></TestWorkspace>);
  expect(document.querySelector("[data-task-about]")?.textContent).not.toContain("A child");
  expect(document.querySelector("[data-task-about]")?.textContent).not.toContain("Children");
});

test("Context says one time while the two would read the same, and no line without a time; the empty note keeps its gap", async () => {
  await inEnglish();
  const data = screenData(tree({}));
  const task = data.tasks[0]!;
  const about = (dates: Partial<typeof task>) => render(<TestWorkspace data={data}><TaskAbout task={{ ...task, values: { ...task.values, values: {}, context: "" }, ...dates }} onFollow={() => {}} /></TestWorkspace>);
  const sameMinute = about({ createdAt: "2026-09-24T09:00:01Z", updatedAt: "2026-09-24T09:00:40Z" });
  expect(document.querySelector("[data-task-dates]")?.textContent).toMatch(/^Created .*\d\d:\d\d$/);
  expect(document.querySelector("[data-task-updated]")).toBeNull();
  expect(screen.getByText("No body yet.").closest("[data-message]")!.className).toContain("mt-type-section");
  sameMinute.unmount();
  const onlyLatest = about({ createdAt: null, updatedAt: "2026-09-24T09:00:40Z" });
  expect(document.querySelector("[data-task-dates]")?.textContent).toMatch(/^Updated .*\d\d:\d\d$/);
  onlyLatest.unmount();
  about({ createdAt: null, updatedAt: "" });
  expect(document.querySelector("[data-task-dates]")).toBeNull();
});

test("the column draws only History's records: the user's turn on the task or on a child below adds no row of its own", () => {
  // T1 stopped at its automatic limit; its child T2 asks the user a question. Neither has a record in T1's History yet.
  const data = screenData(tree({ tasks: [
    taskFixture({ state: "doing", ball: userBall("limit", "W1", at, { count: 3 }) }),
    taskFixture({ id: "T2", parentId: "T1", state: "doing", ball: userBall("question", "L9", at, { questionId: "L9" }) })] }));
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks.find(task => task.id === "T1")!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  expect(document.querySelectorAll("[data-report-key]")).toHaveLength(0);
  // Nobody runs here or below, so the working row is not drawn either: the column is empty.
  expect(document.querySelectorAll("[data-report-feed] li")).toHaveLength(0);
});

/** A log entry as a test writes it, with its ID and time; History's event of it carries both. */
type LogInput = NonNullable<Parameters<typeof logEntry>[0]> & { id: string; at: string };
type EventInput = Parameters<typeof historyFixture>[0][number];
/**
 * A task's own records from created to `end` (each with its event in History), with a responsible P1 who reported
 * for review at 11:00.
 */
function finishing(state: "done" | "doing" | "stopped", end: { record: LogInput; event?: Omit<EventInput, "id" | "at"> }[]) {
  const owner = { kind: "placement" as const, placementId: "P1" };
  const task = dto({ state, log: [
    logEntry({ id: "L1", kind: "created", at: "2026-10-10T10:00:00Z", toState: "todo" }),
    logEntry({ id: "L2", kind: "reported", at: "2026-10-10T11:00:00Z", actor: owner, fromState: "doing", toState: "waiting",
      title: "Please review" }),
    ...end.map(each => logEntry(each.record)),
  ] });
  const events = historyFixture([...end.flatMap(({ record, event }) => event ? [{ ...event, id: record.id, at: record.at }] : []).reverse(),
    { id: "L2", kind: "review", at: "2026-10-10T11:00:00Z", state: "waiting", title: "Please review" }]);
  return screenData(tree({ tasks: [task], placements: [idle()], balls: {}, history: { T1: events } }));
}
/** The done check (the list's state icon) on the feed's rail, by event key. */
function doneChecks(data: ReturnType<typeof finishing>) {
  const view = render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  const rail = [...document.querySelectorAll("[data-report-key]")].filter(row => row.querySelector("[data-icon='done']"))
    .map(row => row.getAttribute("data-report-key"));
  const words = Object.fromEntries([...document.querySelectorAll("[data-report-key]")].map(row => [row.getAttribute("data-report-key"), row.textContent]));
  view.unmount();
  return { rail, words };
}
/** The user's confirmation: History's confirm, setting done. */
const approve = { record: { id: "L3", kind: "review_approved" as const, at: "2026-10-10T11:30:00Z", fromState: "waiting" as const, toState: "done" as const },
  event: { kind: "confirm" as const, state: "done" as const, by: "human" as const } };

test("an approved task ends its line and its feed's Approved with the same done check", async () => {
  await inEnglish();
  const checks = doneChecks(finishing("done", [approve]));
  expect(checks.rail).toEqual(["log:T1:L3"]);
  expect(checks.words["log:T1:L3"]).toContain("Set to Done");
});

test("a task finished by hand without a review gets the same check, on a row that says so", async () => {
  await inEnglish();
  const checks = doneChecks(finishing("done", [{ record: { id: "L3", kind: "reported", at: "2026-10-10T11:30:00Z", fromState: "waiting", toState: "done" },
    event: { kind: "report", state: "done", by: "human" } }]));
  expect(checks.rail).toEqual(["log:T1:L3"]);
  expect(checks.words["log:T1:L3"]).toContain("Set to Done");
});

test("a finished task sent back to work keeps its Approved row but not the check; finishing again checks only the new one", () => {
  // The Request it accepted is History's row; a reopening without one adds none.
  const reopen = { record: { id: "L4", kind: "request_accepted" as const, at: "2026-10-10T12:00:00Z", fromState: "done" as const, toState: "doing" as const } };
  const reopened = doneChecks(finishing("doing", [approve, reopen]));
  expect(reopened.rail).toEqual([]);
  expect(reopened.words["log:T1:L3"]).toBeTruthy();
  const again = doneChecks(finishing("done", [approve, reopen,
    { record: { id: "L5", kind: "review_approved", at: "2026-10-10T12:30:00Z", fromState: "doing", toState: "done" },
      event: { kind: "confirm", state: "done", by: "human" } }]));
  expect(again.rail).toEqual(["log:T1:L5"]);
});

test("a stopped or sent-back task draws no done check", () => {
  expect(doneChecks(finishing("stopped", [{ record: { id: "L3", kind: "reported", at: "2026-10-10T11:30:00Z", fromState: "waiting", toState: "stopped" },
    event: { kind: "report", state: "stopped", by: "human" } }]))).toMatchObject({ rail: [] });
  expect(doneChecks(finishing("doing", [{ record: { id: "L3", kind: "review_sent_back", at: "2026-10-10T11:30:00Z", fromState: "waiting", toState: "doing" },
    event: { kind: "request", state: null, by: "human" } }]))).toMatchObject({ rail: [] });
});


test("an answer whose question is not loaded opens its complete fixed text as Markdown", async () => {
  await inEnglish();
  const data = screenData(tree({ tasks: [dto()], history: { T1: historyFixture([
    { id: "Acomplete", kind: "answer", by: "human", answers: "Qnotloaded", title: "Choose A", summary: "Short summary",
      answerText: "## Full answer\n\n**Keep all of these words.**" }]) } }));
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  const row = document.querySelector('[data-report-key="log:T1:Acomplete"]')!;
  expect(within(row as HTMLElement).getByText("Keep all of these words.").tagName).toBe("STRONG");
  expect(row.textContent).not.toContain("Short summary");
});

test('a thin child row names its child by its ID, so rows from several children tell apart; open, a way under its words leads to that child', async () => {
  await inEnglish();
  const data = screenData(tree({ tasks: [dto(), dto({ id: 'T2', parentId: 'T1', title: 'The child' })], history: { T1: historyFixture([
    { id: 'Lthin', kind: 'changed', taskId: 'T2', fromChild: true, by: 'human', title: 'Renamed child' },
  ]) } }));
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  const row = document.querySelector('[data-report-key="log:T2:Lthin"]')!;
  const closed = row.querySelector<HTMLElement>('[data-row-ends] [data-row-end="child"]')!;
  expect(closed.querySelector('[data-row-task]')?.textContent).toBe('T2');
  expect(closed.title).toBe('The child');
  expect(row.querySelector('[data-row-ends]')?.textContent).not.toContain('The child');
  expect(row.querySelector('[data-row-said]')?.textContent).toContain('The child');
  fireEvent.click(row.querySelector('button[aria-expanded]')!);
  // Open, its head says the same in the same place; the way to the child is a line under what it says.
  expect(row.querySelector('button[aria-expanded] [data-row-ends] [data-row-end="child"] [data-row-task]')?.textContent).toBe('T2');
  const way = row.querySelector<HTMLElement>('[data-row-ways] [data-row-open][data-task-reference="T2"]')!;
  expect(way.textContent).toContain('T2');
  expect(way.textContent).not.toContain('The child');
  expect(way.getAttribute('aria-label')).toContain('The child');
});

test("a timeline over several days heads each day but today with a divider, its rows saying their clock alone; when the day turns, it heads the day just past", async () => {
  const was = i18n.language;
  await i18n.changeLanguage("ja");
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  onTestFinished(async () => { vi.useRealTimers(); await i18n.changeLanguage(was); });
  // Local times, so the reader's calendar day holds in any time zone.
  const local = (day: number, hour: number, minute = 0) => new Date(2026, 9, day, hour, minute).toISOString();
  vi.setSystemTime(new Date(2026, 9, 27, 3, 0));
  const events = historyFixture([
    { id: "L4", kind: "comment", at: local(27, 2, 1), title: "Today's" },
    { id: "L3", kind: "comment", at: local(26, 23, 24), title: "Yesterday's late" },
    { id: "L2", kind: "comment", at: local(26, 0, 19), title: "Yesterday's early" },
    { id: "L1", kind: "comment", at: local(25, 9, 5), title: "The day before" },
  ]);
  const base = screenData(tree({ tasks: [dto()] }));
  const key = resources.history(base.info.root, "T1").queryKey;
  const data = { ...base, seed: () => { base.seed(); queryClient.setQueryData(key, { pages: [{ events, nextBefore: null, live: null }], pageParams: [null] }); } };
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  const days = () => [...document.querySelectorAll("[data-day]")].map(day => ({
    head: day.querySelector("[data-day-head]")?.textContent ?? null,
    rows: [...day.querySelectorAll("[data-report-key] [data-rail-time]")].map(time => time.textContent),
  }));
  expect(days()).toEqual([
    { head: null, rows: ["02:01"] },
    { head: "昨日 10/26（月）", rows: ["23:24", "00:19"] },
    { head: "10/25（日）", rows: ["09:05"] },
  ]);
  // A divider is the list motion's item placed by its day, and stays sticky inside its own day's rows.
  const head = document.querySelector("[data-day-head]")!;
  expect(head.hasAttribute("data-motion-sticky")).toBe(true);
  expect(head.parentElement!.hasAttribute("data-day")).toBe(true);
  // Past midnight, the shared clock's next tick heads the day just past and names the days anew; its rows keep their clock.
  act(() => { vi.setSystemTime(new Date(2026, 9, 28, 0, 0, 10)); vi.advanceTimersByTime(30_000); });
  expect(days()).toEqual([
    { head: "昨日 10/27（火）", rows: ["02:01"] },
    { head: "10/26（月）", rows: ["23:24", "00:19"] },
    { head: "10/25（日）", rows: ["09:05"] },
  ]);
});

test("a timeline of today only draws no day divider", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => { vi.useRealTimers(); });
  vi.setSystemTime(new Date(2026, 9, 27, 23, 0));
  const events = historyFixture([
    { id: "L2", kind: "comment", at: new Date(2026, 9, 27, 22, 10).toISOString(), title: "Late" },
    { id: "L1", kind: "comment", at: new Date(2026, 9, 27, 0, 5).toISOString(), title: "Early" },
  ]);
  const base = screenData(tree({ tasks: [dto()] }));
  const key = resources.history(base.info.root, "T1").queryKey;
  const data = { ...base, seed: () => { base.seed(); queryClient.setQueryData(key, { pages: [{ events, nextBefore: null, live: null }], pageParams: [null] }); } };
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  expect(document.querySelectorAll("[data-report-key] [data-rail-time]")).toHaveLength(2);
  expect(document.querySelector("[data-day-head]")).toBeNull();
});

test("a time stands under its day: the clock alone on that day, else with its own day's name from today, the year only when it differs", async () => {
  const { dayClock, dayHeading } = await import("../src/domain/day-clock");
  const t = i18n.getFixedT("ja", "people");
  const now = new Date(2026, 9, 27, 3, 0).getTime();
  const local = (year: number, month: number, day: number, hour = 2, minute = 1) => new Date(year, month - 1, day, hour, minute).getTime();
  // Under today, as the lists say it.
  expect([local(2026, 10, 27), local(2026, 10, 26), local(2026, 10, 28), local(2026, 10, 25), local(2025, 12, 31)].map(at => dayClock(at, now, t, "ja")))
    .toEqual(["02:01", "昨日 02:01", "明日 02:01", "10/25 02:01", "2025/12/31 02:01"]);
  // Under yesterday's divider: its own day is the clock alone, today's says so.
  const yesterday = local(2026, 10, 26, 0, 0);
  expect([local(2026, 10, 26, 23, 28), local(2026, 10, 27), local(2026, 10, 25)].map(at => dayClock(at, now, t, "ja", yesterday)))
    .toEqual(["23:28", "今日 02:01", "10/25 02:01"]);
  expect(dayHeading(local(2025, 12, 31), now, t, "ja")).toEqual({ name: null, date: "2025/12/31（水）" });
  expect(dayHeading(local(2026, 10, 26), now, i18n.getFixedT("en", "people"), "en")).toEqual({ name: "Yesterday", date: "Mon 10/26" });
});

test("in English a time alone starts with a capital, while inside a sentence its day word stays lowercase", async () => {
  const { dayClock, dayClockLabel } = await import("../src/domain/day-clock");
  const en = i18n.getFixedT("en", "people");
  const now = new Date(2026, 9, 27, 3, 0).getTime();
  const tomorrow = new Date(2026, 9, 28, 1, 20).getTime();
  expect(dayClockLabel(tomorrow, now, en, "en")).toBe("Tomorrow 01:20");
  expect(dayClock(tomorrow, now, en, "en")).toBe("tomorrow 01:20");
  expect(en("finish.end", { time: dayClock(tomorrow, now, en, "en") })).toBe("Expected report tomorrow 01:20");
  expect(dayClockLabel(tomorrow, now, i18n.getFixedT("ja", "people"), "ja")).toBe("明日 01:20");
  // After a "·" the time is a label too, never "answered at yesterday 16:51".
  const reader = i18n.getFixedT("en", "reader"), yesterday = new Date(2026, 9, 26, 16, 51).getTime();
  expect(reader("reportFeed.row.end.answered", { who: "You", at: dayClockLabel(yesterday, now, en, "en") })).toBe("You answered · Yesterday 16:51");
  expect(reader("reportFeed.row.end.confirmed", { who: "You", at: dayClockLabel(yesterday, now, en, "en") })).toBe("You reviewed · Yesterday 16:51");
  expect(reader("reportFeed.row.cause", { title: "Draft", at: dayClockLabel(yesterday, now, en, "en") })).toBe("Received “Draft” · Yesterday 16:51");
});

test("a rail mark's colour says what its record did, never which way it went, and guesses none", () => {
  const tone = (report: Partial<Parameters<typeof reportTone>[0]>) => reportTone({ kind: "comment", mark: null, ...report });
  expect(tone({ kind: "error" })).toBe("error");
  expect(tone({ kind: "report", set: "done" })).toBe("done");
  expect(tone({ kind: "confirm", set: "done" })).toBe("done");
  expect(tone({ finish: true })).toBe("done");
  expect(tone({ kind: "question", mark: { kind: "report", tone: "turn" }, set: "waiting" })).toBe("turn");
  expect(tone({ kind: "request" })).toBe("working");
  expect(tone({ kind: "answer" })).toBe("working");
  expect(tone({ kind: "changed", set: "doing" })).toBe("working");
  // What changed nothing, or whose effect the server does not say, keeps the row's grey: a working card mark is not enough.
  expect(tone({ kind: "comment", mark: { kind: "report", tone: "working" } })).toBe("quiet");
  expect(tone({ kind: "question", mark: { kind: "report", tone: "quiet" }, set: "waiting" })).toBe("quiet");
  expect(tone({ kind: "report", set: "stopped" })).toBe("quiet");
  expect(tone({ kind: "changed", set: "held" })).toBe("quiet");
  expect(tone({ kind: "run_end" })).toBe("quiet");
  expect(tone({ kind: "dialogue" })).toBe("quiet");
});

test("the context meter lists the task's conversation changes newest first, with what compactions cut", async () => {
  await inEnglish();
  const { ContextMeter } = await import("../src/features/people/ContextMeter");
  const changes = [
    { at: "2026-11-26T00:00:00.000Z", change: "new", because: "handoff" },
    { at: "2026-11-26T01:00:00.000Z", change: "compacted", beforeTokens: 610_000, afterTokens: 140_000, windowTokens: 1_000_000 },
    { at: "2026-11-26T02:00:00.000Z", change: "compacted", beforeTokens: 500_000, afterTokens: 100_000, windowTokens: 1_000_000 },
  ] as const;
  render(<ContextMeter press conversations={{ anew: 1, compacted: 23, cutTokens: 9_870_000, changes: [...changes] }}
    context={{ usedTokens: 140_000, windowTokens: 1_000_000 }} />);
  fireEvent.click(document.querySelector<HTMLElement>("[data-context-meter]")!);
  const list = await waitFor(() => document.querySelector<HTMLElement>("[data-conversation-list]")!);
  // The total is the task's whole, from the server, and what the list leaves out is said.
  expect(list.querySelector("[data-conversation-cut]")!.textContent).toBe("Tokens cut by compaction (total)9.9M tokens");
  expect(list.querySelector("[data-conversation-more]")!.textContent).toBe("21 more in History");
  const rows = [...list.querySelectorAll<HTMLElement>("[data-conversation-change]")];
  expect(rows.map(row => row.dataset.conversationChange)).toEqual(["compacted", "compacted", "new"]);
  expect(rows.map(row => row.querySelector("[data-conversation-mark]")?.getAttribute("data-conversation-mark"))).toEqual(["compacted", "compacted", "new"]);
  expect(list.querySelector(".text-conversation")).toBeNull();
  expect(rows[0]!.textContent).toContain("50%");
  expect(rows[0]!.textContent).toContain("10%");
  expect(rows[0]!.textContent).toContain("−400k");
  expect(rows[2]!.textContent).toContain("work breakpoint");
  // What a compaction and a new conversation are is a press on the ? away.
  fireEvent.click(list.querySelector<HTMLElement>('[aria-label="About compactions and fresh starts"]')!);
  const help = await waitFor(() => document.querySelector<HTMLElement>("[data-conversation-help]")!);
  expect(help.textContent).toContain("the conversation restarts from the task's records (what the Context tab shows)");
  expect([...help.querySelectorAll("[data-conversation-mark]")].map(el => el.getAttribute("data-conversation-mark"))).toEqual(["compacted", "new"]);
  expect(help.querySelector(".text-conversation")).toBeNull();
});

test("a row's head says who sent it and on which model, in the same place closed and open; you have no model", async () => {
  await inEnglish();
  const data = screenData(tree({ tasks: [dto()], history: { T1: historyFixture([
    { id: "Lsaid", kind: "report", at: "2026-09-24T12:05:00Z", title: "Caption restored", summary: "The caption is back.",
      author: { kind: "owner", profileKey: "claude", modelId: "opus", effort: "high" } },
    { id: "Lasked", kind: "request", at: "2026-09-24T12:00:00Z", by: "human", title: "Restore the sample caption", summary: "Restore the sample caption\n\nAs it was." }]) } }));
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  const report = await waitFor(() => document.querySelector<HTMLElement>('[data-report-key="log:T1:Lsaid"]')!);
  const yours = document.querySelector<HTMLElement>('[data-report-key="request:Lasked"]')!;
  const head = (row: HTMLElement) => row.querySelector<HTMLElement>("button[aria-expanded]")!;
  const tag = (row: HTMLElement) => head(row).querySelector<HTMLElement>("[data-row-name] [data-row-ends] [data-row-end]")!;
  const says = (row: HTMLElement) => ({ open: head(row).getAttribute("aria-expanded"), who: tag(row).getAttribute("data-row-end"), model: tag(row).querySelector("[data-row-agent]")?.textContent ?? null });
  // Either way round: whatever stands open first, each row is pressed once and says the same before and after.
  for (const [row, who, model] of [[report, "self", "opus(high)"], [yours, "you", null]] as const) {
    const before = says(row);
    expect(before).toMatchObject({ who, model });
    fireEvent.click(head(row));
    await waitFor(() => expect(says(row).open).not.toBe(before.open));
    expect(says(row)).toMatchObject({ who, model });
    // It is said once, on the head: no line under it says who again.
    expect(row.querySelectorAll("[data-row-end]")).toHaveLength(1);
  }
  // Closed with more to open, pointed at, or lit from elsewhere (a jump, its mark on the list's line), the record takes
  // the ground on itself, lit also a ring: one rule for every kind, with no part of its own for it and no layer over the rail. Open, it
  // keeps its ground; the pointer on it alone does not light it.
  const record = report.querySelector<HTMLElement>("[data-record]")!;
  // Its words stand in as the work's box's do (16px, 12px on a phone), its mark still on the rail.
  for (const rule of ["data-opens:hover:bg-row-pointed", "[&[data-lit]:not(:hover)]:bg-row-pointed", "data-lit:outline-2", "px-4", "narrow:px-3", "[--gutter:--spacing(8)]", "narrow:[--gutter:--spacing(7)]"]) expect(record.className).toContain(rule);
  for (const _ of [0, 1]) {
    expect(record.hasAttribute("data-opens")).toBe(head(report).getAttribute("aria-expanded") === "false");
    fireEvent.click(head(report));
  }
  expect(record.className).not.toMatch(/isolate|z-1/);
  expect(report.querySelector("[data-row-ground]")).toBeNull();
  expect(head(report).className).not.toMatch(/hover:bg-(row-)?hover|peer\/head|-mx-/);
  expect(report.querySelector("[data-record] [data-rail-time] [data-timeline-mark]")?.getAttribute("class")).toContain("z-1");
  // The head is one size of text at every width: who said it is never set smaller than its time and kind.
  for (const part of report.querySelectorAll("[data-row-name], [data-row-ends], [data-row-end]")) expect(part.className).not.toMatch(/text-micro/);
  // Open, its copy stands left of its chevron, and the head keeps that room free of its words: the room is taken in the
  // name's own column, so the third column's width never changes with the open state.
  const room = () => head(report).querySelector(":scope > .col-start-3")!.className;
  const named = () => head(report).querySelector<HTMLElement>(":scope > [data-row-name]")!.className;
  expect(room()).not.toContain("pl-7");
  expect(named()).not.toContain("pr-7");
  fireEvent.click(head(report));
  await waitFor(() => expect(named()).toContain("pr-7 narrow:pr-6"));
  expect(room()).not.toContain("pl-7");
  // An agent's name is never cut to less than its first letters; one end alone keeps its agent at any width.
  const agent = tag(report).querySelector<HTMLElement>("[data-row-agent]")!;
  expect(agent.className).toContain("minmax(3ch,1fr)");
  expect(agent.className).not.toContain("group-data-feed-tight/feed:hidden");
  // Whether the column is too narrow for two ends' agents is said once, on the feed (no query of its width by each row).
  const feed = document.querySelector<HTMLElement>("[data-report-feed]")!;
  expect(feed.className).toContain("group/feed");
  expect(feed.className).not.toContain("@container");
  expect(feed.hasAttribute("data-feed-tight")).toBe(true);
  // The owner's line is the grey as light as your colour and the Coordinator's, not the ink.
  expect(report.className).toContain("[--tint:var(--muted)]");
  // The agent's name alone gives way where the line is short; who it is and the effort are never cut.
  expect(tag(report).querySelector("[data-agent-name]")?.className).toContain("cap-truncate");
  expect(tag(report).querySelector("[data-row-party]")?.className).toContain("flex-none");
  expect(tag(report).querySelector("[data-agent-effort]")?.className).toContain("whitespace-nowrap");
});

test("a stop the AI stack carried on goes to the AI that took over; with nothing more to say, its row does not open", async () => {
  await inEnglish();
  const data = screenData(tree({ tasks: [dto()], history: { T1: historyFixture([{ id: "R1", kind: "error", title: "exit",
    cause: "session_limit", carriedOn: true, author: { kind: "owner", profileKey: "claude", modelId: "opus", effort: "high" },
    recipient: { role: "owner", profileKey: "codex", modelId: "gpt-6.2-sol", effort: "high" } }]) } }));
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  const row = await waitFor(() => document.querySelector<HTMLElement>('[data-row-words]')!.closest<HTMLElement>("li")!);
  const ends = row.querySelector("[data-row-ends]");
  expect(ends?.textContent).toContain("gpt-6.2-sol");
  expect([...ends!.querySelectorAll("[data-agent-mark]")].map(mark => mark.getAttribute("data-agent-mark"))).toEqual(["claude", "codex"]);
  expect(row.querySelector("[data-row-ends]")?.textContent).not.toContain("You");
  expect(row.querySelector("[data-row-words]")?.textContent).toContain("the 5-hour usage limit");
  // Its reason is said whole on the closed row (never cut) and it has no body: no toggle, whatever its width.
  expect(row.querySelector("button[aria-expanded]")).toBeNull();
  expect(row.querySelector("[data-row-whole] [data-row-words]")?.className).not.toContain("line-clamp");
});

test("while the next AI works, the report feed explains its takeover with the preceding Run's recorded cause", async () => {
  await inEnglish();
  const data = screenData(tree({ placements: [workingPlacement("P1")], runs: [
    run("R1", { state: "running", endedAt: null, activity: note("Continuing the request") }),
    run("R2", { state: "failed", reason: "exit", agent: "claude", supersededBy: "R1",
      availability: { cause: "model_limit" } }),
  ] }));
  useViewStore.getState().openTask("T1", { reader: true });
  render(<TestWorkspace data={data}><Reader mode="embedded" /></TestWorkspace>);
  expect(document.querySelector("[data-working-took-over]")?.textContent).toContain("the model's usage limit");
});

test("top-of-feed window protection keeps visible rows, opened rows, open repeats, open reply slips and active images without measuring far-offscreen rows", async () => {
  await inEnglish();
  queryClient.clear();
  onTestFinished(() => useViewStore.setState(useViewStore.getInitialState()));
  const events = historyFixture(Array.from({ length: 30 }, (_, index) => {
    const n = 30 - index;
    const id = `L${String(n).padStart(2, "0")}`;
    const at = new Date(Date.UTC(2026, 8, 24, 15, 0, n)).toISOString();
    // Put a repeated pair at index 18-19 (L12/L11), a dialogue with a reply slip at index 21-22 (R22/D23), and an image at index 25 (L05).
    if (index === 18 || index === 19) return { id, kind: "comment" as const, at, title: "Repeated note", summary: "Repeated body" };
    if (index === 21) return { id: "R22", kind: "request" as const, at, by: "main" as const, message: "D23", turn: { key: "D23", part: "covered" as const }, title: "Slip task", summary: "Slip body" };
    if (index === 22) return { id: "D23", kind: "dialogue" as const, at, turn: { key: "D23", part: "ask" as const }, title: "Asked slip", summary: "Reply with slip" };
    if (index === 25) return { id, kind: "comment" as const, at, title: `Row ${id}`, summary: "See ![chart](chart.png)" };
    return { id, kind: "comment" as const, at, title: `Row ${id}`, summary: `Body ${id}` };
  }));
  const value = tree({
    tasks: [dto({ files: [{ name: "chart.png", size: 128, at, revision: "1" }] })],
    history: { T1: events },
  });
  const data = screenData(value);
  render(
    <TestWorkspace data={data}>
      <div data-reader-content="" style={{ height: 300 }}>
        <ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} />
      </div>
    </TestWorkspace>,
  );
  // Wait for staged mounting to finish all 29 rendered rows (L12 folds L11; D23's reply row folds R22 as a slip).
  const rendered = await waitFor(() => {
    const list = [...document.querySelectorAll<HTMLElement>("li[data-report-key], li[data-reply-of]")];
    expect(list).toHaveLength(29);
    return list;
  });
  const area = document.querySelector<HTMLElement>("[data-reader-content]")!;
  Object.defineProperties(area, {
    scrollTop: { value: 0, configurable: true },
    clientHeight: { value: 300, configurable: true },
    scrollHeight: { value: 4000, configurable: true },
  });
  area.getBoundingClientRect = () => new DOMRect(0, 0, 390, 300);

  const measured = new Set<number>();
  rendered.forEach((row, index) => {
    row.getBoundingClientRect = () => {
      measured.add(index);
      return new DOMRect(0, index * 100, 390, 80);
    };
  });

  const query = readQuery(queryClient, resources.history(value.root, "T1").queryKey)!;

  // 1. At top: keeps the 3 visible rows (indices 0, 1, 2 -> L30, L29, L28) and never measures far-offscreen rows.
  expect(historyProtection(query)).toEqual({ kind: "through", cursor: historyCursor(events[2]!) });
  expect([...measured].filter(index => index >= 5)).toEqual([]);

  // 2. Opening an offscreen row (index 15 -> L15) extends protection through that row without measuring far-offscreen rows.
  const row15 = rendered[15]!;
  fireEvent.click(row15.querySelector<HTMLElement>("button[aria-expanded]")!);
  await waitFor(() => expect(row15.querySelector("button[aria-expanded]")?.getAttribute("aria-expanded")).toBe("true"));
  // Clear URL event so protection relies on the opened row (`chosen`) rather than `viewStore.event`.
  act(() => useViewStore.getState().setEvent(null));
  measured.clear();
  expect(historyProtection(query)).toEqual({ kind: "through", cursor: historyCursor(events[15]!) });
  expect([...measured].filter(index => index >= 5)).toEqual([]);

  // 3. Opening a nested repeat RowFold on index 18 (L12 holding older L11) keeps through L11.
  const row18 = rendered[18]!;
  fireEvent.click(row18.querySelector<HTMLElement>("button[aria-expanded]")!);
  const olderButton = await waitFor(() => {
    const buttons = [...row18.querySelectorAll<HTMLElement>("button[aria-expanded]")];
    expect(buttons.length).toBeGreaterThan(1);
    return buttons[1]!;
  });
  fireEvent.click(olderButton);
  await waitFor(() => expect(olderButton.getAttribute("aria-expanded")).toBe("true"));
  // Clear URL event so protection relies on the open RowFold holding L11.
  act(() => useViewStore.getState().setEvent(null));
  expect(historyProtection(query)).toEqual({ kind: "through", cursor: historyCursor(events[19]!) });

  // 4. Opening an offscreen reply slip (R22 under D23's reply row) extends protection through R22 and releases it when closed.
  const slipButton = document.querySelector<HTMLElement>('li[data-reply-of$=":D23"] [data-row-slips] button[aria-expanded]')!;
  fireEvent.click(slipButton);
  await waitFor(() => expect(slipButton.getAttribute("aria-expanded")).toBe("true"));
  act(() => useViewStore.getState().setEvent(null));
  expect(historyProtection(query)).toEqual({ kind: "through", cursor: historyCursor(events[21]!) });
  fireEvent.click(slipButton);
  await waitFor(() => expect(slipButton.getAttribute("aria-expanded")).toBe("false"));
  expect(historyProtection(query)).toEqual({ kind: "through", cursor: historyCursor(events[19]!) });

  // 5. Opening an image on index 25 (L05) extends protection through L05.
  const imageEvent = events[25]!;
  const imageId = markdownMediumId(`log:T1:${imageEvent.id}`, { kind: "file", occurrence: 0, path: "chart.png", alt: "chart" });
  act(() => useViewStore.getState().setImage(imageId));
  await waitFor(() => expect(historyProtection(query)).toEqual({ kind: "through", cursor: historyCursor(imageEvent) }));
});

test("a request carrying reference data folds its input command for both external and automation requests, but not when quoted", async () => {
  await inEnglish();
  const reqId = "11111111-1111-4111-8111-111111111111";
  const otherId = "22222222-2222-4222-8222-222222222222";
  const note = automationInputNote("T1", reqId);
  const data = screenData(tree({
    tasks: [dto({ state: "doing" })],
    history: {
      T1: historyFixture([
        { id: otherId, kind: "request", at: "2026-09-24T09:20:00Z", by: "human", summary: `Quoted note:${note}` },
        { id: reqId, kind: "request", at: "2026-09-24T09:10:00Z", by: "human", summary: `Inspect the payload${note}` },
      ]),
    },
  }));
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);

  const ownRow = document.querySelector<HTMLElement>(`[data-report-key="request:${reqId}"]`)!;
  const quotedRow = document.querySelector<HTMLElement>(`[data-report-key="request:${otherId}"]`)!;
  expect(ownRow).not.toBeNull();
  expect(quotedRow).not.toBeNull();

  // Expand both rows to inspect their rendered bodies.
  for (const row of [ownRow, quotedRow]) {
    const toggle = row.querySelector<HTMLElement>("button[aria-expanded]");
    if (toggle?.getAttribute("aria-expanded") === "false") fireEvent.click(toggle);
  }
  await waitFor(() => expect(ownRow.querySelector("[data-handed-input]")).not.toBeNull());
  expect(ownRow.textContent).toContain("Inspect the payload");
  expect(ownRow.textContent).not.toContain("alpacawork automation input --task T1");

  expect(quotedRow.querySelector("[data-handed-input]")).toBeNull();
  expect(quotedRow.textContent).toContain("alpacawork automation input --task T1");
});
