import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import { TestCoordinatorCard } from "./coordinator-card-fixture";
import { servedTurn, setConversationState, SERVED, snapshotJson } from "./conversation-fixture";
import { useConversation } from "../src/features/coordinator/coordinator";
import { opening } from "../src/features/coordinator/read-boundary";
import { openSettingsAddress, useDialogStore } from "../src/state/dialog-store";
import type { CoordinatorTurn } from "../src/data/coordinator";
import { TestWorkspace, dto, logEntry, screenData, tree } from "./fixtures";

const at = "2026-10-19T08:00:00.000Z";
const turn = (id: string, extra: Partial<CoordinatorTurn>) => servedTurn("conversation-1", { id, at, ask: id, attachments: [],
  status: "running", waiting: false, answer: null, answeredAt: null, seen: true, error: null, result: null, ...extra });
const made = (id: string, message: string, extra: Parameters<typeof dto>[0] = {}) => dto({ id, title: `Title of ${id}`, state: "todo",
  log: [logEntry({ at, actor: { kind: "main", provider: "screen", conversationId: "conversation-1", message } })], ...extra });

beforeAll(() => startI18n());
afterEach(() => { cleanup(); vi.unstubAllGlobals(); setConversationState(useConversation.getInitialState()); });

const wrote = (task: string, kind: "created" | "request_accepted", words?: string) => ({ task, record: `${task}-${kind}`, kind, toState: null, ...words ? { words } : {} });

