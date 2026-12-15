import { create } from "zustand";
import type { Bucket, StatsDay, StatsRow } from "./contract";
import type { StatsRecordKind, StatsSort } from "./data";
import { addDays, decimalText, format, numberText, weekday } from "./format";

/** Fewer than five verdicts or first-OK items is treated as low-sample (matches contract `row.small`). */
export const STATS_LOW_SAMPLE = 5;

export type StatsTrendScope = "item" | "all";

/**
 * Transient in-page UI state for Statistics that does not belong in the URL (Back does not undo them):
 * trend scope toggle, source-record sub-tab, and inline run preview disclosure.
 * Target selection, filters, sort order, and mobile drill-down live in `AnalysisPlace.stats` (`place.ts`).
 */
type StatsUiState = {
  trendScope: StatsTrendScope;
  recordsTab: StatsRecordKind;
  expandedRunKey: string | null;
  setTrendScope: (scope: StatsTrendScope) => void;
  setRecordsTab: (tab: StatsRecordKind) => void;
  toggleRun: (runKey: string) => void;
  clearExpandedRun: () => void;
};

export const useStatsState = create<StatsUiState>((set) => ({
  trendScope: "item",
  recordsTab: "verdicts",
  expandedRunKey: null,
  setTrendScope: (trendScope) => set({ trendScope }),
  setRecordsTab: (recordsTab) => set({ recordsTab, expandedRunKey: null }),
  toggleRun: (runKey) => set((state) => ({ expandedRunKey: state.expandedRunKey === runKey ? null : runKey })),
  clearExpandedRun: () => set({ expandedRunKey: null }),
}));

/**
 * Single authoritative rule for displaying a verdict NG share in text or ratio bars:
 * returns `null` whenever total verdicts are below `STATS_LOW_SAMPLE` so overview, ranking rows, and trend never
 * disagree or surface misleading `0%`/`100%` figures on thin samples.
 */
export function statsVerdictShare(ok: number, ng: number): number | null {
  const total = ok + ng;
  return total >= STATS_LOW_SAMPLE ? ng / total : null;
}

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
  /** NG share plotted on the line (hollow when `lowSample`). Null when the bin has zero verdicts. */
  ngShare: number | null;
  /** NG share shown as text, following the single `< STATS_LOW_SAMPLE` rule (`null` under 5 verdicts). */
  displayNgShare: number | null;
  /** True when the bin has verdicts but fewer than `STATS_LOW_SAMPLE`. */
  lowSample: boolean;
};

function trendBucketStart(day: string, bucket: Bucket): string {
  if (bucket === "day") return day;
  if (bucket === "month") return `${day.slice(0, 7)}-01`;
  return addDays(day, -weekday(day));
}

function nextTrendBucketStart(start: string, bucket: Bucket): string {
  if (bucket === "day") return addDays(start, 1);
  if (bucket === "week") return addDays(start, 7);
  return `${addDays(start, 32).slice(0, 7)}-01`;
}

/**
 * Aggregates sparse daily verdict rows into contiguous day, Monday-week, or calendar-month bins over `period`,
 * matching the server's `calendar.ts` bucketing rules. Weekly and monthly NG shares are computed from the summed OK
 * and NG counts in each bin rather than averaging daily percentages.
 */
export function buildTrendBins(
  trend: readonly StatsDay[],
  period: { from: string; to: string },
  bucket: Bucket = "day",
  today?: string,
): StatsTrendBin[] {
  if (!period.from || !period.to || period.from > period.to) return [];
  const totalsByBucket = new Map<string, { ok: number; ng: number }>();
  for (const point of trend) {
    if (point.day < period.from || point.day > period.to) continue;
    const key = trendBucketStart(point.day, bucket);
    const existing = totalsByBucket.get(key);
    if (existing) {
      existing.ok += point.ok;
      existing.ng += point.ng;
    } else {
      totalsByBucket.set(key, { ok: point.ok, ng: point.ng });
    }
  }

  const endLimit = today && today < period.to ? today : period.to;
  const out: StatsTrendBin[] = [];
  for (let start = trendBucketStart(period.from, bucket); start <= period.to;) {
    const next = nextTrendBucketStart(start, bucket);
    const end = addDays(next, -1);
    const from = start < period.from ? period.from : start;
    const to = end > period.to ? period.to : end;
    const complete = period.from <= start && end <= endLimit;
    const hit = totalsByBucket.get(start);
    const ok = hit?.ok ?? 0;
    const ng = hit?.ng ?? 0;
    const total = ok + ng;
    const ngShare = total > 0 ? ng / total : null;
    const displayNgShare = statsVerdictShare(ok, ng);
    out.push({
      from,
      to,
      complete,
      ok,
      ng,
      total,
      ngShare,
      displayNgShare,
      lowSample: total > 0 && displayNgShare === null,
    });
    start = next;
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
