import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Caret, DisclosureSummary } from "@/components/ui/caret";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { Tag } from "@/components/ui/tag";
import { checklistAddress, deliverableAddress } from "@/domain/viewer-target";
import { useNarrow, useViewStore } from "@/state/view-store";
import type { StatsRecord, StatsRow, StatsView } from "./contract";
import { useStatsDetail, useStatsRecords, type StatsBy, type StatsDeliverableKind, type StatsRecordKind, type StatsSort } from "./data";
import { dateLabel, format, share } from "./format";
import type { Span } from "./place";
import { StatsIndex } from "./StatsIndex";
import { StatsModels } from "./StatsModels";
import { StatsRecords } from "./StatsRecords";
import { StatsTrend } from "./StatsTrend";
import {
  formatStatsDecimal,
  formatStatsDuration,
  formatStatsTokens,
  STATS_LOW_SAMPLE,
  useStatsState,
} from "./stats-state";
import "./stats.css";

type Days = { from: string; to: string };

/**
 * Statistics look for Analysis (`look=stats`):
 * - Desktop: 3 columns — ranking list portaled into LeftColumn `#stats-index`, selected breakdown + daily ratio trend
 *   + source records in the center, and model & effort ranking on the right.
 * - Mobile (`narrow`): single-column drill-down (ranking -> breakdown -> models) with zero modals.
 */
