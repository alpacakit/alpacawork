import { memo, useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { historyCursor } from "@alpacawork/contract";
import { useTaskHistory, useWorkspaceInfo } from "@/data/queries";
import { useChecklistRead } from "@/features/reader/turns/turn-checks";
import { HEAD_MARK_GAP } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ListPager } from "@/features/reader/ReaderHeader";
import { TaskReadingLine } from "@/features/reader/TaskReadingLine";
import { useViewStore } from "@/state/view-store";
import { useOpenTaskCore } from "./side-shared";
import { DeskTaskId, DeskWorkspace, deskColumnClass, useSurface, useDeskShape } from "./DeskWorkspace";
import { OpenTaskTabBody } from "./TaskTabs";
import { InboxReader } from "./InboxReader";
import { InboxRightPanel } from "./RightPanel";
import { columnOf, type Entry } from "./desk-layout";
import { activateDeskTab, DeskTabsContext, useAddressedDeskTab } from "./desk-tabs";
import { isItemTab, tabAddress, tabOwner, type Slot } from "./tab-kinds";
import { useInboxStore } from "./state";
import type { RightPlacement } from "./column-width";

export const InboxDesk = memo(function InboxDesk({ placement, ...shape }: {
  placement: RightPlacement;
} & ReturnType<typeof useDeskShape>) {
  const { task, detail, deliverables, deliverableEntities } = useOpenTaskCore();
  const readerOpen = useViewStore(state => state.reader.open);
  const taskId = useViewStore(state => state.reader.open ? state.selected : null);
  const root = useWorkspaceInfo(info => info.root);
  const taskHistory = useTaskHistory(root, taskId ?? "");
  const checklist = useChecklistRead(taskId ?? "", taskHistory.data?.pages[0]?.checklist).data?.checklist;
  const urlTab = useAddressedDeskTab(taskId);
  const history = useSurface();
  const overview = useSurface();
  const historyHasNew = useHistoryArrival(taskId, history.shown, taskHistory);
  const [sourceByTab, setSource] = useState<Record<string, boolean>>({});
  const changeSource = useCallback((id: string, next: boolean) => setSource(prev => ({ ...prev, [id]: next })), []);
  // History names its task in its own head. The badge keeps its room there, so the tabs have the same row on every tab.
  const badge = (owner: string, at: Slot, hidden = false) => <span className={cn("flex items-center", HEAD_MARK_GAP, hidden && "invisible")}>
    <DeskTaskId id={owner} />{columnOf(at) === "center" && owner === task?.id && <ListPager id={owner} />}
  </span>;
  const paint = (active: Entry, at: Slot) => {
    const face = active.ref.kind === "history" ? history : active.ref.kind === "overview" ? overview : null;
    if (face) return { badge: task && badge(task.id, at, true), body: <div className={deskColumnClass} ref={face.place} /> };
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
  return <DeskTabsContext.Provider value={task?.id ?? null}>
    <DeskWorkspace placement={placement} {...shape} desk={task?.id ?? null}
      words={{ checklist, deliverables, deliverableEntities }} historyHasNew={historyHasNew} paint={paint}
      empty={!readerOpen} fallback={<div className={deskColumnClass} ref={history.place} />}
      dock={content => <InboxRightPanel placement={placement} desk={{
        ...content,
        overviewHost: overview.element,
        overviewShown: overview.shown,
        overviewInRight: columnOf(shape.layout.home.overview) === "right",
        showOverview: () => {
          if (task) activateDeskTab(task.id, { id: "overview", ref: { kind: "overview" }, at: shape.layout.home.overview, lastUsed: 0 });
        },
      }} />}
    />
    <div hidden ref={history.parked} />
    <div hidden ref={overview.parked} />
    {history.element && createPortal(<InboxReader deskHistory showUrlViewer={!urlTab} shown={history.shown} />, history.element)}
  </DeskTabsContext.Provider>;
});

function useHistoryArrival(task: string | null, reading: boolean, history: ReturnType<typeof useTaskHistory>) {
  const seen = useInboxStore((state) => task ? state.historySeen[task] : undefined);
  const current = history.data?.pages[0];
  const signature = current && `${current.events.length}:${current.events[0] ? historyCursor(current.events[0]) : ""}:${current.checklist ?? ""}`;
  useEffect(() => {
    if (task && signature !== undefined && (seen === undefined || reading)) useInboxStore.getState().markHistorySeen(task, signature);
  }, [task, seen, signature, reading]);
  return !reading && signature !== undefined && seen !== undefined && signature !== seen;
}
