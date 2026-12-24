import { memo } from "react";
import { Message } from "@/components/ui/message";
import { useTranslation } from "react-i18next";
import { Reader, type ReaderChrome } from "@/features/reader/Reader";
import { useViewStore } from "@/state/view-store";
import { Column } from "./column";

export const InboxReader = memo(function InboxReader({ showUrlViewer = true, deskHistory = false, shown = true }: { showUrlViewer?: boolean; deskHistory?: boolean; shown?: boolean }) {
  const { t } = useTranslation("ui");
  const open = useViewStore((state) => state.reader.open);
  const automationOpen = useViewStore((state) => state.automation !== null);

  const hasContent = open || automationOpen;
  const chrome: ReaderChrome = shown && (deskHistory || showUrlViewer) ? "history" : "background";

  return (
    <Reader mode="embedded" chrome={chrome} deskHistory={deskHistory ? { showUrlViewer } : undefined}>
      {!hasContent && (
        <Column label={t("inbox.history")} className="flex-1 items-center justify-center p-8 text-center">
          <Message tone="empty" icon="history" title={t("inbox.emptyTitle")} description={t("inbox.emptyHint")} />
        </Column>
      )}
    </Reader>
  );
});
