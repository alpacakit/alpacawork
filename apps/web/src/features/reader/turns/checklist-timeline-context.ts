import type { ChecklistTimelineEntry, TaskChecklistTimeline, TaskChecklistView } from "@alpacawork/contract";
import type { Try } from "./turn-checks";

type Item = TaskChecklistView["groups"][number]["items"][number];
export type CheckEvent = Item["events"][number];
export type CheckInstruction = Extract<ChecklistTimelineEntry, { kind: "instruction" }>;
type Conversation = Extract<ChecklistTimelineEntry, { kind: "conversation" }>;
type SkillRead = Extract<ChecklistTimelineEntry, { kind: "skill_read" }>;

export type ResultContext = {
  request?: CheckInstruction;
  nearby: boolean;
  continuation?: number;
  conversation: Conversation[];
  skillNames: string[];
};

/** The display joins recorded facts to each result. Only a recorded cause can establish attribution. */
export function checklistContext(item: Item, results: readonly Try[], data: TaskChecklistTimeline | undefined) {
  const sources = new Map<string, CheckInstruction>();
  const byRun = new Map<string, ChecklistTimelineEntry[]>();
  const context = new Map<number, ResultContext>();
  if (!data) return { sources, context };

  for (const entry of data.entries) {
    if (entry.kind === "instruction" && entry.sourceId) sources.set(entry.sourceId, entry);
    if (!entry.run) continue;
    const entries = byRun.get(entry.run);
    if (entries) entries.push(entry);
    else byRun.set(entry.run, [entry]);
  }
  for (const entries of byRun.values()) entries.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

  const resultNumbers = new Map(results.map(result => [result.event.seq, result.n]));
  const lastInRun = new Map<string, number>();
  const shownRequests = new Map<string, Set<string>>();
  // Use the same counted events that determine the status, including resets that end an interval without a result.
  let since = -Infinity;
  for (const event of item.events) {
    if (event.uncounted) continue;
    const until = Date.parse(event.at);
    if (event.kind === "reopened" || event.kind === "excluded") {
      lastInRun.clear();
      shownRequests.clear();
    }
    const run = event.run;
    if ((event.kind === "ok" || event.kind === "ng") && run) {
      const runEntries = byRun.get(run) ?? [];
      const own = runEntries.filter(entry => Date.parse(entry.at) > since && Date.parse(entry.at) <= until);
      const linked = event.because ? sources.get(event.because) : undefined;
      let request = linked;
      if (!event.because) {
        const visited = new Set<string>();
        for (let current: string | null = run; current && !visited.has(current); current = data.runs[current]?.tally.resumedFrom ?? null) {
          visited.add(current);
          for (const entry of byRun.get(current) ?? []) {
            const time = Date.parse(entry.at);
            if (entry.kind !== "instruction" || !entry.sourceId || entry.relation === "answer" || time <= since || time > until) continue;
            if (!request || Date.parse(request.at) < time) request = entry;
          }
        }
      }
      const previous = lastInRun.get(run);
      const seen = shownRequests.get(run) ?? new Set<string>();
      const alreadyShown = request && seen.has(request.id);
      if (request) seen.add(request.id);
      shownRequests.set(run, seen);
      // A counted result's number comes from tries(), independently of any linked context.
      const n = resultNumbers.get(event.seq);
      if (n !== undefined) lastInRun.set(run, n);

      const reads = (previous === undefined ? runEntries : own)
        .filter((entry): entry is SkillRead => entry.kind === "skill_read");
      const skillNames = new Set(reads
        .filter(entry => entry.state === "done" && Date.parse(entry.at) <= until)
        .flatMap(entry => entry.skills));
      const runContext = data.runs[run];
      // An untimed run total can establish which skills had been read only after the run ended.
      if (previous === undefined && runContext?.endedAt && Date.parse(runContext.endedAt) <= until) {
        const observed = new Set([...reads.flatMap(entry => entry.skills), ...runContext.tally.stepSkillsUntimed]);
        for (const name of runContext.tally.skills) {
          if (!observed.has(name)) skillNames.add(name);
        }
      }

      context.set(event.seq, {
        request: alreadyShown ? undefined : request,
        nearby: !!request && !linked,
        continuation: previous,
        conversation: own.filter((entry): entry is Conversation => entry.kind === "conversation"),
        skillNames: [...skillNames],
      });
    }
    since = until;
  }
  return { sources, context };
}
