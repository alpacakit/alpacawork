import { memo, useCallback, useMemo } from "react";
import { useViewStore } from "@/state/view-store";
import type { StatsRow } from "./contract";
import { useStatsRanking, type StatsBy, type StatsDeliverableKind, type StatsSort } from "./data";
import { useChoices } from "./parts";
import { DEFAULT_SPAN, statsPlaceOf, withStatsPlace } from "./place";
import { StatsIndex } from "./StatsIndex";
import { useStatsState } from "./stats-state";
import "./stats.css";

/**
 * Left-column ranking pane rendered through `ListPane`'s `alternate` slot whenever `look=stats` is active on desktop.
 * Shares the same URL state (`AnalysisPlace.stats`) and React Query cache as `StatsLook`, without portals or DOM IDs.
 */
export const StatsIndexPane = memo(function StatsIndexPane() {
  const project = useViewStore(state => state.project);
  const place = useViewStore(state => state.analysis);
  const stats = statsPlaceOf(place);
  const span = place?.span ?? DEFAULT_SPAN;
  const active = place?.look === "stats";

  const bucket = useChoices(state => state.bucket);
  const ranking = useStatsRanking(project, span, bucket, stats.by, stats.kind, stats.sort, active);
  const pages = ranking.data?.pages ?? [];
  const rows = useMemo(() => {
    const seen = new Set<string>();
    const out: StatsRow[] = [];
    for (const page of pages) {
      for (const row of page.rows) {
        if (seen.has(row.key)) continue;
        seen.add(row.key);
        out.push(row);
      }
    }
    return out;
  }, [pages]);

  const activeKey = useMemo(() => {
    if (stats.key && rows.some(row => row.key === stats.key)) return stats.key;
    return rows[0]?.key ?? null;
  }, [stats.key, rows]);

  const updatePlace = useCallback((patch: Parameters<typeof withStatsPlace>[1]) => {
    const current = useViewStore.getState().analysis;
    if (!current || current.look !== "stats") return;
    useStatsState.getState().clearExpandedRun();
    useViewStore.getState().showAnalysis(withStatsPlace(current, patch));
  }, []);

  const handleByChange = useCallback((nextBy: StatsBy) => {
    useStatsState.getState().setRecordsTab(nextBy === "deliverable" ? "versions" : "verdicts");
    updatePlace({ by: nextBy, key: null, step: "index" });
  }, [updatePlace]);

  const handleKindChange = useCallback((nextKind: StatsDeliverableKind) => {
    updatePlace({ kind: nextKind, key: null, step: "index" });
  }, [updatePlace]);

  const handleSortChange = useCallback((nextSort: StatsSort) => {
    updatePlace({ sort: nextSort });
  }, [updatePlace]);

  const handleSelect = useCallback((key: string) => {
    if (key === activeKey && stats.key === null) return;
    updatePlace({ key, step: "index" });
  }, [activeKey, stats.key, updatePlace]);

  return (
    <div data-inbox-pane className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <StatsIndex
        by={stats.by}
        kind={stats.kind}
        sort={stats.sort}
        rows={rows}
        total={pages[0]?.total ?? rows.length}
        selectedKey={activeKey}
        loading={ranking.isPending}
        hasMore={!!ranking.hasNextPage}
        loadingMore={ranking.isFetchingNextPage}
        onByChange={handleByChange}
        onKindChange={handleKindChange}
        onSortChange={handleSortChange}
        onSelect={handleSelect}
        onLoadMore={() => void ranking.fetchNextPage()}
      />
    </div>
  );
});
