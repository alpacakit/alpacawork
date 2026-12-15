import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Seg } from "@/components/ui/tabs";
import { Tag } from "@/components/ui/tag";
import type { StatsRow } from "./contract";
import type { StatsBy, StatsDeliverableKind, StatsSort } from "./data";
import { format, share } from "./format";
import {
  formatStatsDecimal,
  formatStatsDuration,
  formatStatsTokens,
  partitionRankingRows,
  statsVerdictShare,
} from "./stats-state";

/**
 * Ranking list for the Statistics look (shown in `LeftColumn` via `ListPane`'s `alternate` slot on desktop and inline
 * on mobile). Supports check / category / deliverable modes, deliverable kind filter, sort selector, low-sample
 * divider on retry sort, and pagination.
 */
export function StatsIndex({
  by,
  kind,
  sort,
  rows,
  total,
  selectedKey,
  loading,
  hasMore,
  loadingMore,
  onByChange,
  onKindChange,
  onSortChange,
  onSelect,
  onLoadMore,
}: {
  by: StatsBy;
  kind: StatsDeliverableKind;
  sort: StatsSort;
  rows: readonly StatsRow[];
  total: number;
  selectedKey: string | null;
  loading: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  onByChange: (by: StatsBy) => void;
  onKindChange: (kind: StatsDeliverableKind) => void;
  onSortChange: (sort: StatsSort) => void;
  onSelect: (key: string) => void;
  onLoadMore: () => void;
}) {
  const { t } = useTranslation("analysis");
  const units = useMemo(() => ({
    sec: t("stats.unit.sec"),
    min: t("stats.unit.min"),
    hr: t("stats.unit.hr"),
  }), [t]);

  const { main, small } = useMemo(() => partitionRankingRows(rows, sort), [rows, sort]);

  const sortOptions: { value: StatsSort; label: string }[] = by === "deliverable"
    ? [
      { value: "count", label: t("stats.sort.versions") },
      { value: "retries", label: t("stats.sort.retries") },
      { value: "changes", label: t("stats.sort.changes") },
      { value: "runMs", label: t("stats.sort.runMs") },
      { value: "tokens", label: t("stats.sort.tokens") },
    ]
    : [
      { value: "count", label: t("stats.sort.count") },
      { value: "tasks", label: t("stats.sort.tasks") },
      { value: "retries", label: t("stats.sort.retries") },
      { value: "runMs", label: t("stats.sort.runMs") },
      { value: "tokens", label: t("stats.sort.tokens") },
    ];

  const renderRow = (row: StatsRow, muted: boolean) => {
    const active = selectedKey !== null && row.key === selectedKey;
    const ngShare = statsVerdictShare(row.ok, row.ng);
    const title = row.name ?? (by === "category" ? t("stats.noFolder") : row.key);
    const idChip = by === "check" ? row.check : by === "deliverable" ? row.deliverable : null;
    const leadMetric = (() => {
      switch (sort) {
        case "tasks":
          return format("tasks", row.tasks);
        case "runMs":
          return formatStatsDuration(row.runMs, units);
        case "tokens":
          return formatStatsTokens(row.tokens);
        case "retries":
          return row.firstOk.retries !== null
            ? t("stats.retriesShort", { value: formatStatsDecimal(row.firstOk.retries) })
            : "—";
        case "changes":
          return row.changes === null
            ? t("stats.noComparisonShort")
            : t("stats.changesShort", { count: row.changes });
        case "count":
        default:
          return by === "deliverable"
            ? t("stats.versionsShort", { count: row.versions })
            : format("times", row.ok + row.ng);
      }
    })();
    const sortMissing = sort === "runMs" ? row.missingRunMs : sort === "tokens" ? row.missingTokens : 0;

    return (
      <li key={row.key}>
        <button
          type="button"
          className="stats-index-row"
          aria-current={active ? "true" : undefined}
          data-stats-row={row.key}
          data-small={muted || row.small ? "true" : undefined}
          onClick={() => onSelect(row.key)}
        >
          <div className="flex min-w-0 items-baseline justify-between gap-2">
            <span className="min-w-0 truncate text-sm font-medium text-ink" title={title}>
              {title}
            </span>
            <span className="flex-none text-xs font-semibold text-ink tabular-nums">
              {leadMetric}
            </span>
          </div>

          {by === "deliverable" && row.path && (
            <div className="truncate text-xs text-soft" title={row.path}>
              {row.path}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted tabular-nums">
            {idChip && <span className="text-soft">{idChip}</span>}
            {by === "deliverable" && row.evidence && (
              <Tag className="px-1.5 py-0 text-xs">{t("stats.kind.evidence")}</Tag>
            )}
            {by === "deliverable" && row.task && (
              <span className="text-soft">{row.task}</span>
            )}
            <span>
              {t("stats.ok")} {row.ok} · {t("stats.ng")} {row.ng}
              {ngShare !== null && ` (${share(ngShare)})`}
            </span>
            {by !== "deliverable" && (
              <span className="text-soft">{t("stats.taskCount", { count: row.tasks })}</span>
            )}
            {by === "deliverable" && row.changes !== null && (
              <span className="text-soft">
                {t("stats.changesShort", { count: row.changes })}
                {row.pathOnly > 0 && ` · ${t("stats.pathOnlyShort", { count: row.pathOnly })}`}
              </span>
            )}
            {sortMissing > 0 && (
              <span className="text-soft">{t("stats.missingCount", { count: sortMissing })}</span>
            )}
          </div>

          {ngShare !== null && (
            <div className="stats-ratio-bar mt-0.5" data-thin="true" aria-hidden="true">
              {row.ok > 0 && <i className="stats-ratio-ok" style={{ flex: row.ok }} />}
              {row.ng > 0 && <i className="stats-ratio-ng" style={{ flex: row.ng }} />}
            </div>
          )}
        </button>
      </li>
    );
  };

  return (
    <div className="stats-index" data-stats-index="">
      <div className="stats-index-controls">
        <Seg
          label={t("stats.by.label")}
          value={by}
          onChange={(value) => onByChange(value as StatsBy)}
          items={[
            ["check", t("stats.by.check")],
            ["category", t("stats.by.category")],
            ["deliverable", t("stats.by.deliverable")],
          ]}
        />

        {by === "deliverable" && (
          <Seg
            label={t("stats.kind.label")}
            value={kind}
            onChange={(value) => onKindChange(value as StatsDeliverableKind)}
            items={[
              ["task", t("stats.kind.task")],
              ["evidence", t("stats.kind.evidence")],
              ["all", t("stats.kind.all")],
            ]}
          />
        )}

        <div className="flex items-center justify-between gap-2">
          <label className="flex min-w-0 items-center gap-1.5 text-xs text-muted">
            <span className="flex-none">{t("stats.sort.label")}</span>
            <select
              aria-label={t("stats.sort.label")}
              className="stats-select"
              value={by !== "deliverable" && sort === "changes" ? "count" : sort}
              onChange={(event) => onSortChange(event.target.value as StatsSort)}
            >
              {sortOptions.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </label>
          <span className="flex-none text-xs text-soft tabular-nums">
            {t("stats.totalRows", { count: total })}
          </span>
        </div>
      </div>

      {loading && rows.length === 0 ? (
        <div className="px-3 py-6 text-xs text-soft">{t("stats.loading")}</div>
      ) : rows.length === 0 ? (
        <div className="px-3 py-6 text-xs text-soft">{t("stats.emptyRanking")}</div>
      ) : (
        <ol className="stats-index-list">
          {main.map((row) => renderRow(row, false))}
          {small.length > 0 && (
            <>
              <li
                role="presentation"
                className="mt-2 border-t border-rule px-2 pt-2.5 pb-1 text-xs font-medium text-soft"
              >
                {t("stats.smallGroupHeading")}
              </li>
              {small.map((row) => renderRow(row, true))}
            </>
          )}
          {hasMore && (
            <li className="pt-2">
              <Button
                variant="quiet"
                className="h-7 w-full text-xs"
                disabled={loadingMore}
                onClick={onLoadMore}
              >
                {loadingMore ? t("stats.loading") : t("stats.loadMore")}
              </Button>
            </li>
          )}
        </ol>
      )}
    </div>
  );
}
