import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TaskChecklistView } from "@alpacawork/contract";
import { Icon } from "@/components/ui/icon";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { openCheckCatalog } from "@/state/check-catalog";
import { cn } from "@/lib/utils";
import { checkFolders, CHECK_MARK, CHECK_TONE, globalCheck, Part, ResultBody, ResultTrail, sourceWords } from "@/features/reader/turns/Checklist";
import { ChecklistActor, ChecklistTimeline, senderActor, timelineHasLead, useChecklistTimeline } from "@/features/reader/turns/ChecklistTimeline";
import { asOf, standingAt, tries } from "@/features/reader/turns/turn-checks";
import { TurnWordsScope } from "@/features/reader/turns/task-facts";
import { useTurnWords } from "@/features/reader/turns/turn-words";
import { IconTip } from "./ui/tooltip";

type Group = TaskChecklistView["groups"][number];
type Item = Group["items"][number];
type CheckEvent = Item["events"][number];
type Senders = TaskChecklistView["senders"];

export function orderedCheckItems(list: TaskChecklistView) {
  return checkFolders(list, (item) => ({ item, status: item.status }))
    .flatMap(({ group, rows }) => rows.map(({ item }) => ({ item, folderPath: group.path })));
}

/**
 * Spacious middle-panel detail view for a single checklist item.
 * Keeps the right column as a calm scanner while giving full notes, command outputs,
 * and the multi-run inspection timeline comfortable width to read.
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
  return (
    <TurnWordsScope>
      <ChecklistDetailBody
        key={itemId}
        taskId={taskId}
        projectId={projectId}
        itemId={itemId}
        list={list}
        loading={loading}
        onPickItem={onPickItem}
      />
    </TurnWordsScope>
  );
}

function ChecklistDetailBody({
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
  const { t, clock } = useTurnWords();
  const [picked, setPicked] = useState<number | null>(null);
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

  const all = tries(item);
  const until = asOf(undefined);
  const standing = standingAt(item);
  const chosen = all.find((each) => each.event.seq === picked) ?? all.find((each) => each.event === standing);
  const lead = chosen?.event ?? standing;
  const global = globalCheck(item.source);
  const reused = item.source.kind === "catalog" ? item.source.check : null;
  const leadInTimeline = lead !== null && lead.kind !== "added" && timelineHasLead(item, all);
  const sayLead = lead !== null && !leadInTimeline;
  const senders = list.senders;
  const statusLabel = t(`turns.checklist.status.${item.status}`);
  const prevLabel = tu("inbox.tabs.prevItem");
  const nextLabel = tu("inbox.tabs.nextItem");

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Slim toolbar: folder breadcrumb + Prev/Next item stepper so scanning multiple items needs no zigzagging */}
      <div data-inbox-subbar className="flex flex-none items-center gap-(--inbox-sp-3)">
        <span className="flex min-w-0 flex-1 items-center gap-(--inbox-sp-2) text-(length:--inbox-fs-meta)/[var(--inbox-lh-meta)] text-muted">
          {item.source.kind !== "catalog" && (
            <Icon name="madeHere" className="size-(--inbox-list-icon) text-soft" />
          )}
          <span className="min-w-0 truncate font-medium">
            {folderPath ?? t("turns.checklist.made")}
          </span>
        </span>
        {ordered.length > 1 && (
          <div className="flex flex-none items-center gap-(--inbox-sp-1)">
            <span className="me-(--inbox-sp-1) text-(length:--inbox-fs-meta)/[var(--inbox-lh-meta)] tabular-nums text-soft">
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
              <ResultTrail results={all} status={item.status} />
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

          {/* Standalone lead result (when not embedded directly inside the timeline) */}
          {sayLead && lead && (
            <LeadVerdictCard
              saidRef={saidRef}
              event={lead}
              n={chosen?.n}
              senders={senders}
              clock={clock}
            />
          )}

          {/* Full multi-run timeline with generous horizontal space */}
          <ChecklistTimeline
            taskId={taskId}
            item={item}
            timelineRead={timelineRead}
            senders={senders}
            inWell={false}
            saidRef={saidRef}
            all={all}
            until={until}
            shown={lead}
            pick={(seq) => setPicked(seq)}
            first={!sayLead}
            detailBody={(event) => <ResultBody event={event} />}
            leadPlacement={leadInTimeline ? "timeline" : "above"}
          />

          {/* Pass condition & reason */}
          {(item.pass.trim() !== item.text.trim() || item.reason) && (
            <section className="flex flex-col gap-(--inbox-sp-2) text-(length:--inbox-fs-ui)/[var(--inbox-lh-ui)]">
              {item.pass.trim() !== item.text.trim() && (
                <Part label={t("turns.checklist.pass")}>
                  <p className="m-0 whitespace-pre-wrap wrap-anywhere text-ink">{item.pass}</p>
                </Part>
              )}
              {item.reason && (
                <Part label={t("turns.checklist.reasonLabel")}>
                  <p className="m-0 whitespace-pre-wrap wrap-anywhere text-ink">{item.reason}</p>
                </Part>
              )}
            </section>
          )}

          {/* Verification method & source metadata */}
          <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-(--inbox-sp-5) gap-y-(--inbox-sp-2) border-t-(length:--inbox-hair) border-[var(--inbox-line)] pt-(--inbox-sp-4) text-(length:--inbox-fs-meta)/[var(--inbox-lh-meta)]">
            <dt className="text-soft">{t("turns.checklist.howLabel")}</dt>
            <dd className="m-0 flex min-w-0 flex-col gap-(--inbox-sp-1) text-ink">
              <span>{t(`turns.checklist.how.${item.how}`)}</span>
              {global && item.howText && (
                <span className="whitespace-pre-wrap wrap-anywhere text-muted">
                  {t("turns.checklist.howHere", { how: item.howText })}
                </span>
              )}
              {global && item.command && (
                <>
                  {!item.howText && <span className="text-muted">{t("turns.checklist.howHereCommand")}</span>}
                  <code className="rounded-(--inbox-r-sm) border-(length:--inbox-hair) border-[var(--inbox-line)] bg-[var(--inbox-fill)] px-(--inbox-sp-2) py-(--inbox-sp-1) font-mono text-(length:--inbox-fs-meta)/[var(--inbox-lh-meta)] whitespace-pre-wrap wrap-anywhere">
                    {item.command}
                  </code>
                </>
              )}
            </dd>
            <dt className="text-soft">{t("turns.checklist.sourceLabel")}</dt>
            <dd className="m-0 flex min-w-0 flex-col items-start gap-(--inbox-sp-0) text-ink">
              {reused ? (
                <button
                  type="button"
                  onClick={() => openCheckCatalog({ task: taskId, project: projectId, check: reused, path: item.path })}
                  className="-mx-(--inbox-sp-1) cursor-pointer rounded-(--inbox-r-sm) px-(--inbox-sp-1) text-left underline underline-offset-(--inbox-sp-0) hover:bg-[var(--inbox-hover)]"
                >
                  {sourceWords(item.source, t)}
                </button>
              ) : (
                <span>{sourceWords(item.source, t)}</span>
              )}
              {global && global !== (item.source.kind === "catalog" ? item.source.check : undefined) && (
                <span className="text-soft">{t("turns.checklist.follows", { check: global })}</span>
              )}
            </dd>
          </dl>
        </div>
      </div>
    </div>
  );
}

