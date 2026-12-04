import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import { CoordinatorCard } from "../src/features/coordinator/CoordinatorCard";
import { CoordinatorStatus } from "../src/features/coordinator/CoordinatorStatus";
import { useConversation } from "../src/features/coordinator/coordinator";
import { resetReason } from "../src/features/coordinator/reset-words";
import { rememberWriteIdentity } from "../src/data/write-identity";
import type { CoordinatorReset, CoordinatorTurn } from "../src/data/coordinator";
import { screenData, TestWorkspace, tree, dto } from "./fixtures";
import { SERVED, setConversationState, snapshotJson } from "./conversation-fixture";
import { coordinatorMessageDigest } from "@alpacawork/contract/coordinator";
import { deliveryOutcome, isolateConflicts, freeze, outgoingKey } from "../src/features/coordinator/editor/outbox";
import { useDraftStore, draftKey } from "../src/features/forms/draft-store";
import { focusManager } from "@tanstack/react-query";
import * as messageTimes from "../src/features/coordinator/message-time";

const at = (minute: number) => new Date(Date.UTC(2026, 10, 1, 6, minute)).toISOString();
const answered = (id: string, minute: number): CoordinatorTurn => ({ id, at: at(minute), ask: `ask ${id}`, attachments: [], status: "succeeded",
  inputDigest: coordinatorMessageDigest({ conversationId: "conversation-1", id, text: `ask ${id}`, attachments: [] }),
  waiting: false, answer: `answer ${id}`, answeredAt: at(minute), seen: true, error: null, result: null });
const empty = { id: "conversation-1", nextLaunch: { agent: "claude", values: {} }, ...SERVED, busy: false, turns: [] as CoordinatorTurn[] };
/** A reset's ID is a UUID; tests name it by its last digit. */
const resetId = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const reset = (n: number, before: string | null, reason: CoordinatorReset["reason"] = { kind: "asked" }): CoordinatorReset =>
  ({ id: resetId(n), beforeRequestId: before, at: at(30), reason });
const json = (body: unknown) => new Response(snapshotJson(body), { status: 200 });
const card = () => render(<TestWorkspace data={screenData(tree({ tasks: [dto()] }))}><CoordinatorCard /></TestWorkspace>);
const thread = () => document.querySelector<HTMLElement>("[data-coordinator-thread]")!;
/** The thread's rows top to bottom: each message by its ID, each reset line by its kind. */
const order = () => [...thread().children].map(row => (row as HTMLElement).dataset.coordinatorMessage ?? (row as HTMLElement).dataset.coordinatorResetLine
  ?? ((row as HTMLElement).dataset.earlier !== undefined ? "earlier" : (row as HTMLElement).dataset.earlierMore !== undefined ? "more" : "?"));
/** The opened history's head brought into sight: every watch on it reports it seen. */
const watching = new Set<{ target: Element; report: IntersectionObserverCallback; self: object }>();
class Sight {
  constructor(private report: IntersectionObserverCallback) {}
  observe(target: Element) { watching.add({ target, report: this.report, self: this }); }
  disconnect() { for (const watch of [...watching]) if (watch.self === this) watching.delete(watch); }
  unobserve() {} takeRecords() { return []; }
}
const seeHead = async () => {
  await waitFor(() => expect(watching.size).toBeGreaterThan(0));
  act(() => { for (const watch of [...watching])
    watch.report([{ isIntersecting: true, target: watch.target } as unknown as IntersectionObserverEntry], watch.self as IntersectionObserver); });
};

beforeAll(() => startI18n());
beforeEach(async () => {
  await i18n.changeLanguage("ja");
  screenData(tree({ tasks: [dto()] }));
  rememberWriteIdentity("/fixture", "conversation-1", "initial");
});
beforeEach(() => { watching.clear(); vi.stubGlobal("IntersectionObserver", Sight); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); setConversationState({ conversation: null, open: true, expanded: false, engaged: false, read: true, error: null }); });

