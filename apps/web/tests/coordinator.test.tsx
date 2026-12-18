import { announceConversation, SERVED, type FixtureConversation, type FixtureTurn } from './conversation-fixture';
import { conversationSnapshot, snapshotJson, messageJson } from './conversation-fixture';
import { setConversationState } from './conversation-fixture';
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import { coordinatorMessageDigest, type CoordinatorMessageInput } from '@alpacawork/contract/coordinator';
import { TestCoordinatorCard } from "./coordinator-card-fixture";
import { useConversation } from "../src/features/coordinator/coordinator";
import { useViewStore } from "../src/state/view-store";
import { analysisHome } from "../src/features/analysis/place";
import { coordinatorErrorReason } from "../src/features/coordinator/parts";
import { notify, useToasts } from "../src/lib/notify";
import { ApiError } from '../src/data/client';
import { intentKey, readWriteIntents, submitWriteIntent, useWriteIntentStore } from '../src/data/write-intent';
import { readDrafts, useDraftStore } from '../src/features/forms/draft-store';
import { useDirectWriteRecovery } from '../src/features/reader/recovery';
import { markCoordinatorSeen, type CoordinatorTurn } from "../src/data/coordinator";
import { rememberWriteIdentity } from "../src/data/write-identity";
import { useConnection } from "../src/data/connection";
import { screenData, TestWorkspace, tree, dto, openReference } from "./fixtures";
import { setAutoSwipe } from "../src/features/reader/next-question";
import * as messageTimes from '../src/features/coordinator/message-time';
import { useDialogStore } from '../src/state/dialog-store';
import { activateEditor } from './editor-helper';

const empty = { id: "conversation-1", nextLaunch: { agent: 'claude', values: {} }, ...SERVED, busy: false, admitted: {}, cancelled: [], turns: [] };
const turn = { id: "turn-1", at: new Date().toISOString(), ask: "T13 ?",
  attachments: [], status: "running" as const, waiting: false, answer: null, seen: false, answeredAt: null, error: null, result: null };
/** The fetches a test answers; the skills catalog is answered for the AI the conversation goes to, the snippets as none. */
function stubFetch(fetcher: (...args: any[]) => any) {
  vi.stubGlobal("fetch", (url: string, ...args: any[]) => {
    if (url.startsWith("/api/coordinator/skills")) return Promise.resolve(reply({ status: "unavailable", profile: "claude", skills: [], reason: "test profile" }));
    if (url.startsWith("/api/commands/snippet/get")) return Promise.resolve(reply({ snippets: [], revision: "unsaved" }));
    return fetcher(url, ...args);
  });
}
async function writeEditor(text: string) {
  const field = await activateEditor();
  act(() => field.editor.commands.setContent({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] }));
}
const reply = (body: unknown) => new Response(snapshotJson(body), { status: 200 });
function retryReply(original: FixtureTurn, init: RequestInit) {
  const input = JSON.parse(String(init.body)) as CoordinatorMessageInput;
  const inputDigest = coordinatorMessageDigest(input);
  const conversation: FixtureConversation = { ...empty, turns: [{ ...original, sentAgain: true },
    { ...turn, id: input.id, ask: input.text, inputDigest, intent: input.intent, answers: input.answers }] };
  return reply({ ...conversationSnapshot(conversation), message: { id: input.id, status: 'running', inputDigest } });
}
beforeAll(() => startI18n());
// Store-only calls need the same live read basis as calls made by a rendered workspace.
beforeEach(() => {
  // Its sends from the input are read leaving their cards: auto-swipe on.
  setAutoSwipe(true);
  screenData(tree({ tasks: [dto(), dto({ id: "T13" })] }));
  // Store-only transport cases begin after a new admission has fixed the original epoch.
  for (const id of ["turn-1", "next"]) rememberWriteIdentity("/fixture", id, "initial");
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); setConversationState({ conversation: null, open: true, expanded: false, engaged: false, read: true, error: null }); });

