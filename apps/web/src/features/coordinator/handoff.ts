import type { CoordinatorChange, CoordinatorResult } from "@alpacawork/contract/coordinator";
import { settingTab } from "@/features/change-history/setting-tab";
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
type Automation = CoordinatorResult["automations"][number];
export type SlipChange = CoordinatorChange | (Pick<Automation, "name" | "deleted" | "revision" | "schedule"> & {
  kind: "automation"; id: string; action: Automation["kind"]; mismatch?: string;
});
type ChangeGroup = { handed: true; changes: [SlipChange, ...SlipChange[]] };
export type HandoffSlip = TaskSlip | ChangeGroup;
/** An empty list means an answered message with no writes. Null means there is no receipt to show. */
export type Handoff = { slips: HandoffSlip[] } | null;

export function slipKey(slip: HandoffSlip): string {
  return "task" in slip ? slip.task : destinationKey(slip.changes[0]);
}

function destinationKey(change: SlipChange): string {
  if (change.kind === "automation") return change.id;
  const scope = change.project ?? "global";
  if (change.kind === "setting") return `setting:${scope}:${change.area}`;
  const tab = !change.gone && settingTab(change)?.tab;
  if (tab) return `setting:${scope}:${tab}`;
  return `history:${scope}:${change.target.kind}:${change.target.id}`;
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
/** What a message's writes left, from while its Run is at work. */
export const writesOf = (turn: CoordinatorTurn) => turn.result?.writes ?? turn.written ?? [];

function handoffOf(turn: CoordinatorTurn, joined: readonly CoordinatorTurn[], reachedLater: ReadonlySet<string>): Handoff {
  const messages = [turn, ...joined], answered = turn.status === "succeeded" && !!turn.result;
  const slips: HandoffSlip[] = taskSlips(messages, !!turn.result, answered, reachedLater);
  // A joined message may change another row of the same tab. Keep the operations together beside one link.
  const groups = new Map<string, ChangeGroup>();
  const add = (change: SlipChange) => {
    const key = destinationKey(change);
    const group = groups.get(key);
    if (group) group.changes.push(change);
    else {
      const first: ChangeGroup = { handed: true, changes: [change] };
      groups.set(key, first);
      slips.push(first);
    }
  };
  for (const { result, automation } of messages) {
    if (!result) continue;
    for (const { automationId, kind, badgeMatch, ...receipt } of result.automations) {
      add({ kind: "automation", id: automationId, ...receipt, action: kind,
        mismatch: badgeMatch === "mismatch" ? automation : undefined });
    }
    for (const change of result.changes ?? []) add(change);
  }
  for (const group of groups.values()) {
    if (group.changes.length > 1) group.changes = summarize(group.changes);
  }
  return answered || slips.length ? { slips } : null;
}

// Joined messages can interleave. Order by the recorded version within each destination.
// Only collapse repeated operations without a snapshot. A later edit cannot replace an earlier comparison.
function summarize(changes: ChangeGroup["changes"]): ChangeGroup["changes"] {
  const order = (change: SlipChange) => change.kind === "automation" ? change.revision : change.kind === "history" ? change.seq : 0;
  changes.sort((a, b) => order(a) - order(b));
  const targetOf = (change: SlipChange) => change.kind === "history" ? `${change.target.kind}:${change.target.id}` : change.kind;
  const summary: ChangeGroup["changes"] = [changes[0]];
  const latest = new Map([[targetOf(changes[0]), 0]]);
  for (const change of changes.slice(1)) {
    const target = targetOf(change);
    const position = latest.get(target);
    if (position !== undefined && sameOperation(summary[position]!, change)) {
      summary[position] = change;
    } else {
      summary.push(change);
      latest.set(target, summary.length - 1);
    }
  }
  return summary;
}

export function hasSnapshot(change: SlipChange): boolean {
  return change.kind === "automation" ? !!change.schedule : !!change.summary;
}

function sameOperation(a: SlipChange, b: SlipChange): boolean {
  if (hasSnapshot(a) || hasSnapshot(b)) return false;
  switch (a.kind) {
    case "setting": return b.kind === "setting" && a.area === b.area;
    case "automation": return b.kind === "automation" && a.action === b.action && a.mismatch === b.mismatch;
    case "history": return b.kind === "history" && a.action === b.action;
  }
}

function taskSlips(messages: readonly CoordinatorTurn[], ended: boolean, answered: boolean, reachedLater: ReadonlySet<string>): TaskSlip[] {
  const told = new Map<string, string[]>(), did = new Map<string, "request" | "answer" | "created" | "changed">();
  for (const write of messages.flatMap(writesOf)) {
    // An answer's own record, or the request a late answer became: both name the question they answer.
    const now = write.kind === "answered" || write.kind === "request_accepted" && write.question ? "answer" : write.kind === "request_accepted" || write.words ? "request" : write.kind === "created" ? "created" : "changed";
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
