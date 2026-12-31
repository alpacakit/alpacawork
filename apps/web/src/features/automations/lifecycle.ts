import type { automationBeforeEvents, automationTaskEvents, BeforeKind, TaskEventKind } from "@alpacawork/contract/automation-program";
import { matchesTrigger, valuesOf, type AutomationFacts } from "./filters";
import type { AutomationsPlace } from "./place";

/** What a task goes through, in order. */
export const stages = ["created", "request", "work", "question", "report", "review", "end"] as const;
/** What can happen at any time, on a task or outside it. */
export const asides = ["held", "comment", "signal"] as const;
export type Stage = typeof stages[number] | typeof asides[number];

/** Where in the life of a task each thing that can happen to it stands. */
const STAGE_OF: { [K in TaskEventKind]: Record<keyof typeof automationTaskEvents[K], Stage> }
  & { [K in Exclude<BeforeKind, TaskEventKind>]: Record<keyof typeof automationBeforeEvents[K], Stage> } = {
  request: { sent: "request" },
  question: { asked: "question", answered: "question", closed: "question" },
  report: { progress: "report", done: "report", accepted: "review", sent_back: "review" },
  comment: { added: "comment" },
  reply: { sent: "work" },
  run: { started: "work", succeeded: "work", failed: "work", stopped: "work" },
  task: { created: "created", doing: "work", waiting: "review", done: "end", error: "work", stopped: "end", held: "held", unheld: "held", archived: "end", restored: "end" },
};

type Trigger = AutomationFacts["on"][number];
/** One automation at one stage, with only what starts it there. */
export type StageRow = { facts: AutomationFacts; on: Trigger[] };

/** One trigger cut into the stages its actions stand at; a schedule stands at none. */
function staged(trigger: Trigger): [Stage, Trigger][] {
  if (trigger.event === "signal") return [["signal", trigger]];
  if (!(trigger.event in STAGE_OF)) return [];
  const stageOf = STAGE_OF[trigger.event as keyof typeof STAGE_OF] as Record<string, Stage>;
  const named = valuesOf(trigger.where.action), at = new Map<Stage, string[]>();
  for (const action of named.length ? named : Object.keys(stageOf)) {
    const stage = stageOf[action];
    if (stage) at.set(stage, [...at.get(stage) ?? [], action]);
  }
  return [...at].map(([stage, action]) => [stage, { ...trigger, where: { ...trigger.where, action } }]);
}

const startsOnEvent = ({ event }: Trigger) => event !== "schedule";
/** Whether something other than a time starts it, on or off. */
export const byEvent = ({ on }: AutomationFacts) => on.some(startsOnEvent);

/** Whether it stands at a stage: it is on, and something other than a time starts it, of what `place` asks for. */
export const hasStage = ({ automation, on }: AutomationFacts, place: AutomationsPlace) =>
  automation.enabled && on.some(trigger => startsOnEvent(trigger) && matchesTrigger(trigger, place));

/** The automations at each stage; one that several things start stands at each of them. `place` leaves out what its filters do. */
export function stageRows(facts: readonly AutomationFacts[], place: AutomationsPlace): ReadonlyMap<Stage, StageRow[]> {
  const rows = new Map<Stage, StageRow[]>();
  for (const each of facts) {
    const own = new Map<Stage, Trigger[]>();
    for (const [stage, trigger] of each.on.flatMap(staged)) if (matchesTrigger(trigger, place)) own.set(stage, [...own.get(stage) ?? [], trigger]);
    for (const [stage, on] of own) rows.set(stage, [...rows.get(stage) ?? [], { facts: each, on }]);
  }
  return rows;
}