test('selecting another Task leaves an unengaged conversation thread alone, while new turns and language still redraw it', async () => {
  await i18n.changeLanguage('en');
  const first: FixtureTurn = { ...turn, status: 'succeeded', answer: 'Stable answer', answeredAt: turn.at, seen: true };
  setConversationState({ conversation: { ...empty, turns: [first] }, open: false, expanded: false, engaged: false, read: true });
  useViewStore.setState({ selected: null, reader: { ...useViewStore.getState().reader, open: false } });
  const get = vi.fn().mockImplementation(() => { throw new Error('an unengaged card must not fetch'); });
  stubFetch(get);
  const formatted = vi.spyOn(messageTimes, 'messageTime');
  try {
    render(<TestWorkspace data={screenData(tree({ tasks: [dto(), dto({ id: 'T13' })] }))}><TestCoordinatorCard /></TestWorkspace>);
    // A folded card keeps the actual thread in its detached portal; it still must not format it on each selection.
    await waitFor(() => expect(formatted).toHaveBeenCalledWith(first.at, 'en'));
    formatted.mockClear();
    act(() => useViewStore.getState().openTask('T13', { reader: true }));
    expect(formatted).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
    act(() => setConversationState({ conversation: { ...empty, turns: [first, { ...first, id: 'turn-2', ask: 'New message' }] } }));
    expect(formatted).toHaveBeenCalled();
    formatted.mockClear();
    await act(async () => { await i18n.changeLanguage('ja'); });
    expect(formatted).toHaveBeenCalled();
    expect(formatted.mock.calls.some(([, language]) => language === 'ja')).toBe(true);
  } finally {
    formatted.mockRestore();
    await i18n.changeLanguage('en');
  }
});

test("coordinator failure codes become Japanese and English reasons", async () => {
  const reason = (error: CoordinatorTurn["error"]) => coordinatorErrorReason({ error });
  await i18n.changeLanguage("ja");
  expect(reason("conversation_busy")).toBe("会話が使用中です");
  expect(reason("launch")).toBe("エージェントを起動できませんでした");
  expect(reason("attachment_save")).toBe("返答の添付を保存できませんでした");
  await i18n.changeLanguage("en");
  expect(reason("conversation_busy")).toBe("The conversation is in use");
  expect(reason("output")).toBe("Could not read the reply");
  expect(reason("attachment_save")).toBe("Could not save the reply attachments");
});

test("a resolved cause replaces the general failure reason in both languages", async () => {
  const weekly = { error: "exit" as const, errorCause: { cause: "weekly_limit" as const } };
  const capacity = { error: "exit" as const, errorCause: { cause: "model_capacity" as const } };
  const general = { error: "exit" as const };
  await i18n.changeLanguage("ja");
  expect(coordinatorErrorReason(weekly)).toBe("週の利用上限に達しました");
  expect(coordinatorErrorReason(capacity)).toBe("モデルが混み合っています");
  expect(coordinatorErrorReason(general)).toBe("エージェントが途中で終了しました");
  await i18n.changeLanguage("en");
  expect(coordinatorErrorReason(weekly)).toBe("Weekly usage limit reached");
  expect(coordinatorErrorReason(capacity)).toBe("The model is at capacity");
  expect(coordinatorErrorReason(general)).toBe("The agent exited before finishing");
});

