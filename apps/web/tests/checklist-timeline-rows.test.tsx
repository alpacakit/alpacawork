import { expect, test } from "vitest";
import type { ChecklistTimelineEntry, TaskChecklistTimeline, TaskChecklistView } from "@alpacawork/contract";
import { resultSkillNames, timelineSegments, type Anchor, type Gap } from "@/features/reader/turns/checklist-timeline-rows";

const owner = { role: "owner" as const, agent: "claude" };
const at = (time: string) => `2026-12-04T${time}Z`;
const result = (n: number, time: string): Anchor => ({ kind: "result", id: `res:${n}`, at: at(time), after: false,
  item: { n, event: { seq: n, at: at(time) } } as unknown as Extract<Anchor, { kind: "result" }>["item"] });
const said = (id: string, time: string, from: "user" | "coordinator", run: string): ChecklistTimelineEntry => ({ kind: "instruction", id, at: at(time),
  relation: "run_request", from: { role: from }, to: { role: from === "user" ? "coordinator" : "owner" }, run, body: id, preview: id, more: false,
  turnRef: null, sourceId: null, userQuote: null } as unknown as ChecklistTimelineEntry);
const started = (time: string, run: string): ChecklistTimelineEntry => ({ kind: "run_start", id: `rs:${run}`, at: at(time), run, actor: owner });
const read = (id: string, time: string, run: string, skills: string[]): ChecklistTimelineEntry => ({ kind: "skill_read", id, at: at(time), endedAt: at(time), run, actor: owner, skills } as ChecklistTimelineEntry);

const lines = (segment: Gap) => segment.lines.map(line => line.kind === "said"
  ? `said ${line.entry.id}${line.relayed ? `+${line.relayed.id}` : ""} [${line.work.map(work => `${work.run}${work.started ? "*" : ""} ${work.skills.join(",")}`).join("; ")}]`
  : `work ${line.work.run} ${line.work.skills.join(",")}`);

test("a person's words and their relay are one line, with the Run they started under it, folded before the result", () => {
  const segments = timelineSegments([result(1, "10:30:00")], [
    said("asked", "10:00:00", "user", "R1"),
    said("relay", "10:00:20", "coordinator", "R1"),
    started("10:00:20", "R1"),
    read("s1", "10:00:30", "R1", ["alpacawork", "askmeclearly"]),
    read("s2", "10:20:00", "R1", ["alpacawork"]),
    // A Run nothing said here set off has a line of its own.
    read("s3", "10:25:00", "R2", ["doyourjob"]),
  ], "asc");
  expect(segments.map(segment => segment.kind)).toEqual(["gap", "result"]);
  const gap = segments[0] as Gap;
  expect(gap.next?.id).toBe("res:1");
  expect(lines(gap)).toEqual(["said asked+relay [R1* alpacawork,askmeclearly]", "work R2 doyourjob"]);
  expect([gap.said, gap.runs]).toEqual([1, 2]);
});

test("a result names the confirmed skills read by its Run up to its judgment, leaving out failed, later and other-Run reads", () => {
  type Item = TaskChecklistView["groups"][number]["items"][number];
  const resultEvent = (seq: number, time: string, run: string): Record<string, unknown> => ({ seq, at: at(time), run, because: null, uncounted: null, kind: "ng",
    detail: { version: 1, generation: 1, receivedVersion: 1, receivedGeneration: 1, how: "self", via: "ng", note: "" } });
  const item = { id: "C1", events: [
    { ...resultEvent(0, "09:00:00", ""), kind: "added", seq: 0, run: null },
    resultEvent(1, "10:10:00", "R1"),
    resultEvent(2, "10:20:00", "R1"),
  ] } as unknown as Item;
  const readEvent = (id: string, time: string, run: string, skills: string[], state: "done" | "failed"): ChecklistTimelineEntry =>
    ({ ...read(id, time, run, skills), state }) as ChecklistTimelineEntry;
  const data = {
    task: "T1", item: "C1", runs: {},
    entries: [
      readEvent("first", "10:05:00", "R1", ["first-skill"], "done"),
      readEvent("failed", "10:06:00", "R1", ["failed-skill"], "failed"),
      readEvent("other-run", "10:07:00", "R2", ["other-skill"], "done"),
      readEvent("later", "10:15:00", "R1", ["later-skill"], "done"),
      readEvent("after", "10:25:00", "R1", ["after-skill"], "done"),
    ],
  } as TaskChecklistTimeline;
  expect([...resultSkillNames(item, data)]).toEqual([[1, ["first-skill"]], [2, ["first-skill", "later-skill"]]]);
});

