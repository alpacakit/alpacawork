import { createPortal } from "react-dom";
import { LazyAutomationsFace } from "@/features/automations/lazy";
import { LazyChangeHistoryFace } from "@/features/change-history/lazy";
import { useViewStore } from "@/state/view-store";
import { OpenedFaceTab } from "./OpenedFaceTab";
import { DeskWorkspace, deskColumnClass, useDeskShape, useSurface } from "./DeskWorkspace";
import { DeskTabsContext } from "./desk-tabs";
import { type RightPlacement } from "./column-width";
import { type ResourceDeskKind } from "./resource-desk-address";
import { useOpenTaskCore } from "./side-shared";

export function ResourceDesk({ desk, placement, ...shape }: { desk: ResourceDeskKind; placement: RightPlacement } & ReturnType<typeof useDeskShape>) {
  const surface = useSurface();
  const automations = useViewStore(state => state.automations);
  const changes = useViewStore(state => state.changes);
  const { deliverables, deliverableEntities } = useOpenTaskCore();
  return <DeskTabsContext value={desk}>
    <DeskWorkspace desk={desk} placement={placement} {...shape}
      words={{ checklist: undefined, deliverables, deliverableEntities }}
      paint={entry => {
        if (entry.ref.kind === desk) return { body: <div className={deskColumnClass} ref={surface.place} /> };
        return { body: <OpenedFaceTab desk={desk} entry={entry} /> };
      }}
    />
    <div hidden ref={surface.parked} />
    {surface.element && createPortal(
      changes ? <LazyChangeHistoryFace place={changes} /> : automations &&
        <LazyAutomationsFace place={automations} inlineSearch />,
      surface.element,
    )}
  </DeskTabsContext>;
}
