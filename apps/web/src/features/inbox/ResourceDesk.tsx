import { createPortal } from "react-dom";
import { LazyAutomationsFace, LazyAutomationWindow } from "@/features/automations/lazy";
import { ChangeHistoryDetailPane } from "@/features/change-history/ChangeHistoryDetailPane";
import { LazyChangeHistoryFace } from "@/features/change-history/lazy";
import { historyLinkFromView, historyLinkView } from "@/features/change-history/tabs";
import { type OpenAutomation } from "@/features/automations/place";
import { useViewStore } from "@/state/view-store";
import { DeskReaderTab } from "./DeskReaderTab";
import { DeskWorkspace, deskColumnClass, useDeskShape, useSurface } from "./DeskWorkspace";
import { closeDeskTab, DeskTabsContext } from "./desk-tabs";
import { type RightPlacement } from "./column-width";
import { type ResourceDeskKind } from "./resource-desk-address";
import { useOpenTaskCore } from "./side-shared";
import { navigate } from "@/lib/history";

export function ResourceDesk({ desk, placement, ...shape }: { desk: ResourceDeskKind; placement: RightPlacement } & ReturnType<typeof useDeskShape>) {
  const surface = useSurface("data-desk-resource");
  const automations = useViewStore(state => state.automations);
  const changes = useViewStore(state => state.changes);
  const { deliverables, deliverableEntities } = useOpenTaskCore();
  return <DeskTabsContext value={desk}>
    <DeskWorkspace desk={desk} placement={placement} {...shape}
      words={{ checklist: undefined, deliverables, deliverableEntities }}
      paint={entry => {
        const { id, ref } = entry;
        if (ref.kind === desk) return { body: <div className={deskColumnClass} ref={surface.place} /> };
        if (ref.kind === "automation-preview") return {
          body: <AutomationPreview key={ref.id} automation={ref} close={() => closeDeskTab(desk, entry)} />,
        };
        const view = desk === "changes" ? historyLinkView(ref) : undefined;
        const detail = view && historyLinkFromView(view);
        if (detail) return { body: <ChangeHistoryDetailPane key={id} tab={detail} onClose={() => closeDeskTab(desk, entry)} /> };
        return { body: <DeskReaderTab key={id} tab={ref} /> };
      }}
    />
    <div hidden ref={surface.parked} />
    {surface.element && createPortal(
      changes ? <LazyChangeHistoryFace place={changes} /> : automations &&
        <div className="flex min-h-0 flex-1 flex-col pt-3 [&>[data-list-scroll]]:px-5">
          <LazyAutomationsFace place={automations} inlineSearch />
        </div>,
      surface.element,
    )}
  </DeskTabsContext>;
}

function AutomationPreview({ automation, close }: { automation: OpenAutomation; close: () => void }) {
  const { id, pane } = automation;
  return <LazyAutomationWindow id={id} mode="embedded" inTab onDeleted={close}
    preview={{ pane, setPane: next => navigate(() => {
      const state = useViewStore.getState();
      if (state.automation?.id === id) state.setAutomationPane(next);
      else state.openAutomation(id, next);
    }, { write: "over" }) }} />;
}