export const StatsLook = memo(function StatsLook({
  project,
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

  const by = useStatsState(state => state.by);
  const kind = useStatsState(state => state.kind);
  const sort = useStatsState(state => state.sort);
  const selectedKey = useStatsState(state => state.selectedKey);
  const trendScope = useStatsState(state => state.trendScope);
  const recordsTab = useStatsState(state => state.recordsTab);
  const mobileView = useStatsState(state => state.mobileView);
  const expandedRunKey = useStatsState(state => state.expandedRunKey);
  const setBy = useStatsState(state => state.setBy);
  const setKind = useStatsState(state => state.setKind);
  const setSort = useStatsState(state => state.setSort);
  const selectRow = useStatsState(state => state.selectRow);
  const setTrendScope = useStatsState(state => state.setTrendScope);
  const setRecordsTab = useStatsState(state => state.setRecordsTab);
  const setMobileView = useStatsState(state => state.setMobileView);
  const toggleRun = useStatsState(state => state.toggleRun);

  const [portalHost, setPortalHost] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (narrow || !live) {
      setPortalHost(null);
      return;
    }
    setPortalHost(document.getElementById("stats-index"));
  }, [narrow, live]);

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

  const activeKey = useMemo(() => {
    if (selectedKey && rows.some(row => row.key === selectedKey)) return selectedKey;
    return rows[0]?.key ?? null;
  }, [selectedKey, rows]);

  useEffect(() => {
    if (selectedKey && rows.length > 0 && !rows.some(row => row.key === selectedKey)) {
      selectRow(rows[0]?.key ?? null, false);
    }
  }, [rows, selectedKey, selectRow]);

  const effectiveRecordsTab: StatsRecordKind = by !== "deliverable" && recordsTab === "versions"
    ? "verdicts"
    : recordsTab;

  const detailRead = useStatsDetail(project, span, by, kind, activeKey, live && !!activeKey);
  const recordsRead = useStatsRecords(project, span, by, kind, activeKey, effectiveRecordsTab, live && !!activeKey);
  const versionsForCreators = useStatsRecords(
    project,
    span,
    by,
    kind,
    activeKey,
    "versions",
    live && by === "deliverable" && !!activeKey && effectiveRecordsTab !== "versions",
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
    selectRow(key, narrow);
  }, [selectRow, narrow]);

  const handleByChange = useCallback((nextBy: StatsBy) => {
    setBy(nextBy);
    if (nextBy === "deliverable") setRecordsTab("versions");
    else setRecordsTab("verdicts");
  }, [setBy, setRecordsTab]);

  const handleKindChange = useCallback((nextKind: StatsDeliverableKind) => {
    setKind(nextKind);
  }, [setKind]);

  const handleSortChange = useCallback((nextSort: StatsSort) => {
    setSort(nextSort);
  }, [setSort]);

  const units = useMemo(() => ({
    sec: t("stats.unit.sec"),
    min: t("stats.unit.min"),
    hr: t("stats.unit.hr"),
  }), [t]);

  const indexNode = (
    <StatsIndex
      by={by}
      kind={kind}
      sort={sort}
      rows={rows}
      total={firstPage?.total ?? rows.length}
      selectedKey={activeKey}
      loading={rankingLoading}
      hasMore={hasMoreRanking}
      loadingMore={loadingMoreRanking}
      onByChange={handleByChange}
      onKindChange={handleKindChange}
      onSortChange={handleSortChange}
      onSelect={handleSelectRow}
      onLoadMore={onLoadMoreRanking}
    />
  );

  const head = firstPage?.head ?? null;
  const allFirstDay = firstPage?.firstDay ?? head?.firstDay ?? null;
  const itemFirstDay = detailView?.firstDay ?? allFirstDay;
  const allTrend = firstPage?.trend ?? [];
  const itemTrend = detailView?.trend ?? [];
  const timeZone = head?.timeZone ?? "UTC";
  const today = head?.today ?? days.to;

  if (rankingError && rows.length === 0) {
    return <ReadFailure error={rankingError} retry={onRetryRanking} size="region" />;
  }

  const itemTitle = selectedRow
    ? (selectedRow.name ?? (by === "category" ? t("stats.noFolder") : selectedRow.key))
    : null;
  const verdictTotal = selectedRow ? selectedRow.ok + selectedRow.ng : 0;
  const showVerdictRatio = verdictTotal >= STATS_LOW_SAMPLE;
  const coverageStartsLater = !!itemFirstDay && itemFirstDay > days.from && itemFirstDay <= days.to;

  const detailSection = !selectedRow ? (
    <div className="stats-main">
      <StatsTrend
        itemTrend={[]}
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
              <p className="m-0">{t("stats.coverageNotice", { date: dateLabel(itemFirstDay) })}</p>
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
                note={showVerdictRatio ? t("stats.trend.ngRateShort", { value: share(selectedRow.ng / verdictTotal) }) : t("stats.fewVerdictsNoRate")}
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
                value={showVerdictRatio ? share(selectedRow.ng / verdictTotal) : "—"}
                note={!showVerdictRatio ? t("stats.fewVerdictsNoRate") : undefined}
              />
              <MetricFigure
                label={t("stats.metric.tasks")}
                value={format("tasks", selectedRow.tasks)}
                note={selectedRow.linked > 0 ? t("stats.linkedCount", { count: selectedRow.linked }) : undefined}
              />
            </>
          )}
        </div>

        {showVerdictRatio && (
          <div className="stats-ratio-bar" aria-hidden="true">
            {selectedRow.ok > 0 && <i className="stats-ratio-ok" style={{ flex: selectedRow.ok }} />}
            {selectedRow.ng > 0 && <i className="stats-ratio-ng" style={{ flex: selectedRow.ng }} />}
          </div>
        )}

        <div className="stats-metrics-grid">
          <MetricCompact
            label={t("stats.metric.runMs")}
            value={formatStatsDuration(selectedRow.runMs, units)}
            note={selectedRow.missingRunMs > 0 ? t("stats.missingCount", { count: selectedRow.missingRunMs }) : undefined}
          />
          <MetricCompact
            label={t("stats.metric.tokens")}
            value={formatStatsTokens(selectedRow.tokens)}
            note={selectedRow.missingTokens > 0 ? t("stats.missingCount", { count: selectedRow.missingTokens }) : undefined}
          />
          <MetricCompact
            label={t("stats.cost.label")}
            value={t("stats.cost.unregistered")}
          />
        </div>
      </section>

      {/* Daily ratio trend chart */}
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
            {selectedRow.firstOk.reached > 0 && selectedRow.firstOk.reached < STATS_LOW_SAMPLE && (
              <> · {t("stats.fewOkOnly", { count: selectedRow.firstOk.reached })}</>
            )}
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
            <div className="-mx-3">{indexNode}</div>
            {allTrend.length > 0 && (
              <div className="border-t border-rule pt-4">
                <StatsTrend
                  itemTrend={[]}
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
              <Button variant="quiet" onClick={() => setMobileView("index")} className="h-7 gap-1 px-2 text-xs">
                <Icon name="left" className="size-3.5" />
                <span>{t("stats.mobile.backToList")}</span>
              </Button>
              {selectedRow && (
                <Button variant="quiet" onClick={() => setMobileView("models")} className="h-7 gap-1 px-2 text-xs">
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
              <Button variant="quiet" onClick={() => setMobileView("detail")} className="h-7 gap-1 px-2 text-xs">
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
      {portalHost ? createPortal(indexNode, portalHost) : null}
      <div className="stats-columns">
        {!portalHost && (
          <div className="mb-4 rounded-md border border-rule bg-lit">{indexNode}</div>
        )}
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
