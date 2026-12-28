import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { deliverablePartPath } from "@alpacawork/contract";
import { Button } from "@/components/ui/button";
import { DisclosureBody, MoreLine } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { NewsList } from "@/components/ui/news-list";
import { Seg } from "@/components/ui/tabs";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { cn } from "@/lib/utils";
import { useDeliverableHistory, type HistoryFilter, type HistoryRow } from "./deliverable-data";
import { useFeedClock } from "./feed-context";
import { TurnRowHead } from "./turns/TurnRowHead";
import { TurnWordsScope } from "./turns/task-facts";
import { versionJournalGroups, type VersionGroupRows } from "./version-journal-groups";
import { VerdictSquare } from "./VerdictSquare";
import { ROW_THUMB } from "./deliverable-look";

export type { HistoryFilter };

function VersionRow({
  id,
  row,
  selected,
  onSelect,
  showTime,
}: {
  id: string;
  row: HistoryRow;
  selected: boolean;
  showTime?: boolean;
  onSelect: (n: number) => void;
}) {
  const { t } = useTranslation("reader");
  const clock = useFeedClock(true);
  const { ok: okCount, ng: ngCount } = row.verdict_counts;
  return (
    <li>
      <button
        type="button"
        data-stage-rail-row=""
        data-version-row={row.number}
        aria-pressed={selected}
        onClick={() => onSelect(row.number)}
        className="grid min-h-11 w-full cursor-pointer grid-cols-[auto_minmax(0,1fr)] items-start gap-x-2 px-2 py-2 text-left text-xs"
      >
        <span className={ROW_THUMB}>
          {row.thumbnail ? (
            <img
              alt=""
              loading="lazy"
              className="size-full object-cover"
              src={deliverablePartPath(id, row.thumbnail_version ?? row.number, row.thumbnail)}
            />
          ) : (
            <Icon name="file" className="size-3.5" />
          )}
        </span>
        <span className="grid min-w-0 gap-0.5">
          <span className="flex flex-wrap items-center justify-between gap-x-1.5 gap-y-0.5 tabular-nums">
            <b className="whitespace-nowrap font-semibold text-ink">{t("deliverable.version", { n: row.number })}</b>
            {(ngCount > 0 || okCount > 0) && (
              <span data-version-verdicts="" className="flex flex-wrap items-center gap-1.5">
                {ngCount > 0 && (
                  <span className="inline-flex items-center gap-0.5 font-medium text-(--sent-back)">
                    <VerdictSquare kind="ng" />
                    {ngCount > 1 && <span>{ngCount}</span>}
                  </span>
                )}
                {okCount > 0 && (
                  <span className="inline-flex items-center gap-0.5 font-medium text-done">
                    <VerdictSquare kind="ok" />
                    {okCount > 1 && <span>{okCount}</span>}
                  </span>
                )}
              </span>
            )}
          </span>
          {showTime && <time className="tabular-nums text-soft in-aria-pressed:text-muted" dateTime={row.created_at}>{clock(row.created_at)}</time>}
          {row.change && <span className={cn("break-words text-muted", !selected && "line-clamp-6")} title={row.change}>{row.change}</span>}
        </span>
      </button>
    </li>
  );
}

function VersionGroup({ id, motionKey, group, selected, onSelect }: {
  id: string;
  motionKey: string;
  group: VersionGroupRows;
  selected: number;
  onSelect: (n: number) => void;
}) {
  const { t } = useTranslation("reader");
  const [latest, ...earlier] = group;
  const turn = latest.turn;
  const [expanded, setExpanded] = useState<boolean>();
  const open = expanded ?? earlier.some(row => row.number === selected);

  return (
    <div data-version-turn={turn ? turn.number ?? "after-report" : undefined} data-motion-key={motionKey} data-motion-row="" className="border-b border-line p-2 last:border-b-0">
      {turn && (
        <div className="px-2 pb-1">
          <TurnRowHead
            number={turn.number ?? t("deliverable.afterReport")}
            live={turn.number !== null && turn.live}
            at={turn.number === null ? latest.created_at : turn.from}
            title=""
            stackTime
          />
        </div>
      )}
      <ol className="m-0 list-none p-0">
        <VersionRow id={id} row={latest} selected={selected === latest.number} showTime={!turn} onSelect={onSelect} />
      </ol>
      {earlier.length > 0 && (
        <>
          <div className="px-2">
            <MoreLine data-version-intermediate="" open={open} onClick={() => setExpanded(!open)}
              label={t("deliverable.intermediateVersions", { count: earlier.length })} />
          </div>
          <DisclosureBody open={open} release>
            <ol className="m-0 list-none border-s border-line ps-2">
              {earlier.map(row => <VersionRow key={row.number} id={id} row={row} selected={selected === row.number} showTime onSelect={onSelect} />)}
            </ol>
          </DisclosureBody>
        </>
      )}
    </div>
  );
}

export function VersionJournal({
  id,
  task,
  selected,
  filter,
  onFilterChange,
  onSelect,
  layout = "rail",
}: {
  id: string;
  task: string;
  selected: number;
  filter: HistoryFilter;
  onFilterChange: (next: HistoryFilter) => void;
  onSelect: (n: number) => void;
  layout?: "rail" | "inline";
}) {
  const { t } = useTranslation("reader");
  const history = useDeliverableHistory(id, task, filter);

  const groups = useMemo(() => versionJournalGroups(history.data?.pages.flat() ?? []), [history.data]);

  return (
    <aside
      ref={measureScrollGutter}
      aria-label={t("deliverable.history")}
      data-version-journal=""
      className={cn(
        "flex min-w-0 flex-col bg-surface",
        layout === "rail"
          ? "h-full overflow-y-auto border-r border-line scroll-gutter-bleed"
          : "border-b border-line pb-2",
      )}
    >
      <div
        data-version-journal-filter=""
        data-panel-sticky=""
        className="sticky top-0 z-1 flex items-center border-b border-line bg-surface px-2 py-2"
      >
        <Seg
          track
          label={t("deliverable.history")}
          items={[
            ["all", t("deliverable.allVersions")],
            ["verdict", t("deliverable.verdictOnly")],
          ]}
          value={filter}
          onChange={onFilterChange}
        />
      </div>

      {history.error && (
        <ReadFailure
          error={history.error}
          retry={() => history.refetch()}
          className="px-3 py-2"
        />
      )}
      {!history.isPending && !history.error && groups.length === 0 && (
        <Message
          tone="empty"
          size="line"
          title={t("deliverable.checksEmpty")}
          className="px-3 py-4"
        />
      )}

      <NewsList key={`${id}:${filter}`} deps={[groups]} className="flex flex-1 flex-col">
        <div className="flex-1">
          <TurnWordsScope>
            {groups.map(group => {
              const key = group[0].turn ? String(group[0].turn.number ?? "after-report") : "version-" + group[0].number;
              return <VersionGroup key={filter + ":" + key} motionKey={key} id={id} group={group} selected={selected} onSelect={onSelect} />;
            })}
          </TurnWordsScope>
        </div>

        {history.hasNextPage && (
          // Older versions come in under the last row: named after it, the button is placed anew under them.
          <div data-motion-key={`older:${groups.at(-1)?.at(-1)?.number ?? ""}`} className="border-t border-line p-1">
            <Button
              variant="quiet"
              className="touch-target-y w-full"
              disabled={history.isFetchingNextPage}
              onClick={() => void history.fetchNextPage()}
            >
              {t("deliverable.older")}
            </Button>
          </div>
        )}
      </NewsList>
    </aside>
  );
}
