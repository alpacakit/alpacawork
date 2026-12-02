import type { CoordinatorTurn } from "@/data/coordinator";

/**
 * One Task a message's words went to: `handed`, a record was written on it, with what it was told when serve kept that
 * (a Request's body, an answer's words); else every write to it was turned down, and `resent` says a later message has
 * since reached it.
 */
export type HandoffSlip = { task: string; handed: true; words?: string } | { task: string; handed: false; resent: boolean };
/**
 * Whether a message's words reached a Task, read from serve's receipt of its turn (`result`) alone. No slips: it was
 * answered and nothing was written. Null while the turn has no receipt (on its way, at work, failed, or older than
 * receipts): nothing is said of it.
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
    for (const write of turn.result?.writes ?? []) reachedLater.add(write.task);
  }
  return out;
}

function handoffOf(turn: CoordinatorTurn, joined: readonly CoordinatorTurn[], reachedLater: ReadonlySet<string>): Handoff {
  if (turn.status !== "succeeded" || !turn.result) return null;
  const results = [turn, ...joined].flatMap(item => item.result ? [item.result] : []);
  const told = new Map<string, string[]>();
  for (const write of results.flatMap(result => result.writes))
    told.set(write.task, write.words ? [...told.get(write.task) ?? [], write.words] : told.get(write.task) ?? []);
  const handed: HandoffSlip[] = [...told].map(([task, words]) => words.length ? { task, handed: true, words: words.join("\n\n") } : { task, handed: true });
  const refused: HandoffSlip[] = [...new Set(results.flatMap(result => result.refused).map(problem => problem.task))].filter(task => !told.has(task))
    .map(task => ({ task, handed: false, resent: reachedLater.has(task) }));
  return { slips: [...handed, ...refused] };
}

/** Handed somewhere and nothing left turned down: what the history plays down once it is no longer the latest exchange. */
export const settled = (handoff: Handoff) => !!handoff && handoff.slips.length > 0 && handoff.slips.every(slip => slip.handed);
/** Reached no Task, or turned down and not sent again since: what the history keeps at full strength. */
export const unsent = (handoff: Handoff) => !!handoff && (!handoff.slips.length || handoff.slips.some(slip => !slip.handed && !slip.resent));