test("a reset is said in one line before the message it started with, with its reason, and at the end until there is one", () => {
  const conversation = { ...empty, turns: [answered("a", 1), answered("b", 2)],
    resets: [reset(1, "b", { kind: "context", over: { tokens: 200000 } } as const), reset(2, null)] };
  vi.stubGlobal("fetch", vi.fn(async () => json(conversation)));
  setConversationState({ open: true, expanded: true, read: true, conversation });
  card();
  // The older exchange folds into the history; the line stays with the latest one.
  expect(order()).toEqual(["earlier", "context", "b", "asked"]);
  const lines = [...thread().querySelectorAll<HTMLElement>("[data-coordinator-reset-line]")].map(line => line.textContent);
  expect(lines[0]).toContain("コーディネーターをリセットしました · 使用量が20万トークンを超えたため");
  // Asked for by the person: no reason.
  expect(lines[1]).toBe("コーディネーターをリセットしました引き継いだメモを見る");
});

test("each reason reads as the line says it, the AI change by its models", () => {
  const t = i18n.getFixedT("ja", "ui");
  expect(resetReason({ kind: "asked" }, t)).toBeNull();
  expect(resetReason({ kind: "context", over: { percent: 50 } }, t)).toBe("使用量が50%を超えたため");
  expect(resetReason({ kind: "another_ai", from: { agent: "claude", values: { model: "opus", effort: "medium" } },
    to: { agent: "codex", values: { model: "gpt-6.2-sol", effort: "high" } } }, t)).toBe("AI を opus から gpt-6.2-sol に変えたため");
  expect(resetReason({ kind: "fallback" }, t)).toBe("予備の AI に移ったため");
});

test("the memo a reset handed over is read when its line asks for it", async () => {
  const conversation = { ...empty, turns: [answered("a", 1)], resets: [reset(1, "a")] };
  const fetcher = vi.fn(async (url: string) => url === `/api/coordinator/resets/${resetId(1)}/memo`
    ? new Response(JSON.stringify({ text: "決めたこと: 今週中に出す", updatedAt: at(20) }), { status: 200 }) : json(conversation));
  vi.stubGlobal("fetch", fetcher);
  setConversationState({ open: true, expanded: true, read: true, conversation });
  card();
  expect(fetcher.mock.calls.filter(([url]) => String(url).includes("/memo"))).toHaveLength(0);
  fireEvent.click(document.querySelector("[data-coordinator-reset-memo]")!);
  await waitFor(() => expect(document.querySelector("[data-coordinator-reset-memo-text]")?.textContent).toContain("決めたこと: 今週中に出す"));
  expect(document.querySelector("[data-coordinator-reset-memo-text]")?.textContent).toContain("メモの後の発言も AI に渡しています。");
});

test("older turns are counted while folded, opening reads their first page, and each further page once", async () => {
  const older = Array.from({ length: 3 }, (_, index) => answered(`old-${index}`, index));
  const pages: Record<string, { turns: CoordinatorTurn[]; more: string | null }> = {
    "old-2": { turns: [older[1]!, older[2]!], more: "old-1" }, "old-1": { turns: [older[0]!], more: null } };
  const fetcher = vi.fn(async (url: string) => {
    const page = /^\/api\/coordinator\/turns\?conversationId=conversation-1&before=(.+)$/.exec(url);
    return page ? new Response(JSON.stringify({ ...pages[decodeURIComponent(page[1]!)], resets: [] }), { status: 200 }) : json(conversation);
  });
  const conversation = { ...empty, earlier: { count: 3, before: "old-2" }, turns: [answered("a", 10), answered("b", 11)] };
  vi.stubGlobal("fetch", fetcher);
  setConversationState({ open: true, expanded: true, read: true, conversation });
  card();
  // Counted whole: the older exchanges here and the 3 not read yet.
  expect(Number(/(\d+)件/.exec(thread().querySelector("[data-earlier]")?.textContent ?? "")?.[1])).toBeGreaterThanOrEqual(3);
  fireEvent.click(thread().querySelector("[data-earlier] button")!);
  await waitFor(() => expect(order()).toEqual(["more", "old-1", "old-2", "a", "b"]));
  // Brought into sight, the head reads the next page by itself.
  await seeHead();
  // The first turn is here: nothing more to read.
  await waitFor(() => expect(order()).toEqual(["old-0", "old-1", "old-2", "a", "b"]));
});