function LeadVerdictCard({
  saidRef,
  event,
  n,
  senders,
  clock,
}: {
  saidRef: React.RefObject<HTMLParagraphElement | null>;
  event: CheckEvent;
  n: number | undefined;
  senders: Senders;
  clock: (iso: string) => string;
}) {
  const { t } = useTurnWords();
  const actor = senderActor(event.run, senders);
  const sent = event.kind === "ok" || event.kind === "ng" ? event : null;
  const what = sent ? t(`turns.checklist.status.${sent.kind}`) : t(`turns.checklist.event.${event.kind}`);
  return (
    <div
      data-inbox-verdict-card
      className="flex min-w-0 flex-col gap-(--inbox-sp-2) px-(--inbox-sp-4) py-(--inbox-sp-3)"
    >
      <p
        ref={saidRef}
        tabIndex={-1}
        className="m-0 flex flex-wrap items-center gap-x-(--inbox-sp-2) gap-y-(--inbox-sp-1) text-(length:--inbox-fs-meta)/[var(--inbox-lh-meta)]"
      >
        {sent && <Icon name={CHECK_MARK[sent.kind]} className={cn("size-(--inbox-list-icon)", CHECK_TONE[sent.kind])} />}
        <span className={cn("font-semibold", sent ? CHECK_TONE[sent.kind] : "text-ink")}>
          {sent && n ? t("turns.checklist.nth", { n, what }) : what}
        </span>
        <span className="tabular-nums text-soft">{clock(event.at)}</span>
        {(actor || event.run) && (
          <span className="text-soft">{actor ? <ChecklistActor actor={actor} /> : event.run}</span>
        )}
        {sent && sent.detail.via !== "ok" && sent.detail.via !== "ng" && (
          <span className="text-soft">{t(`turns.checklist.via.${sent.detail.via}`)}</span>
        )}
      </p>
      {sent && <ResultBody event={sent} via={false} />}
    </div>
  );
}
