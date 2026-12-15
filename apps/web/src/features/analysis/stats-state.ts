import { create } from "zustand";
import type { StatsDay, StatsRow } from "./contract";
import type { StatsBy, StatsDeliverableKind, StatsRecordKind, StatsSort } from "./data";
import { addDays, daysBetween, decimalText, format, numberText } from "./format";

/** Fewer than five verdicts or first-OK items is treated as low-sample (matches contract `row.small`). */
export const STATS_LOW_SAMPLE = 5;

export type StatsTrendScope = "item" | "all";
export type StatsMobileView = "index" | "detail" | "models";

type StatsUiState = {
  by: StatsBy;
  kind: StatsDeliverableKind;
  sort: StatsSort;
  selectedKey: string | null;
  trendScope: StatsTrendScope;
  recordsTab: StatsRecordKind;
  mobileView: StatsMobileView;
  expandedRunKey: string | null;
  setBy: (by: StatsBy) => void;
  setKind: (kind: StatsDeliverableKind) => void;
  setSort: (sort: StatsSort) => void;
  selectRow: (key: string | null, openDetailOnMobile?: boolean) => void;
  setTrendScope: (scope: StatsTrendScope) => void;
  setRecordsTab: (tab: StatsRecordKind) => void;
  setMobileView: (view: StatsMobileView) => void;
  toggleRun: (runKey: string) => void;
};

export const useStatsState = create<StatsUiState>((set) => ({
  by: "check",
  kind: "task",
  sort: "count",
  selectedKey: null,
  trendScope: "item",
  recordsTab: "verdicts",
  mobileView: "index",
  expandedRunKey: null,
  setBy: (by) => set((state) => ({
    by,
    sort: by !== "deliverable" && state.sort === "changes" ? "count" : state.sort,
    recordsTab: by !== "deliverable" && state.recordsTab === "versions" ? "verdicts" : state.recordsTab,
    selectedKey: null,
    mobileView: "index",
    expandedRunKey: null,
  })),
  setKind: (kind) => set({ kind, selectedKey: null, mobileView: "index", expandedRunKey: null }),
  setSort: (sort) => set({ sort }),
  selectRow: (selectedKey, openDetailOnMobile = false) => set((state) => ({
    selectedKey,
    expandedRunKey: null,
    mobileView: openDetailOnMobile && selectedKey ? "detail" : state.mobileView,
  })),
  setTrendScope: (trendScope) => set({ trendScope }),
  setRecordsTab: (recordsTab) => set({ recordsTab, expandedRunKey: null }),
  setMobileView: (mobileView) => set({ mobileView }),
  toggleRun: (runKey) => set((state) => ({ expandedRunKey: state.expandedRunKey === runKey ? null : runKey })),
}));

/** Splits ranking rows on retry sort so low-sample (`small`) rows sit behind a muted divider. */
export function partitionRankingRows(rows: readonly StatsRow[], sort: StatsSort): {
  main: StatsRow[];
  small: StatsRow[];
} {
  if (sort !== "retries") return { main: [...rows], small: [] };
  const main: StatsRow[] = [];
  const small: StatsRow[] = [];
  for (const row of rows) {
    if (row.small) small.push(row);
    else main.push(row);
  }
  return { main, small };
}

export type StatsTrendBin = {
  from: string;
  to: string;
  complete: boolean;
  ok: number;
  ng: number;
  total: number;
  /** NG share for the line (computed even on low-sample days, which render hollow). Null when no verdicts on that day. */
  ngShare: number | null;
  /** True when the day has verdicts but fewer than STATS_LOW_SAMPLE or the server withheld ngShare. */
  lowSample: boolean;
};

/**
 * Expands sparse daily verdict rows into a contiguous calendar series over `period`, keeping empty days as zero-volume
 * breaks in the ratio line.
 */
export function buildTrendBins(trend: readonly StatsDay[], period: { from: string; to: string }): StatsTrendBin[] {
  const byDay = new Map<string, StatsDay>();
  for (const point of trend) byDay.set(point.day, point);
  const length = Math.max(1, daysBetween(period.from, period.to));
  const out: StatsTrendBin[] = [];
  for (let offset = 0; offset < length; offset++) {
    const day = addDays(period.from, offset);
    const hit = byDay.get(day);
    if (!hit) {
      out.push({ from: day, to: day, complete: true, ok: 0, ng: 0, total: 0, ngShare: null, lowSample: false });
      continue;
    }
    const total = hit.ok + hit.ng;
    const computedShare = total > 0 ? hit.ng / total : null;
    const ngShare = hit.ngShare ?? computedShare;
    out.push({
      from: day,
      to: day,
      complete: true,
      ok: hit.ok,
      ng: hit.ng,
      total,
      ngShare,
      lowSample: total > 0 && (total < STATS_LOW_SAMPLE || hit.ngShare === null),
    });
  }
  return out;
}

/** Formats milliseconds cleanly for short check durations (seconds, minutes+seconds, or hours+minutes). */
export function formatStatsDuration(
  ms: number | null,
  units: { sec: string; min: string; hr: string },
): string {
  if (ms === null || !Number.isFinite(ms)) return "—";
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${numberText(seconds)}${units.sec}`;
  const minutes = Math.floor(seconds / 60);
  const remSeconds = seconds % 60;
  if (minutes < 60) {
    return remSeconds === 0
      ? `${numberText(minutes)}${units.min}`
      : `${numberText(minutes)}${units.min}${numberText(remSeconds)}${units.sec}`;
  }
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return remMinutes === 0
    ? `${numberText(hours)}${units.hr}`
    : `${numberText(hours)}${units.hr}${numberText(remMinutes)}${units.min}`;
}

/** Formats tokens using the shared analysis token scale (`format("tokens", ...)`), or `—` when absent. */
export function formatStatsTokens(tokens: number | null): string {
  if (tokens === null || !Number.isFinite(tokens)) return "—";
  return format("tokens", tokens);
}

/** Formats mean attempts/retries to one decimal place (or `—` when absent). */
export function formatStatsDecimal(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return decimalText(value, 1);
}

/** Parses `"D12@3"` subject refs returned by `analysis stats` records. */
export function parseDeliverableRef(ref: string): { id: string; version: number | null } | null {
  const match = /^(D[1-9]\d*)(?:@([1-9]\d*))?$/.exec(ref.trim());
  if (!match) return null;
  return { id: match[1]!, version: match[2] ? Number(match[2]) : null };
}

/** Builds a stable human-readable actor label from model / agent / effort without internal terms. */
export function actorDisplayName(
  actor: { agent: string | null; model: string | null; effort: string | null },
  unknownLabel: string,
): { primary: string; effort: string | null; secondary: string | null } {
  const primary = actor.model ?? actor.agent ?? unknownLabel;
  const secondary = actor.model && actor.agent && actor.agent !== actor.model ? actor.agent : null;
  return { primary, effort: actor.effort, secondary };
}
