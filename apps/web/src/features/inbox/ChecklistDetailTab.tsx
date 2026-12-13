import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TaskChecklistView } from "@alpacawork/contract";
import { Icon } from "@/components/ui/icon";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { CHECK_MARK, CHECK_TONE, CheckDetailBody, checkFolders, checkLead, ResultTrail } from "@/features/reader/turns/Checklist";
import { ChecklistVerdictVersions } from "@/features/reader/turns/ChecklistDeliverableRefs";
import { useChecklistTimeline } from "@/features/reader/turns/ChecklistTimeline";
import { TurnWordsScope } from "@/features/reader/turns/task-facts";
import { useTurnWords } from "@/features/reader/turns/turn-words";
import { ViewerEntryId, useViewerEntry, useViewerReading } from "@/features/reader/viewer/reading";
import { IconTip } from "./ui/tooltip";

type Item = TaskChecklistView["groups"][number]["items"][number];

export function orderedCheckItems(list: TaskChecklistView) {
  return checkFolders(list, (item) => ({ item, status: item.status }))
    .flatMap(({ group, rows }) => rows.map(({ item }) => ({ item, folderPath: group.path })));
}

/**
 * Spacious middle-panel detail view for a single checklist item.
 * Keeps the right column as a calm scanner while reusing Checklist.tsx's detail body and lead-result rules.
 */
export function ChecklistDetailTab({
  taskId,
  projectId,
  itemId,
  list,
  loading,
  onPickItem,
}: {
  taskId: string;
  projectId: string;
  itemId: string;
  list: TaskChecklistView | undefined;
  loading: boolean;
  onPickItem: (nextItemId: string) => void;
}) {
  const entry = useViewerEntry();
  return (
    <TurnWordsScope>
      <ViewerEntryId key={`${entry ?? ""}:${itemId}`} value={entry}>
        <ChecklistVerdictVersions.Provider value={list?.verdictVersions}>
          <ChecklistDetailContent
          taskId={taskId}
          projectId={projectId}
          itemId={itemId}
          list={list}
          loading={loading}
          onPickItem={onPickItem}
        />
        </ChecklistVerdictVersions.Provider>
      </ViewerEntryId>
    </TurnWordsScope>
  );
}

function ChecklistDetailContent({
  taskId,
  projectId,
  itemId,
  list,
  loading,
  onPickItem,
}: {
  taskId: string;
  projectId: string;
  itemId: string;
  list: TaskChecklistView | undefined;
  loading: boolean;
  onPickItem: (nextItemId: string) => void;
}) {
  const { t: tu } = useTranslation("ui");
  const { t } = useTurnWords();
  const reading = useViewerReading();
  const [picked, setPicked] = useState<number | null | undefined>(undefined);
  const saidRef = useRef<HTMLParagraphElement>(null);

  const ordered = useMemo(() => (list ? orderedCheckItems(list) : []), [list]);
  const currentIdx = ordered.findIndex((entry) => entry.item.id === itemId);
  const resolvedEntry = currentIdx >= 0 ? ordered[currentIdx] : ordered[0];

  const fallbackItem = resolvedEntry?.item;
  const timelineRead = useChecklistTimeline(
    fallbackItem ? taskId : null,
    fallbackItem ?? ({ id: "", events: [] } as unknown as Item),
    !!fallbackItem,
  );

  if (loading && !list) {
    return (
      <div className="p-(--inbox-sp-6)">
        <RegionSkeleton shape="checklist" />
      </div>
    );
  }

  if (!list || !resolvedEntry) {
    return (
      <div className="flex flex-1 items-center justify-center p-(--inbox-sp-8) text-(length:--inbox-fs-ui)/[var(--inbox-lh-ui)] text-soft">
        {tu("inbox.tabs.emptyCheck")}
      </div>
    );
  }

  const { item, folderPath } = resolvedEntry;
  const idx = currentIdx >= 0 ? currentIdx : 0;
  const prevItem = idx > 0 ? ordered[idx - 1]!.item : null;
  const nextItem = idx < ordered.length - 1 ? ordered[idx + 1]!.item : null;

  const selectedSeq = picked !== undefined ? picked : (reading.initial?.checks?.[item.id] ?? null);
  const state = checkLead(item, undefined, selectedSeq);
  const pick = (seq: number | null) => {
    setPicked(seq);
    reading.noteChecks(item.id, true, seq);
  };
  const statusLabel = t(`turns.checklist.status.${item.status}`);
  const prevLabel = tu("inbox.tabs.prevItem");
  const nextLabel = tu("inbox.tabs.nextItem");

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Slim toolbar: folder breadcrumb + Prev/Next item stepper so scanning multiple items needs no zigzagging */}
      <div data-inbox-subbar className="flex flex-none items-center gap-(--inbox-sp-3)">
        <span className="flex min-w-0 flex-1 items-center gap-(--inbox-sp-2) text-muted">
          {item.source.kind !== "catalog" && (
            <Icon name="madeHere" className="size-(--inbox-list-icon) text-soft" />
          )}
          <span className="min-w-0 truncate font-medium">
            {folderPath ?? t("turns.checklist.made")}
          </span>
        </span>
        {ordered.length > 1 && (
          <div className="flex flex-none items-center gap-(--inbox-sp-1)">
            <span className="me-(--inbox-sp-1) tabular-nums text-soft">
              {tu("inbox.tabs.itemIndex", { current: idx + 1, total: ordered.length })}
            </span>
            <IconTip label={prevLabel}>
              <button
                type="button"
                data-inbox-icon-button
                disabled={!prevItem}
                onClick={() => prevItem && onPickItem(prevItem.id)}
                aria-label={prevLabel}
                className="flex cursor-pointer items-center justify-center"
              >
                <Icon name="left" className="size-(--inbox-list-icon)" />
              </button>
            </IconTip>
            <IconTip label={nextLabel}>
              <button
                type="button"
                data-inbox-icon-button
                disabled={!nextItem}
                onClick={() => nextItem && onPickItem(nextItem.id)}
                aria-label={nextLabel}
                className="flex cursor-pointer items-center justify-center"
              >
                <Icon name="right" className="size-(--inbox-list-icon)" />
              </button>
            </IconTip>
          </div>
        )}
      </div>

      {/* Spacious reading body */}
      <div data-inbox-check-body className="min-h-0 flex-1 overflow-auto">
        <div className="mx-auto flex max-w-(--inbox-check-body-max) flex-col gap-(--inbox-sp-5)">
          {/* Status + full check statement */}
          <header className="flex flex-col gap-(--inbox-sp-2)">
            <div className="flex flex-wrap items-center gap-(--inbox-sp-2)">
              <span
                data-inbox-check-status={item.status}
                className={cn("inline-flex items-center gap-(--inbox-sp-2)", CHECK_TONE[item.status])}
              >
                <Icon name={CHECK_MARK[item.status]} className="size-(--inbox-list-icon)" />
                <span>{statusLabel}</span>
              </span>
              <ResultTrail results={state.all} status={item.status} />
            </div>
            <h2
              className={cn(
                "m-0 text-(length:--inbox-fs-lead)/[var(--inbox-lh-lead)] font-semibold text-ink",
                item.status === "excluded" && "text-muted line-through",
              )}
            >
              {item.text}
            </h2>
          </header>

          <CheckDetailBody
            variant="page"
            item={item}
            senders={list.senders}
            state={state}
            timelineRead={timelineRead}
            inWell={false}
            scope={{ task: taskId, project: projectId }}
            saidRef={saidRef}
            onPick={pick}
          />
        </div>
      </div>
    </div>
  );
}