test("reset waits for the answer at work; clearing still takes a second press", () => {
  setConversationState({ open: true, read: true, conversation: { ...empty, busy: true, turns: [{ ...answered("a", 1), status: "running", answer: null, answeredAt: null }] } });
  const fetcher = vi.fn(async (_url: string) => json(empty));
  vi.stubGlobal("fetch", fetcher);
  render(<TestWorkspace data={screenData(tree({ tasks: [dto()] }))}><CoordinatorStatus next={null} /></TestWorkspace>);
  fireEvent.click(document.querySelector("[data-coordinator-status]")!);
  const button = document.querySelector<HTMLButtonElement>("[data-coordinator-reset]")!;
  expect(button.disabled).toBe(true);
  expect(button.textContent).toContain("返事の後にリセットできます");
  fireEvent.click(document.querySelector("[data-coordinator-clear]")!);
  expect(document.querySelector("[data-coordinator-clear]")?.textContent).toContain("もう一度で消去");
  expect(fetcher.mock.calls.filter(([url]) => String(url).startsWith("/api/coordinator/clear"))).toHaveLength(0);
});

test("a message sent into an answer stays under it when the answer comes back on an older page", async () => {
  // The snapshot starts at the message sent into "old" (its first turn); "old" itself is read back.
  const into = { ...answered("joined", 2), status: "joined" as const, into: "old", answer: null, answeredAt: null };
  const conversation = { ...empty, earlier: { count: 1, before: "joined" }, turns: [into, answered("a", 10)] };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => url.startsWith("/api/coordinator/turns?")
    ? new Response(JSON.stringify({ turns: [answered("old", 1)], resets: [], more: null }), { status: 200 }) : json(conversation)));
  setConversationState({ open: true, expanded: true, read: true, conversation });
  card();
  fireEvent.click(thread().querySelector("[data-earlier] button")!);
  await waitFor(() => expect(order()).toEqual(["old", "a"]));
  const old = thread().querySelector<HTMLElement>("[data-coordinator-message=old]")!;
  if (old.dataset.exchange === "folded") fireEvent.click(old.querySelector("[data-exchange-toggle]")!);
  expect(thread().querySelector("[data-coordinator-message=old]")?.textContent).toContain("ask joined");
});

test("an answer's own file cleaned away with the old files says it was removed; one never kept stays unavailable", () => {
  const conversation = { ...empty, turns: [{ ...answered("a", 1), answer: "Report: [report.pdf](report.pdf) [big.zip](big.zip)", filesExpired: true as const,
    answerFiles: [{ href: "report.pdf", state: "ready" as const, name: "report.pdf", size: 10 }, { href: "big.zip", state: "unavailable" as const, reason: "too_large" as const }] }] };
  vi.stubGlobal("fetch", vi.fn(async () => json(conversation)));
  setConversationState({ open: true, expanded: true, read: true, conversation });
  card();
  expect([...thread().querySelectorAll("[data-file-removed]")].map(each => each.textContent)).toEqual(["ファイルは削除済み: report.pdf"]);
  expect(thread().textContent).toContain("ファイルを表示できません: big.zip");
});

