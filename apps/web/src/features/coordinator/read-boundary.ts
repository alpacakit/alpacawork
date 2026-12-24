import { useEffect } from "react";
import { partitionTurns } from "./shown";
import type { CoordinatorConversation, CoordinatorTurn } from "@/data/coordinator";
import { useConversation } from "./coordinator";

/** Request IDs identify completed replies; timestamps never imply that a different reply was read. */
export const hasAnswer = (turn: CoordinatorTurn) => turn.answeredAt !== null && ["succeeded", "failed"].includes(turn.status);
/** Only replies are read or unread: never what you said, nor work still under way. */
export const isUnread = (turn: CoordinatorTurn) => hasAnswer(turn) && !turn.seen;
export const allRead = (conversation: CoordinatorConversation | null) => !(conversation?.turns ?? []).some(isUnread);

/** An update can contain several replies and requests still in progress. Compare the actual completed replies. */
export function hasNewUnreadReply(next: CoordinatorConversation | null, previous: CoordinatorConversation | null): boolean {
  if (!next || next === previous) return false;
  const before = new Map(previous?.id === next.id ? previous.turns.filter(hasAnswer).map(turn => [turn.id, turn.answeredAt]) : []);
  return next.turns.some(turn => isUnread(turn) && before.get(turn.id) !== turn.answeredAt);
}

/**
 * Presentation only: what one opening of the conversation shows. It is taken at the press from what the page holds, and
 * learns from the press's own read; what comes after that leaves it as it is.
 * - `latest`: the exchange it opens at. With a reply not read yet, the latest answered one (a request sent after it is
 *   under it); with none, the latest exchange.
 * - `from`: where the history folds. What the press drew stays drawn when its read brings a later reply.
 * - `replies`: the exchanges it opened at for a reply not read yet. The press itself reads them, so they are kept here.
 * - `short`: the messages of those, by their own ids, shown cut short. One drawn whole before its reply came stays so,
 *   and nothing out of sight moves, but for the one the thread comes to (`arrive`).
 */
export type Opening = { id: number; from: string | null; latest: string | null; replies: readonly string[]; short: readonly string[]; waitFor: number; settled: boolean };
function shownAt(turns: readonly CoordinatorTurn[], before: Pick<Opening, "from" | "replies">): Pick<Opening, "from" | "latest" | "replies"> {
  const thread = partitionTurns(turns).thread;
  const reply = before.replies.length || thread.some(isUnread) ? thread.filter(hasAnswer).at(-1)?.id : undefined;
  const latest = reply ?? thread.at(-1)?.id ?? null;
  return { latest, from: thread.find(turn => turn.id === before.from || turn.id === latest)?.id ?? null,
    replies: reply === undefined || before.replies.includes(reply) ? before.replies : [...before.replies, reply] };
}
/** What was said in the exchanges opened at: their messages and those joined to them. */
function messagesOf(turns: readonly CoordinatorTurn[], replies: readonly string[]): string[] {
  const { joined } = partitionTurns(turns);
  return replies.flatMap(id => [id, ...(joined.get(id) ?? []).map(turn => turn.id)]);
}
/** Once the person moves in the thread, what is shown is theirs: a read still on its way neither moves nor shortens it. */
export const stand = (taken: Opening): Opening => taken.settled || taken.latest === null ? taken : { ...taken, settled: true };
let openings = 0;
export function opening(turns: readonly CoordinatorTurn[], waitFor?: number): Opening {
  const shown = shownAt(turns, { from: null, replies: [] });
  return { id: ++openings, ...shown, short: messagesOf(turns, shown.replies), waitFor: waitFor ?? 0, settled: waitFor === undefined };
}
/** The opening's first fresh snapshot supplies its position; later reads do not move an established opening. `before`: what was drawn until then. */
export function learn(taken: Opening, turns: readonly CoordinatorTurn[], request: number, before: readonly CoordinatorTurn[]): Opening {
  if (taken.settled) return taken;
  const shown = shownAt(turns, taken);
  return { ...taken, ...shown, short: messagesOf(turns, shown.replies).filter(id => taken.short.includes(id) || !before.some(turn => turn.id === id)), settled: request >= taken.waitFor };
}
/** The thread stands at `message`: drawn whole until its reply came, it is cut short now, under the eye. */
export const arrive = (taken: Opening, message: string): Opening => taken.short.includes(message) ? taken : { ...taken, short: [...taken.short, message] };

/**
 * Input only a person makes. Pointer moves are left out because browsers send them when the page changes under a
 * still pointer, and scroll because the thread scrolls itself to a new reply. Text can arrive without a key event
 * (an input method, dictation), so `beforeinput` counts too.
 */
const ACTIONS = ["pointerdown", "keydown", "wheel", "touchstart", "beforeinput"] as const;

/**
 * An open conversation on a visible page reads the completed replies shown when a person acts: the press that opens
 * it reads every completed reply it holds, including folded history, and any later input on the page reads what has
 * arrived since. Every screen shares one read state, so a reply that reaches a page nobody acts on (a desktop tab
 * stays "visible" while its person is away, or comes back into view when a tab before it closes) stays unread, as
 * does one that arrives after the press, even the press's own first read.
 */
export function useConversationReading(doc: Document, rootScope: string, conversationId: string | null) {
  useEffect(() => {
    const read = () => {
      const state = useConversation.getState();
      if (!state.expanded || !state.conversation || state.root !== rootScope || state.conversation?.id !== conversationId
        || doc.visibilityState !== "visible") return;
      state.observeSeen(state.conversation.turns.filter(isUnread).map(turn => turn.id));
    };
    const leave = () => useConversation.getState().flushSeen(true);
    const visibility = () => { if (doc.visibilityState !== "visible") leave(); };
    // Opening is always a person's press (the line, a pull or a drag), taken after its pointerdown has passed.
    const stop = useConversation.subscribe((next, before) => { if (next.expanded && !before.expanded) read(); });
    for (const type of ACTIONS) doc.addEventListener(type, read, { capture: true, passive: true });
    doc.addEventListener("visibilitychange", visibility);
    doc.defaultView?.addEventListener("pagehide", leave);
    return () => {
      stop();
      for (const type of ACTIONS) doc.removeEventListener(type, read, { capture: true });
      doc.removeEventListener("visibilitychange", visibility);
      doc.defaultView?.removeEventListener("pagehide", leave);
    };
  }, [doc, rootScope, conversationId]);
}
