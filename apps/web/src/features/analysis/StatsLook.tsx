import { memo, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Caret, DisclosureSummary } from "@/components/ui/caret";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { Tag } from "@/components/ui/tag";
import { checklistAddress, deliverableAddress } from "@/domain/viewer-target";
import { goBack, previousStep } from "@/lib/history";
import { useNarrow, useViewStore } from "@/state/view-store";
import type { StatsRecord, StatsRow, StatsView } from "./contract";
import { useStatsDetail, useStatsRecords, type StatsBy, type StatsDeliverableKind, type StatsRecordKind, type StatsSort } from "./data";
import { dayLabel, format, share } from "./format";
import {
  readAnalysis,
  sameSpan,
  sameStatsPlace,
  statsPlaceOf,
  withStatsPlace,
  type AnalysisPlace,
  type Span,
} from "./place";
import { StatsIndex } from "./StatsIndex";
import { StatsModels } from "./StatsModels";
import { StatsRecords } from "./StatsRecords";
import { useChoices } from "./parts";
import { StatsTrend } from "./StatsTrend";
import {
  formatStatsDecimal,
  formatStatsDuration,
  formatStatsTokens,
  statsVerdictShare,
  useStatsState,
} from "./stats-state";
import "./stats.css";

type Days = { from: string; to: string };

/**
 * Statistics look for Analysis (`look=stats`):
 * - Desktop: 3 columns — ranking list in `LeftColumn` via `ListPane`'s `alternate` slot, selected breakdown + ratio
 *   trend + source records in the center, and model & effort ranking on the right.
 * - Mobile (`narrow`): single-column drill-down (`index -> detail -> models`) persisted in URL state (`place.ts`) so
 *   browser Back steps back one screen at a time and reload restores the exact selection and step.
 */
