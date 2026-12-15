// @vitest-environment jsdom
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import { analysisValues, readAnalysis } from "../src/features/analysis/place";
import type { StatsRow } from "../src/features/analysis/contract";
import {
  buildTrendBins,
  formatStatsDuration,
  parseDeliverableRef,
  partitionRankingRows,
  useStatsState,
} from "../src/features/analysis/stats-state";
import { StatsIndex } from "../src/features/analysis/StatsIndex";
import { StatsTrend } from "../src/features/analysis/StatsTrend";

beforeAll(async () => {
  startI18n();
  await i18n.changeLanguage("ja");
  if (!window.matchMedia) {
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
        onchange: null,
      }),
    });
  }
  if (!globalThis.ResizeObserver) {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});

afterEach(() => {
  cleanup();
});

function makeRow(overrides: Partial<StatsRow> = {}): StatsRow {
  return {
    key: "K1",
    name: "見た目の崩れがない",
    path: null,
    catalog: "T1",
    check: "K1",
    deliverable: null,
    task: null,
    evidence: false,
    tasks: 6,
    items: 6,
    ok: 6,
    ng: 2,
    linked: 0,
    versions: 0,
    changes: null,
    pathOnly: 0,
    runMs: 95_000,
    tokens: 18_400,
    missingRunMs: 0,
    missingTokens: 0,
    firstOk: {
      eligible: 6,
      reached: 6,
      switched: 0,
      attempts: 1.3,
      retries: 0.3,
      runMs: 15_000,
      tokens: 3_000,
      missingRunMs: 0,
      missingTokens: 0,
    },
    small: false,
    ...overrides,
  };
}

test("analysis URL round-trips look=stats with periods", () => {
  const params = new URLSearchParams("face=analysis&look=stats&span=28d");
  const place = readAnalysis(params);
  expect(place).toEqual({ look: "stats", span: { period: "28d" }, list: null, card: null });
  expect(analysisValues(place)).toEqual([
    ["face", "analysis"],
    ["look", "stats"],
    ["span", "28d"],
  ]);
});

test("partitionRankingRows splits small rows only on retries sort", () => {
  const solid = makeRow({ key: "K1", small: false });
  const thin = makeRow({ key: "K2", small: true, ok: 2, ng: 1 });
  expect(partitionRankingRows([solid, thin], "count")).toEqual({ main: [solid, thin], small: [] });
  expect(partitionRankingRows([thin, solid], "retries")).toEqual({ main: [solid], small: [thin] });
});

test("buildTrendBins fills missing calendar days and marks low-sample days hollow", () => {
  const bins = buildTrendBins(
    [
      { day: "2026-12-10", ok: 5, ng: 1, ngShare: 1 / 6 },
      { day: "2026-12-12", ok: 2, ng: 1, ngShare: null },
    ],
    { from: "2026-12-10", to: "2026-12-12" },
  );
  expect(bins.map(b => b.from)).toEqual(["2026-12-10", "2026-12-11", "2026-12-12"]);
  expect(bins[0]).toMatchObject({ ok: 5, ng: 1, total: 6, lowSample: false });
  expect(bins[0]!.ngShare).toBeCloseTo(1 / 6);
  expect(bins[1]).toMatchObject({ ok: 0, ng: 0, total: 0, ngShare: null, lowSample: false });
  expect(bins[2]).toMatchObject({ ok: 2, ng: 1, total: 3, lowSample: true });
  expect(bins[2]!.ngShare).toBeCloseTo(1 / 3);
});

test("formatStatsDuration and parseDeliverableRef handle boundaries", () => {
  const units = { sec: "秒", min: "分", hr: "時間" };
  expect(formatStatsDuration(null, units)).toBe("—");
  expect(formatStatsDuration(42_000, units)).toBe("42秒");
  expect(formatStatsDuration(125_000, units)).toBe("2分5秒");
  expect(formatStatsDuration(3_720_000, units)).toBe("1時間2分");
  expect(parseDeliverableRef("D42@3")).toEqual({ id: "D42", version: 3 });
  expect(parseDeliverableRef("D7")).toEqual({ id: "D7", version: null });
  expect(parseDeliverableRef("invalid")).toBeNull();
});

