import type { ProjectedIndexDTO } from "@alpacawork/contract/control";
import type { Task } from "./types";
import { useWorkspaceSelector, type WorkspaceData } from "./workspace-store";
import { useViewStore } from "@/state/view-store";

type HomeRow = Pick<ProjectedIndexDTO["home"][number], "taskId" | "section">;
type Project = Pick<ProjectedIndexDTO["projects"][number], "id" | "parentId">;

export type UnreadWaiting = {
  /** Every project's unread waiting Tasks. */
  all: number;
  /** Each listed project's tree, nested projects included. */
  projects: ReadonlyMap<string, number>;
};

/**
 * Unread waiting Tasks as the notification surfaces count them. The saved read marks are the sole unread source;
 * the home list's waiting sections (Awaiting review and Error) say which Tasks ask for a look. A project's number
 * includes the projects nested in it, as the index counts their Tasks for the project menu.
 */
export function unreadWaitingOf({ home, tasks, projects, readIds }: {
  home: readonly HomeRow[];
  tasks: readonly Pick<Task, "id" | "projectId">[];
  projects: readonly Project[];
  readIds: ReadonlySet<string>;
}): UnreadWaiting {
  const projectOf = new Map(tasks.map((task) => [task.id, task.projectId]));
  const projectsById = new Map(projects.map((project) => [project.id, project]));
  const counts = new Map<string, number>();
  let all = 0;
  for (const row of home) {
    if (row.section !== "review" && row.section !== "error") continue;
    if (readIds.has(row.taskId)) continue;
    all++;
    const own = projectOf.get(row.taskId);
    const seen = new Set<string>();
    for (let at = own; at !== undefined && !seen.has(at);) {
      seen.add(at);
      const project = projectsById.get(at);
      if (!project) break;
      counts.set(at, (counts.get(at) ?? 0) + 1);
      at = project.parentId ?? undefined;
    }
  }
  return { all, projects: counts };
}

export function unreadWaitingInView(unread: UnreadWaiting, project: string | null): number {
  return project === null ? unread.all : unread.projects.get(project) ?? 0;
}

export function unreadWaitingElsewhere(unread: UnreadWaiting, project: string | null): number {
  return project === null ? 0 : unread.all - unreadWaitingInView(unread, project);
}

const unreadWaiting = (data: WorkspaceData): UnreadWaiting => unreadWaitingOf({
  home: data.info.home,
  tasks: data.tasks,
  projects: data.info.projects,
  readIds: data.readIds,
});
const sameUnreadWaiting = (a: UnreadWaiting, b: UnreadWaiting) =>
  a === b || a.all === b.all && a.projects.size === b.projects.size
  && [...a.projects].every(([id, count]) => b.projects.get(id) === count);

export const useUnreadWaiting = () => useWorkspaceSelector(unreadWaiting, sameUnreadWaiting);

/** The current view's unread waiting Tasks: every project's, or the project in view and those nested in it. */
export function useUnreadWaitingInView(): number {
  const project = useViewStore((state) => state.project);
  return useWorkspaceSelector((data) => unreadWaitingInView(unreadWaiting(data), project));
}

/** Whether a project outside the view has unread waiting Tasks. */
export function useUnreadWaitingElsewhere(): boolean {
  const project = useViewStore((state) => state.project);
  return useWorkspaceSelector((data) => unreadWaitingElsewhere(unreadWaiting(data), project) > 0);
}
