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
 * is shown. `counts` says which of its Runs: those going, or (isLiveRun) those waiting in the queue too.
 */
export function working(taskId: string, people: PeopleIndex, counts: (run: LiveRunDTO) => boolean = isWorking): LiveRunDTO[] {
  const byPlacement = new Map<string, LiveRunDTO>();
  for (const run of people.runsByTask.get(taskId) ?? []) {
    if (!counts(run)) continue;
    const held = byPlacement.get(run.placementId);
    if (!held || held.state !== "running" || run.state === "running") byPlacement.set(run.placementId, run);
  }
  const lead = (run: LiveRunDTO) => people.placements.get(run.placementId)?.responsible ? 0 : 1;
  return [...byPlacement.values()].sort((a, b) => lead(a) - lead(b));
}

/** One child of the open Task with Runs counted in it or below it: those Runs, its own people's first (`own`: it has any). */
export type ChildWork = { id: string; title: string; runs: LiveRunDTO[]; own: boolean };

/**
 * The open Task's children where someone works now (or, with `counts`, waits), in them or anywhere below them: a Task
 * lists its own people and its direct children, and who works inside a child is that child's own to show. Each is read
 * as its people are (working) unless it is finished, and one line per child, the latest started (or asked for) first:
 * children, not people, are counted.
 */
export function childWork(taskId: string, people: PeopleIndex, counts: (run: LiveRunDTO) => boolean = isWorking): ChildWork[] {
  // Only the Tasks the live index holds are at work below: a finished Task is not, whatever Run of it is still
  // closing and whether or not this screen has read its view. What is under it is read as before.
  const of = (child: { id: string; state: Parameters<typeof isFinished>[0] }) => isFinished(child.state) ? [] : working(child.id, people, counts);
  const at = (id: string): LiveRunDTO[] => (people.children.get(id) ?? []).flatMap(child => [...of(child), ...at(child.id)]);
  const work = (people.children.get(taskId) ?? []).flatMap(child => {
    const own = of(child), runs = [...own, ...at(child.id)];
    return runs.length ? [{ id: child.id, title: child.title, runs, own: own.length > 0 }] : [];
  });
  // Folded or not, one order: by when the Run each line goes by started, the latest first.
  const since = ({ runs: [run] }: ChildWork) => run!.startedAt ?? run!.createdAt;
  return work.sort((a, b) => since(b).localeCompare(since(a)));
}

/** A person's row in the card of the work going on: their Run, once there is one. */
export type AtWork = { placementId: string; run: LiveRunDTO | null };

/**
 * The open Task's people and children as that card lists them: those at work. While its work goes on (`goesOn`, the
 * server's word) with nobody at work here or below, those whose Runs wait in the queue, here and below; with none
 * waiting either, the responsible person, whose Run is still to be made: the Task's own continuation is what it waits
 * for. One row per person and one line per child, so each stays as their Runs follow one another and as one waiting
 * starts.
 */
export function atWork(taskId: string, people: PeopleIndex, goesOn: boolean): { rows: AtWork[]; work: ChildWork[] } {
  const row = (run: LiveRunDTO) => ({ placementId: run.placementId, run });
  const running = working(taskId, people), below = childWork(taskId, people);
  if (running.length || below.length || !goesOn) return { rows: running.map(row), work: below };
  const queued = working(taskId, people, isLiveRun), waiting = childWork(taskId, people, isLiveRun);
  if (queued.length || waiting.length) return { rows: queued.map(row), work: waiting };
  const owner = crewOf(taskId, people).responsible;
  return { rows: owner ? [{ placementId: owner.id, run: null }] : [], work: [] };
}
