import { useTranslation } from "react-i18next";
import { useViewStore } from "@/state/view-store";
import { LazyAnalysisView } from "@/features/analysis/lazy";
import { LazyAutomationsFace } from "@/features/automations/lazy";
import { Column } from "./column";

export function FaceColumn({ windowHost, windowOverlay = false }: {
  windowHost?: Element | null;
  windowOverlay?: boolean;
}) {
  const { t } = useTranslation("ui");
  const analysis = useViewStore(state => state.analysis), automations = useViewStore(state => state.automations);
  const label = t(automations ? "inbox.view.automations" : "inbox.view.analysis");
  return <Column label={label} className="flex-1">
    <div className="flex min-h-0 flex-1 flex-col pt-3 [&>[data-list-scroll]]:px-5">
      {automations ? <LazyAutomationsFace place={automations} inlineSearch />
        : analysis ? <LazyAnalysisView place={analysis} mode="embedded" windowHost={windowHost} windowOverlay={windowOverlay} /> : null}
    </div>
  </Column>;
}