test("a failed turn says its cause and then the Run's error words in full, and only the words it has", async () => {
  await i18n.changeLanguage("en");
  const weekly = "You've hit your weekly limit · resets Nov 8, 8pm (Asia/Tokyo)";
  const long = `API Error: 500 ${"x".repeat(1500)}\nend`;
  const failed = (id: string, diagnostic?: Pick<CoordinatorTurn, "failure" | "errorCause">): FixtureTurn =>
    ({ ...turn, id, status: "failed", waiting: false, error: "exit", answeredAt: new Date().toISOString(), seen: true, ...diagnostic });
  stubFetch(vi.fn().mockResolvedValue(reply({ ...empty })));
  for (const [shown, reason, words] of [
    [failed("weekly", { errorCause: { cause: "weekly_limit" }, failure: { message: weekly } }), "Weekly usage limit reached", weekly],
    [failed("general", { failure: { message: long } }), "The agent exited before finishing", long],
    [failed("plain"), "The agent exited before finishing", null],
  ] as const) {
    setConversationState({ conversation: { ...empty, turns: [shown] }, open: true, expanded: true, read: true });
    const { unmount } = render(<TestWorkspace data={screenData(tree({ tasks: [dto(), dto({ id: "T13" })] }))}><TestCoordinatorCard /></TestWorkspace>);
    const alert = await screen.findByRole("alert");
    expect(alert.firstChild?.textContent).toBe(`Did not receive a reply: ${reason}`);
    expect(alert.querySelector("[data-coordinator-failure-message]")?.textContent ?? null).toBe(words);
    expect(screen.getByRole("button", { name: "Send again" })).toBeTruthy();
    unmount();
  }
});

test("a folded exchange and the folded conversation say the cause, not the Run's words", async () => {
  await i18n.changeLanguage("en");
  const weekly = "You've hit your weekly limit · resets Nov 8, 8pm (Asia/Tokyo)";
  const failed: FixtureTurn = { ...turn, id: "weekly", status: "failed", waiting: false, error: "exit", seen: true,
    answeredAt: new Date().toISOString(), errorCause: { cause: "weekly_limit" }, failure: { message: weekly } };
  stubFetch(vi.fn().mockResolvedValue(reply({ ...empty })));
  setConversationState({ conversation: { ...empty, turns: [failed] }, open: true, expanded: false, read: true });
  const pill = render(<TestWorkspace data={screenData(tree({ tasks: [dto(), dto({ id: "T13" })] }))}><TestCoordinatorCard /></TestWorkspace>);
  const words = (await screen.findByRole("button", { name: /Did not receive a reply/ })).textContent;
  expect(words).toContain("Did not receive a reply: Weekly usage limit reached");
  expect(words).not.toContain("resets");
  pill.unmount();
  setConversationState({ conversation: { ...empty, turns: [failed] }, open: true, expanded: true, read: true });
  const { container } = render(<TestWorkspace data={screenData(tree({ tasks: [dto(), dto({ id: "T13" })] }))}><TestCoordinatorCard /></TestWorkspace>);
  await screen.findByRole("alert");
  fireEvent.click(container.querySelector('[data-coordinator-message="weekly"] [data-exchange-toggle]')!);
  const row = container.querySelector('[data-coordinator-message="weekly"][data-exchange="folded"]');
  expect(row?.querySelector("[data-exchange-outcome]")?.textContent).toBe("Did not receive a reply: Weekly usage limit reached");
  expect(row?.querySelector("[data-coordinator-failure-message]")).toBeNull();
});

test("folded, an answer stands a step behind your words, a failure keeps its colour, and files alone stand where words would", async () => {
  await i18n.changeLanguage("en");
  const answered = new Date().toISOString();
  const said: FixtureTurn = { ...turn, id: "said", status: "succeeded", waiting: false, answer: "Done. More.", answeredAt: answered, seen: true };
  const files: FixtureTurn = { ...said, id: "files", ask: "", attachments: ["shot.png", "notes.txt"] };
  const failed: FixtureTurn = { ...turn, id: "failed", status: "failed", waiting: false, error: "exit", answeredAt: answered, seen: true };
  stubFetch(vi.fn().mockResolvedValue(reply({ ...empty })));
  setConversationState({ conversation: { ...empty, turns: [said, files, failed] }, open: true, expanded: true, read: true });
  const { container } = render(<TestWorkspace data={screenData(tree({ tasks: [dto(), dto({ id: "T13" })] }))}><TestCoordinatorCard /></TestWorkspace>);
  await screen.findByRole("alert");
  fireEvent.click(container.querySelector<HTMLElement>('[data-earlier="folded"] button')!);
  await waitFor(() => expect(container.querySelector('[data-coordinator-message="said"]')).not.toBeNull());
  for (const id of ["said", "files", "failed"]) {
    const toggle = container.querySelector<HTMLElement>(`[data-coordinator-message="${id}"][data-exchange="open"] [data-exchange-toggle]`);
    if (toggle) fireEvent.click(toggle);
  }
  const folded = (id: string) => container.querySelector(`[data-coordinator-message="${id}"][data-exchange="folded"]`)!;
  const outcome = (id: string) => folded(id).querySelector("[data-exchange-outcome]")!;
  expect(folded("said").querySelector("[data-sent-message]")?.className).toContain("text-ink");
  expect(outcome("said").className).toContain("text-sm");
  expect(outcome("said").querySelector("span")?.className).toContain("text-muted");
  expect(outcome("failed").querySelector("span")?.className).toContain("text-error");
  expect(folded("files").querySelector("[data-sent-message]")).toBeNull();
  expect(folded("files").querySelector("[data-sent-files]")?.textContent).toBe("shot.png, notes.txt");
  expect(folded("said").querySelector("[data-sent-files]")).toBeNull();
});

