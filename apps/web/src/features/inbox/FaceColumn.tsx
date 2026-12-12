import { useTranslation } from "react-i18next";
import { useViewStore } from "@/state/view-store";
import { AnalysisView } from "@/features/analysis/AnalysisView";
import { AutomationsFace } from "@/features/automations/AutomationsFace";
import { Column } from "./column";

export function FaceColumn({ windowHost, windowOverlay = false }: {
  windowHost?: Element | null;
  windowOverlay?: boolean;
}) {
  const { t } = useTranslation("ui");
  const analysis = useViewStore(state => state.analysis), automations = useViewStore(state => state.automations);
  const label = t(automations ? "inbox.view.automations" : "inbox.view.analysis");
  return <Column label={label} className="flex-1 [--bar-h:0px]">
    <div className="flex min-h-0 flex-1 flex-col pt-3 [&>[data-list-scroll]]:px-5">
      {automations ? <AutomationsFace place={automations} inlineSearch />
        : analysis ? <AnalysisView place={analysis} mode="embedded" canDock={false} windowHost={windowHost} windowOverlay={windowOverlay} /> : null}
    </div>
  </Column>;
}
