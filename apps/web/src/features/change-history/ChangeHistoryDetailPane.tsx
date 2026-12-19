import { deliverableFrame } from "@alpacawork/contract";
import { useEffect } from "react";
import { checkCatalogAddress } from "@/domain/viewer-target";
import { LazyAutomationWindow } from "@/features/automations/lazy";
import { CheckCatalogPanel } from "@/features/checks/CheckCatalogPanel";
import { useDeliverableRead } from "@/features/reader/deliverable-data";
import { DeliverableStage } from "@/features/reader/DeliverableStage";
import { openTaskLink } from "@/state/bootstrap";
import { useNarrow } from "@/state/view-store";
import { closeChangeHistoryDetailTab, updateChangeHistory } from "./open";
import { useChangeHistoryTabs, type ChangeHistoryDetailTab } from "./tabs";

/**
 * Renders the currently selected detail tab inside Change History using the app's
 * existing detail surfaces (`CheckCatalogPanel`, `DeliverableStage`, `AutomationWindow`).
 */
export function ChangeHistoryDetailPane({ tab }: { tab: ChangeHistoryDetailTab }) {
  const narrow = useNarrow();

  if (tab.kind === "check-catalog") {
    return (
      <div data-change-detail-tab="check-catalog" className="flex min-h-0 flex-1 flex-col">
        <CheckCatalogPanel
          key={tab.view}
          project={tab.project}
          view={tab.viewOptions}
          onScopeChange={(scope) => {
            const nextView = checkCatalogAddress(tab.project, { ...tab.viewOptions, scope });
            useChangeHistoryTabs.getState().updateTabView(tab.view, nextView);
            updateChangeHistory({ view: nextView });
          }}
        />
      </div>
    );
  }

  if (tab.kind === "deliverable") {
    return <ChangeHistoryDeliverableTab tab={tab} narrow={narrow} />;
  }

  return (
    <div data-change-detail-tab="automation" className="flex min-h-0 flex-1 flex-col">
      <LazyAutomationWindow
        key={tab.automationId}
        id={tab.automationId}
        mode="embedded"
        inTab
        onDeleted={() => closeChangeHistoryDetailTab(tab.view)}
      />
    </div>
  );
}

function ChangeHistoryDeliverableTab({
  tab,
  narrow,
}: {
  tab: Extract<ChangeHistoryDetailTab, { kind: "deliverable" }>;
  narrow: boolean;
}) {
  // Shares DeliverableStage's exact React Query cache entry so the tab title upgrades to the deliverable name with zero extra fetch.
  const params: Record<string, string> = { id: tab.deliverableId };
  if (tab.viewOptions.version !== undefined) params.version = String(tab.viewOptions.version);
  const frameRead = useDeliverableRead(deliverableFrame, params, true);
  const deliverableName = frameRead.data?.deliverable.name;

  useEffect(() => {
    if (deliverableName) {
      useChangeHistoryTabs.getState().setTabTitle(tab.view, deliverableName);
    }
  }, [tab.view, deliverableName]);

  return (
    <div data-change-detail-tab="deliverable" className="flex min-h-0 flex-1 flex-col">
      <DeliverableStage
        key={tab.view}
        target={{ kind: "deliverable", id: tab.deliverableId, ...tab.viewOptions }}
        onFollow={openTaskLink}
        presentation={narrow ? "panel" : "pane"}
      />
    </div>
  );
}
