import { useCallback, useMemo, useRef } from "react";
import { PendingRegion } from "@/components/ui/loadable";
import { OnlyThisTask } from "@/features/inbox/OnlyThisTask";
import { useOnlyThisTask } from "@/features/inbox/only-this-task";
import { openInboxView, openViewBeside } from "@/features/inbox/state";
import { ChangeHistoryTimeline } from "./ChangeHistoryTimeline";
import { useChangeGroups, useTaskChangeVersion } from "./data";
import { changeHistoryPlace, type ChangeHistoryPlace } from "./place";
import { CHANGES_TAB, groupTabPlace, updateTabFilters, useTabPlace, type ChangesContent } from "./tab-places";

type Tab = {
  task: string;
  /** The change open in the list's place: the tab's address holds it, as it does the group. */
  seq?: number;
  onMove: (to: { group?: number; seq?: number }) => void;
  /** Whether a key is meant for the tab. */
  current: boolean;
};

/** Changes what a tab shows: its address, or the filters it keeps. `group`: the one a group's tab stands on. */
function useTabUpdate(content: ChangesContent, onMove: Tab["onMove"], group?: number) {
  const move = useRef(onMove);
  move.current = onMove;
  return useCallback((patch: Partial<ChangeHistoryPlace>) => {
    const { seq, ...filters } = patch;
    if (group !== undefined && filters.group !== undefined && filters.group !== group) return move.current({ group: filters.group, seq: undefined });
    updateTabFilters(content, filters);
    if ("seq" in patch) move.current({ seq });
  }, [content, group]);
}

/** The change history as a tab beside a task. */
export function TaskChangesTab({ task, seq, onMove, current }: Tab) {
  const place = useTabPlace(CHANGES_TAB, seq), update = useTabUpdate(CHANGES_TAB, onMove);
  return <div data-app-content="changes" className="flex min-h-0 flex-1 flex-col">
    <TabTimeline task={task} content={CHANGES_TAB} current={current} place={place} update={update} />
  </div>;
}

/** A group of the change history as a tab beside a task; one deleted since gives its place to the built-in one. */
export function TaskGroupTab({ task, group: asked, seq, onMove, current }: Tab & { group: number }) {
  const groups = useChangeGroups();
  const group = groups && (groups.find(({ id }) => id === asked) ?? groups[0])?.id;
  const content = groupTabPlace(group ?? asked), kept = useTabPlace(content, seq);
  const place = useMemo(() => ({ ...kept, group }), [kept, group]);
  const update = useTabUpdate(content, onMove, group);
  return <div data-app-content="group" className="flex min-h-0 flex-1 flex-col">
    {group === undefined ? <PendingRegion pending={!groups} shape="rows" />
      : <TabTimeline key={group} task={task} content={content} current={current} place={place} update={update} />}
  </div>;
}

/** The change history opened beside another content, on what was pressed there: its filters stand in the tab's address. */
export function ChangeListTab({ place, onChange, current }: { place: ChangeHistoryPlace; onChange: (place: ChangeHistoryPlace) => void; current: boolean }) {
  const at = useRef({ place, onChange });
  at.current = { place, onChange };
  const update = useCallback((patch: Partial<ChangeHistoryPlace>) => {
    const { place, onChange } = at.current;
    onChange(changeHistoryPlace({ ...place, ...patch }));
  }, []);
  return <div data-app-content="change-list" className="flex min-h-0 flex-1 flex-col">
    <ChangeHistoryTimeline beside={{}} current={current} place={place} update={update} onOpenView={openViewBeside} />
  </div>;
}

function TabTimeline({ task, content, current, place, update }: {
  task: string; content: ChangesContent; current: boolean; place: ChangeHistoryPlace; update: (patch: Partial<ChangeHistoryPlace>) => void;
}) {
  const only = useOnlyThisTask(content);
  const version = useTaskChangeVersion(task);
  const open = useCallback((view: string) => openInboxView(task, view), [task]);
  // Each of the two lists is read from its own top.
  return <ChangeHistoryTimeline key={only ? task : "all"} beside={{ task: { id: task, only, version }, choice: <OnlyThisTask content={content} /> }}
    current={current} place={place} update={update} onOpenView={open} />;
}
