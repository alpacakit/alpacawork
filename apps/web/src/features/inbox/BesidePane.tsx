import { useState } from "react";
import { checkCatalogAddress } from "@/domain/viewer-target";
import { LazyAutomationWindow } from "@/features/automations/lazy";
import { CheckCatalogPanel } from "@/features/checks/CheckCatalogPanel";
import { navigate } from "@/lib/history";
import { useViewStore } from "@/state/view-store";
import { useAutomationTab } from "./automation-tab";
import type { BesideTab } from "./beside-tab";
import { DeskTabReading, OpenTaskTabBody } from "./TaskTabs";
import { tabId, type TabRef } from "./tab-kinds";

/** What belongs to no task, read in a tab over the face `desk`. */
export function BesidePane({ desk, tab, inPanel, onClose }: {
  desk: string; tab: BesideTab; inPanel?: boolean; onClose: () => void;
}) {
  const [source, setSource] = useState(false);
  let body;
  if (tab.kind === "check-catalog") {
    body = <CheckCatalogPanel
      key={checkCatalogAddress(tab.owner, { check: tab.check, path: tab.path })}
      project={tab.owner}
      view={tab}
      onScopeChange={scope => navigate(
        () => useViewStore.getState().showBeside(checkCatalogAddress(tab.owner, { ...tab, scope })),
        { bound: true, write: "over" },
      )}
    />;
  } else if (tab.kind === "automation") {
    body = <BesideAutomation key={tab.automationId} desk={desk} tab={tab} inPanel={inPanel} onClose={onClose} />;
  } else {
    body = <OpenTaskTabBody task={desk} project="" activeTab={tab} inPanel={inPanel} showSource={source} onShowSource={setSource} />;
  }
  return <div data-beside-tab={tab.kind} className="flex min-h-0 flex-1 flex-col">{body}</div>;
}

function BesideAutomation({ desk, tab, inPanel, onClose }: { desk: string; tab: TabRef<"automation">; inPanel?: boolean; onClose: () => void }) {
  return <DeskTabReading desk={inPanel ? null : desk} tabId={tabId(tab)}><LazyAutomationWindow id={tab.automationId} mode="embedded" tab={useAutomationTab(desk, tab, inPanel)} onDeleted={onClose} /></DeskTabReading>;
}
