import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { deliverablePartPath } from "@alpacawork/contract";
import { Button } from "@/components/ui/button";
import { DisclosureChevron } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { Seg } from "@/components/ui/tabs";
import { calendarDays, formatCalendarDate, formatClock } from "@/domain/time";
import { cn } from "@/lib/utils";
import { useDeliverableHistory, type HistoryFilter, type HistoryRow } from "./deliverable-data";
import { TurnTag } from "./turns/TurnTag";
import { VerdictSquare } from "./VerdictSquare";

export type { HistoryFilter };

const HOUR_SPLIT_THRESHOLD = 8;

type HourGroup = {
  key: string;
  hour: number;
  rows: HistoryRow[];
  ok: number;
  ng: number;
};

function groupDayByHour(dayKey: string, rows: HistoryRow[]): HourGroup[] {
  const byHour = new Map<number, HistoryRow[]>();
  for (const row of rows) {
    const h = new Date(row.created_at).getHours();
    const list = byHour.get(h);
    if (list) list.push(row);
    else byHour.set(h, [row]);
  }
  return [...byHour.entries()].map(([hour, list]) => {
    const { ok, ng } = countVerdicts(list);
    return { key: `${dayKey}:${hour}`, hour, rows: list, ok, ng };
  });
}

function countVerdicts(rows: readonly HistoryRow[]) {
  let ok = 0;
  let ng = 0;
  for (const r of rows) {
    ok += r.verdict_counts.ok;
    ng += r.verdict_counts.ng;
  }
  return { ok, ng };
}

