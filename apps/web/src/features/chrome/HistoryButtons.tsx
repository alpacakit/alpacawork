import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { countUse } from "@/features/telemetry/count";
import { tipKey } from "@/features/inbox/ui/tooltip";
import { useHistoryReach } from "@/lib/history";
import { stepBack, stepForward } from "@/state/reader-position";
import { cn } from "@/lib/utils";
import { HEADER_CONTROL_H } from "./header-layout";
import { shortcutLabel } from "./shortcut-label";

/** The header's history steps are narrower than its other icon buttons (HEADER_SPECS historyTarget). */
const STEP = cn("w-(--header-history-target,28px) focus-inset", HEADER_CONTROL_H);

export function HistoryButtons() {
  const { t } = useTranslation("reader");
  const { back, forward } = useHistoryReach();
  if (!back && !forward) return null;
  const label = t("readerHeader.back");
  const next = t("readerHeader.forward");

  return <div data-history-buttons className="flex flex-none items-center gap-(--header-history-gap,2px) [--touch-room-x:calc(var(--header-history-gap,2px)/2)]"
    role="group" aria-label={t("readerHeader.navigation")}>
    <Button type="button" variant="quiet" size="icon" className={STEP} data-history-back data-header-action="back" aria-label={label} title={label} {...tipKey(shortcutLabel("["))} disabled={!back}
      onClick={() => { countUse("reader.back"); stepBack(); }}>
      <Icon name="left" className="size-4 rtl:-scale-x-100" />
    </Button>
    <Button type="button" variant="quiet" size="icon" className={STEP} data-history-forward data-header-action="forward" aria-label={next} title={next} {...tipKey(shortcutLabel("]"))} disabled={!forward}
      onClick={() => { countUse("history.forward"); stepForward(); }}>
      <Icon name="right" className="size-4 rtl:-scale-x-100" />
    </Button>
  </div>;
}
