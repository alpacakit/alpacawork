import { useState } from "react";
import { checkCatalogAddress } from "@/domain/viewer-target";
import { LazyAutomationWindow } from "@/features/automations/lazy";
import { CheckCatalogPanel } from "@/features/checks/CheckCatalogPanel";
import { OpenTaskTabBody } from "@/features/inbox/TaskTabs";
import { navigate } from "@/lib/history";
import { updateChangeHistory } from "./open";
import type { HistoryLinkTab } from "./tabs";

export function ChangeHistoryDetailPane({ tab, inPanel, onClose }: {
  tab: HistoryLinkTab; inPanel?: boolean; onClose: () => void;
}) {
  const [source, setSource] = useState(false);
  let body;
  if (tab.kind === "check-catalog") {
    body = <CheckCatalogPanel
      key={checkCatalogAddress(tab.owner, { check: tab.check, path: tab.path })}
      project={tab.owner}
      view={tab}
      onScopeChange={scope => navigate(
        () => updateChangeHistory({ view: checkCatalogAddress(tab.owner, { ...tab, scope }) }),
        { bound: true, write: "over" },
      )}
    />;
  } else if (tab.kind === "automation") {
    body = <LazyAutomationWindow key={tab.automationId} id={tab.automationId} mode="embedded" inTab onDeleted={onClose} />;
  } else {
    body = <OpenTaskTabBody task="changes" project="" activeTab={tab} inPanel={inPanel} showSource={source} onShowSource={setSource} />;
  }
  return <div data-change-detail-tab={tab.kind} className="flex min-h-0 flex-1 flex-col">{body}</div>;
}