test("a message shows a slip for each Task it has told something while it works, and keeps the same slips under its answer", () => {
  vi.stubGlobal("fetch", vi.fn().mockImplementation(() => Promise.resolve(new Response(snapshotJson(useConversation.getState().conversation)))));
  const data = screenData(tree({ tasks: [made("T1", "ask"), made("T2", "added"), made("T3", "earlier")] }));
  const mine = [wrote("T1", "created")], theirs = [wrote("T2", "created"), wrote("T2", "request_accepted", "Fix the margin.")];
  const show = (status: CoordinatorTurn["status"], ours = mine) => {
    const receipt = (writes: typeof mine) => status === "running" ? { written: writes } : { result: { writes, refused: [], automations: [] } };
    const turns = [turn("ask", { status, ...(status === "succeeded" && { answer: "Done.", answeredAt: at }), ...receipt(ours) }),
      turn("added", { status: "joined", into: "ask", ...receipt(theirs) })];
    setConversationState({ conversation: { id: "conversation-1", nextLaunch: { agent: "claude", values: {} }, ...SERVED, busy: status === "running", admitted: {}, cancelled: [], turns },
      open: true, expanded: true, opening: opening(turns) });
  };
  const list = () => document.querySelector<HTMLElement>('[data-coordinator-message="ask"] [data-coordinator-handoff]')!;
  const rows = () => [...list().querySelectorAll<HTMLElement>("[data-handoff]")];
  const says = () => rows().map(row => row.querySelector("[data-handoff-open-task]")!.previousElementSibling!.textContent);
  const gliding = () => list().querySelectorAll(".motion-safe\\:animate-plane-glide").length;
  const sent = (task: string) => i18n.t("ui:coordinatorCard.handoff.request", { task });
  show("running");
  render(<TestWorkspace data={data}><TestCoordinatorCard /></TestWorkspace>);
  // T1 is only created so far: nothing has been sent to it yet.
  expect(says()).toEqual([sent("T2")]);
  fireEvent.click(rows()[0]!.querySelector("[aria-expanded]")!);
  expect(list().textContent).toContain("Fix the margin.");
  const slip = rows()[0]!;
  act(() => show("running", [...mine, wrote("T1", "request_accepted", "Print it.")]));
  expect(says()).toEqual([sent("T1"), sent("T2")]);
  expect(gliding()).toBe(2);
  act(() => show("succeeded", [...mine, wrote("T1", "request_accepted", "Print it.")]));
  expect(rows()[1]).toBe(slip);
  expect(slip.querySelector("[aria-expanded]")!.getAttribute("aria-expanded")).toBe("true");
  expect(list().compareDocumentPosition(document.querySelector("[data-ask-answer]")!) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  expect(gliding()).toBe(0);
});

test("words coming in at work move the slips under them, never the work's line; standing on as the answer they move nothing", () => {
  vi.stubGlobal("fetch", vi.fn().mockImplementation(() => Promise.resolve(new Response(snapshotJson(useConversation.getState().conversation)))));
  // Laid out: the words 100px tall, over the slips.
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(() => document.querySelector("[data-working-words], [data-ask-answer]") ? 100 : 0);
  vi.stubGlobal("DOMMatrixReadOnly", class { m42 = 0; });
  const moved: [Element, Keyframe][] = [], own = (name: string) => Object.getOwnPropertyDescriptor(Element.prototype, name), native = { animate: own("animate"), getAnimations: own("getAnimations") };
  Object.defineProperty(Element.prototype, "getAnimations", { configurable: true, value: () => [] });
  Object.defineProperty(Element.prototype, "animate", { configurable: true, writable: true, value(this: Element, frames: Keyframe[]) {
    moved.push([this, frames[0]!]);
    return { id: "", cancel() {}, finished: new Promise(() => {}), addEventListener() {} };
  } });
  try {
    const base = screenData(tree({ tasks: [made("T1", "ask")] }));
    const working = (words: string | null) => ({ ...base, info: { ...base.info, coordinatorWork: { conversation: "conversation-1", turn: "ask", run: "R1", name: null, latestStep: null, stepEvents: 0, stepsStarted: 0, words } } });
    const writes = [wrote("T1", "request_accepted", "Print it.")];
    const show = (extra: Partial<CoordinatorTurn>) => {
      const turns = [turn("ask", extra)];
      setConversationState({ conversation: { id: "conversation-1", nextLaunch: { agent: "claude", values: {} }, ...SERVED, busy: extra.status !== "succeeded", admitted: {}, cancelled: [], turns },
        open: true, expanded: true, opening: opening(turns) });
    };
    const page = (words: string | null) => <TestWorkspace data={working(words)}><TestCoordinatorCard /></TestWorkspace>;
    show({ written: writes });
    const view = render(page(null));
    const slips = document.querySelector("[data-coordinator-handoff]")!;
    moved.length = 0;
    view.rerender(page("Done."));
    const words = document.querySelector("[data-working-words]")!.parentElement!;
    expect(moved).toEqual([[slips, { transform: "translateY(-100px)" }], [words, { clipPath: "inset(0px 0px 100px 0px)" }], [words, { opacity: 0 }]]);
    moved.length = 0;
    act(() => show({ status: "succeeded", answer: "Done.", answeredAt: at, result: { writes, refused: [], automations: [] } }));
    expect(document.querySelector("[data-ask-answer]")!.parentElement).toBe(words);
    expect(moved.filter(([element]) => element === slips || element === words)).toEqual([]);
    // Words at work are cut at a length: the whole answer goes on from them, so what is being read is neither faded in again nor drawn anew.
    show({ written: writes });
    view.rerender(page("The first part.\n\nThe second part is cu"));
    const [read, cut] = words.querySelectorAll("p");
    moved.length = 0;
    act(() => show({ status: "succeeded", answer: "\nThe first part.\r\n\r\nThe second part is cut here.\r\n\r\nThe rest.\n", answeredAt: at, result: { writes, refused: [], automations: [] } }));
    expect([...words.querySelectorAll("p")].map(each => each.textContent)).toEqual(["The first part.", "The second part is cut here.", "The rest."]);
    expect(words.querySelectorAll("p")[0]).toBe(read);
    expect(words.querySelectorAll("p")[1]).toBe(cut);
    expect(moved.filter(([element, frame]) => element === words && "opacity" in frame)).toEqual([]);
    // With no step taken, the work's line leaves as the answer comes: its room closes over the words, and carries what comes new under them too.
    show({});
    view.rerender(page("Nothing to run."));
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(() => document.querySelector("[data-ask-answer]") ? 0 : 30);
    moved.length = 0;
    act(() => show({ status: "succeeded", answer: "Nothing to run.", answeredAt: at, result: { writes: [], refused: [], automations: [] } }));
    const reply = document.querySelector("[data-coordinator-reply]")!;
    expect(reply.querySelector("[data-coordinator-handoff]")).not.toBeNull();
    expect(moved.filter(([element]) => reply.contains(element))).toEqual([[document.querySelector("[data-ask-answer]")!.parentElement, { paddingTop: "30px" }]]);
    // An answer of other words is new there, and fades in.
    show({ written: writes });
    view.rerender(page("Checking the files."));
    moved.length = 0;
    act(() => show({ status: "succeeded", answer: "All the files are in order.", answeredAt: at, result: { writes, refused: [], automations: [] } }));
    expect(moved).toContainEqual([words, { opacity: 0 }]);
  } finally {
    for (const [name, had] of Object.entries(native)) if (had) Object.defineProperty(Element.prototype, name, had); else Reflect.deleteProperty(Element.prototype, name);
    vi.restoreAllMocks();
  }
});

function showReceipts(turns: CoordinatorTurn[]) {
  vi.stubGlobal("fetch", vi.fn().mockImplementation(() => Promise.resolve(new Response(snapshotJson(useConversation.getState().conversation)))));
  setConversationState({ conversation: { id: "conversation-1", nextLaunch: { agent: "claude", values: {} }, ...SERVED, busy: false, admitted: {}, cancelled: [], turns },
    open: true, expanded: true, opening: opening(turns) });
  render(<TestWorkspace data={screenData(tree({ tasks: [] }))}><TestCoordinatorCard /></TestWorkspace>);
  return document.querySelector<HTMLElement>("[data-coordinator-handoff]")!;
}

test("only a change with details unfolds and a mismatched selection stays visible", () => {
  const turns = [turn("ask", { status: "succeeded", answer: "Done.", answeredAt: at, automation: "A2", result: {
    writes: [], refused: [], automations: [{ automationId: "A3", name: "Signal", deleted: false, revision: 1, kind: "created", badgeMatch: "mismatch",
      schedule: { cron: "0 9 * * 1-5", timezone: "Asia/Tokyo" } }],
    changes: [{ kind: "setting", project: null, area: "notifications" }],
  } })];
  try {
    const slips = showReceipts(turns);
    const expand = within(slips).getByRole("button", { expanded: false });
    expect(slips.textContent).not.toContain("Signal");
    expect(slips.textContent).toContain("A2");
    expect(slips.textContent).toContain("A3");
    fireEvent.click(expand);
    expect(slips.textContent).toContain("Signal");
    expect(slips.textContent).toContain("9:00");
    fireEvent.click(within(slips).getByRole("button", { name: new RegExp(i18n.t("ui:coordinatorCard.handoff.openSettings")) }));
    expect(openSettingsAddress()).toBe("notifications");
  } finally {
    useDialogStore.setState(useDialogStore.getInitialState(), true);
  }
});

test("a reply shares one link across named model rows and offers history for a missing check", () => {
  const row = (work: string, title: string, seq: number, action: "updated" | "removed") => ({
    kind: "history", seq, action, project: null, title,
    target: { kind: "model-rule", id: JSON.stringify({ kind: "row", project: null, work }) },
  } as const);
  const turns = [turn("ask", { status: "succeeded", answer: "Done.", answeredAt: at, result: {
    writes: [], refused: [], automations: [], changes: [
      row("W1", "Drafting", 1, "updated"), row("W2", "Proofreading", 2, "removed"), row("W1", "Writing", 3, "updated"),
      { kind: "history", seq: 5, action: "updated", project: null, title: "Writing",
        target: { kind: "model-rule", id: JSON.stringify({ kind: "order", project: null, work: "W1", coordinator: false, target: null }) },
        summary: { kind: "model", before: [{ agent: "claude", model: "old-model", effort: "high" }],
          after: [{ agent: "codex", model: "new-model", effort: "medium" }] } },
      { kind: "history", seq: 4, action: "created", project: "P1", target: { kind: "check", id: "K3" }, title: "Layout", gone: true,
        summary: { kind: "check", path: "Screens", pass: "All controls fit." } },
    ],
  } })];
  try {
    const slips = within(showReceipts(turns));
    const settings = slips.getByRole("button", { name: /Writing.*Proofreading/ });
    expect(slips.getAllByRole("button", { expanded: false })).toHaveLength(2);
    expect(slips.getAllByRole("button")).toHaveLength(4);
    expect(slips.queryByText(/Writing/)).toBeNull();
    for (const button of slips.getAllByRole("button", { expanded: false })) fireEvent.click(button);
    expect(slips.queryByText(/Drafting/)).toBeNull();
    expect(slips.getByText(/Proofreading/)).toBeTruthy();
    expect(slips.getByLabelText("old-model(high)").compareDocumentPosition(slips.getByLabelText("new-model(medium)"))
      & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(slips.getByText(/P1.*Screens/)).toBeTruthy();
    expect(slips.getByText("All controls fit.")).toBeTruthy();
    expect(slips.getByRole("button", { name: /Layout/ }).getAttribute("aria-label")).toContain(i18n.t("ui:coordinatorCard.handoff.openHistory"));
    fireEvent.click(settings);
    expect(openSettingsAddress()).toBe("models");
  } finally {
    useDialogStore.setState(useDialogStore.getInitialState(), true);
  }
});

test("a settings receipt compares each saved value and shows only the counts for exclusion rules", () => {
  const turns = [turn("ask", { status: "succeeded", answer: "Done.", answeredAt: at, result: {
    writes: [], refused: [], automations: [], changes: [
      { kind: "setting", area: "general", project: null, summary: { kind: "general", fields: [
        { key: "language", before: "en", after: "ja" }, { key: "theme", before: "light", after: "dark" },
      ] } },
      { kind: "setting", area: "exclusions", project: null, summary: { kind: "exclusions", added: 1, removed: 2 } },
    ],
  } })];
  const slips = within(showReceipts(turns));
  for (const button of slips.getAllByRole("button", { expanded: false })) fireEvent.click(button);
  const languages = new Intl.DisplayNames(i18n.language, { type: "language" });
  expect(slips.getAllByRole("definition").map(field => field.textContent)).toEqual([
    i18n.t("panels:settings.personal.language"), languages.of("en"), languages.of("ja"),
    i18n.t("panels:settings.personal.theme"), i18n.t("panels:settings.personal.option.light"), i18n.t("panels:settings.personal.option.dark"),
    i18n.t("ui:coordinatorCard.handoff.count", { count: 1 }), i18n.t("ui:coordinatorCard.handoff.count", { count: 2 }),
  ]);
});

test("closed receipts distinguish the same operation across scopes", () => {
  const slips = showReceipts([turn("ask", { status: "succeeded", answer: "Done.", answeredAt: at, result: {
    writes: [], refused: [], automations: [], changes: [
      { kind: "history", seq: 1, project: null, target: { kind: "policy", id: "*" }, action: "updated" },
      { kind: "history", seq: 2, project: "P1", target: { kind: "policy", id: "P1" }, action: "updated" },
      { kind: "setting", area: "notifications", project: "P1" },
      { kind: "setting", area: "notifications", project: "P2" },
    ],
  } })]);
  const labels = [...slips.querySelectorAll("[data-handoff=handed]")].map(row => row.firstElementChild!.textContent);
  expect(labels).toEqual([i18n.t("changes:scope.global"), "P1", "P1", "P2"].map(scope => expect.stringContaining(scope)));
  expect(new Set(labels).size).toBe(4);
});

test("expanding repeated actions adds the earlier action without repeating the latest one", () => {
  const automation = { automationId: "A3", deleted: false, badgeMatch: "match" } as const;
  const slips = showReceipts([turn("ask", { status: "succeeded", answer: "Done.", answeredAt: at, result: {
    writes: [], refused: [], automations: [
      { ...automation, revision: 1, kind: "enabled" }, { ...automation, revision: 2, kind: "disabled" },
    ],
  } })]);
  fireEvent.click(within(slips).getByRole("button", { expanded: false }));
  for (const action of ["enabled", "disabled"] as const) {
    const label = i18n.t(`ui:coordinatorCard.automationResult.${action}`, { id: automation.automationId });
    expect(slips.textContent!.split(label)).toHaveLength(2);
  }
});
