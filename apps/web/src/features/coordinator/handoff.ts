import type { CoordinatorTurn } from "@/data/coordinator";

/**
 * One Task a message's words went to: `handed`, a record was written on it, with what it was told when serve kept that
 * (a Request's body, an answer's words), and `answer` when what was written answers a question (the word its slip and
 * the Task's History then say); else every write to it was turned down, and `resent` says a later message has
 * since reached it.
 */
export type HandoffSlip = { task: string; handed: true; words?: string; answer?: true } | { task: string; handed: false; resent: boolean };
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
  const told = new Map<string, string[]>(), answered = new Set<string>();
  for (const write of results.flatMap(result => result.writes)) {
    // An answer's own record, or the request a late answer became: both name the question they answer.
    if (write.kind === "answered" || write.question) answered.add(write.task);
    told.set(write.task, write.words ? [...told.get(write.task) ?? [], write.words] : told.get(write.task) ?? []);
  }
  const handed: HandoffSlip[] = [...told].map(([task, words]) => ({ task, handed: true, ...(words.length ? { words: words.join("\n\n") } : {}), ...(answered.has(task) ? { answer: true } : {}) }));
  const refused: HandoffSlip[] = [...new Set(results.flatMap(result => result.refused).map(problem => problem.task))].filter(task => !told.has(task))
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
      if (left.words !== right.words || left.answer !== right.answer) return false;
    } else if (!left.handed && !right.handed) {
      if (left.resent !== right.resent) return false;
    }
  }
  return true;
}
