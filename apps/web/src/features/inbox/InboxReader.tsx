import { memo } from "react";
import { Message } from "@/components/ui/message";
import { NextSteps, useNextSteps } from "@/features/guide/learn";
import { useProjects } from "@/data/queries";
import { cn } from "@/lib/utils";
import { useTranslation } from "react-i18next";
import { Reader, type ReaderChrome } from "@/features/reader/Reader";
import { useViewStore } from "@/state/view-store";
import { useWelcomeBeside, Welcome } from "@/features/tree/Welcome";
import { Column } from "./column";

export const InboxReader = memo(function InboxReader({ showUrlViewer = true, deskHistory = false, shown = true }: { showUrlViewer?: boolean; deskHistory?: boolean; shown?: boolean }) {
  const { t } = useTranslation("ui");
  const open = useViewStore((state) => state.reader.open);
  const automationOpen = useViewStore((state) => state.automation !== null);

  const hasContent = open || automationOpen;
  // With no project at all, the ways to one stand before what to try next.
  const none = !useProjects().length, next = useNextSteps() && !none, welcome = useWelcomeBeside() && !next;
  const chrome: ReaderChrome = shown && (deskHistory || showUrlViewer) ? "history" : "background";

  return (
    <Reader mode="embedded" chrome={chrome} deskHistory={deskHistory ? { showUrlViewer } : undefined}>
      {!hasContent && (welcome ? <Column label={t("inbox.history")} className="flex-1 overflow-y-auto"><Welcome /></Column>
        : <Column label={t("inbox.history")} className={cn("flex-1 p-8 text-center", next ? "overflow-y-auto" : "items-center justify-center")}>
          {next ? <NextSteps className="m-auto" />
            : <Message tone="empty" icon="history" title={t("inbox.emptyTitle")} description={t("inbox.emptyHint")} />}
        </Column>)}
    </Reader>
  );
});