test("a busy turn can be sent again from the card", async () => {
  await i18n.changeLanguage("en");
  const failed: FixtureTurn = { ...turn, status: "failed", waiting: false, error: "conversation_busy", answeredAt: new Date().toISOString(), seen: true };
  setConversationState({ conversation: { ...empty, turns: [failed] }, open: true, expanded: true, read: true });
  const fetcher = vi.fn((_url, init: RequestInit) => Promise.resolve(retryReply(failed, init)));
  stubFetch(fetcher);
  render(<TestWorkspace data={screenData(tree({ tasks: [dto(), dto({ id: "T13" })] }))}><TestCoordinatorCard /></TestWorkspace>);
  fireEvent.click(await screen.findByRole("button", { name: "Send again" }));
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
  expect(JSON.parse(String(fetcher.mock.calls[0]![1].body))).toMatchObject({ conversationId: empty.id, retryOf: turn.id, text: turn.ask, attachments: [] });
});

test("a turn sent again goes with the reply reference as well as the questions its draft answered", async () => {
  await i18n.changeLanguage("en");
  const replyTo = { id: "source-request", answeredAt: new Date().toISOString(), head: "Original answer" };
  const answers = ["L-first", "L-second"].map(question => ({ task: "T13", question }));
  const failed: FixtureTurn = { ...turn, status: "failed", waiting: false, error: "conversation_busy", answeredAt: new Date().toISOString(), seen: true, answers, replyTo };
  setConversationState({ conversation: { ...empty, turns: [failed] }, open: true, expanded: true, read: true });
  const fetcher = vi.fn((_url, init: RequestInit) => Promise.resolve(retryReply(failed, init)));
  stubFetch(fetcher);
  render(<TestWorkspace data={screenData(tree({ tasks: [dto(), dto({ id: "T13" })] }))}><TestCoordinatorCard /></TestWorkspace>);
  fireEvent.click(await screen.findByRole("button", { name: "Send again" }));
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
  const posted = JSON.parse(String(fetcher.mock.calls[0]![1].body));
  expect(posted).toMatchObject({ text: turn.ask, replyTo: replyTo.id });
  expect(posted.answers).toEqual(answers);
});

