import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { Reader } from "@/features/reader/Reader";
import { useNarrow, useViewStore } from "@/state/view-store";
import { Column } from "./column";

export function InboxReader({ keepTabs = false, showUrlViewer = true }: { keepTabs?: boolean; showUrlViewer?: boolean }) {
  const { t } = useTranslation("ui");
  const open = useViewStore((state) => state.reader.open);
  const automationOpen = useViewStore((state) => state.automation !== null);
  const narrow = useNarrow();

  const hasContent = open || (keepTabs && automationOpen);

  return (
    <div data-inbox-center className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <Reader
        mode="embedded"
        canDock={false}
        tabs={keepTabs}
        checklistBar={keepTabs || narrow}
        showUrlViewer={showUrlViewer}
      />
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