function VersionRow({
  id,
  row,
  selected,
  onSelect,
}: {
  id: string;
  row: HistoryRow;
  selected: boolean;
  onSelect: (n: number) => void;
}) {
  const { t } = useTranslation("reader");
  const { ok: okCount, ng: ngCount } = countVerdicts([row]);
  return (
    <li>
      <button
        type="button"
        data-stage-rail-row=""
        data-version-row={row.number}
        aria-pressed={selected}
        onClick={() => onSelect(row.number)}
        className="flex min-h-11 w-full cursor-pointer items-center gap-(--inbox-sp-2) px-(--inbox-sp-2) py-1.5 text-left"
      >
        <span className="grid h-8 w-10 shrink-0 place-items-center overflow-hidden rounded-(--inbox-r-sm) border border-line bg-(--inbox-fill) text-muted">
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
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-xs">
            <b className="font-semibold whitespace-nowrap tabular-nums text-ink">{t("deliverable.version", { n: row.number })}</b>
            {row.turn && <TurnTag n={row.turn.number} />}
            <span className="flex flex-1 items-center gap-1.5">
              <time className="tabular-nums text-soft" dateTime={row.created_at}>{formatClock(row.created_at)}</time>
              {(ngCount > 0 || okCount > 0) && (
                <span className="ml-auto inline-flex items-center gap-1.5 tabular-nums">
                  {ngCount > 0 && (
                    <span className="inline-flex items-center gap-(--inbox-sp-0) text-xs font-medium text-(--sent-back)">
                      <VerdictSquare kind="ng" />
                      {ngCount > 1 && <span>{ngCount}</span>}
                    </span>
                  )}
                  {okCount > 0 && (
                    <span className="inline-flex items-center gap-(--inbox-sp-0) text-xs font-medium text-done">
                      <VerdictSquare kind="ok" />
                      {okCount > 1 && <span>{okCount}</span>}
                    </span>
                  )}
                </span>
              )}
            </span>
          </span>
          {row.change && (
            <span className="mt-0.5 line-clamp-2 text-xs text-muted" title={row.change}>
              {row.change}
            </span>
          )}
        </span>
      </button>
    </li>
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
  const { t, i18n } = useTranslation("reader");
  const history = useDeliverableHistory(id, task, filter);

  const [openDay, setOpenDay] = useState<string>();
  const [openHour, setOpenHour] = useState<string>();

  const rows = useMemo(() => history.data?.pages.flat() ?? [], [history.data]);
  const days = useMemo(() => calendarDays(rows, row => Date.parse(row.created_at)), [rows]);

  const activeDay = openDay ?? days.find(d => d.rows.some(r => r.number === selected))?.key ?? days[0]?.key;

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
          onChange={next => {
            onFilterChange(next);
            setOpenDay(undefined);
            setOpenHour(undefined);
          }}
        />
      </div>

      {history.error && (
        <ReadFailure
          error={history.error}
          retry={() => history.refetch()}
          className="px-(--inbox-sp-3) py-(--inbox-sp-2)"
        />
      )}
      {!history.isPending && !history.error && rows.length === 0 && (
        <Message
          tone="empty"
          size="line"
          title={t("deliverable.checksEmpty")}
          className="px-(--inbox-sp-3) py-(--inbox-sp-4)"
        />
      )}

      <div className="flex-1">
        {days.map(day => {
          const dayCounts = countVerdicts(day.rows);
          const dayExpanded = filter === "verdict" || activeDay === day.key;
          const useHours = filter === "all" && day.rows.length > HOUR_SPLIT_THRESHOLD;
          const hours = useHours ? groupDayByHour(day.key, day.rows) : [];
          const activeHour = openHour ?? hours.find(h => h.rows.some(r => r.number === selected))?.key ?? hours[0]?.key;

          return (
            <div key={day.key} className="border-b border-line last:border-b-0">
              <button
                type="button"
                aria-expanded={dayExpanded}
                onClick={() => setOpenDay(dayExpanded ? "" : day.key)}
                className="flex min-h-10 w-full cursor-pointer items-center justify-between gap-(--inbox-sp-2) px-(--inbox-sp-3) text-left text-xs font-semibold text-ink transition-colors duration-(--inbox-dur) ease-(--inbox-ease-out) hover:bg-hover narrow:min-h-11"
              >
                <span className="truncate">{formatCalendarDate(day.at, Date.now(), i18n.language)}</span>
                <span className="flex shrink-0 items-center gap-1.5 font-normal tabular-nums text-muted">
                  {dayCounts.ng > 0 && <span className="text-(--sent-back)">NG {dayCounts.ng}</span>}
                  {dayCounts.ok > 0 && <span className="text-done">OK {dayCounts.ok}</span>}
                  <span>{day.rows.at(-1)!.number}–{day.rows[0]!.number}</span>
                  <DisclosureChevron open={dayExpanded} />
                </span>
              </button>

              {dayExpanded && !useHours && (
                <ol className="m-0 list-none space-y-(--inbox-sp-0) p-(--inbox-sp-2) pt-0">
                  {day.rows.map(row => (
                    <VersionRow key={row.number} id={id} row={row} selected={selected === row.number} onSelect={onSelect} />
                  ))}
                </ol>
              )}

              {dayExpanded && useHours && (
                <div className="pb-(--inbox-sp-1)">
                  {hours.map(bucket => {
                    const hourExpanded = activeHour === bucket.key;
                    return (
                      <div key={bucket.key} className="border-t border-line">
                        <button
                          type="button"
                          data-hour-bucket={bucket.hour}
                          aria-expanded={hourExpanded}
                          onClick={() => setOpenHour(hourExpanded ? "" : bucket.key)}
                          className="flex min-h-9 w-full cursor-pointer items-center justify-between gap-(--inbox-sp-2) bg-(--inbox-fill) px-(--inbox-sp-3) text-left text-xs text-soft transition-colors duration-(--inbox-dur) ease-(--inbox-ease-out) hover:bg-hover narrow:min-h-11"
                        >
                          <span className="font-medium tabular-nums">
                            {t("deliverable.hourBucket", { hour: bucket.hour })}
                          </span>
                          <span className="flex shrink-0 items-center gap-1.5 tabular-nums text-muted">
                            {bucket.ng > 0 && <span className="text-(--sent-back)">NG {bucket.ng}</span>}
                            {bucket.ok > 0 && <span className="text-done">OK {bucket.ok}</span>}
                            <span>{bucket.rows.at(-1)!.number}–{bucket.rows[0]!.number}</span>
                            <DisclosureChevron open={hourExpanded} />
                          </span>
                        </button>
                        {hourExpanded && (
                          <ol className="m-0 list-none space-y-(--inbox-sp-0) p-(--inbox-sp-2)">
                            {bucket.rows.map(row => (
                              <VersionRow key={row.number} id={id} row={row} selected={selected === row.number} onSelect={onSelect} />
                            ))}
                          </ol>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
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