test('sending a failed task operation again replaces its older refusal even after a reload', async () => {
  await i18n.changeLanguage('en');
  const task = dto({ id: 'T13' }), data = screenData(tree({ tasks: [dto(), task] })), root = data.info.root;
  const failed: FixtureTurn = { ...turn, status: 'failed', error: 'conversation_busy', answeredAt: turn.at, seen: true,
    intent: { action: 'retry', task: task.id, expectedTaskHash: task.hash } };
  setConversationState({ conversation: { ...empty, turns: [failed] }, open: true, expanded: true });
  const post = vi.fn((init: RequestInit) => Promise.resolve(retryReply(failed, init)));
  stubFetch((url, init) => url === '/api/coordinator/messages' ? post(init) : Promise.resolve(reply({ ...empty, turns: [failed] })));
  function Recovery() { useDirectWriteRecovery(); return null; }
  const view = render(<TestWorkspace data={data}><Recovery /><TestCoordinatorCard /></TestWorkspace>);
  const refusal = new ApiError('Conflicting operation', 'conflict', 'reread');
  const key = intentKey(root, 'task/report', task.id), operationId = 'older-report';
  const visible = () => useToasts.getState().toasts.some(toast => toast.id === `reader-operation:${JSON.stringify([root, operationId])}`);
  await act(async () => {
    await expect(submitWriteIntent(key, () => ({ task: task.id }), async () => { throw refusal; }, operationId, undefined, undefined,
      { reader: { taskId: task.id, title: task.title, turn: 'before', phase: 'report', answer: 'done', recovery: 'done' } })).rejects.toBe(refusal);
  });
  expect(visible()).toBe(true);
  fireEvent.click(await screen.findByRole('button', { name: 'Send again' }));
  await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Send again' })).toBeNull());
  expect(visible()).toBe(false);

  view.unmount();
  useDraftStore.setState(readDrafts());
  useWriteIntentStore.setState(readWriteIntents());
  render(<TestWorkspace data={data}><Recovery /></TestWorkspace>);
  expect(visible()).toBe(false);
});

test("a server accepted message appears and a later read supplies its answer", async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(reply(empty))
    .mockResolvedValueOnce(new Response(messageJson({ ...empty, turns: [turn as FixtureTurn] }, turn.id)))
    .mockResolvedValueOnce(reply({ ...empty, turns: [{ ...turn, status: "succeeded", waiting: false, answer: "Checked", answeredAt: new Date().toISOString() }] }));
  stubFetch(fetcher);
  await useConversation.getState().refresh();
  screenData(tree({ tasks: [dto(), dto({ id: "T13" })] }));
  await useConversation.getState().ask({ conversationId: useConversation.getState().conversation!.id, id: "turn-1", text: "T13 ?", attachments: [] });
  expect(useConversation.getState().conversation?.turns[0]?.status).toBe("running");
  expect(JSON.parse(fetcher.mock.calls[1]![1].body)).toEqual({ conversationId: "conversation-1", id: "turn-1", text: "T13 ?",
    attachments: [] });
  await useConversation.getState().refresh();
  expect(useConversation.getState().conversation?.turns[0]?.answer).toBe("Checked");
  expect(useConversation.getState().read).toBe(false);
});

test("folded, a failed last turn says it failed, not the answer before it", async () => {
  await i18n.changeLanguage("en");
  const earlier: FixtureTurn = { ...turn, id: "turn-0", status: "succeeded", waiting: false, answer: "Previous answer.Continued", answeredAt: "2026-10-16T08:00:00.000Z" };
  const failed: FixtureTurn = { ...turn, status: "failed", waiting: false, error: "conversation_busy", answeredAt: "2026-10-16T09:00:00.000Z" };
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(reply({ ...empty, turns: [earlier, failed] })));
  render(<TestWorkspace data={screenData(tree({ tasks: [dto(), dto({ id: "T13" })] }))}><TestCoordinatorCard /></TestWorkspace>);
  await act(() => useConversation.getState().refresh());
  const pill = await waitFor(() => { const found = document.querySelector<HTMLElement>("[data-coordinator-pill]"); expect(found).not.toBeNull(); return found!; });
  expect(pill.textContent).toContain("The conversation is in use");
  expect(pill.textContent).not.toContain("Previous answer");
});

test("clear replaces the conversation and ignores a stale read", async () => {
  let release!: (value: Response) => void;
  const stale = new Promise<Response>(resolve => { release = resolve; });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(reply({ ...empty, turns: [turn] }))
    .mockReturnValueOnce(stale).mockResolvedValueOnce(reply({ id: "conversation-2", nextLaunch: { agent: 'claude', values: {} }, ...SERVED, busy: false, admitted: {}, cancelled: [], turns: [] })));
  await useConversation.getState().refresh();
  const pending = useConversation.getState().refresh();
  await useConversation.getState().clear();
  release(reply({ ...empty, turns: [turn] }));
  await pending;
  expect(useConversation.getState().conversation).toEqual({ id: "conversation-2", nextLaunch: { agent: 'claude', values: {} }, ...SERVED, busy: false, admitted: {}, cancelled: [], turns: [] });
});

