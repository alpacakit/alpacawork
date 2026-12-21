import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { deliverablePartPath } from "@alpacawork/contract";
import { Button } from "@/components/ui/button";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { Seg } from "@/components/ui/tabs";
import { formatLogTime } from "@/domain/time";
import { cn } from "@/lib/utils";
import { useDeliverableHistory, type HistoryFilter, type HistoryRow } from "./deliverable-data";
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
  showTurn,
}: {
  id: string;
  row: HistoryRow;
  selected: boolean;
  showTurn?: boolean;
  onSelect: (n: number) => void;
}) {
  const { t, i18n } = useTranslation("reader");
  const { ok: okCount, ng: ngCount } = row.verdict_counts;
  return (
    <li>
      <button
        type="button"
        data-stage-rail-row=""
        data-version-row={row.number}
        aria-pressed={selected}
        onClick={() => onSelect(row.number)}
        className="grid min-h-11 w-full cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-1.5 gap-y-1 px-(--inbox-sp-2) py-1.5 text-left text-xs"
      >
        {showTurn && row.turn && (
          <span className="col-span-3 min-w-0">
            <TurnRowHead
              number={row.turn.number ?? t("deliverable.afterReport")}
              live={row.turn.number !== null && row.turn.live}
              at={row.created_at}
              title=""
            />
          </span>
        )}
        <span className="grid h-8 w-10 place-items-center overflow-hidden rounded-(--inbox-r-sm) border border-line bg-(--inbox-fill) text-muted">
          {row.thumbnail ? (
            <img
              alt=""
              loading="lazy"
              className="size-full object-cover"
              src={deliverablePartPath(id, row.number, row.thumbnail)}
            />
          ) : (
            <Icon name="file" className="size-3.5" />
          )}
        </span>
        <span className="min-w-0">
          <span className="flex flex-wrap items-baseline gap-x-1.5">
            <b className="font-semibold tabular-nums text-ink">{t("deliverable.version", { n: row.number })}</b>
            {(!showTurn || !row.turn) && <time className="tabular-nums text-soft" dateTime={row.created_at}>{formatLogTime(row.created_at, i18n.language)}</time>}
          </span>
          {row.change && <span className="line-clamp-2 text-muted" title={row.change}>{row.change}</span>}
        </span>
        {(ngCount > 0 || okCount > 0) && (
          <span className="inline-flex items-center gap-1.5 tabular-nums">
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
  const [expanded, setExpanded] = useState<boolean>();
  const open = expanded ?? earlier.some(row => row.number === selected);

  return (
    <div data-version-turn={latest.turn?.number ?? undefined} className="border-b border-line p-(--inbox-sp-2) last:border-b-0">
      <ol className="m-0 list-none p-0">
        <VersionRow id={id} row={latest} selected={selected === latest.number} showTurn onSelect={onSelect} />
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
              {earlier.map(row => <VersionRow key={row.number} id={id} row={row} selected={selected === row.number} onSelect={onSelect} />)}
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
              key={filter + ":" + (group[0].turn?.number ?? "version-" + group[0].number)}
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
