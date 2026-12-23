import type { CoordinatorTurn } from "@/data/coordinator";

/**
 * One Task a message reached: `handed`, a record was written on it, and `did` says what: it was sent a request or an
 * answer to its question (the word its slip and the Task's History then say), with what it was told when serve kept that;
 * or, told nothing, it was only created or changed. Else every write to it was turned down, and `resent` says a later
 * message has since reached it.
 */
export type HandoffSlip = { task: string; handed: true; did: "request" | "answer" | "created" | "changed"; words?: string } | { task: string; handed: false; resent: boolean };
/** Whether the Task was told something, rather than only created or changed. */
export const toldSlip = (slip: HandoffSlip) => slip.handed && (slip.did === "request" || slip.did === "answer");
/**
 * Whether a message's words reached a Task, read from serve's record of its turn alone: what it has written so far while
 * it is at work (`written`), its receipt once it has ended (`result`), in the same order. No
 * slips: it was answered and nothing was written. Null while there is nothing to say: at work or failed with nothing
 * written, on its way, or answered before receipts were kept. What was refused is said once it is answered: until then
 * the coordinator may still get it through.
 */
export type Handoff = { slips: HandoffSlip[] } | null;

/**
 * Each row's handoff, in one pass over the conversation from its end, so a refusal knows what reached its Task later.
 * A message sent into another while it worked (`joined`) is that row's too: what its words reached is the row's.
 */
export function handoffs(turns: readonly CoordinatorTurn[], joined: ReadonlyMap<string, readonly CoordinatorTurn[]>): ReadonlyMap<string, Handoff> {
  const out = new Map<string, Handoff>();
  const reachedLater = new Set<string>();
  for (let at = turns.length - 1; at >= 0; at--) {
    const turn = turns[at]!;
    out.set(turn.id, handoffOf(turn, joined.get(turn.id) ?? [], reachedLater));
    for (const write of writesOf(turn)) reachedLater.add(write.task);
  }
  return out;
}

/** Of all a message did to one Task, its slip says the first of these. */
const RANK = ["answer", "request", "created", "changed"];
const writesOf = (turn: CoordinatorTurn) => turn.result?.writes ?? turn.written ?? [];

function handoffOf(turn: CoordinatorTurn, joined: readonly CoordinatorTurn[], reachedLater: ReadonlySet<string>): Handoff {
  const messages = [turn, ...joined], answered = turn.status === "succeeded" && !!turn.result;
  const told = new Map<string, string[]>(), did = new Map<string, "request" | "answer" | "created" | "changed">();
  for (const write of messages.flatMap(writesOf)) {
    // An answer's own record, or the request a late answer became: both name the question they answer.
    const now = write.kind === "answered" || write.question ? "answer" : write.kind === "request_accepted" || write.words ? "request" : write.kind === "created" ? "created" : "changed";
    const before = did.get(write.task);
    if (!before || RANK.indexOf(now) < RANK.indexOf(before)) did.set(write.task, now);
    told.set(write.task, write.words ? [...told.get(write.task) ?? [], write.words] : told.get(write.task) ?? []);
  }
  const handed: HandoffSlip[] = [...told].map(([task, words]) => ({ task, handed: true, did: did.get(task)!, ...(words.length ? { words: words.join("\n\n") } : {}) }));
  // At work, a Task has its slip once it is told something: one only created may still be about to be.
  const sent = turn.result ? handed : handed.filter(toldSlip);
  if (!answered) return sent.length ? { slips: sent } : null;
  const refused: HandoffSlip[] = [...new Set(messages.flatMap(item => item.result?.refused ?? []).map(problem => problem.task))].filter(task => !told.has(task))
    .map(task => ({ task, handed: false, resent: reachedLater.has(task) }));
  return { slips: [...handed, ...refused] };
}

/** Value equality for a turn's handoff receipt so unchanged turns keep their object reference. */
export function sameHandoff(a: Handoff, b: Handoff): boolean {
  if (a === b) return true;
  if (!a || !b || a.slips.length !== b.slips.length) return false;
  for (let i = 0; i < a.slips.length; i++) {
    const left = a.slips[i]!, right = b.slips[i]!;
    if (left.task !== right.task || left.handed !== right.handed) return false;
    if (left.handed && right.handed) {
      if (left.words !== right.words || left.did !== right.did) return false;
    } else if (!left.handed && !right.handed) {
      if (left.resent !== right.resent) return false;
    }
  }
  return true;
}
