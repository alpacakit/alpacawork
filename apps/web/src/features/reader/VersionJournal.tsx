import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useInfiniteQuery } from "@tanstack/react-query";
import { deliverablePartPath } from "@alpacawork/contract";
import { commandRoute } from "@alpacawork/contract/command-path";
import { useWorkspaceInfo } from "@/data/queries";
import { api } from "@/data/resources";
import { calendarDays, formatCalendarDate, formatClock } from "@/domain/time";
import { Icon } from "@/components/ui/icon";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { VerdictSquare } from "./DeliverableChecks";
import { historyPage } from "./deliverable-data";

type HistoryRow = ReturnType<typeof historyPage.parse>[number];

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
    let ok = 0;
    let ng = 0;
    for (const r of list) {
      for (const v of r.verdicts) {
        if (v.kind === "ok") ok++;
        else if (v.kind === "ng") ng++;
      }
    }
    return { key: `${dayKey}:${hour}`, hour, rows: list, ok, ng };
  });
}

function countVerdicts(rows: readonly HistoryRow[]) {
  let ok = 0;
  let ng = 0;
  for (const r of rows) {
    for (const v of r.verdicts) {
      if (v.kind === "ok") ok++;
      else if (v.kind === "ng") ng++;
    }
  }
  return { ok, ng };
}