test("the read marks kept are those of the turns served now: older ones count as read without being held", async () => {
  const conversation = { ...empty, turns: [answered("a", 1)] };
  vi.stubGlobal("fetch", vi.fn(async () => json(conversation)));
  setConversationState({ open: true, read: true, conversation });
  useConversation.setState({ seen: new Set(["pushed-out", "a"]) });
  await useConversation.getState().refresh();
  expect([...useConversation.getState().seen]).toEqual(["a"]);
});

test("a send whose turn is no longer among the recent ones is settled by serve's digest of the input it took", () => {
  const fixed = { conversationId: "conversation-1", text: "words", attachments: [] };
  const taken = coordinatorMessageDigest({ ...fixed, id: "m" });
  const seen = (admitted: Record<string, { digest: string; ended: boolean }>) => ({ ...empty, cancelled: [], admitted });
  expect(deliveryOutcome(seen({}), "m", fixed)).toBe("unknown");
  expect(deliveryOutcome(seen({ m: { digest: taken, ended: true } }), "m", fixed)).toBe("accepted");
  expect(deliveryOutcome(seen({ m: { digest: coordinatorMessageDigest({ ...fixed, text: "other words", id: "m" }), ended: true } }), "m", fixed)).toBe("conflict");
});

test("older turns come in serve's order with their resets, and the window is read again when the snapshot moves on", async () => {
  // Serve's order is not the order of the times written on the turns.
  const x = answered("x", 5), y = answered("y", 1), a = answered("a", 10), b = answered("b", 11);
  const pages: Record<string, { turns: CoordinatorTurn[]; resets: CoordinatorReset[] }> = {
    a: { turns: [x, y], resets: [reset(3, "y")] }, b: { turns: [x, y, a], resets: [reset(3, "y")] } };
  let conversation = { ...empty, earlier: { count: 2, before: "a" }, turns: [a] };
  const fetcher = vi.fn(async (url: string) => {
    const page = /^\/api\/coordinator\/turns\?conversationId=conversation-1&before=(.+)$/.exec(url);
    return page ? new Response(JSON.stringify({ ...pages[page[1]!], more: null }), { status: 200 }) : json(conversation);
  });
  vi.stubGlobal("fetch", fetcher);
  setConversationState({ open: true, expanded: true, read: true, conversation });
  card();
  fireEvent.click(thread().querySelector("[data-earlier] button")!);
  await waitFor(() => expect(order()).toEqual(["x", "asked", "y", "a"]));
  // "a" left the snapshot: the window is read again from where the snapshot starts now, and nothing between is lost.
  conversation = { ...conversation, earlier: { count: 3, before: "b" }, turns: [b] };
  setConversationState({ conversation });
  await waitFor(() => expect(order()).toEqual(["x", "asked", "y", "a", "b"]));
  expect(fetcher.mock.calls.filter(([url]) => String(url).startsWith("/api/coordinator/turns?")).map(([url]) => String(url).split("before=")[1])).toEqual(["a", "b"]);
});

test("a reset whose answer was lost is confirmed by asking again with the same operation", async () => {
  const conversation = { ...empty, turns: [answered("a", 1)] }, made = { ...conversation, resets: [reset(1, null)] };
  const bodies: { opId: string }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url !== "/api/coordinator/reset") return json(conversation);
    bodies.push(JSON.parse(String(init!.body)));
    if (bodies.length === 1) throw new TypeError("connection lost after serve made it");
    return new Response(JSON.stringify({ ...JSON.parse(snapshotJson(made)), reset: reset(1, null) }), { status: 200 });
  }));
  setConversationState({ open: true, read: true, conversation });
  await useConversation.getState().reset();
  expect(bodies).toHaveLength(2);
  expect(bodies[1]!.opId).toBe(bodies[0]!.opId);
  expect(useConversation.getState().conversation?.resets.map(each => each.id)).toEqual([resetId(1)]);
});

