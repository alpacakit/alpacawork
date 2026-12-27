import { isFinished } from "@alpacawork/contract/branch";
import type { LiveRunDTO, TaskRowDTO } from "@alpacawork/contract/control";
import { byTaskNumber } from "@alpacawork/contract/moved";
import { isRunMoving } from "@alpacawork/contract/run";
import { crewOf, type PeopleIndex } from "./people";

/** Queued runs belong in the live list even before their clock starts. */
const isLiveRun = (run: LiveRunDTO) => !run.endedAt && isRunMoving(run.state);

export const isWorking = (run: LiveRunDTO): run is LiveRunDTO & { startedAt: string } =>
  !!run.startedAt && isLiveRun(run);

/**
 * The Task's people at work now: each placement's moving Run, the responsible person's first, then by when each was
 * placed. Read as the Task's Runs are, whatever its state: the open Task's own Runs are always read with it, so a member
 * at work on a finished Task is shown. `counts` says which of its Runs: those going, or (isLiveRun) those waiting in the
 * queue too.
 */
export function working(taskId: string, people: PeopleIndex, counts: (run: LiveRunDTO) => boolean = isWorking): LiveRunDTO[] {
  const byPlacement = new Map<string, LiveRunDTO>();
  for (const run of people.runsByTask.get(taskId) ?? []) {
    if (!counts(run)) continue;
    const held = byPlacement.get(run.placementId);
    if (!held || held.state !== "running" || run.state === "running") byPlacement.set(run.placementId, run);
  }
  const lead = (run: LiveRunDTO) => people.placements.get(run.placementId)?.responsible ? 0 : 1;
  const placed = (run: LiveRunDTO) => people.placements.get(run.placementId)?.startedAt ?? run.createdAt;
  return [...byPlacement.values()].sort((a, b) => lead(a) - lead(b) || placed(a).localeCompare(placed(b)));
}

/** A person's row in the card of the work going on: their Run, once there is one. */
export type AtWork = { placementId: string; run: LiveRunDTO | null };

/**
 * The people of a Task whose work goes on in it: at work, or waiting for their turn. The server says (rowFacts) whether a
 * Run waiting in the queue waits for its turn rather than being held back, and whether a return will wake the
 * responsible person, who then stands first before that Run is made.
 */
function goingOn(task: TaskRowDTO, people: PeopleIndex): AtWork[] {
  const { ownGoesOn, resumes } = task.rowFacts;
  const rows: AtWork[] = working(task.id, people, ownGoesOn ? isLiveRun : isWorking).map(run => ({ placementId: run.placementId, run }));
  const owner = crewOf(task.id, people).responsible;
  return resumes && owner && !rows.some(row => row.placementId === owner.id) ? [{ placementId: owner.id, run: null }, ...rows] : rows;
}

/**
 * One child of the open Task whose work goes on, as its line shows it: the Run it goes by (none while it is still to be
 * made), the child's own person whose work that is (none when it is work below the child), and how many more there are.
 */
export type ChildWork = { id: string; title: string; run: LiveRunDTO | null; person: AtWork | null; others: number };

/**
 * The open Task's children whose work goes on, in them or anywhere below them (rowFacts.goesOn, as the home list counts
 * it): a Task lists its own people and its direct children, and who works inside a child is that child's own to show.
 * One line per child (children, not people, are counted), the newest child first, so no line changes place as Runs
 * follow one another. Someone at work is shown before someone waiting. A finished Task's own Runs are not counted.
 */
export function childWork(taskId: string, people: PeopleIndex): ChildWork[] {
  const here = (task: TaskRowDTO) => isFinished(task.state) ? [] : goingOn(task, people);
  const below = (task: TaskRowDTO): AtWork[] => (people.children.get(task.id) ?? []).flatMap(child => [...here(child), ...below(child)]);
  const work = (people.children.get(taskId) ?? []).flatMap((child): ChildWork[] => {
    const own = here(child), all = [...own, ...below(child)];
    if (!child.rowFacts.goesOn || isFinished(child.state) && !all.length) return [];
    const going = all.filter(row => row.run && isWorking(row.run));
    const shown = going.length ? going : all;
    const first = shown[0];
    return [{ id: child.id, title: child.title, run: first?.run ?? null, person: first && own.includes(first) ? first : null,
      others: Math.max(shown.length - 1, 0) }];
  });
  return work.sort((a, b) => byTaskNumber(b, a));
}

/**
 * The open Task's people and children as that card lists them: everyone whose work goes on, whether at work or waiting,
 * so what waits is never hidden by what runs. One row per person and one line per child, each kept while their Runs
 * follow one another and as one waiting starts.
 */
export function atWork(taskId: string, people: PeopleIndex): { rows: AtWork[]; work: ChildWork[] } {
  const task = people.tasks.get(taskId);
  return { rows: task ? goingOn(task, people) : [], work: childWork(taskId, people) };
}
