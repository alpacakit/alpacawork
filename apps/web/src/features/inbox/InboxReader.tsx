import { memo } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { Reader, type ReaderChrome } from "@/features/reader/Reader";
import { useViewStore } from "@/state/view-store";
import { Column } from "./column";

export const InboxReader = memo(function InboxReader({ keepTabs = false, showUrlViewer = true, deskHistory = false, shown = true }: { keepTabs?: boolean; showUrlViewer?: boolean; deskHistory?: boolean; shown?: boolean }) {
  const { t } = useTranslation("ui");
  const open = useViewStore((state) => state.reader.open);
  const automationOpen = useViewStore((state) => state.automation !== null);

  const hasContent = open || automationOpen;
  const chrome: ReaderChrome = keepTabs ? "full" : shown && (deskHistory || showUrlViewer) ? "history" : "background";

  return (
    <Reader mode="embedded" chrome={chrome} deskHistory={deskHistory ? { showUrlViewer } : undefined}>
      {!hasContent && (
        <Column label={t("inbox.history")} className="flex-1 items-center justify-center p-8 text-center">
          <div className="flex max-w-md flex-col items-center gap-2">
            <span className="flex size-10 items-center justify-center rounded-full bg-side text-soft">
              <Icon name="history" className="size-5" />
            </span>
            <p className="m-0 text-base font-medium text-ink [text-wrap:balance]">{t("inbox.emptyTitle")}</p>
            <p className="m-0 text-sm text-soft [word-break:auto-phrase]">{t("inbox.emptyHint")}</p>
          </div>
        </Column>
      )}
    </Reader>
  );
});