test("a read receipt's answer keeps no mark for a turn the range has left", async () => {
  const conversation = { ...empty, turns: [{ ...answered("a", 1), seen: false }] };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => url === "/api/coordinator/read"
    ? new Response(JSON.stringify({ conversationId: "conversation-1", seen: ["gone"] }), { status: 200 }) : json(conversation)));
  setConversationState({ open: true, read: true, conversation });
  useConversation.setState({ pendingSeen: new Set(["gone"]), seen: new Set() });
  useConversation.getState().flushSeen();
  await waitFor(() => expect(useConversation.getState().pendingSeen.size).toBe(0));
  expect([...useConversation.getState().seen]).toEqual([]);
});

test("the history's first read failing, the press to read on reads it again", async () => {
  let failures = 1;
  const conversation = { ...empty, earlier: { count: 1, before: "a" }, turns: [answered("a", 10)] };
  const fetcher = vi.fn(async (url: string) => {
    if (!url.startsWith("/api/coordinator/turns?")) return json(conversation);
    if (failures-- > 0) return new Response(JSON.stringify({ error: { code: "internal", message: "down" } }), { status: 500 });
    return new Response(JSON.stringify({ turns: [answered("old", 1)], resets: [], more: null }), { status: 200 });
  });
  vi.stubGlobal("fetch", fetcher);
  setConversationState({ open: true, expanded: true, read: true, conversation });
  card();
  fireEvent.click(thread().querySelector("[data-earlier] button")!);
  await waitFor(() => expect(thread().querySelector("[data-earlier-more=failed]")).not.toBeNull(), { timeout: 5000 });
  fireEvent.click(thread().querySelector("[data-earlier-more] button")!);
  await waitFor(() => expect(order()).toEqual(["old", "a"]));
});

test("a reset line stays where it was when the message it stood before is drawn as no row of its own", () => {
  // The first message after the reset failed and was sent again: only the one sent in its place is a row.
  const failed = { ...answered("f", 2), status: "failed" as const, answer: null, error: "exit" as const, sentAgain: true as const };
  const conversation = { ...empty, turns: [answered("a", 1), failed, answered("g", 3)], resets: [reset(1, "f")] };
  vi.stubGlobal("fetch", vi.fn(async () => json(conversation)));
  setConversationState({ open: true, expanded: true, read: true, conversation });
  card();
  expect(order().slice(-2)).toEqual(["asked", "g"]);
});

test("a send is settled by serve's own receipt, never by words read back from its turn, and other words under its ID are kept apart", () => {
  const fixed = { conversationId: "conversation-1", text: "words", attachments: [] };
  const taken = coordinatorMessageDigest({ ...fixed, id: "m" });
  // Serve's receipt on the turn proves it, whatever the turn's fields would digest to here.
  const drawn = { ...empty, cancelled: [], admitted: {}, turns: [{ ...answered("m", 1), ask: "shown otherwise", inputDigest: taken }] };
  expect(deliveryOutcome(drawn, "m", fixed)).toBe("accepted");
  // Out of the recent turns, a status saying other words were taken under its ID keeps the send apart as a conflict.
  const root = "/fixture", key = draftKey(root, "coordinator", "conversation-1");
  useDraftStore.setState({ entries: { [key]: { status: "editing", values: { doc: JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "words" }] }] }), requestId: "m" } } }, unavailable: false });
  freeze(root, fixed, useDraftStore.getState().entries[key]!.values, { from: key });
  const statusSaid = { ...empty, cancelled: [], admitted: { m: { digest: coordinatorMessageDigest({ ...fixed, text: "other", id: "m" }), ended: true } }, turns: [] };
  expect([...isolateConflicts(statusSaid, root, "conflict")]).toEqual(["m"]);
  expect(useDraftStore.getState().entries[outgoingKey(root, "m")]?.values.conflict).toBe("1");
});

