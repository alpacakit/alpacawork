import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import { TestCoordinatorCard } from "./coordinator-card-fixture";
import { servedTurn, setConversationState, SERVED, snapshotJson } from "./conversation-fixture";
import { useConversation } from "../src/features/coordinator/coordinator";
import { opening } from "../src/features/coordinator/read-boundary";
import type { CoordinatorTurn } from "../src/data/coordinator";
import { TestWorkspace, dto, homeFixture, logEntry, run, screenData, tree } from "./fixtures";

const at = "2026-10-19T08:00:00.000Z";
const turn = (id: string, extra: Partial<CoordinatorTurn>) => servedTurn("conversation-1", { id, at, ask: id, attachments: [],
  status: "running", waiting: false, answer: null, answeredAt: null, seen: true, error: null, result: null, ...extra });
const made = (id: string, message: string, extra: Parameters<typeof dto>[0] = {}) => dto({ id, title: `Title of ${id}`, state: "todo",
  log: [logEntry({ at, actor: { kind: "main", provider: "screen", conversationId: "conversation-1", message } })], ...extra });

beforeAll(() => startI18n());
afterEach(() => { cleanup(); vi.unstubAllGlobals(); setConversationState(useConversation.getInitialState()); });

const wrote = (task: string, kind: "created" | "request_accepted", words?: string) => ({ task, record: `${task}-${kind}`, kind, toState: null, ...words ? { words } : {} });

test("a message lists the Tasks its words went to while it works, and keeps the same list under its answer", () => {
  vi.stubGlobal("fetch", vi.fn().mockImplementation(() => Promise.resolve(new Response(snapshotJson(useConversation.getState().conversation)))));
  const data = screenData(tree({ tasks: [made("T1", "ask"), made("T2", "added", { state: "doing" }), made("T3", "earlier"), made("T4", "added")],
    home: homeFixture([{ taskId: "T1", section: "todo" }, { taskId: "T2", section: "doing" }, { taskId: "T4", section: "todo" }]),
    runs: [run("R1", { taskId: "T2", state: "running", endedAt: null }), run("R2", { taskId: "T4", state: "running", endedAt: null })], runningRuns: { T2: 1, T4: 1 } }));
  // T4's Run has started before its Task's state says so: it is at work, not back to only created.
  for (const working of data.tasks.filter(task => task.id === "T2" || task.id === "T4")) working.rowFacts = { ...working.rowFacts, status: { kind: "running", since: Date.parse(at) } };
  const mine = [wrote("T1", "created")], theirs = [wrote("T2", "created"), wrote("T2", "request_accepted", "Fix the margin."), wrote("T4", "created")];
  const show = (status: CoordinatorTurn["status"]) => {
    const receipt = (writes: typeof mine) => status === "running" ? { written: writes } : { result: { writes, refused: [], automations: [] } };
    const turns = [turn("ask", { status, ...(status === "succeeded" && { answer: "Done.", answeredAt: at }), ...receipt(mine) }),
      turn("added", { status: "joined", into: "ask", ...receipt(theirs) })];
    setConversationState({ conversation: { id: "conversation-1", nextLaunch: { agent: "claude", values: {} }, ...SERVED, busy: status === "running", admitted: {}, cancelled: [], turns },
      open: true, expanded: true, opening: opening(turns) });
  };
  const list = () => document.querySelector<HTMLElement>('[data-coordinator-message="ask"] [data-coordinator-handoff]')!;
  const rows = () => [...list().querySelectorAll<HTMLElement>("[data-handoff]")];
  const gliding = () => list().querySelectorAll(".motion-safe\\:animate-plane-glide").length;
  show("running");
  render(<TestWorkspace data={data}><TestCoordinatorCard /></TestWorkspace>);
  expect(rows().map(row => row.dataset.handoffLive)).toEqual(["T1", "T2", "T4"]);
  expect(rows()[0]!.textContent).toBe(`T1Title of T1${i18n.t("ui:coordinatorCard.created")}`);
  expect(rows()[1]!.textContent).toBe(`T2Title of T2${i18n.t("ui:state.doing")}`);
  expect(rows()[2]!.textContent).toBe(`T4Title of T4${i18n.t("ui:state.doing")}`);
  // Only the plane of a Task at work moves, and only a Task that was told something unfolds it.
  expect(gliding()).toBe(2);
  expect(rows().map(row => row.querySelectorAll("[aria-expanded]").length)).toEqual([0, 1, 0]);
  fireEvent.click(rows()[1]!.querySelector("[aria-expanded]")!);
  expect(list().textContent).toContain("Fix the margin.");
  const before = list();
  act(() => show("succeeded"));
  expect(list()).toBe(before);
  expect(list().textContent).toContain("Fix the margin.");
  expect(rows()[1]!.querySelector("[aria-expanded]")!.getAttribute("aria-expanded")).toBe("true");
  expect(list().compareDocumentPosition(document.querySelector("[data-ask-answer]")!) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  expect([gliding(), list().querySelectorAll("[data-handoff-live]").length]).toEqual([0, 0]);
  act(() => show("failed"));
  expect(rows()).toHaveLength(3);
});