test("an empty conversation greets with four examples, and nothing of it once it has a message", async () => {
  await i18n.changeLanguage("ja");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(reply(empty)));
  setConversationState({ conversation: empty, open: true, expanded: true, read: true });
  render(<TestWorkspace data={screenData(tree({ tasks: [dto(), dto({ id: "T13" })] }))}><TestCoordinatorCard /></TestWorkspace>);
  const start = () => document.querySelector<HTMLElement>("[data-coordinator-start]");
  expect(start()?.querySelector("h2")?.textContent).toBe(i18n.t("ui:coordinatorCard.start.greeting"));
  expect(start()?.querySelectorAll("[data-warm-example]")).toHaveLength(4);
  act(() => setConversationState({ conversation: { ...empty, turns: [{ ...turn, status: "succeeded", waiting: false, answer: "Done", answeredAt: new Date().toISOString() }] } }));
  await waitFor(() => expect(document.querySelector("[data-ask-answer]")?.textContent).toBe("Done"));
  expect(start()).toBeNull();
});

test("an answer is drawn by the reports' Markdown and task references open the task through their card", async () => {
  const answer = "## Summary\n**T1** Review.\n\n- First item\n\n| Field | State |\n|---|---|\n| Test | Passed |\n\n```\npnpm build\n```";
  setConversationState({ conversation: { ...empty, turns: [{ ...turn, status: "succeeded", waiting: false, answer, answeredAt: new Date().toISOString(), seen: true }] }, open: true, expanded: true, read: true });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(reply(empty)));
  const openTask = vi.spyOn(useViewStore.getState(), "openTask");
  render(<TestWorkspace data={screenData(tree({ tasks: [dto(), dto({ id: "T13" })] }))}><TestCoordinatorCard /></TestWorkspace>);
  const area = document.querySelector<HTMLElement>("[data-ask-answer]")!;
  expect(area.querySelector("h3")?.textContent).toBe("Summary");
  expect(area.querySelector(`strong [data-task-reference='T1']`)).not.toBeNull();
  expect(area.querySelector("li")?.textContent).toBe("First item");
  expect([...area.querySelectorAll("td")].map(cell => cell.textContent)).toEqual(["Field", "State", "Test", "Passed"]);
  expect(area.querySelector("pre")?.textContent).toBe("pnpm build");
  openReference(area.querySelector<HTMLElement>(`[data-task-reference='T1']`)!);
  expect(openTask).toHaveBeenCalledWith("T1", { reader: true });
});

test("the input shows the AI its next message goes to, chooses nothing itself, and opens the settings onto that AI when pressed", async () => {
  await i18n.changeLanguage("en");
  const fetcher = vi.fn().mockImplementation(async () => reply({ ...empty, nextLaunch: { agent: "claude", values: { model: "opus", effort: "low" } } }));
  stubFetch(fetcher);
  render(<TestWorkspace data={screenData(tree({ tasks: [dto(), dto({ id: "T13" })] }))}><TestCoordinatorCard /></TestWorkspace>);
  useConversation.getState().setOpen(true);
  await act(() => useConversation.getState().refresh());
  const shown = await waitFor(() => { const chip = document.querySelector<HTMLElement>("[data-coordinator-status]"); expect(chip?.textContent).toBe("opus(low)"); return chip!; });
  await writeEditor("Continued");
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(fetcher.mock.calls.some(([url]) => url === "/api/coordinator/messages")).toBe(true));
  const sent = JSON.parse(fetcher.mock.calls.find(([url]) => url === "/api/coordinator/messages")![1].body);
  expect(sent).not.toHaveProperty("agent");
  expect(sent).not.toHaveProperty("selected");
  fireEvent.click(shown);
  fireEvent.click(document.querySelector("[data-coordinator-settings]")!);
  expect(useDialogStore.getState().dialog).toMatchObject({ kind: "settings", tab: "ai", focus: "coordinatorAi" });
});