test("history held open is read again when the screen comes back after it went stale, so files cleaned since show as removed", async () => {
  const old = (expired: boolean) => ({ ...answered("old", 1), answer: "See [r.pdf](r.pdf)", answerFiles: [{ href: "r.pdf", state: "ready" as const, name: "r.pdf", size: 1 }],
    ...expired ? { filesExpired: true as const } : {} });
  let cleaned = false;
  const conversation = { ...empty, earlier: { count: 1, before: "a" }, turns: [answered("a", 10)] };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => url.startsWith("/api/coordinator/turns?")
    ? new Response(JSON.stringify({ turns: [old(cleaned)], resets: [], more: null }), { status: 200 }) : json(conversation)));
  setConversationState({ open: true, expanded: true, read: true, conversation });
  card();
  fireEvent.click(thread().querySelector("[data-earlier] button")!);
  await waitFor(() => expect(order()).toEqual(["old", "a"]));
  const old0 = thread().querySelector<HTMLElement>("[data-coordinator-message=old]")!;
  if (old0.dataset.exchange === "folded") fireEvent.click(old0.querySelector("[data-exchange-toggle]")!);
  expect(thread().querySelector("[data-file-removed]")).toBeNull();
  cleaned = true;
  // A minute on, the screen comes back.
  const later = Date.now() + 61_000;
  vi.spyOn(Date, "now").mockReturnValue(later);
  focusManager.setFocused(false); focusManager.setFocused(true);
  await waitFor(() => expect(thread().querySelector("[data-file-removed]")?.textContent).toBe("ファイルは削除済み: r.pdf"));
  focusManager.setFocused(undefined); vi.restoreAllMocks();
});

test("a new usage figure redraws the ring alone, not the rows of the conversation", async () => {
  const conversation = { ...empty, turns: [answered("a", 1), answered("b", 2), answered("c", 3)] };
  vi.stubGlobal("fetch", vi.fn(async () => json(conversation)));
  setConversationState({ open: true, expanded: true, read: true, conversation });
  card();
  const drawn = vi.spyOn(messageTimes, "messageTime");
  const used = (tokens: number) => ({ usedTokens: tokens, compacted: false, observedAt: at(5), windowTokens: 1_000_000, windowFrom: "reported" as const });
  setConversationState({ conversation: { ...conversation, context: used(180_000) } });
  await waitFor(() => expect(document.querySelector("[data-coordinator-status]")?.getAttribute("aria-label")).toContain("18%"));
  expect(drawn).not.toHaveBeenCalled();
});

test("what the input shows of its AI stays the model and effort however full the conversation is", () => {
  const context = { usedTokens: 170_000, compacted: false, observedAt: at(5), windowTokens: 200_000, windowFrom: "reported" as const };
  setConversationState({ open: true, read: true, conversation: { ...empty, context } });
  render(<TestWorkspace data={screenData(tree({ tasks: [dto()] }))}><CoordinatorStatus next={{ agent: "claude", values: { model: "opus", effort: "high" } }} /></TestWorkspace>);
  const status = document.querySelector("[data-coordinator-status]")!;
  expect(status.textContent).toBe("opus(high)");
  expect(status.querySelector("[data-usage-ring]")?.getAttribute("data-usage-ring")).toBe("near");
});

