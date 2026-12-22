import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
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

test("a message lists the Tasks it made until it is answered, each with how it stands", () => {
  vi.stubGlobal("fetch", vi.fn().mockImplementation(() => Promise.resolve(new Response(snapshotJson(useConversation.getState().conversation)))));
  const data = screenData(tree({ tasks: [made("T1", "ask"), made("T2", "added", { state: "doing" }), made("T3", "earlier"),
    dto({ id: "T4", title: "Title of T4", log: [logEntry({ at })] })],
    home: homeFixture([{ taskId: "T1", section: "todo" }, { taskId: "T2", section: "doing" }]),
    runs: [run("R1", { taskId: "T2", state: "running", endedAt: null })], runningRuns: { T2: 1 } }));
  const working = data.tasks.find(task => task.id === "T2")!;
  working.rowFacts = { ...working.rowFacts, status: { kind: "running", since: Date.parse(at) } };
  const show = (status: CoordinatorTurn["status"]) => {
    const turns = [turn("ask", { status, ...(status === "succeeded" && { answer: "Done.", answeredAt: at, result: { writes: [], refused: [], automations: [] } }) }),
      turn("added", { status: "joined", into: "ask" })];
    setConversationState({ conversation: { id: "conversation-1", nextLaunch: { agent: "claude", values: {} }, ...SERVED, busy: status === "running", admitted: {}, cancelled: [], turns },
      open: true, expanded: true, opening: opening(turns) });
  };
  const rows = () => [...document.querySelectorAll<HTMLElement>('[data-coordinator-message="ask"] [data-created-task]')];
  show("running");
  render(<TestWorkspace data={data}><TestCoordinatorCard /></TestWorkspace>);
  expect(rows().map(row => row.dataset.createdTask)).toEqual(["T1", "T2"]);
  expect(rows()[0]!.textContent).toContain(i18n.t("ui:coordinatorCard.created"));
  expect(rows()[1]!.textContent).toContain(i18n.t("ui:state.doing"));
  cleanup();
  show("failed");
  render(<TestWorkspace data={data}><TestCoordinatorCard /></TestWorkspace>);
  expect(rows()).toHaveLength(2);
  cleanup();
  show("succeeded");
  render(<TestWorkspace data={data}><TestCoordinatorCard /></TestWorkspace>);
  expect(rows()).toEqual([]);
  expect(document.querySelector("[data-coordinator-handoff]")).toBeTruthy();
});
