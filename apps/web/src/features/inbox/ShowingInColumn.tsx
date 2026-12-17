import { useTranslation } from "react-i18next";
import { columnOf } from "./desk-layout";
import type { Slot } from "./tab-kinds";

export function ShowingInColumn({ at }: { at: Slot }) {
  const { t } = useTranslation("ui");
  return <span data-desk-showing={columnOf(at)} className="shrink-0 text-xs font-medium text-muted">
    {t(columnOf(at) === "right" ? "inbox.tabs.showingRight" : "inbox.tabs.showingCenter")}
  </span>;
}