test("the input shows the values its next launch is given as they are, and the agent's name where no model is", async () => {
  await i18n.changeLanguage("en");
  stubFetch(vi.fn().mockImplementation(async () => reply({ ...empty, nextLaunch: { agent: "copilot", values: {} } })));
  render(<TestWorkspace data={screenData(tree({ tasks: [dto(), dto({ id: "T13" })] }))}><TestCoordinatorCard /></TestWorkspace>);
  useConversation.getState().setOpen(true);
  await act(() => useConversation.getState().refresh());
  await waitFor(() => expect(document.querySelector("[data-coordinator-status]")?.textContent).toBe("copilot"));
});

test("with no coordinator AI that can run, the input says so where the AI stands, sends nothing and leads to the settings", async () => {
  await i18n.changeLanguage("en");
  const fetcher = vi.fn().mockImplementation(async () => reply({ ...empty, nextLaunch: null }));
  stubFetch(fetcher);
  render(<TestWorkspace data={screenData(tree({ tasks: [dto(), dto({ id: "T13" })] }))}><TestCoordinatorCard /></TestWorkspace>);
  useConversation.getState().setOpen(true);
  await act(() => useConversation.getState().refresh());
  const none = await waitFor(() => { const chip = document.querySelector<HTMLElement>('[data-coordinator-status="none"]'); expect(chip).not.toBeNull(); return chip!; });
  await writeEditor("Continue please");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send" }).disabled).toBe(true);
  expect(fetcher.mock.calls.some(([url]) => url === "/api/coordinator/messages")).toBe(false);
  fireEvent.click(none);
  fireEvent.click(screen.getByRole("button", { name: /^Set up AI/ }));
  expect(useDialogStore.getState().dialog).toMatchObject({ kind: "settings", tab: "ai", focus: "coordinatorAi" });
});

test("a send's answer arriving after a newer read of the conversation does not bring the queued turn back", async () => {
  setConversationState({ conversation: empty, open: false, read: true, error: null });
  let release!: (value: Response) => void;
  const delayed = new Promise<Response>((resolve) => { release = resolve; });
  const done = { ...empty, turns: [{ ...turn, status: "succeeded", waiting: false, answer: "final answer", answeredAt: new Date().toISOString() }] };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => String(input).endsWith("/messages") ? delayed : reply(done)));
  const pending = useConversation.getState().ask({ conversationId: useConversation.getState().conversation!.id, id: turn.id, text: turn.ask, attachments: [] });
  announceConversation("a:answered");
  await waitFor(() => expect(useConversation.getState().conversation?.turns[0]?.answer).toBe("final answer"));
  release(new Response(messageJson({ ...empty, turns: [{ ...turn, status: "queued", waiting: true }] }, turn.id)));
  expect(await pending).toBe(true);
  expect(useConversation.getState().conversation?.turns[0]?.answer).toBe("final answer");
});

test("a send that fails takes nothing from a read sent before it: the read's answer is shown", async () => {
  setConversationState({ conversation: { ...empty, turns: [turn as FixtureTurn] }, open: false, read: true, error: null });
  let release!: (value: Response) => void;
  const delayed = new Promise<Response>((resolve) => { release = resolve; });
  const done = { ...empty, turns: [{ ...turn, status: "succeeded", waiting: false, answer: "final answer", answeredAt: new Date().toISOString() }] };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    if (String(input).endsWith("/messages")) throw new TypeError("send offline");
    return delayed;
  }));
  announceConversation("a:send-failed");
  await expect(useConversation.getState().ask({ conversationId: useConversation.getState().conversation!.id, id: "next", text: "next", attachments: [] })).rejects.toThrow();
  release(reply(done));
  await waitFor(() => expect(useConversation.getState().conversation?.turns[0]?.answer).toBe("final answer"));
});

