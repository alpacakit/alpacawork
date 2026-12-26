import { useCallback, useMemo, useRef } from "react";
import { PendingRegion } from "@/components/ui/loadable";
import { OnlyThisTask, useOnlyThisTask } from "@/features/inbox/OnlyThisTask";
import { openInboxView, openViewBeside, showGroupInTab } from "@/features/inbox/state";
import { ChangeHistoryTimeline } from "./ChangeHistoryTimeline";
import { useChangeGroups, useTaskChangeVersion } from "./data";
import { changeHistoryPlace, type ChangeHistoryPlace } from "./place";
import { CHANGES_TAB, groupTabPlace, updateTabPlace, useTabPlace, type ChangesContent } from "./tab-places";

/** The change history as a tab beside a task. */
export function TaskChangesTab({ task }: { task: string }) {
  const place = useTabPlace(task, CHANGES_TAB);
  const update = useCallback((patch: Partial<ChangeHistoryPlace>) => updateTabPlace(task, CHANGES_TAB, patch), [task]);
  return <div data-app-content="changes" className="flex min-h-0 flex-1 flex-col">
    <TabTimeline task={task} content="changes" place={place} update={update} />
  </div>;
}

/** A group of the change history as a tab beside a task; one deleted since gives its place to the built-in one. */
export function TaskGroupTab({ task, group: asked }: { task: string; group: number }) {
  const groups = useChangeGroups();
  const group = groups && (groups.find(({ id }) => id === asked) ?? groups[0])?.id;
  const kept = useTabPlace(task, groupTabPlace(group ?? asked));
  const place = useMemo(() => ({ ...kept, group }), [kept, group]);
  const update = useCallback((patch: Partial<ChangeHistoryPlace>) => {
    if (patch.group !== undefined && patch.group !== group) showGroupInTab(task, asked, patch.group);
    else if (group !== undefined) updateTabPlace(task, groupTabPlace(group), patch);
  }, [task, asked, group]);
  return <div data-app-content="group" className="flex min-h-0 flex-1 flex-col">
    {group === undefined ? <PendingRegion pending={!groups} shape="rows" />
      : <TabTimeline key={group} task={task} content={groupTabPlace(group)} place={place} update={update} />}
  </div>;
}

/** The change history opened beside another content, on what was pressed there: its filters stand in the tab's address. */
export function ChangeListTab({ place, onChange }: { place: ChangeHistoryPlace; onChange: (place: ChangeHistoryPlace) => void }) {
  const at = useRef({ place, onChange });
  at.current = { place, onChange };
  const update = useCallback((patch: Partial<ChangeHistoryPlace>) => {
    const { place, onChange } = at.current;
    onChange(changeHistoryPlace({ ...place, ...patch }));
  }, []);
  return <div data-app-content="change-list" className="flex min-h-0 flex-1 flex-col">
    <ChangeHistoryTimeline beside={{}} place={place} update={update} onOpenView={openViewBeside} />
  </div>;
}

function TabTimeline({ task, content, place, update }: {
  task: string; content: ChangesContent; place: ChangeHistoryPlace; update: (patch: Partial<ChangeHistoryPlace>) => void;
}) {
  const only = useOnlyThisTask(content);
  const version = useTaskChangeVersion(task);
  const open = useCallback((view: string) => openInboxView(task, view), [task]);
  // Each of the two lists is read from its own top.
  return <ChangeHistoryTimeline key={only ? task : "all"} beside={{ task: { id: task, only, version }, choice: <OnlyThisTask content={content} /> }}
    place={place} update={update} onOpenView={open} />;
}
