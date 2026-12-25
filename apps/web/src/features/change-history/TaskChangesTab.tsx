import { useCallback, useMemo } from "react";
import { PendingRegion } from "@/components/ui/loadable";
import { openInboxView, showGroupInTab } from "@/features/inbox/state";
import { AppScopeSwitch } from "@/features/inbox/AppScopeSwitch";
import { ChangeHistoryTimeline } from "./ChangeHistoryTimeline";
import { useChangeGroups, useTaskChangeSummary, useTaskChangeVersion } from "./data";
import type { ChangeHistoryPlace } from "./place";
import { groupTabPlace, updateTabPlace, useTabPlace } from "./tab-places";

/** The change history as a tab beside a task. */
export function TaskChangesTab({ task, all }: { task: string; all: boolean }) {
  return <Changes key={all ? "all" : task} task={task} all={all} />;
}

function Changes({ task, all }: { task: string; all: boolean }) {
  const key = all ? "all" : task;
  const place = useTabPlace(key);
  const update = useCallback((patch: Partial<ChangeHistoryPlace>) => updateTabPlace(key, patch), [key]);
  const open = useCallback((view: string) => openInboxView(task, view), [task]);
  const count = useTaskChangeSummary(task).data?.lines;
  const version = useTaskChangeVersion(task);
  return <div data-app-content="changes" className="flex min-h-0 flex-1 flex-col">
    <ChangeHistoryTimeline inTab place={place} update={update} onOpenView={open} taskTree={all ? undefined : task}
      version={all ? undefined : version}
      head={<AppScopeSwitch task={task} kind="app-changes" all={all} count={count} />} />
  </div>;
}

/** A group of the change history as a tab beside a task; one deleted since gives its place to the built-in one. */
export function TaskGroupTab({ task, group: asked }: { task: string; group: number }) {
  const groups = useChangeGroups();
  const group = groups && (groups.find(({ id }) => id === asked) ?? groups[0])?.id;
  const kept = useTabPlace(groupTabPlace(group ?? asked));
  const place = useMemo(() => ({ ...kept, group }), [kept, group]);
  const update = useCallback((patch: Partial<ChangeHistoryPlace>) => {
    if (patch.group !== undefined && patch.group !== group) showGroupInTab(task, asked, patch.group);
    else if (group !== undefined) updateTabPlace(groupTabPlace(group), patch);
  }, [task, asked, group]);
  const open = useCallback((view: string) => openInboxView(task, view), [task]);
  return <div data-app-content="group" className="flex min-h-0 flex-1 flex-col">
    {group === undefined ? <PendingRegion pending={!groups} shape="rows" />
      : <ChangeHistoryTimeline key={group} inTab place={place} update={update} onOpenView={open} />}
  </div>;
}
