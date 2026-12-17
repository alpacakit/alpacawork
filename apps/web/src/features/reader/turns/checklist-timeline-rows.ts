import type { ChecklistTimelineActor, ChecklistTimelineEntry, TaskChecklistTimeline, TaskChecklistView } from "@alpacawork/contract";
import type { Try } from "./turn-checks";

type Item = TaskChecklistView["groups"][number]["items"][number];
type Event = Item["events"][number];
type Instruction = Extract<ChecklistTimelineEntry, { kind: "instruction" }>;
type Fact = Exclude<ChecklistTimelineEntry, { kind: "instruction" }>;
type Conversation = Extract<ChecklistTimelineEntry, { kind: "conversation" }>;
type SkillRead = Extract<ChecklistTimelineEntry, { kind: "skill_read" }>;

/** What a check's timeline is read by: each result, and each time the check itself was reopened or set aside. */
export type Anchor =
  | { kind: "result"; id: string; at: string; item: Try; after: boolean }
  | { kind: "check_event"; id: string; at: string; event: Exclude<Event, { kind: "ok" | "ng" }> };

/** One Run's work between two anchors, drawn on one line: who ran it, whether it started here, what it read and compacted. */
export type Work = { run: string; at: string; actor: ChecklistTimelineActor; started: boolean; skills: string[]; conversations: Conversation[] };

/**
 * A line in the part folded between two anchors: something said (a person's words and the coordinator's relay of them
 * are one thing said) with the work it set off, or work no instruction there set off.
 */
export type GapLine =
  | { kind: "said"; id: string; at: string; entry: Instruction; relayed: Instruction | null; work: Work[] }
  | { kind: "work"; id: string; at: string; work: Work };

/** What happened before an anchor (`next`), or after the last one (`next` null), folded into one row. */
export type Gap = { kind: "gap"; id: string; next: Anchor | null; lines: GapLine[]; said: number; runs: number };

export type Segment = Anchor | Gap;

/** How close in time a relay is to the words it passes on, and work to the instruction that set it off. */
const TOGETHER_MS = 60_000;
const time = (at: string) => Date.parse(at);

/**
 * A check's timeline as it is read: its anchors one by one, and between them what happened, folded, each line one thing
 * said or one Run's work. Entries at an anchor's own time lead to it. Oldest first, or newest first (`order`), the lines
 * in a fold in the same order as the anchors.
 */
export function timelineSegments(anchors: readonly Anchor[], entries: readonly ChecklistTimelineEntry[], order: "asc" | "desc"): Segment[] {
  const sorted = [...anchors].sort((a, b) => time(a.at) - time(b.at) || (a.kind === b.kind ? a.id.localeCompare(b.id) : a.kind === "check_event" ? -1 : 1));
  const buckets: ChecklistTimelineEntry[][] = sorted.map(() => []);
  const tail: ChecklistTimelineEntry[] = [];
  for (const entry of entries) {
    const index = sorted.findIndex(anchor => time(entry.at) <= time(anchor.at));
    (index < 0 ? tail : buckets[index]!).push(entry);
  }
  const segments: Segment[] = [];
  const gap = (next: Anchor | null, inside: ChecklistTimelineEntry[]) => {
    if (!inside.length) return;
    const lines = gapLines(inside);
    segments.push({ kind: "gap", id: `gap:${next?.id ?? "end"}`, next, lines: order === "desc" ? lines.reverse() : lines,
      said: lines.filter(line => line.kind === "said").length, runs: new Set(lines.flatMap(line => line.kind === "work" ? [line.work.run] : line.work.map(work => work.run))).size });
  };
  sorted.forEach((anchor, index) => { gap(anchor, buckets[index]!); segments.push(anchor); });
  gap(null, tail);
  return order === "desc" ? segments.reverse() : segments;
}

/** The lines of one fold, oldest first. */
function gapLines(entries: readonly ChecklistTimelineEntry[]): GapLine[] {
  const sorted = [...entries].sort((a, b) => time(a.at) - time(b.at) || a.id.localeCompare(b.id));
  const said: Extract<GapLine, { kind: "said" }>[] = [];
  const relays = new Set<Instruction>();
  const works = new Map<string, Work>();
  for (const entry of sorted) {
    if (entry.kind === "instruction") {
      if (relays.has(entry)) continue;
      // The coordinator passes a person's words on at once: what the person said is the line, the relay its way on.
      const relayed = entry.from.role === "user" ? sorted.find((other): other is Instruction => other.kind === "instruction"
        && other.from.role === "coordinator" && !relays.has(other) && time(other.at) >= time(entry.at)
        && time(other.at) - time(entry.at) <= TOGETHER_MS) ?? null : null;
      if (relayed) relays.add(relayed);
      said.push({ kind: "said", id: entry.id, at: entry.at, entry, relayed, work: [] });
      continue;
    }
    workOf(works, entry);
  }
  const lines: GapLine[] = [...said];
  for (const work of works.values()) {
    // Work that starts as something is said was set off by it: it is told under that line.
    const by = setOff(said, work);
    if (by) by.work.push(work);
    else lines.push({ kind: "work", id: `work:${work.run}:${work.at}`, at: work.at, work });
  }
  return lines.sort((a, b) => time(a.at) - time(b.at) || a.id.localeCompare(b.id));
}

/** The latest thing said at or before the work started, when the work started within a minute of it (or of its relay). */
function setOff(said: readonly Extract<GapLine, { kind: "said" }>[], work: Work) {
  for (let index = said.length - 1; index >= 0; index--) {
    const line = said[index]!;
    if (time(line.at) > time(work.at)) continue;
    return time(work.at) - time(line.relayed?.at ?? line.at) <= TOGETHER_MS ? line : undefined;
  }
  return undefined;
}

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

function workOf(works: Map<string, Work>, entry: Fact) {
  let work = works.get(entry.run);
  if (!work) {
    work = { run: entry.run, at: entry.at, actor: entry.actor, started: false, skills: [], conversations: [] };
    works.set(entry.run, work);
  }
  if (entry.kind === "run_start") work.started = true;
  else if (entry.kind === "skill_read") for (const skill of entry.skills) { if (!work.skills.includes(skill)) work.skills.push(skill); }
  else work.conversations.push(entry);
}
