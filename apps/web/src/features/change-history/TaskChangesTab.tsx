import { useCallback, useMemo, useRef } from "react";
import { PendingRegion } from "@/components/ui/loadable";
import { BesideScopeSwitch } from "@/features/inbox/BesideScopeSwitch";
import { ChangeHistoryTimeline } from "./ChangeHistoryTimeline";
import { useTaskOfChanges } from "./changes-read";
import { useChangeGroups } from "./data";
import { changeHistoryPlace, type ChangeHistoryPlace } from "./place";
import { CHANGES_TAB, groupTabPlace, updateTabFilters, useTabPlace, type ChangesContent } from "./tab-places";

type Tab = {
  task: string;
  /** Whether a key is meant for the tab. */
  current: boolean;
};


/** The change history as a tab beside a task. */
export function TaskChangesTab({ task, current }: Tab) {
  const place = useTabPlace(CHANGES_TAB), update = useCallback((patch: Partial<ChangeHistoryPlace>) => updateTabFilters(CHANGES_TAB, patch), []);
  return <div data-app-content="changes" className="flex min-h-0 flex-1 flex-col">
    <TabTimeline task={task} content={CHANGES_TAB} current={current} place={place} update={update} />
  </div>;
}

/** A group of the change history as a tab beside a task; one deleted since gives its place to the built-in one. */
export function TaskGroupTab({ task, group: asked, onGroup, current }: Tab & { group: number; onGroup: (group: number) => void }) {
  const groups = useChangeGroups();
  const group = groups && (groups.find(({ id }) => id === asked) ?? groups[0])?.id;
  const content = groupTabPlace(group ?? asked), kept = useTabPlace(content);
  const place = useMemo(() => ({ ...kept, group }), [kept, group]);
  const go = useRef(onGroup);
  go.current = onGroup;
  // Another group is the tab's address; the filters are kept with the group.
  const update = useCallback((patch: Partial<ChangeHistoryPlace>) =>
    patch.group !== undefined && patch.group !== group ? go.current(patch.group) : updateTabFilters(content, patch), [content, group]);
  return <div data-app-content="group" className="flex min-h-0 flex-1 flex-col">
    {group === undefined ? <PendingRegion pending={!groups} shape="rows" />
      : <TabTimeline key={group} task={task} content={content} current={current} place={place} update={update} />}
  </div>;
}

/** The change history itself (`whole`) as a tab, or the changes something pressed asks for: its filters stand in the tab's address. */
export function ChangeListTab({ whole, place, onChange, current }: { whole: boolean; place: ChangeHistoryPlace; onChange: (place: ChangeHistoryPlace) => void; current: boolean }) {
  const at = useRef({ place, onChange });
  at.current = { place, onChange };
  const update = useCallback((patch: Partial<ChangeHistoryPlace>) => {
    const { place, onChange } = at.current;
    onChange(changeHistoryPlace({ ...place, ...patch }));
  }, []);
  return <div data-app-content={whole ? "change-history" : "change-list"} className="flex min-h-0 flex-1 flex-col">
    <ChangeHistoryTimeline beside={{ whole }} current={current} place={place} update={update} />
  </div>;
}

function TabTimeline({ task, content, current, place, update }: {
  task: string; content: ChangesContent; current: boolean; place: ChangeHistoryPlace; update: (patch: Partial<ChangeHistoryPlace>) => void;
}) {
  return <ChangeHistoryTimeline beside={{ task: useTaskOfChanges(task, content), choice: <BesideScopeSwitch task={task} content={content} /> }}
    current={current} place={place} update={update} />;
}
