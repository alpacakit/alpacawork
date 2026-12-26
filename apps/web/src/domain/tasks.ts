import { currentTransition } from "@alpacawork/contract/control";
import { byTaskNumber } from "@alpacawork/contract/moved";
import { isFinished } from "@alpacawork/contract/branch";
import { childWorkProgress, parseTaskId, type HomeSection } from "@alpacawork/contract";
import type { Task, TaskState } from "@/data/types";
import type { ProjectedIndexDTO } from "@alpacawork/contract/control";

/**
 * Pure rules about tasks that more than one part of the screen needs.
 */
export type TaskIndex = {
  /** The list's tasks: the work. A project Task is not one of them (the project menu lists it). */
  tasks: Task[];
  /** Every task by its ID, a project Task too: a reference, a URL or a notice may name one. */
  byId: Map<string, Task>;
  /** Children in ID order (T2 before T10); `null` holds the roots, the work right under its project. */
  children: Map<string | null, Task[]>;
  roots: Task[];
  /** Reverse start-order edges, built once with this index; each row only looks up its waiters. */
  waitersByTask: ReadonlyMap<string, Task[]>;
  childCounts?: ProjectedIndexDTO["counts"]["children"];
};

export type TaskSection = Exclude<HomeSection, "error">;

/** The section that shows a task, including finished tasks fetched outside the home rows. */
export function homeTaskSection(section: HomeSection | undefined, state: TaskState | undefined): TaskSection | undefined {
  if (section) return section === "error" ? "review" : section;
  return state && isFinished(state) ? "done" : undefined;
}

export function indexTasks(tasks: Task[], childCounts?: TaskIndex["childCounts"]): TaskIndex {
  const byId = new Map<string, Task>();
  const work: Task[] = [];
  const children = new Map<string | null, Task[]>();
  for (const task of tasks) {
    byId.set(task.id, task);
    if (task.kind !== "task") continue;
    work.push(task);
    const siblings = children.get(task.parent);
    if (siblings) siblings.push(task); else children.set(task.parent, [task]);
  }
  const waitersByTask = new Map<string, Task[]>();
  for (const task of byId.values()) if (task.startOrder?.waiting) for (const after of task.startOrder.after) {
    if (after.finished) continue;
    const waiters = waitersByTask.get(after.task);
    if (waiters) waiters.push(task); else waitersByTask.set(after.task, [task]);
  }
  for (const list of children.values()) list.sort(byTaskNumber);
  return { tasks: work, byId, children, roots: children.get(null) ?? [], childCounts, waitersByTask };
}

/** A URL names a Task by its ID (`T14`), as a text does (`resolveReference`); an address of any other form names none. */
/**
 * A Task another read names with its state (a start order, a refusal), as its look reads it: the list's row while that
 * says the same state, else the bare state.
 */
export function namedLook(state: TaskState, live: Task | undefined): Pick<Task, "state" | "ball"> & { rowFacts: Task["rowFacts"] | null } {
  return live?.state === state ? { state, ball: live.ball, rowFacts: live.rowFacts } : { state, ball: null, rowFacts: null };
}
export const taskAtAddress = (address: string, index: TaskIndex): Task | undefined => index.byId.get(address);

type ProjectIndex = { byId: ReadonlyMap<string, Pick<Task, "projectId">>; projects: readonly Pick<ProjectedIndexDTO["projects"][number], "id" | "parentId">[] };

/**
 * Whether `id` is in `project`'s part of the list: the project its row names (`projectId`, the server's) is that
 * project or one nested in it, as the index lists the projects. Every project (null) holds every task. A task's
 * parents are not walked: its row says where it belongs.
 */
export function withinProject(id: string, project: string | null, index: ProjectIndex): boolean {
  return project === null || projectWithin(index.byId.get(id)?.projectId, project, index.projects);
}

/** The same project or one nested under the given ancestor. */
export function projectWithin(project: string | undefined, ancestor: string, projects: ProjectIndex["projects"]): boolean {
  let at = project ?? null;
  while (at !== null && at !== ancestor) at = projects.find(item => item.id === at)?.parentId ?? null;
  return at !== null;
}

/** One list pass shares the membership answer for tasks in the same project. */
export function withinProjectFilter(project: string | null, index: ProjectIndex): (id: string) => boolean {
  const membership = new Map<string, boolean>();
  return (id) => {
    if (project === null) return true;
    const ownProject = index.byId.get(id)?.projectId;
    if (ownProject === undefined) return false;
    let found = membership.get(ownProject);
    if (found === undefined) {
      found = withinProject(id, project, index);
      membership.set(ownProject, found);
    }
    return found;
  };
}

export function childrenOf(id: string, index: TaskIndex): Task[] {
  return index.children.get(id) ?? [];
}

/** Every task below `id`, depth first. */
export function descendants(id: string, index: TaskIndex): Task[] {
  const list: Task[] = [];
  const walk = (parent: string) => {
    for (const child of childrenOf(parent, index)) {
      list.push(child);
      walk(child.id);
    }
  };
  walk(id);
  return list;
}

/** From the root down to `id` itself. */
export function pathTo(id: string, index: TaskIndex): Task[] {
  const list: Task[] = [];
  let task = index.byId.get(id);
  while (task) {
    list.push(task);
    task = task.parent ? index.byId.get(task.parent) : undefined;
  }
  return list.reverse();
}

type TimedTask = Pick<Task, "state" | "stateLog">;

export const stateSince = (task: TimedTask): string | null => {
  const transition = currentTransition(task);
  return transition?.causeAt ?? transition?.at ?? null;
};
export { finishedBy } from "@alpacawork/contract/control";

/** One choice of the state popup: a direct state report by the person. */
export type StateChoice = "approve" | "hold" | "unhold" | "stop";
/** The state each choice reports. Restore has none of its own: it reports the state the hold kept. */
export const REPORT_STATE = { approve: "done", hold: "held", stop: "stopped" } as const satisfies Record<Exclude<StateChoice, "unhold">, string>;
/**
 * What the user may report directly from a task's state popup, the only list the popup reads: Review OK while it
 * awaits their review (a held one too), Hold when it may be held, Restore while held, and Stop while it is unfinished.
 * The server policy supplies candidates; the state report carries out the
 * choice, and the server refuses what it may not do.
 */
export function stateChoices(task: Pick<Task, "allowedActions">): StateChoice[] {
  const labels = { confirm: "approve", hold: "hold", unhold: "unhold", stop: "stop" } as const;
  return (["confirm", "hold", "unhold", "stop"] as const).filter(action => task.allowedActions.includes(action)).map(action => labels[action]);
}

/**
 * Finished children of a task at work, for "Done 2/8", as the server counts them (counts.children): a task the projection
 * lists no children of has none. Stopped children are not in the total.
 */
export function childProgress(id: string, index: TaskIndex): { done: number; total: number } {
  return childWorkProgress(index.childCounts?.[id]);
}

/** A reference names an ID, regardless of list membership. Titles are only those already read. */
export const resolveReference = (reference: string, index?: Pick<TaskIndex, 'byId'>): Pick<Task, 'id' | 'title'> | undefined =>
  parseTaskId(reference) ? index?.byId.get(reference) ?? { id: reference, title: '' } : undefined;

/** The projects above this one, nearest first. */
export function ancestorsOf<P extends { id: string; parentId: string | null }>(projects: readonly P[], project: Pick<P, "parentId">): P[] {
  const above: P[] = [];
  for (let at = projects.find(({ id }) => id === project.parentId); at; at = projects.find(({ id }) => id === at!.parentId)) above.push(at);
  return above;
}