test("history held open and read again when the screen comes back reads only the pages whose files can have been cleaned", async () => {
  // Two pages held: the older one has no files, the newer one has a turn whose files are still there.
  const older = [answered("o1", 1), answered("o2", 2)], newer = [answered("n1", 3), { ...answered("n2", 4), attachments: ["shot.png"] }];
  const pages: Record<string, { turns: CoordinatorTurn[]; more: string | null }> = { a: { turns: newer, more: "n1" }, n1: { turns: older, more: null } };
  const conversation = { ...empty, earlier: { count: 4, before: "a" }, turns: [answered("a", 10)] };
  const fetcher = vi.fn(async (url: string) => {
    const page = /before=(.+)$/.exec(url);
    return url.startsWith("/api/coordinator/turns?") ? new Response(JSON.stringify({ ...pages[page![1]!] ?? { turns: [], more: null }, resets: [] }), { status: 200 }) : json(conversation);
  });
  vi.stubGlobal("fetch", fetcher);
  setConversationState({ open: true, expanded: true, read: true, conversation });
  card();
  fireEvent.click(thread().querySelector("[data-earlier] button")!);
  await waitFor(() => expect(order()).toEqual(["more", "n1", "n2", "a"]));
  await seeHead();
  await waitFor(() => expect(order()).toEqual(["o1", "o2", "n1", "n2", "a"]));
  const pagesRead = () => fetcher.mock.calls.filter(([url]) => String(url).startsWith("/api/coordinator/turns?")).length;
  expect(pagesRead()).toBe(2);
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
  focusManager.setFocused(false); focusManager.setFocused(true);
  // One page: the one ending after the turn whose files are still there; the older page is not read again.
  await waitFor(() => expect(pagesRead()).toBe(3));
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(pagesRead()).toBe(3);
  focusManager.setFocused(undefined); vi.restoreAllMocks();
});

/** A conversation `older` turns long behind its snapshot ("a", then "b" once it moves on), served 50 a page as serve does. */
function longHistory(older: number) {
  const turns = Array.from({ length: older + 1 }, (_, index) => answered(`t${index}`, index % 60));
  const at = (id: string) => turns.findIndex(turn => turn.id === id);
  const fetcher = vi.fn(async (url: string) => {
    const before = /^\/api\/coordinator\/turns\?conversationId=conversation-1&before=(.+)$/.exec(url)?.[1];
    if (!before) return json(state.conversation);
    const end = at(decodeURIComponent(before)), start = Math.max(0, end - 50);
    return new Response(JSON.stringify({ turns: turns.slice(start, end), resets: [], more: start > 0 ? turns[start]!.id : null }), { status: 200 });
  });
  const state = { conversation: { ...empty, earlier: { count: older, before: `t${older}` }, turns: [turns[older]!] } };
  const pages = () => fetcher.mock.calls.filter(([url]) => String(url).startsWith("/api/coordinator/turns?")).map(([url]) => String(url).split("before=")[1]);
  return { fetcher, state, pages, turns };
}
const earlierShown = () => thread().querySelectorAll("[data-coordinator-message]").length - 1;

test("reading back stops at the limit and says so; the snapshot moving on keeps the newest ones", async () => {
  const history = longHistory(400);
  vi.stubGlobal("fetch", history.fetcher);
  setConversationState({ open: true, expanded: true, read: true, conversation: history.state.conversation });
  card();
  // With its one snapshot turn, the thread keeps 299 older ones of the 400: the entrance counts those, and its help
  // says why without opening the history.
  const entrance = () => thread().querySelector<HTMLElement>("[data-earlier]");
  expect(entrance()?.textContent).toContain("299件");
  fireEvent.click(entrance()!.querySelector("[data-earlier-help]")!);
  await waitFor(() => expect(document.querySelector("[data-earlier-note]")).not.toBeNull());
  // A finger moving on the thread (a scroll, which never sends the click Radix closes on) closes it too.
  fireEvent.touchMove(thread(), { touches: [{ clientX: 100, clientY: 300 }], changedTouches: [{ clientX: 100, clientY: 300 }] });
  await waitFor(() => expect(document.querySelector("[data-earlier-note]")).toBeNull());
  expect(entrance()).not.toBeNull();
  expect(history.pages()).toHaveLength(0);
  fireEvent.click(entrance()!.querySelector("[data-earlier-open]")!);
  await waitFor(() => expect(earlierShown()).toBe(50));
  for (let shown = 100; shown <= 250; shown += 50) { await seeHead(); await waitFor(() => expect(earlierShown()).toBe(shown)); }
  await seeHead(); await waitFor(() => expect(earlierShown()).toBe(299));
  const head = () => thread().querySelector<HTMLElement>("[data-earlier-more]")!;
  expect(head().dataset.earlierMore).toBe("full");
  // It says where reading back stops, with nothing left to press but its help.
  expect(head().textContent).toContain("300");
  expect(head().querySelector("button:not([data-earlier-help])")).toBeNull();
  // Full, it no longer waits to come into sight: nothing further back is read.
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(watching.size).toBe(0);
  expect(history.pages()).toHaveLength(6);
  // One more message pushes "t400" out of the snapshot: it joins the history, and the oldest one leaves it.
  const b = answered("b", 59);
  history.state.conversation = { ...history.state.conversation, earlier: { count: 401, before: "b" }, turns: [b] };
  history.fetcher.mockImplementation(async (url: string) => url === "/api/coordinator/turns?conversationId=conversation-1&before=b"
    ? new Response(JSON.stringify({ turns: [history.turns[400]!], resets: [], more: "t400" }), { status: 200 }) : json(history.state.conversation));
  setConversationState({ conversation: history.state.conversation });
  await waitFor(() => expect(thread().querySelector("[data-coordinator-message=t400]")).not.toBeNull());
  expect(earlierShown()).toBe(299);
  expect(thread().querySelector("[data-coordinator-message=t101]")).toBeNull();
  expect(thread().querySelector("[data-coordinator-message=t102]")).not.toBeNull();
});

