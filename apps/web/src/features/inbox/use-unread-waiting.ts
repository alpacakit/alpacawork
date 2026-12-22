import { taskIndex } from "@/data/queries";
import { unreadWaitingElsewhere, unreadWaitingInView, unreadWaitingOf, type UnreadWaiting } from "@/data/unread-waiting";
import { useWorkspaceSelector, type WorkspaceData } from "@/data/workspace-store";
import { isHandedOver, type OpenMessage } from "@/domain/handed-over";
import { useOpenMessages } from "@/features/coordinator/handed-home";
import { useViewStore } from "@/state/view-store";

/** What was just answered no longer waits, on the list and in these numbers alike. */
const unreadWaiting = (data: WorkspaceData, messages: readonly OpenMessage[]): UnreadWaiting => unreadWaitingOf({
  home: messages.length ? data.info.home.filter(row => !isHandedOver(row, taskIndex(data.tasks).byId.get(row.taskId), messages)) : data.info.home,
  tasks: data.tasks,
  projects: data.info.projects,
  readIds: data.readIds,
});
const sameUnreadWaiting = (a: UnreadWaiting, b: UnreadWaiting) =>
  a === b || a.all === b.all && a.projects.size === b.projects.size
  && [...a.projects].every(([id, count]) => b.projects.get(id) === count);

export function useUnreadWaiting(): UnreadWaiting {
  const messages = useOpenMessages();
  return useWorkspaceSelector((data) => unreadWaiting(data, messages), sameUnreadWaiting);
}

/** The current view's unread waiting Tasks: every project's, or the project in view and those nested in it. */
export function useUnreadWaitingInView(): number {
  const project = useViewStore((state) => state.project);
  const messages = useOpenMessages();
  return useWorkspaceSelector((data) => unreadWaitingInView(unreadWaiting(data, messages), project));
}

/** Whether a project outside the view has unread waiting Tasks. */
export function useUnreadWaitingElsewhere(): boolean {
  const project = useViewStore((state) => state.project);
  const messages = useOpenMessages();
  return useWorkspaceSelector((data) => unreadWaitingElsewhere(unreadWaiting(data, messages), project) > 0);
}