test("a read that started before a verdict but finished after it does not count until a later verdict", () => {
  type Item = TaskChecklistView["groups"][number]["items"][number];
  const item = { id: "C1", events: [
    { seq: 1, kind: "ng", at: at("10:10:00"), run: "R1", because: null, uncounted: null, detail: {} },
    { seq: 2, kind: "ok", at: at("10:20:00"), run: "R1", because: null, uncounted: null, detail: {} },
  ] } as unknown as Item;
  const data = {
    task: "T1", item: "C1", runs: {},
    entries: [
      { ...read("before", "10:02:00", "R1", ["before-skill"]), endedAt: at("10:05:00"), state: "done" },
      { ...read("spanning", "10:04:00", "R1", ["spanning-skill"]), endedAt: at("10:15:00"), state: "done" },
    ],
  } as TaskChecklistTimeline;
  expect([...resultSkillNames(item, data)]).toEqual([[1, ["before-skill"]], [2, ["before-skill", "spanning-skill"]]]);
});

test("a read without a recorded completion time does not count at a verdict", () => {
  type Item = TaskChecklistView["groups"][number]["items"][number];
  const item = { id: "C1", events: [
    { seq: 1, kind: "ng", at: at("10:10:00"), run: "R1", because: null, uncounted: null, detail: {} },
    { seq: 2, kind: "ok", at: at("10:20:00"), run: "R1", because: null, uncounted: null, detail: {} },
  ] } as unknown as Item;
  const data = {
    task: "T1", item: "C1", runs: {},
    entries: [
      { ...read("untimed-end", "10:02:00", "R1", ["untimed-skill"]), endedAt: null, state: "done" },
    ],
  } as TaskChecklistTimeline;
  expect([...resultSkillNames(item, data)]).toEqual([[1, []], [2, []]]);
});

test("a second verdict with no new reads keeps the skills its Run read before the first", () => {
  type Item = TaskChecklistView["groups"][number]["items"][number];
  const item = { id: "C1", events: [
    { seq: 1, kind: "ng", at: at("10:03:00"), run: "R1", because: null, uncounted: null, detail: {} },
    { seq: 2, kind: "ok", at: at("10:07:00"), run: "R1", because: null, uncounted: null, detail: {} },
  ] } as unknown as Item;
  const data = {
    task: "T1", item: "C1", runs: {},
    entries: [
      { ...read("before", "10:02:00", "R1", ["alpacawork"]), state: "done" },
      { ...read("after", "10:08:00", "R1", ["letmesketch"]), state: "done" },
    ],
  } as TaskChecklistTimeline;
  expect([...resultSkillNames(item, data)]).toEqual([[1, ["alpacawork"]], [2, ["alpacawork"]]]);
});

test("what comes at a result's own time leads to it, what comes after the last result folds after it, and newest first turns both", () => {
  const entries = [started("10:30:00", "R1"), started("11:00:00", "R2"), started("12:00:00", "R3")];
  const asc = timelineSegments([result(1, "10:30:00"), result(2, "11:30:00")], entries, "asc");
  expect(asc.map(segment => segment.id)).toEqual(["gap:res:1", "res:1", "gap:res:2", "res:2", "gap:end"]);
  const desc = timelineSegments([result(1, "10:30:00"), result(2, "11:30:00")], entries, "desc");
  expect(desc.map(segment => segment.id)).toEqual(["gap:end", "res:2", "gap:res:2", "res:1", "gap:res:1"]);
  // Nothing between the results: no fold there.
  expect(timelineSegments([result(1, "10:30:00"), result(2, "11:30:00")], [], "asc").map(segment => segment.id)).toEqual(["res:1", "res:2"]);
});
