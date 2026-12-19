import { checkCatalogAddress } from "@/domain/viewer-target";
import { LazyAutomationWindow } from "@/features/automations/lazy";
import { CheckCatalogPanel } from "@/features/checks/CheckCatalogPanel";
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