export const StatsLook = memo(function StatsLook({
  project,
  place,
  span,
  days,
  zone,
  rankingPages,
  rankingLoading,
  rankingError,
  onRetryRanking,
  hasMoreRanking,
  loadingMoreRanking,
  onLoadMoreRanking,
  live = true,
}: {
  project: string | null;
  place: AnalysisPlace;
  span: Span;
  days: Days;
  zone: string;
  rankingPages: readonly StatsView[];
  rankingLoading: boolean;
  rankingError: unknown;
  onRetryRanking: () => void;
  hasMoreRanking: boolean;
  loadingMoreRanking: boolean;
  onLoadMoreRanking: () => void;
  live?: boolean;
}) {
  const { t } = useTranslation("analysis");
  const narrow = useNarrow();

  const stats = statsPlaceOf(place);
  const { by, kind, sort } = stats;
  const mobileView = stats.key ? stats.step : "index";

  const trendScope = useStatsState(state => state.trendScope);
  const recordsTab = useStatsState(state => state.recordsTab);
  const expandedRunKey = useStatsState(state => state.expandedRunKey);
  const setTrendScope = useStatsState(state => state.setTrendScope);
  const setRecordsTab = useStatsState(state => state.setRecordsTab);
  const toggleRun = useStatsState(state => state.toggleRun);
  const clearExpandedRun = useStatsState(state => state.clearExpandedRun);

  const firstPage = rankingPages[0] ?? null;
  const rows = useMemo(() => {
    const seen = new Set<string>();
    const out: StatsRow[] = [];
    for (const page of rankingPages) {
      for (const row of page.rows) {
        if (seen.has(row.key)) continue;
        seen.add(row.key);
        out.push(row);
      }
    }
    return out;
  }, [rankingPages]);

  // On desktop, default to the first row when no explicit key is in the URL; on mobile, stay unselected on the list
  // screen so the first row is never falsely highlighted before the user chooses one.
  const activeKey = useMemo(() => {
    if (narrow) return stats.key;
    if (stats.key && rows.some(row => row.key === stats.key)) return stats.key;
    return rows[0]?.key ?? null;
  }, [narrow, stats.key, rows]);

  const effectiveRecordsTab: StatsRecordKind = by !== "deliverable" && recordsTab === "versions"
    ? "verdicts"
    : recordsTab;

  const detailActive = live && !!activeKey && (!narrow || mobileView !== "index");
  const bucket = useChoices(state => state.bucket);
  const detailRead = useStatsDetail(project, span, bucket, by, kind, activeKey, detailActive);
  const recordsRead = useStatsRecords(project, span, by, kind, activeKey, effectiveRecordsTab, detailActive);
  const versionsForCreators = useStatsRecords(
    project,
    span,
    by,
    kind,
    activeKey,
    "versions",
    detailActive && by === "deliverable" && effectiveRecordsTab !== "versions",
  );

  const detailView = detailRead.data ?? null;
  const selectedRow = detailView?.detail?.row ?? rows.find(row => row.key === activeKey) ?? null;
  const models = detailView?.detail?.models ?? [];
  const distribution = detailView?.detail?.distribution ?? [];

  const recordsPages = recordsRead.data?.pages ?? [];
  const records = useMemo(() => recordsPages.flatMap(page => page.records), [recordsPages]);
  const recordsTotal = recordsPages[0]?.total ?? 0;

  const versionRecords = useMemo(() => {
    const source = effectiveRecordsTab === "versions"
      ? records
      : (versionsForCreators.data?.pages ?? []).flatMap(page => page.records);
    return source.filter((item): item is Extract<StatsRecord, { kind: "version" }> => item.kind === "version");
  }, [effectiveRecordsTab, records, versionsForCreators.data]);

  const updateStatsPlace = useCallback((patch: Parameters<typeof withStatsPlace>[1]) => {
    clearExpandedRun();
    useViewStore.getState().showAnalysis(withStatsPlace(place, patch));
  }, [clearExpandedRun, place]);

  const handleOpenCheck = useCallback((taskId: string, itemId: string, seq: number) => {
    useViewStore.getState().openTask(taskId, {
      reader: true,
      view: checklistAddress(taskId, itemId, seq),
    });
  }, []);

  const handleOpenDeliverable = useCallback((taskId: string, deliverableId: string, version?: number) => {
    useViewStore.getState().openTask(taskId, {
      reader: true,
      view: deliverableAddress(deliverableId, version ? { version } : undefined),
    });
  }, []);

  const handleOpenTask = useCallback((taskId: string) => {
    useViewStore.getState().openTask(taskId, { reader: true });
  }, []);

  const handleSelectRow = useCallback((key: string) => {
    updateStatsPlace({ key, step: narrow ? "detail" : "index" });
  }, [narrow, updateStatsPlace]);

  const handleByChange = useCallback((nextBy: StatsBy) => {
    setRecordsTab(nextBy === "deliverable" ? "versions" : "verdicts");
    updateStatsPlace({ by: nextBy, key: null, step: "index" });
  }, [setRecordsTab, updateStatsPlace]);

  const handleKindChange = useCallback((nextKind: StatsDeliverableKind) => {
    updateStatsPlace({ kind: nextKind, key: null, step: "index" });
  }, [updateStatsPlace]);

  const handleSortChange = useCallback((nextSort: StatsSort) => {
    updateStatsPlace({ sort: nextSort });
  }, [updateStatsPlace]);

  const handleMobileBack = useCallback((target: "index" | "detail") => {
    const targetPlace = target === "index"
      ? withStatsPlace(place, { key: null, step: "index" })
      : withStatsPlace(place, { key: stats.key, step: "detail" });
    const prev = previousStep();
    if (prev?.url) {
      try {
        const prevAnalysis = readAnalysis(new URL(prev.url).searchParams);
        if (
          prevAnalysis?.look === "stats"
          && sameSpan(prevAnalysis.span, place.span)
          && sameStatsPlace(statsPlaceOf(prevAnalysis), statsPlaceOf(targetPlace))
        ) {
          goBack();
          return;
        }
      } catch {
        // Fall through to explicit navigation when the previous entry URL cannot be parsed.
      }
    }
    clearExpandedRun();
    useViewStore.getState().showAnalysis(targetPlace);
  }, [clearExpandedRun, place, stats.key]);

  const units = useMemo(() => ({
    sec: t("stats.unit.sec"),
    min: t("stats.unit.min"),
    hr: t("stats.unit.hr"),
  }), [t]);

  const head = firstPage?.head ?? null;
  const allFirstDay = firstPage?.firstDay ?? head?.firstDay ?? null;
  const itemFirstDay = detailView?.firstDay ?? allFirstDay;
  const allTrend = firstPage?.trend ?? null;
  const itemTrend = detailView?.trend ?? null;
  const timeZone = head?.timeZone ?? "UTC";
  const today = head?.today ?? days.to;

  if (rankingError && rows.length === 0) {
    return <ReadFailure error={rankingError} retry={onRetryRanking} size="region" />;
  }

  const itemTitle = selectedRow
    ? (selectedRow.name ?? (by === "category" ? t("stats.noFolder") : selectedRow.key))
    : null;
  const verdictTotal = selectedRow ? selectedRow.ok + selectedRow.ng : 0;
  const ngShare = selectedRow ? statsVerdictShare(selectedRow.ok, selectedRow.ng) : null;
  const coverageStartsLater = !!itemFirstDay && itemFirstDay > days.from && itemFirstDay <= days.to;

  const missingNote = (known: number | null, missing: number) => {
    if (missing <= 0) return undefined;
    return known !== null
      ? t("stats.missingPlus", { count: missing })
      : t("stats.missingCount", { count: missing });
  };

  const detailSection = !selectedRow ? (
    <div className="stats-main">
      <StatsTrend
        itemTrend={null}
        allTrend={allTrend}
        itemLabel={null}
        scope="all"
        onScopeChange={setTrendScope}
        days={days}
        today={today}
        itemFirstDay={null}
        allFirstDay={allFirstDay}
        hasItem={false}
      />
      <p className="m-0 text-sm text-soft">{t("stats.emptyDetail")}</p>
    </div>
  ) : (
    <div className="stats-main" data-stats-detail={selectedRow.key}>
      {/* Item header */}
      <header className="flex min-w-0 flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="m-0 min-w-0 text-heading font-semibold text-ink [overflow-wrap:anywhere]">
            {itemTitle}
          </h2>
          {by === "check" && selectedRow.check && (
            <Tag className="tabular-nums">{selectedRow.check}</Tag>
          )}
          {by === "deliverable" && selectedRow.deliverable && (
            <Tag className="tabular-nums">{selectedRow.deliverable}</Tag>
          )}
          {by === "deliverable" && selectedRow.evidence && (
            <Tag>{t("stats.kind.evidence")}</Tag>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
          {selectedRow.path && selectedRow.path !== itemTitle && (
            <span className="min-w-0 truncate text-soft" title={selectedRow.path}>{selectedRow.path}</span>
          )}
          {selectedRow.catalog && (
            <button
              type="button"
              onClick={() => handleOpenTask(selectedRow.catalog!)}
              className="inline-flex items-center gap-0.5 rounded-sm px-1 py-0.5 text-xs text-muted hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-ink"
            >
              <span>{t("stats.openCatalog", { task: selectedRow.catalog })}</span>
              <Icon name="right" className="size-3 text-soft" />
            </button>
          )}
          {selectedRow.task && (
            <button
              type="button"
              onClick={() => handleOpenTask(selectedRow.task!)}
              className="inline-flex items-center gap-0.5 rounded-sm px-1 py-0.5 text-xs text-muted hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-ink"
            >
              <span>{t("stats.openTask", { task: selectedRow.task })}</span>
              <Icon name="right" className="size-3 text-soft" />
            </button>
          )}
          {by === "deliverable" && selectedRow.deliverable && selectedRow.task && (
            <button
              type="button"
              onClick={() => handleOpenDeliverable(selectedRow.task!, selectedRow.deliverable!)}
              className="inline-flex items-center gap-0.5 rounded-sm px-1 py-0.5 text-xs font-medium text-ink hover:bg-hover focus-visible:outline-2 focus-visible:outline-ink"
            >
              <span>{t("stats.openDeliverable")}</span>
              <Icon name="right" className="size-3 text-soft" />
            </button>
          )}
        </div>

        {(coverageStartsLater || selectedRow.small) && (
          <div className="mt-1 flex flex-col gap-1 rounded-md border border-rule bg-well px-3 py-2 text-xs text-muted">
            {coverageStartsLater && itemFirstDay && (
              <p className="m-0">{t("stats.coverageNotice", { date: dayLabel(itemFirstDay) })}</p>
            )}
            {selectedRow.small && (
              <p className="m-0">
                {selectedRow.firstOk.reached > 0
                  ? t("stats.smallNoticeCount", { count: selectedRow.firstOk.reached })
                  : t("stats.smallNoticeNone")}
              </p>
            )}
          </div>
        )}
      </header>

      {/* Hero metrics */}
      <section aria-label={t("stats.summaryLabel")} className="flex min-w-0 flex-col gap-3">
        <div className="stats-hero-grid">
          {by === "deliverable" ? (
            <>
              <MetricFigure
                label={t("stats.metric.versions")}
                value={t("stats.versionsShort", { count: selectedRow.versions })}
              />
              <MetricFigure
                label={t("stats.metric.changes")}
                value={selectedRow.changes === null
                  ? t("stats.noComparisonShort")
                  : t("stats.changesShort", { count: selectedRow.changes })}
                note={selectedRow.pathOnly > 0 ? t("stats.pathOnlyShort", { count: selectedRow.pathOnly }) : undefined}
              />
              <MetricFigure
                label={t("stats.metric.verdicts")}
                value={`${t("stats.ok")} ${selectedRow.ok} · ${t("stats.ng")} ${selectedRow.ng}`}
                note={ngShare !== null ? t("stats.trend.ngRateShort", { value: share(ngShare) }) : t("stats.fewVerdictsNoRate")}
              />
            </>
          ) : (
            <>
              <MetricFigure
                label={t("stats.metric.verdicts")}
                value={format("times", verdictTotal)}
                note={`${t("stats.ok")} ${selectedRow.ok} · ${t("stats.ng")} ${selectedRow.ng}`}
              />
              <MetricFigure
                label={t("stats.metric.ngRate")}
                value={ngShare !== null ? share(ngShare) : "—"}
                note={ngShare === null ? t("stats.fewVerdictsNoRate") : undefined}
              />
              <MetricFigure
                label={t("stats.metric.tasks")}
                value={format("tasks", selectedRow.tasks)}
                note={selectedRow.linked > 0 ? t("stats.linkedCount", { count: selectedRow.linked }) : undefined}
              />
            </>
          )}
        </div>

        {ngShare !== null && (
          <div className="stats-ratio-bar" aria-hidden="true">
            {selectedRow.ok > 0 && <i className="stats-ratio-ok" style={{ flex: selectedRow.ok }} />}
            {selectedRow.ng > 0 && <i className="stats-ratio-ng" style={{ flex: selectedRow.ng }} />}
          </div>
        )}

        <div className="stats-metrics-grid">
          <MetricCompact
            label={t("stats.metric.runMs")}
            value={formatStatsDuration(selectedRow.runMs, units)}
            note={missingNote(selectedRow.runMs, selectedRow.missingRunMs)}
          />
          <MetricCompact
            label={t("stats.metric.tokens")}
            value={formatStatsTokens(selectedRow.tokens)}
            note={missingNote(selectedRow.tokens, selectedRow.missingTokens)}
          />
          <MetricCompact
            label={t("stats.cost.label")}
            value={t("stats.cost.unregistered")}
          />
        </div>
      </section>

      {/* Ratio trend chart */}
      <StatsTrend
        itemTrend={itemTrend}
        allTrend={allTrend}
        itemLabel={itemTitle}
        scope={trendScope}
        onScopeChange={setTrendScope}
        days={days}
        today={today}
        itemFirstDay={itemFirstDay}
        allFirstDay={allFirstDay}
        hasItem={true}
      />

      {/* Until first OK */}
      <section aria-labelledby="stats-firstok-heading" className="min-w-0 border-t border-rule pt-4">
        <div className="mb-2.5 flex flex-wrap items-baseline justify-between gap-2">
          <h3 id="stats-firstok-heading" className="m-0 text-sm font-semibold text-ink">
            {t("stats.firstOk.title")}
          </h3>
          <span className="text-xs text-soft tabular-nums">
            {t("stats.firstOk.reached", {
              reached: selectedRow.firstOk.reached,
              eligible: selectedRow.firstOk.eligible,
            })}
            {selectedRow.firstOk.switched > 0 && (
              <> · {t("stats.firstOk.switched", { count: selectedRow.firstOk.switched })}</>
            )}
          </span>
        </div>

        <div className="stats-metrics-grid border-t-0 pt-0" data-cols="4">
          <MetricCompact
            label={t("stats.firstOk.attempts")}
            value={selectedRow.firstOk.attempts !== null
              ? t("stats.attemptsShort", { value: formatStatsDecimal(selectedRow.firstOk.attempts) })
              : "—"}
          />
          <MetricCompact
            label={t("stats.firstOk.retries")}
            value={selectedRow.firstOk.retries !== null
              ? t("stats.retriesShort", { value: formatStatsDecimal(selectedRow.firstOk.retries) })
              : "—"}
          />
          <MetricCompact
            label={t("stats.firstOk.runMs")}
            value={formatStatsDuration(selectedRow.firstOk.runMs, units)}
            note={selectedRow.firstOk.missingRunMs > 0 ? t("stats.missingCount", { count: selectedRow.firstOk.missingRunMs }) : undefined}
          />
          <MetricCompact
            label={t("stats.firstOk.tokens")}
            value={formatStatsTokens(selectedRow.firstOk.tokens)}
            note={selectedRow.firstOk.missingTokens > 0 ? t("stats.missingCount", { count: selectedRow.firstOk.missingTokens }) : undefined}
          />
        </div>

        {by !== "deliverable" && distribution.length > 0 && (
          <div className="mt-4">
            <h4 className="m-0 mb-2 text-xs font-medium text-muted">
              {t("stats.distribution.title")}
            </h4>
            <DistributionBars distribution={distribution} />
          </div>
        )}
      </section>

      {/* Source records */}
      <StatsRecords
        by={by}
        deliverableId={selectedRow.deliverable}
        tab={effectiveRecordsTab}
        records={records}
        total={recordsTotal}
        timeZone={timeZone}
        loading={recordsRead.isPending}
        hasMore={!!recordsRead.hasNextPage}
        loadingMore={recordsRead.isFetchingNextPage}
        expandedRunKey={expandedRunKey}
        onTabChange={setRecordsTab}
        onToggleRun={toggleRun}
        onOpenCheck={handleOpenCheck}
        onOpenDeliverable={handleOpenDeliverable}
        onOpenTask={handleOpenTask}
        onLoadMore={() => void recordsRead.fetchNextPage()}
      />

      {/* Counting notes */}
      <details className="group border-t border-rule pt-3 text-xs text-soft">
        <DisclosureSummary className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-muted hover:text-ink">
          <Caret className="size-3" />
          <span>{t("stats.method.title")}</span>
        </DisclosureSummary>
        <ul className="mt-2 mb-0 flex flex-col gap-1 ps-5 text-xs text-soft">
          <li>{t("stats.method.firstOk")}</li>
          <li>{t("stats.method.lowSample")}</li>
          <li>{t("stats.method.missing")}</li>
          <li>{t("stats.method.period", { zone })}</li>
        </ul>
      </details>
    </div>
  );

  const modelsNode = (
    <StatsModels
      by={by}
      models={models}
      deliverableId={selectedRow?.deliverable ?? null}
      versionRecords={versionRecords}
      onOpenDeliverable={handleOpenDeliverable}
    />
  );

  if (narrow) {
    return (
      <div className="stats-shell" data-stats-look="narrow">
        {mobileView === "index" && (
          <div className="flex min-w-0 flex-col gap-4">
            <div className="-mx-3">
              <StatsIndex
                by={by}
                kind={kind}
                sort={sort}
                rows={rows}
                total={firstPage?.total ?? rows.length}
                selectedKey={stats.key}
                loading={rankingLoading}
                hasMore={hasMoreRanking}
                loadingMore={loadingMoreRanking}
                onByChange={handleByChange}
                onKindChange={handleKindChange}
                onSortChange={handleSortChange}
                onSelect={handleSelectRow}
                onLoadMore={onLoadMoreRanking}
              />
            </div>
            {allTrend?.points.some(point => point.ok + point.ng > 0) && (
              <div className="border-t border-rule pt-4">
                <StatsTrend
                  itemTrend={null}
                  allTrend={allTrend}
                  itemLabel={null}
                  scope="all"
                  onScopeChange={setTrendScope}
                  days={days}
                  today={today}
                  itemFirstDay={null}
                  allFirstDay={allFirstDay}
                  hasItem={false}
                />
              </div>
            )}
          </div>
        )}

        {mobileView === "detail" && (
          <div className="flex min-w-0 flex-col gap-4">
            <div className="flex items-center justify-between gap-2 border-b border-rule pb-2">
              <Button variant="quiet" onClick={() => handleMobileBack("index")} className="h-7 gap-1 px-2 text-xs">
                <Icon name="left" className="size-3.5" />
                <span>{t("stats.mobile.backToList")}</span>
              </Button>
              {selectedRow && (
                <Button
                  variant="quiet"
                  onClick={() => updateStatsPlace({ key: stats.key, step: "models" })}
                  className="h-7 gap-1 px-2 text-xs"
                >
                  <span>{t("stats.models.title")}</span>
                  <Icon name="right" className="size-3.5" />
                </Button>
              )}
            </div>
            {detailSection}
          </div>
        )}

        {mobileView === "models" && (
          <div className="flex min-w-0 flex-col gap-4">
            <div className="flex items-center justify-between gap-2 border-b border-rule pb-2">
              <Button variant="quiet" onClick={() => handleMobileBack("detail")} className="h-7 gap-1 px-2 text-xs">
                <Icon name="left" className="size-3.5" />
                <span>{t("stats.mobile.backToDetail")}</span>
              </Button>
              <span className="truncate text-xs text-soft">{itemTitle}</span>
            </div>
            {modelsNode}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="stats-shell" data-stats-look="desktop">
      <div className="stats-columns">
        {detailSection}
        {selectedRow && (
          <aside className="stats-aside" aria-label={t("stats.models.title")}>
            {modelsNode}
          </aside>
        )}
      </div>
    </div>
  );
});

function MetricFigure({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="min-w-0">
      <div className="text-xs text-muted">{label}</div>
      <div className="mt-0.5 text-heading font-semibold text-ink tabular-nums">{value}</div>
      {note && <div className="mt-0.5 text-xs text-soft tabular-nums">{note}</div>}
    </div>
  );
}

function MetricCompact({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="min-w-0">
      <div className="text-xs text-muted">{label}</div>
      <div className="mt-0.5 text-sm font-semibold text-ink tabular-nums">{value}</div>
      {note && <div className="text-xs text-soft tabular-nums">{note}</div>}
    </div>
  );
}

function DistributionBars({ distribution }: { distribution: readonly { attempts: number; items: number }[] }) {
  const { t } = useTranslation("analysis");
  const maxItems = Math.max(1, ...distribution.map(entry => entry.items));
  return (
    <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
      {distribution.map((entry) => {
        const unreached = entry.attempts === 0;
        const pct = Math.max(4, Math.round((entry.items / maxItems) * 100));
        return (
          <li key={entry.attempts} className="grid grid-cols-[6rem_minmax(0,1fr)_3.5rem] items-center gap-2 text-xs">
            <span className="truncate text-muted">
              {unreached ? t("stats.unreached") : t("stats.distribution.attempt", { count: entry.attempts })}
            </span>
            <div className="stats-dist-track" aria-hidden="true">
              <div
                className="stats-dist-fill"
                data-unreached={unreached ? "true" : undefined}
                style={{ width: `${pct}%` }}
              />
            </div>
            <span className="text-end font-medium text-ink tabular-nums">
              {t("stats.itemsShort", { count: entry.items })}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
