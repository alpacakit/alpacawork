import { memo, useCallback, useState } from "react";
import { createPortal } from "react-dom";
import { useTaskHistory, useWorkspaceInfo } from "@/data/queries";
import { useChecklistRead } from "@/features/reader/turns/turn-checks";
import { HEAD_MARK_GAP } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ListPager } from "@/features/reader/ReaderHeader";
import { TaskReadingLine } from "@/features/reader/TaskReadingLine";
import { useViewStore } from "@/state/view-store";
import { useOpenTaskCore } from "./side-shared";
import { DeskTaskId, DeskWorkspace, deskColumnClass, useSurface, type DeskShape } from "./DeskWorkspace";
import { OpenTaskTabBody } from "./TaskTabs";
import { InboxReader } from "./InboxReader";
import { InboxRightPanel } from "./RightPanel";
import { columnOf, type Entry } from "./desk-layout";
import { DeskTabsContext, useAddressedDeskTab } from "./desk-tabs";
import { SETTINGS_DESK, isItemTab, tabAddress, tabOwner, type Slot } from "./tab-kinds";
import { useHistoryArrival } from "./history-arrival";
import type { OverviewPlacement } from "./column-fit";

export const InboxDesk = memo(function InboxDesk({ placement, ...shape }: {
  placement: OverviewPlacement;
} & DeskShape) {
  const { task, detail, deliverables, deliverableEntities } = useOpenTaskCore();
  const readerOpen = useViewStore(state => state.reader.open);
  const taskId = useViewStore(state => state.reader.open ? state.selected : null);
  const root = useWorkspaceInfo(info => info.root);
  const taskHistory = useTaskHistory(root, taskId ?? "");
  const checklist = useChecklistRead(taskId ?? "", taskHistory.data?.pages[0]?.checklist).data?.checklist;
  const urlTab = useAddressedDeskTab(taskId);
  const history = useSurface();
  const historyHasNew = useHistoryArrival(taskId, history.shown, taskHistory);
  const [sourceByTab, setSource] = useState<Record<string, boolean>>({});
  const changeSource = useCallback((id: string, next: boolean) => setSource(prev => ({ ...prev, [id]: next })), []);
  // History names its task in its own head. The badge keeps its room there, so the tabs have the same row on every tab.
  const badge = (owner: string, at: Slot, hidden = false) => <span className={cn("flex items-center", HEAD_MARK_GAP, hidden && "invisible")}>
    <DeskTaskId id={owner} />{columnOf(at) === "center" && owner === task?.id && <ListPager id={owner} />}
  </span>;
  const paint = (active: Entry, at: Slot) => {
    if (active.ref.kind === "history") return { badge: task && badge(task.id, at, true), body: <div className={deskColumnClass} ref={history.place} /> };
    if (!task || !isItemTab(active.ref)) return { body: null };
    const item = active.ref;
    const owner = tabOwner(task.id, item);
    return {
      badge: badge(owner, at),
      reading: <TaskReadingLine key={task.id} taskId={task.id} pane={tabAddress(task.id, item).pane} />,
      body: <OpenTaskTabBody task={task.id} project={task.projectId}
        files={item.kind === "files" ? detail : undefined} context={item.kind === "context" ? detail : undefined}
        activeTab={item} deliverables={item.kind === "file" ? deliverables : undefined}
        showSource={!!sourceByTab[active.id]} onShowSource={next => changeSource(active.id, next)} />,
    };
  };
  // The settings need no task: they show while it is read, and with none open.
  const desk = task?.id ?? (shape.tabs.open.some(({ ref }) => ref.kind === "settings") ? taskId ?? SETTINGS_DESK : null);
  return <DeskTabsContext.Provider value={task?.id ?? null}>
    <DeskWorkspace {...shape} desk={desk}
      words={{ checklist, deliverables, deliverableEntities }} historyHasNew={historyHasNew} paint={paint}
      empty={!readerOpen} fallback={<div className={deskColumnClass} ref={history.place} />}
    />
    {taskId && <InboxRightPanel placement={placement} />}
    <div hidden ref={history.parked} />
    {history.element && createPortal(<InboxReader deskHistory showUrlViewer={!urlTab} shown={history.shown} />, history.element)}
  </DeskTabsContext.Provider>;
});
