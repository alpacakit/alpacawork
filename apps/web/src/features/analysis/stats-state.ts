import { create } from "zustand";
import type { StatsRow } from "./contract";
import type { StatsRecordKind, StatsSort } from "./data";
import { decimalText, format, numberText } from "./format";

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