test("a late queue action cannot replace a newer completed conversation read", async () => {
  setConversationState({ conversation: { ...empty, turns: [turn as FixtureTurn] }, open: false, read: true, error: null });
  let release!: (value: Response) => void;
  const delayed = new Promise<Response>(resolve => { release = resolve; });
  const done = { ...empty, turns: [{ ...turn, status: 'succeeded', waiting: false, answer: 'newest answer', answeredAt: new Date().toISOString() }] };
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url.endsWith('/send-now') ? delayed : reply(done)));
  const action = useConversation.getState().messageAction('send-now', 'queued');
  announceConversation('a:queue-action-answered');
  await waitFor(() => expect(useConversation.getState().conversation?.turns[0]?.answer).toBe('newest answer'));
  release(new Response(messageJson({ ...empty, turns: [{ ...turn, status: 'running', waiting: false }] }, 'queued')));
  await action;
  expect(useConversation.getState().conversation?.turns[0]?.answer).toBe('newest answer');
});

test("mounting a closed unread coordinator does not read it until it is opened", async () => {
  setConversationState({ conversation: null, open: false, read: false, error: null });
  const fetcher = vi.fn().mockResolvedValue(reply({ ...empty, busy: true }));
  stubFetch(fetcher);
  render(<TestWorkspace data={screenData(tree({ tasks: [dto(), dto({ id: "T13" })] }))}><TestCoordinatorCard /></TestWorkspace>);
  expect(document.querySelector('[data-coordinator-write]')).toBeTruthy();
  expect(fetcher.mock.calls.filter(([url]) => url === '/api/coordinator')).toHaveLength(0);
  act(() => useConversation.getState().setOpen(true));
  await waitFor(() => expect(fetcher.mock.calls.filter(([url]) => url === '/api/coordinator')).toHaveLength(1));
});


test("a coordinator read ACK keeps its leave-page delivery and requires a live workspace write basis", async () => {
  const fetcher = vi.fn().mockResolvedValue(reply({ conversationId: empty.id, seen: [turn.id] }));
  vi.stubGlobal("fetch", fetcher);
  await expect(markCoordinatorSeen(empty.id, [turn.id], true)).resolves.toEqual({ conversationId: empty.id, seen: [turn.id] });
  expect(fetcher).toHaveBeenCalledOnce();
  expect(fetcher.mock.calls[0]![0]).toBe("/api/coordinator/read");
  expect(fetcher.mock.calls[0]![1].keepalive).toBe(true);
  expect(JSON.parse(fetcher.mock.calls[0]![1].body)).toEqual({ conversationId: empty.id, seen: [turn.id] });
  const connection = useConnection.getState();
  try {
    useConnection.setState({ offline: true });
    await expect(markCoordinatorSeen(empty.id, [turn.id], true)).rejects.toMatchObject({ code: "write_unavailable", retry: "later" });
    expect(fetcher).toHaveBeenCalledOnce();
  } finally { useConnection.setState(connection); }
});

test("going from Use to the analysis folds the open conversation; a move within it or back to Use leaves it as it is", async () => {
  setConversationState({ conversation: { ...empty, turns: [{ ...turn, status: "succeeded", answer: "Done", answeredAt: turn.at, seen: true }] }, open: true, expanded: true, read: true });
  stubFetch(() => Promise.resolve(reply({ conversation: null })));
  act(() => useViewStore.getState().showAnalysis(null));
  render(<TestWorkspace data={screenData(tree({ tasks: [dto(), dto({ id: "T13" })] }))}><TestCoordinatorCard /></TestWorkspace>);
  act(() => useViewStore.getState().showAnalysis(analysisHome()));
  expect(useConversation.getState().expanded).toBe(false);
  // Opened again on the analysis, a move within it leaves it open.
  act(() => useConversation.getState().setExpanded(true));
  act(() => useViewStore.getState().showAnalysis({ ...analysisHome(), list: null }));
  expect(useConversation.getState().expanded).toBe(true);
  act(() => useViewStore.getState().showAnalysis(null));
  expect(useConversation.getState().expanded).toBe(true);
});
