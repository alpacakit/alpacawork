import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { useNarrow } from "@/state/view-store";

const ACTION = "size-(--inbox-ctrl-sm-h) min-h-(--inbox-ctrl-sm-h) shrink-0 justify-center p-0 text-muted hover:text-ink";

export function DeliverableOpenActions({ name, onOpenInTab, onOpenMaximized }: {
  name: string;
  onOpenInTab: () => void;
  onOpenMaximized: () => void;
}) {
  const { t } = useTranslation("reader");
  const narrow = useNarrow();
  const open = t(narrow ? "deliverable.open" : "deliverable.openInTab");
  const maximize = t("deliverable.openMaximized");
  return (
    <div className="inline-flex shrink-0 items-center gap-(--inbox-sp-1)">
      <Button type="button" variant="quiet" data-frame-open="" data-stage-toggle=""
        aria-label={`${open} ${name}`} title={open} className={ACTION} onClick={onOpenInTab}>
        <Icon name={narrow ? "maximize" : "externalLink"} className="size-3.5" />
      </Button>
      {!narrow && (
        <Button type="button" variant="quiet" data-frame-maximize="" data-stage-toggle=""
          aria-label={`${maximize} ${name}`} title={maximize} className={ACTION} onClick={onOpenMaximized}>
          <Icon name="maximize" className="size-3.5" />
        </Button>
      )}
    </div>
  );
}
