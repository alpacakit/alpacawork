import { useTranslation } from "react-i18next";
import { MoreLine } from "@/components/ui/disclosure";
import { ReadFailure } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { ChangeLines, useChangeLines } from "./ChangeLines";

/** The changes to one automation's settings, newest first; one opens under its line. */
export function AutomationChanges({ automation }: { automation: string }) {
  const { t } = useTranslation("changes");
  const { lines, list } = useChangeLines(automation, { kind: "automation", target: automation });
  if (list.isError) return <ReadFailure size="region" what={t("list.failed")} error={list.error} retry={() => void list.refetch()} />;
  if (!lines) return <RegionSkeleton shape="rows" />;
  if (!lines.length) return <Message tone="empty" icon="changeHistory" title={t("automations:changes.emptySettings")} />;
  return <>
    <ChangeLines lines={lines} automation={automation} target={automation} whole />
    {list.hasNextPage && <MoreLine data-change-load-more open={false} disabled={list.waiting || list.isFetchingNextPage}
      label={t(list.isFetchingNextPage ? "list.loadingMore" : "list.loadMore")} onClick={() => void list.fetchNextPage()} />}
  </>;
}