test("useStatsState resets deliverable-only sort and recordsTab when leaving deliverable mode", () => {
  useStatsState.getState().setBy("deliverable");
  useStatsState.getState().setSort("changes");
  useStatsState.getState().setRecordsTab("versions");
  expect(useStatsState.getState()).toMatchObject({ by: "deliverable", sort: "changes", recordsTab: "versions" });

  useStatsState.getState().setBy("check");
  expect(useStatsState.getState()).toMatchObject({ by: "check", sort: "count", recordsTab: "verdicts" });
});

test("StatsIndex groups small rows behind a heading on retries sort and hides ratio bars under 5 verdicts", () => {
  const solid = makeRow({ key: "K1", name: "通常チェック", ok: 5, ng: 2, small: false });
  const thin = makeRow({
    key: "K2",
    name: "少数チェック",
    ok: 2,
    ng: 1,
    small: true,
    firstOk: { ...makeRow().firstOk, reached: 2, eligible: 3 },
  });
  const onSelect = vi.fn();
  const { container } = render(
    <StatsIndex
      by="check"
      kind="task"
      sort="retries"
      rows={[solid, thin]}
      total={2}
      selectedKey="K1"
      loading={false}
      hasMore={false}
      loadingMore={false}
      onByChange={() => {}}
      onKindChange={() => {}}
      onSortChange={() => {}}
      onSelect={onSelect}
      onLoadMore={() => {}}
    />,
  );

  expect(screen.getByText("OK 5件未満（参考）")).toBeTruthy();
  const solidBtn = container.querySelector('[data-stats-row="K1"]')!;
  const thinBtn = container.querySelector('[data-stats-row="K2"]')!;
  expect(solidBtn.querySelector(".stats-ratio-bar")).toBeTruthy();
  expect(thinBtn.querySelector(".stats-ratio-bar")).toBeNull();
  expect(thinBtn.getAttribute("data-small")).toBe("true");

  fireEvent.click(thinBtn);
  expect(onSelect).toHaveBeenCalledWith("K2");
});

test("StatsTrend switches between selected item and overall trend with separate coverage starts", () => {
  const onScopeChange = vi.fn();
  const { rerender } = render(
    <StatsTrend
      itemTrend={[{ day: "2026-12-14", ok: 4, ng: 2, ngShare: 2 / 6 }]}
      allTrend={[
        { day: "2026-12-10", ok: 5, ng: 1, ngShare: 1 / 6 },
        { day: "2026-12-14", ok: 10, ng: 2, ngShare: 2 / 12 },
      ]}
      itemLabel="見た目の崩れがない"
      scope="item"
      onScopeChange={onScopeChange}
      days={{ from: "2026-12-10", to: "2026-12-15" }}
      today="2026-12-15"
      itemFirstDay="2026-12-13"
      allFirstDay="2026-12-10"
      hasItem={true}
    />,
  );
  expect(screen.getByText("日ごとの割合の推移")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "全体" }));
  expect(onScopeChange).toHaveBeenCalledWith("all");

  rerender(
    <StatsTrend
      itemTrend={[{ day: "2026-12-14", ok: 4, ng: 2, ngShare: 2 / 6 }]}
      allTrend={[
        { day: "2026-12-10", ok: 5, ng: 1, ngShare: 1 / 6 },
        { day: "2026-12-14", ok: 10, ng: 2, ngShare: 2 / 12 },
      ]}
      itemLabel="見た目の崩れがない"
      scope="all"
      onScopeChange={onScopeChange}
      days={{ from: "2026-12-10", to: "2026-12-15" }}
      today="2026-12-15"
      itemFirstDay="2026-12-13"
      allFirstDay="2026-12-10"
      hasItem={true}
    />,
  );
  // Overall scope reflects the 18 overall verdicts instead of the 6 item verdicts.
  expect(screen.getByText("18回")).toBeTruthy();
});
