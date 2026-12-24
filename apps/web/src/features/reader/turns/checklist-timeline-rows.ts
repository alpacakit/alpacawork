import type { ChecklistTimelineEntry, TaskChecklistTimeline, TaskChecklistView } from "@alpacawork/contract";

type Item = TaskChecklistView["groups"][number]["items"][number];
type SkillRead = Extract<ChecklistTimelineEntry, { kind: "skill_read" }>;

const time = (at: string) => Date.parse(at);

/**
 * Skills confirmed read by each counted result's judgment time, keyed by the result event's seq.
 * The one rule for every verdict, shared by the verdict screen and History: a Run's read counts
 * when it has a recorded completion time at or before that verdict. Later completions (including
 * a read started before the verdict), reads without a completion time, failed or unfinished reads,
 * other Runs, and untimed tallies never count; earlier verdicts and reopenings do not narrow it.
 */
export function resultSkillNames(item: Item, data: TaskChecklistTimeline | undefined): Map<number, string[]> {
  const result = new Map<number, string[]>();
  if (!data) return result;
  const readsByRun = new Map<string, SkillRead[]>();
  for (const entry of data.entries) {
    if (entry.kind !== "skill_read" || entry.state !== "done") continue;
    const reads = readsByRun.get(entry.run);
    if (reads) reads.push(entry);
    else readsByRun.set(entry.run, [entry]);
  }
  for (const reads of readsByRun.values()) reads.sort((a, b) => time(a.at) - time(b.at));
  for (const event of item.events) {
    if (event.uncounted || (event.kind !== "ok" && event.kind !== "ng") || !event.run) continue;
    const until = time(event.at);
    const names = new Set((readsByRun.get(event.run) ?? [])
      .filter(entry => typeof entry.endedAt === "string" && time(entry.endedAt) <= until)
      .flatMap(entry => entry.skills));
    result.set(event.seq, [...names]);
  }
  return result;
}
