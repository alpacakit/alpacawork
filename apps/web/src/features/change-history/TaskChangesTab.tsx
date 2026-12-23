import { useCallback, useState } from "react";
import { openInboxView } from "@/features/inbox/state";
import { AppScopeSwitch } from "@/features/inbox/AppScopeSwitch";
import { ChangeHistoryTimeline } from "./ChangeHistoryTimeline";
import { useTaskMarks } from "@/features/reader/turns/task-facts";
import { useTaskChangeSummary } from "./data";
import { changeHistoryHome, changeHistoryPlace, type ChangeHistoryPlace } from "./place";

/** What was searched and unfolded, by task or for all: another tab in between leaves it so. */
const left = new Map<string, ChangeHistoryPlace>();

/** The change history as a tab beside a task. */
export function TaskChangesTab({ task, all }: { task: string; all: boolean }) {
  return <Changes key={all ? "all" : task} task={task} all={all} />;
}

function Changes({ task, all }: { task: string; all: boolean }) {
  const key = all ? "all" : task;
  const [place, setPlace] = useState(() => left.get(key) ?? changeHistoryHome);
  const update = useCallback((patch: Partial<ChangeHistoryPlace>) => setPlace(current => {
    const next = changeHistoryPlace({ ...current, ...patch });
    left.set(key, next);
    return next;
  }), [key]);
  const open = useCallback((view: string) => openInboxView(task, view), [task]);
  const count = useTaskChangeSummary(task).data?.total;
  const version = useTaskMarks(task).subtree;
  return <div data-app-content="changes" className="flex min-h-0 flex-1 flex-col">
    <ChangeHistoryTimeline inTab place={place} update={update} onOpenView={open} taskTree={all ? undefined : task}
      version={all ? undefined : version}
      head={<AppScopeSwitch task={task} kind="app-changes" all={all} count={count} />} />
  </div>;
}
