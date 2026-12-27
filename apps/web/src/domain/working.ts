import { isFinished } from "@alpacawork/contract/branch";
import type { LiveRunDTO } from "@alpacawork/contract/control";
import { isRunMoving } from "@alpacawork/contract/run";
import { crewOf, type PeopleIndex } from "./people";

/** Queued runs belong in the live list even before their clock starts. */
const isLiveRun = (run: LiveRunDTO) => !run.endedAt && isRunMoving(run.state);

export const isWorking = (run: LiveRunDTO): run is LiveRunDTO & { startedAt: string } =>
  !!run.startedAt && isLiveRun(run);

/**
 * The Task's people at work now: each placement's moving Run, the responsible person's first. Read as the Task's Runs
 * are, whatever its state: the open Task's own Runs are always read with it, so a member at work on a finished Task
 * is shown.
 */
export function working(taskId: string, people: PeopleIndex): LiveRunDTO[] {
  const byPlacement = new Map<string, LiveRunDTO>();
  for (const run of people.runsByTask.get(taskId) ?? []) {
    if (!isWorking(run)) continue;
    const held = byPlacement.get(run.placementId);
    if (!held || held.state !== "running" || run.state === "running") byPlacement.set(run.placementId, run);
  }
  const lead = (run: LiveRunDTO) => people.placements.get(run.placementId)?.responsible ? 0 : 1;
  return [...byPlacement.values()].sort((a, b) => lead(a) - lead(b));
}

/** One child of the open Task where someone runs now, in it or below it: those Runs, its own people's first (`own`: it has any). */
export type ChildWork = { id: string; title: string; runs: LiveRunDTO[]; own: boolean };

/**
 * The open Task's children where someone works now, in them or anywhere below them: a Task lists its own people and
 * its direct children, and who works inside a child is that child's own to show. Each is read as its people are
 * (working) unless it is finished, and one line per child, the latest started first: children, not people, are counted.
 */
export function childWork(taskId: string, people: PeopleIndex): ChildWork[] {
  // Only the Tasks the live index holds are at work below: a finished Task is not, whatever Run of it is still
  // closing and whether or not this screen has read its view. What is under it is read as before.
  const at = (id: string): LiveRunDTO[] => (people.children.get(id) ?? []).flatMap(child => [...isFinished(child.state) ? [] : working(child.id, people), ...at(child.id)]);
  const work = (people.children.get(taskId) ?? []).flatMap(child => {
    const own = isFinished(child.state) ? [] : working(child.id, people), runs = [...own, ...at(child.id)];
    return runs.length ? [{ id: child.id, title: child.title, runs, own: own.length > 0 }] : [];
  });
  // Folded or not, one order: by when the Run each line goes by started, the latest first.
  return work.sort((a, b) => b.runs[0]!.startedAt!.localeCompare(a.runs[0]!.startedAt!));
}

/** A person's row in the card of the work going on: their Run, once there is one. */
export type AtWork = { placementId: string; run: LiveRunDTO | null };

/**
 * The open Task's people as that card lists them: those at work. While its work goes on (`goesOn`, the server's word)
 * with nobody at work here or below, those whose Runs wait in the queue, else the responsible person, whose Run is
 * still to be made. One row per person, so a row stays as their Runs follow one another.
 */
export function atWork(taskId: string, people: PeopleIndex, below: readonly ChildWork[], goesOn: boolean): AtWork[] {
  const row = (run: LiveRunDTO) => ({ placementId: run.placementId, run });
  const running = working(taskId, people);
  if (running.length || below.length || !goesOn) return running.map(row);
  const queued = new Map((people.runsByTask.get(taskId) ?? []).filter(isLiveRun).map(run => [run.placementId, run]));
  if (queued.size) return [...queued.values()].map(row);
  const owner = crewOf(taskId, people).responsible;
  return owner ? [{ placementId: owner.id, run: null }] : [];
}
