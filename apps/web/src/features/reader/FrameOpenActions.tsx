import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { useNarrow } from "@/state/view-store";
import { STAGE_ICON } from "./deliverable-look";

/** How an embed's frame opens what it shows: in its tab, or there maximized; a phone has the one way. */
export function FrameOpenActions({ name, onOpenInTab, onOpenMaximized }: {
  name: string;
  onOpenInTab: () => void;
  onOpenMaximized: () => void;
}) {
  const { t } = useTranslation("reader");
  const narrow = useNarrow();
  const open = t(narrow ? "deliverable.open" : "deliverable.openInTab");
  const maximize = t("deliverable.openMaximized");
  return (
    <div className="inline-flex shrink-0 items-center gap-1 [--touch-room-x:--spacing(0.5)]">
      <Button size="small" type="button" variant="quiet" data-frame-open=""
        aria-label={`${open} ${name}`} title={open} className={STAGE_ICON} onClick={onOpenInTab}>
        <Icon name={narrow ? "maximize" : "externalLink"} className="size-3.5" />
      </Button>
      {!narrow && (
        <Button size="small" type="button" variant="quiet" data-frame-maximize=""
          aria-label={`${maximize} ${name}`} title={maximize} className={STAGE_ICON} onClick={onOpenMaximized}>
          <Icon name="maximize" className="size-3.5" />
        </Button>
      )}
    </div>
  );
}