export type HistoryFilter = "all" | "verdict";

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
        data-version-row={row.number}
        aria-pressed={selected}
        onClick={() => onSelect(row.number)}
        className={cn(
          "flex min-h-11 w-full cursor-pointer items-center gap-2 border-l-2 px-2 py-1.5 text-left transition-colors hover:bg-hover",
          selected ? "border-ink bg-hover" : "border-transparent",
        )}
      >
        <span className="grid h-8 w-10 shrink-0 place-items-center overflow-hidden rounded-[3px] border border-rule bg-bg text-muted">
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
          <span className="flex items-center gap-1.5 text-xs">
            <b className="font-semibold tabular-nums text-ink">{t("deliverable.version", { n: row.number })}</b>
            <time className="tabular-nums text-muted">{formatClock(row.created_at)}</time>
            {(ngCount > 0 || okCount > 0) && (
              <span className="ml-auto inline-flex items-center gap-1.5 tabular-nums">
                {ngCount > 0 && (
                  <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-(--sent-back)">
                    <VerdictSquare kind="ng" />
                    {ngCount > 1 && <span>{ngCount}</span>}
                  </span>
                )}
                {okCount > 0 && (
                  <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-done">
                    <VerdictSquare kind="ok" />
                    {okCount > 1 && <span>{okCount}</span>}
                  </span>
                )}
              </span>
            )}
          </span>
          {row.change && (
            <span className="mt-0.5 block truncate text-xs text-muted" title={row.change}>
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
  const root = useWorkspaceInfo(info => info.root);

  const history = useInfiniteQuery({
    queryKey: ["deliverables", root, id + "/history", task, filter],
    initialPageParam: 0,
    enabled: !!root,
    queryFn: ({ pageParam, signal }) => {
      const search = new URLSearchParams({ id, versions: "true", limit: "200" });
      if (filter === "verdict") search.set("only", "verdict");
      if (pageParam) search.set("before", String(pageParam));
      return api.request(commandRoute("deliverable/get") + "?" + search, historyPage, signal);
    },
    getNextPageParam: page => (page.length === 200 && page.at(-1)!.number > 1 ? page.at(-1)!.number : undefined),
  });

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
          ? "h-full overflow-y-auto border-r border-rule"
          : "border-b border-rule pb-2",
      )}
    >
      <div className="sticky top-0 z-1 flex items-center gap-1 border-b border-rule bg-lit px-2.5 py-2">
        <div role="group" aria-label={t("deliverable.history")} className="grid w-full grid-cols-[auto_minmax(0,1fr)] gap-0.5 rounded-sm border border-lit-line bg-bg p-0.5 text-xs">
          <button
            type="button"
            data-history-filter="all"
            aria-pressed={filter === "all"}
            onClick={() => { onFilterChange("all"); setOpenDay(undefined); setOpenHour(undefined); }}
            className={cn(
              "min-h-7 cursor-pointer rounded-[3px] px-3 whitespace-nowrap transition-colors narrow:min-h-9",
              filter === "all"
                ? "bg-[var(--inbox-tint,var(--hover))] font-semibold text-ink"
                : "font-medium text-muted hover:text-ink",
            )}
          >
            {t("deliverable.allVersions")}
          </button>
          <button
            type="button"
            data-history-filter="verdict"
            aria-pressed={filter === "verdict"}
            onClick={() => { onFilterChange("verdict"); setOpenDay(undefined); setOpenHour(undefined); }}
            className={cn(
              "min-h-7 cursor-pointer rounded-[3px] px-2 whitespace-nowrap transition-colors narrow:min-h-9",
              filter === "verdict"
                ? "bg-[var(--inbox-tint,var(--hover))] font-semibold text-ink"
                : "font-medium text-muted hover:text-ink",
            )}
          >
            {t("deliverable.verdictOnly")}
          </button>
        </div>
      </div>

      {history.error && <p className="px-3 py-2 text-xs text-error">{history.error.message}</p>}
      {!history.isPending && rows.length === 0 && (
        <p className="px-3 py-4 text-xs text-muted">{t("deliverable.checksEmpty")}</p>
      )}

      <div className="flex-1">
        {days.map(day => {
          const dayCounts = countVerdicts(day.rows);
          const dayExpanded = filter === "verdict" || activeDay === day.key;
          const useHours = filter === "all" && day.rows.length > HOUR_SPLIT_THRESHOLD;
          const hours = useHours ? groupDayByHour(day.key, day.rows) : [];
          const activeHour = openHour ?? hours.find(h => h.rows.some(r => r.number === selected))?.key ?? hours[0]?.key;

          return (
            <div key={day.key} className="border-b border-rule last:border-b-0">
              <button
                type="button"
                aria-expanded={dayExpanded}
                onClick={() => setOpenDay(dayExpanded ? "" : day.key)}
                className="flex min-h-10 w-full cursor-pointer items-center justify-between gap-2 px-2.5 text-left text-xs font-semibold text-ink hover:bg-hover narrow:min-h-11"
              >
                <span className="truncate">{formatCalendarDate(day.at, Date.now(), i18n.language)}</span>
                <span className="flex shrink-0 items-center gap-1.5 font-normal tabular-nums text-muted">
                  {dayCounts.ng > 0 && <span className="text-(--sent-back)">NG {dayCounts.ng}</span>}
                  {dayCounts.ok > 0 && <span className="text-done">OK {dayCounts.ok}</span>}
                  <span>{day.rows.at(-1)!.number}–{day.rows[0]!.number}</span>
                  <Icon name={dayExpanded ? "down" : "right"} className="size-3.5" />
                </span>
              </button>

              {dayExpanded && !useHours && (
                <ol className="m-0 list-none p-0 pb-1">
                  {day.rows.map(row => (
                    <VersionRow key={row.number} id={id} row={row} selected={selected === row.number} onSelect={onSelect} />
                  ))}
                </ol>
              )}

              {dayExpanded && useHours && (
                <div className="pb-1">
                  {hours.map(bucket => {
                    const hourExpanded = activeHour === bucket.key;
                    return (
                      <div key={bucket.key} className="border-t border-rule/60">
                        <button
                          type="button"
                          data-hour-bucket={bucket.hour}
                          aria-expanded={hourExpanded}
                          onClick={() => setOpenHour(hourExpanded ? "" : bucket.key)}
                          className="flex min-h-9 w-full cursor-pointer items-center justify-between gap-2 bg-bg/40 px-3 text-left text-xs text-soft hover:bg-hover narrow:min-h-11"
                        >
                          <span className="font-medium tabular-nums">
                            {t("deliverable.hourBucket", { hour: bucket.hour })}
                          </span>
                          <span className="flex shrink-0 items-center gap-1.5 tabular-nums text-muted">
                            {bucket.ng > 0 && <span className="text-(--sent-back)">NG {bucket.ng}</span>}
                            {bucket.ok > 0 && <span className="text-done">OK {bucket.ok}</span>}
                            <span>{bucket.rows.at(-1)!.number}–{bucket.rows[0]!.number}</span>
                            <Icon name={hourExpanded ? "down" : "right"} className="size-3" />
                          </span>
                        </button>
                        {hourExpanded && (
                          <ol className="m-0 list-none p-0">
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
          className="min-h-11 w-full justify-center rounded-none border-t border-rule text-xs"
          disabled={history.isFetchingNextPage}
          onClick={() => void history.fetchNextPage()}
        >
          {t("deliverable.older")}
        </Button>
      )}
    </aside>
  );
}
