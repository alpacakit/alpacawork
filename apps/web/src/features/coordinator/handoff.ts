import type { CoordinatorChange, CoordinatorResult } from "@alpacawork/contract/coordinator";
import type { CoordinatorTurn } from "@/data/coordinator";

/**
 * One Task a message reached: `handed`, a record was written on it, and `did` says what: it was sent a request or an
 * answer to its question (the word its slip and the Task's History then say), with what it was told when serve kept that;
 * or, told nothing, it was only created or changed. Else every write to it was turned down, and `resent` says a later
 * message has since reached it.
 */
type TaskSlip = { task: string; handed: true; did: "request" | "answer" | "created" | "changed"; words?: string } | { task: string; handed: false; resent: boolean };
/** Whether the Task was told something, rather than only created or changed. */
export const toldSlip = (slip: TaskSlip) => slip.handed && (slip.did === "request" || slip.did === "answer");
export type SlipChange = CoordinatorChange | {
  kind: "automation"; id: string; action: CoordinatorResult["automations"][number]["kind"]; revision: number; mismatch?: string;
};
export type HandoffSlip = TaskSlip | { handed: true; change: SlipChange };
/** An empty list means an answered message with no writes. Null means there is no receipt to show. */
export type Handoff = { slips: HandoffSlip[] } | null;

export function slipKey(slip: HandoffSlip): string {
  if ("task" in slip) return slip.task;
  const { change } = slip;
  switch (change.kind) {
    case "automation": return `${change.id}:${change.revision}`;
    case "history": return `history:${change.seq}`;
    case "setting": return `setting:${change.project ?? "global"}:${change.area}`;
  }
}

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
  const slips: HandoffSlip[] = taskSlips(messages, !!turn.result, answered, reachedLater);
  const settings = new Set<string>();
  for (const { result, automation } of messages) {
    if (!result) continue;
    for (const { automationId, kind, revision, badgeMatch } of result.automations) {
      slips.push({ handed: true, change: { kind: "automation", id: automationId, action: kind, revision,
        mismatch: badgeMatch === "mismatch" ? automation : undefined } });
    }
    for (const change of result.changes ?? []) {
      const slip = { handed: true, change } as const;
      // Several writes can lead to the very same settings tab, including across joined messages.
      if (change.kind === "setting") {
        const key = slipKey(slip);
        if (settings.has(key)) continue;
        settings.add(key);
      }
      slips.push(slip);
    }
  }
  return answered || slips.length ? { slips } : null;
}

function taskSlips(messages: readonly CoordinatorTurn[], ended: boolean, answered: boolean, reachedLater: ReadonlySet<string>): TaskSlip[] {
  const told = new Map<string, string[]>(), did = new Map<string, "request" | "answer" | "created" | "changed">();
  for (const write of messages.flatMap(writesOf)) {
    // An answer's own record, or the request a late answer became: both name the question they answer.
    const now = write.kind === "answered" || write.question ? "answer" : write.kind === "request_accepted" || write.words ? "request" : write.kind === "created" ? "created" : "changed";
    const before = did.get(write.task);
    if (!before || RANK.indexOf(now) < RANK.indexOf(before)) did.set(write.task, now);
    told.set(write.task, write.words ? [...told.get(write.task) ?? [], write.words] : told.get(write.task) ?? []);
  }
  const handed: TaskSlip[] = [...told].map(([task, words]) => ({ task, handed: true, did: did.get(task)!, ...(words.length ? { words: words.join("\n\n") } : {}) }));
  // At work, a Task has its slip once it is told something: one only created may still be about to be.
  if (!ended) return handed.filter(toldSlip);
  if (!answered) return handed;
  const refused: TaskSlip[] = [...new Set(messages.flatMap(item => item.result?.refused ?? []).map(problem => problem.task))].filter(task => !told.has(task))
    .map(task => ({ task, handed: false, resent: reachedLater.has(task) }));
  return [...handed, ...refused];
}
