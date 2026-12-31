import { useConversation } from "@/features/coordinator/coordinator";
import { outgoing } from "@/features/coordinator/editor/outbox";
import { useDraftStore } from "@/features/forms/draft-store";
import type { GuideFacts } from "./guide-definition";

/** A message of the conversation not answered yet: waiting its turn, being handed over, or being worked on. */
const UNDER_WAY = new Set(["queued", "sending", "joined", "running"]);

/** What the guide reads of one message of the conversation: when it was sent, and how far it has gone. */
type CoordinatorTurn = { id: string; at: string; status: string; ask?: string };

/**
 * What the guide knows of the coordinator, from its conversation and what this device is still sending to it (by
 * request ID, its grace included):
 * - `sent`: a message of the guide's (`ours`, by its ID) is in the conversation from after `since` (the guide's start),
 *   or is still being sent;
 * - `busy`: a message is still being sent, or one in the conversation is not answered yet (a request, an answer, or
 *   one more alike);
 * - `failed`: the last of the guide's messages failed, and nothing is under way.
 */
export function coordinatorFacts({ since, turns, sending, ours = () => true }: {
  since: number | null; turns: readonly CoordinatorTurn[]; sending: readonly string[]; ours?: (id: string) => boolean;
}): Pick<GuideFacts, "sent" | "busy" | "failed"> {
  const busy = sending.length > 0 || turns.some(turn => UNDER_WAY.has(turn.status));
  const mine = since === null ? [] : turns.filter(turn => Date.parse(turn.at) >= since && ours(turn.id));
  return {
    sent: since !== null && sending.some(ours) || mine.length > 0,
    busy,
    failed: !busy && mine.at(-1)?.status === "failed",
  };
}

export const NO_TURNS: readonly CoordinatorTurn[] = [];
/** What was sent from here and is not in the conversation yet, by request ID. */
export const stillSending = (entries: Parameters<typeof outgoing>[0], root: string, turns: readonly CoordinatorTurn[]) => outgoing(entries, root)
  .filter(item => !item.taken && !item.cancelled && item.stage !== "refused" && !turns.some(turn => turn.id === item.requestId))
  .map(item => item.requestId);
/** Whether something the person sent is not answered yet, as of now. */
export function coordinatorIsBusy() {
  const { root, conversation } = useConversation.getState(), turns = conversation?.turns ?? NO_TURNS;
  return coordinatorFacts({ since: null, turns, sending: stillSending(useDraftStore.getState().entries, root, turns) }).busy;
}
