import { useTranslation } from "react-i18next";
import { useViewStore } from "@/state/view-store";
import { LazyAutomationsFace } from "@/features/automations/lazy";
import { Column } from "./column";

export function FaceColumn() {
  const { t } = useTranslation("ui");
  const automations = useViewStore(state => state.automations);
  const label = t("inbox.view.automations");
  return <Column label={label} className="flex-1">
    <div className="flex min-h-0 flex-1 flex-col pt-3 [&>[data-list-scroll]]:px-5">
      {automations && <LazyAutomationsFace place={automations} inlineSearch />}
    </div>
  </Column>;
}
