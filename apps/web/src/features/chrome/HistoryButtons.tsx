import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { countUse } from "@/features/telemetry/count";
import { useHistoryReach } from "@/lib/history";
import { stepBack, stepForward } from "@/state/reader-position";

export function HistoryButtons() {
  const { t } = useTranslation("reader");
  const { back, forward } = useHistoryReach();
  if (!back && !forward) return null;
  const label = t("readerHeader.back");
  const next = t("readerHeader.forward");

  return <div data-history-buttons className="flex flex-none items-center text-muted"
    role="group" aria-label={t("readerHeader.navigation")}>
    <button type="button" data-history-back data-header-action="back" aria-label={label} title={label} disabled={!back}
      onClick={() => { countUse("history.back"); stepBack(); }}>
      <Icon name="left" className="size-4" />
    </button>
    <button type="button" data-history-forward data-header-action="forward" aria-label={next} title={next} disabled={!forward}
      onClick={() => { countUse("history.forward"); stepForward(); }}>
      <Icon name="right" className="size-4" />
    </button>
  </div>;
}
