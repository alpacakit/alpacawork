import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { Reader } from "@/features/reader/Reader";
import { cn } from "@/lib/utils";
import { useViewStore } from "@/state/view-store";
import { Column } from "./column";

export function InboxReader({ keepTabs = false }: { keepTabs?: boolean }) {
  const { t } = useTranslation("ui");
  const open = useViewStore((state) => state.reader.open);
  const automationOpen = useViewStore((state) => state.automation !== null);
  const pane = useViewStore((state) => state.reader.pane);

  useEffect(() => {
    if (!keepTabs && open && pane !== "task") useViewStore.getState().setReaderPane("task");
  }, [keepTabs, open, pane]);

  const hasContent = open || (keepTabs && automationOpen);

  return (
    <div
      data-inbox-center
      className={cn(
        "relative flex min-h-0 min-w-0 flex-1 flex-col",
        !keepTabs && "[&_[data-reader-entries]]:hidden",
        "[&_aside[data-reader-mode]]:static! [&_aside[data-reader-mode]]:h-full! [&_aside[data-reader-mode]]:w-full! [&_aside[data-reader-mode]]:shadow-none!",
      )}
    >
      <Reader mode="docked" canDock={false} />
      {!hasContent && (
        <Column label={t("inbox.history")} className="flex-1 items-center justify-center p-8 text-center">
          <div className="flex max-w-sm flex-col items-center gap-2">
            <span className="flex size-10 items-center justify-center rounded-full bg-side text-soft">
              <Icon name="history" className="size-5" />
            </span>
            <p className="m-0 text-base font-medium text-ink">{t("inbox.emptyTitle")}</p>
            <p className="m-0 text-sm text-soft">{t("inbox.emptyHint")}</p>
          </div>
        </Column>
      )}
    </div>
  );
}
