import { useTranslation } from "react-i18next";
import { useViewStore } from "@/state/view-store";
import { LazyAutomationsFace } from "@/features/automations/lazy";
import { LazyChangeHistoryFace } from "@/features/change-history/lazy";
import { cn } from "@/lib/utils";
import { Column } from "./column";

export function FaceColumn() {
  const { t } = useTranslation("ui");
  const automations = useViewStore(state => state.automations);
  const changes = useViewStore(state => state.changes);
  const label = t(changes ? "inbox.view.changes" : "inbox.view.automations");
  return <Column label={label} className="flex-1">
    <div className={cn("flex min-h-0 flex-1 flex-col", !changes && "pt-3 [&>[data-list-scroll]]:px-5")}>
      {changes ? <LazyChangeHistoryFace place={changes} />
        : automations && <LazyAutomationsFace place={automations} inlineSearch />}
    </div>
  </Column>;
}
