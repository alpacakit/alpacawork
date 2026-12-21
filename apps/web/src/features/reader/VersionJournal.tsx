import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { deliverablePartPath } from "@alpacawork/contract";
import { Button } from "@/components/ui/button";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { Seg } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { useDeliverableHistory, type HistoryFilter, type HistoryRow } from "./deliverable-data";
import { useFeedClock } from "./feed-context";
import { TurnRowHead } from "./turns/TurnRowHead";
import { TurnWordsScope } from "./turns/task-facts";
import { versionJournalGroups, type VersionGroupRows } from "./version-journal-groups";
import { VerdictSquare } from "./VerdictSquare";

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
        className="grid min-h-11 w-full cursor-pointer grid-cols-[auto_minmax(0,1fr)] items-start gap-x-1.5 px-(--inbox-sp-2) py-1.5 text-left text-xs"
      >
        <span className="grid h-8 w-10 place-items-center overflow-hidden rounded-(--inbox-r-sm) border border-line bg-(--inbox-fill) text-muted">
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
                  <span className="inline-flex items-center gap-(--inbox-sp-0) font-medium text-(--sent-back)">
                    <VerdictSquare kind="ng" />
                    {ngCount > 1 && <span>{ngCount}</span>}
                  </span>
                )}
                {okCount > 0 && (
                  <span className="inline-flex items-center gap-(--inbox-sp-0) font-medium text-done">
                    <VerdictSquare kind="ok" />
                    {okCount > 1 && <span>{okCount}</span>}
                  </span>
                )}
              </span>
            )}
          </span>
          {showTime && <time className="tabular-nums text-soft" dateTime={row.created_at}>{clock(row.created_at)}</time>}
          {row.change && <span className="line-clamp-2 break-words text-muted" title={row.change}>{row.change}</span>}
        </span>
      </button>
    </li>
  );
}

function VersionGroup({ id, group, selected, onSelect }: {
  id: string;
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
    <div data-version-turn={turn ? turn.number ?? "after-report" : undefined} className="border-b border-line p-(--inbox-sp-2) last:border-b-0">
      {turn && (
        <div className="px-(--inbox-sp-2) pb-1">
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
          <Button
            type="button"
            variant="quiet"
            aria-expanded={open}
            data-version-intermediate=""
            onClick={() => setExpanded(!open)}
            className="w-full justify-between text-xs text-muted narrow:min-h-11"
          >
            {t("deliverable.intermediateVersions", { count: earlier.length })}
            <DisclosureChevron open={open} />
          </Button>
          <DisclosureBody open={open} release>
            <ol className="m-0 list-none border-s border-line ps-(--inbox-sp-2)">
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
      aria-label={t("deliverable.history")}
      data-version-journal=""
      className={cn(
        "flex min-w-0 flex-col bg-lit",
        layout === "rail"
          ? "h-full overflow-y-auto border-r border-line"
          : "border-b border-line pb-(--inbox-sp-2)",
      )}
    >
      <div
        data-version-journal-filter=""
        className="sticky top-0 z-1 flex items-center border-b border-line bg-lit px-(--inbox-sp-2) py-(--inbox-sp-2)"
      >
        <Seg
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
          className="px-(--inbox-sp-3) py-(--inbox-sp-2)"
        />
      )}
      {!history.isPending && !history.error && groups.length === 0 && (
        <Message
          tone="empty"
          size="line"
          title={t("deliverable.checksEmpty")}
          className="px-(--inbox-sp-3) py-(--inbox-sp-4)"
        />
      )}

      <div className="flex-1">
        <TurnWordsScope>
          {groups.map(group => (
            <VersionGroup
              key={filter + ":" + (group[0].turn ? group[0].turn.number ?? "after-report" : "version-" + group[0].number)}
              id={id}
              group={group}
              selected={selected}
              onSelect={onSelect}
            />
          ))}
        </TurnWordsScope>
      </div>

      {history.hasNextPage && (
        <Button
          variant="quiet"
          className="min-h-11 w-full justify-center rounded-none border-t border-line text-xs"
          disabled={history.isFetchingNextPage}
          onClick={() => void history.fetchNextPage()}
        >
          {t("deliverable.older")}
        </Button>
      )}
    </aside>
  );
}