test("the history opened leaves its entrance; the conversation opened again folds it and lets go of what was read, read again from its first page", async () => {
  const history = longHistory(120);
  vi.stubGlobal("fetch", history.fetcher);
  setConversationState({ open: true, expanded: true, read: true, conversation: history.state.conversation });
  card();
  fireEvent.click(thread().querySelector("[data-earlier] button")!);
  await waitFor(() => expect(earlierShown()).toBe(50));
  expect(thread().querySelector("[data-earlier]")).toBeNull();
  await seeHead();
  await waitFor(() => expect(earlierShown()).toBe(100));
  act(() => useConversation.getState().setExpanded(false));
  await act(async () => useConversation.getState().setExpanded(true));
  expect(earlierShown()).toBe(0);
  expect(thread().querySelector("[data-earlier]")?.textContent).toContain("120件");
  fireEvent.click(thread().querySelector("[data-earlier] button")!);
  await waitFor(() => expect(earlierShown()).toBe(50));
  expect(history.pages()).toEqual(["t120", "t70", "t120"]);
});

test("a message coming in keeps the one it pushed out of the snapshot on screen, with its reset line, while the history is read again", async () => {
  const x = answered("x", 1), a = answered("a", 10), b = answered("b", 11);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let conversation = { ...empty, earlier: { count: 1, before: "a" }, turns: [a], resets: [reset(1, "a")] };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const before = /before=(.+)$/.exec(url)?.[1];
    if (!url.startsWith("/api/coordinator/turns?")) return json(conversation);
    if (before === "b") await held;
    return new Response(JSON.stringify({ turns: before === "b" ? [x, a] : [x], resets: before === "b" ? [reset(1, "a")] : [], more: null }), { status: 200 });
  }));
  setConversationState({ open: true, expanded: true, read: true, conversation });
  card();
  fireEvent.click(thread().querySelector("[data-earlier] button")!);
  await waitFor(() => expect(order()).toEqual(["x", "asked", "a"]));
  // "b" pushes "a" out of the snapshot, and serve's snapshot no longer carries its line; until the history is read
  // again to take them in, both stay where they were.
  conversation = { ...conversation, earlier: { count: 2, before: "b" }, turns: [b], resets: [] };
  setConversationState({ conversation });
  await waitFor(() => expect(order()).toEqual(["x", "asked", "a", "b"]));
  release();
  await waitFor(() => expect(order()).toEqual(["x", "asked", "a", "b"]));
});
