import { createPortal } from "react-dom";
import { LazyAutomationsFace } from "@/features/automations/lazy";
import { LazyChangeHistoryFace } from "@/features/change-history/lazy";
import { useViewStore } from "@/state/view-store";
import { OpenedFaceTab } from "./OpenedFaceTab";
import { DeskWorkspace, deskColumnClass, useSurface, type DeskShape } from "./DeskWorkspace";
import { DeskTabsContext, SurfaceShown } from "./desk-tabs";
import { type ResourceDeskKind } from "./resource-desk-address";
import { useOpenTaskCore } from "./side-shared";

export function ResourceDesk({ desk, ...shape }: { desk: ResourceDeskKind } & DeskShape) {
  const surface = useSurface();
  const automations = useViewStore(state => state.automations);
  const changes = useViewStore(state => state.changes);
  const { deliverables, deliverableEntities } = useOpenTaskCore();
  return <DeskTabsContext value={desk}>
    <DeskWorkspace desk={desk} {...shape}
      words={{ checklist: undefined, deliverables, deliverableEntities }}
      paint={entry => {
        if (entry.ref.kind === desk) return { body: <div className={deskColumnClass} ref={surface.place} /> };
        return { body: <OpenedFaceTab desk={desk} entry={entry} /> };
      }}
    />
    <div hidden ref={surface.parked} />
    {surface.element && createPortal(
      <SurfaceShown value={surface.shown}>
        {changes ? <LazyChangeHistoryFace place={changes} /> : automations &&
          <LazyAutomationsFace place={automations} inlineSearch />}
      </SurfaceShown>,
      surface.element,
    )}
  </DeskTabsContext>;
}
