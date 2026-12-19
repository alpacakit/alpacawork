import { useTranslation } from "react-i18next";
import { useViewStore } from "@/state/view-store";
import { LazyAnalysisView } from "@/features/analysis/lazy";
import { LazyAutomationsFace } from "@/features/automations/lazy";
import { LazyChangeHistoryFace } from "@/features/change-history/lazy";
import { cn } from "@/lib/utils";
import { Column } from "./column";

export function FaceColumn({ windowHost, windowOverlay = false }: {
  windowHost?: Element | null;
  windowOverlay?: boolean;
}) {
  const { t } = useTranslation("ui");
  const analysis = useViewStore(state => state.analysis);
  const automations = useViewStore(state => state.automations);
  const changes = useViewStore(state => state.changes);
  const label = t(automations ? "inbox.view.automations" : changes ? "inbox.view.changes" : "inbox.view.analysis");
  return <Column label={label} className="flex-1">
    <div className={cn("flex min-h-0 flex-1 flex-col", !changes && "pt-3 [&>[data-list-scroll]]:px-5")}>
      {automations ? <LazyAutomationsFace place={automations} inlineSearch />
        : changes ? <LazyChangeHistoryFace place={changes} />
        : analysis ? <LazyAnalysisView place={analysis} mode="embedded" windowHost={windowHost} windowOverlay={windowOverlay} /> : null}
    </div>
  </Column>;
}
