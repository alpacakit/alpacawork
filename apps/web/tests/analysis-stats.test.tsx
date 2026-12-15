// @vitest-environment jsdom
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import {
  analysisMoved,
  analysisValues,
  DEFAULT_STATS_PLACE,
  normalizeStatsPlace,
  readAnalysis,
  withStatsPlace,
} from "../src/features/analysis/place";
import type { StatsModel, StatsRow } from "../src/features/analysis/contract";
import { useChoices } from "../src/features/analysis/parts";
import {
  formatStatsDuration,
  parseDeliverableRef,
  partitionRankingRows,
  statsVerdictShare,
} from "../src/features/analysis/stats-state";
import { StatsIndex } from "../src/features/analysis/StatsIndex";
import { StatsModels } from "../src/features/analysis/StatsModels";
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
  useChoices.getState().choose({ bucket: "day" });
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

test("analysis URL round-trips look=stats state and steps browser history on selection or drill-down", () => {
  const initial = readAnalysis(new URLSearchParams("face=analysis&look=stats&span=28d"))!;
  expect(initial).toEqual({
    look: "stats",
    span: { period: "28d" },
    list: null,
    card: null,
    stats: DEFAULT_STATS_PLACE,
  });
  expect(analysisValues(initial)).toEqual([
    ["face", "analysis"],
    ["look", "stats"],
    ["span", "28d"],
  ]);

  const detail = withStatsPlace(initial, { by: "deliverable", kind: "evidence", sort: "changes", key: "D3", step: "detail" });
  const encoded = new URLSearchParams(analysisValues(detail));
  expect(readAnalysis(encoded)).toEqual(detail);
  expect(analysisMoved(initial, detail)).toBe(true);

  const models = withStatsPlace(detail, { step: "models" });
  expect(analysisMoved(detail, models)).toBe(true);
  expect(analysisMoved(models, models)).toBe(false);

  // Non-deliverable modes clear deliverable-only kind/sort and step without a selected key collapses to index.
  expect(normalizeStatsPlace({ by: "check", kind: "evidence", sort: "changes", key: null, step: "detail" })).toEqual({
    by: "check",
    kind: "task",
    sort: "count",
    key: null,
    step: "index",
  });
});

test("partitionRankingRows splits small rows only on retries sort", () => {
  const solid = makeRow({ key: "K1", small: false });
  const thin = makeRow({ key: "K2", small: true, ok: 2, ng: 1 });
  expect(partitionRankingRows([solid, thin], "count")).toEqual({ main: [solid, thin], small: [] });
  expect(partitionRankingRows([thin, solid], "retries")).toEqual({ main: [solid], small: [thin] });
});

test("statsVerdictShare and StatsTrend enforce one < 5 verdicts rule without surfacing 0%", () => {
  expect(statsVerdictShare(2, 0)).toBeNull();
  expect(statsVerdictShare(4, 0)).toBeNull();
  expect(statsVerdictShare(4, 1)).toBeCloseTo(0.2);

  render(
    <StatsTrend
      itemTrend={{ bucket: "day", points: [{ from: "2026-12-14", to: "2026-12-14", complete: true, ok: 2, ng: 0, ngShare: 0 }] }}
      allTrend={null}
      itemLabel="ガイド"
      scope="item"
      onScopeChange={() => {}}
      days={{ from: "2026-12-10", to: "2026-12-15" }}
      today="2026-12-15"
      itemFirstDay="2026-12-14"
      allFirstDay="2026-12-14"
      hasItem={true}
    />,
  );
  // Under 5 verdicts total: ratio text must show "—" and explain why, never "0%".
  expect(screen.getAllByText("—").length).toBeGreaterThan(0);
  expect(screen.getByText("5件未満のため割合は非表示")).toBeTruthy();
  expect(screen.queryByText("0%")).toBeNull();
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

test("StatsIndex highlights nothing when selectedKey is null and splits small rows on retries sort", () => {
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
      selectedKey={null}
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

  expect(container.querySelector('[data-stats-row][aria-current="true"]')).toBeNull();
  expect(screen.getByText("OK 5件未満（参考）")).toBeTruthy();
  const solidBtn = container.querySelector('[data-stats-row="K1"]')!;
  const thinBtn = container.querySelector('[data-stats-row="K2"]')!;
  expect(solidBtn.querySelector(".stats-ratio-bar")).toBeTruthy();
  expect(thinBtn.querySelector(".stats-ratio-bar")).toBeNull();
  expect(thinBtn.getAttribute("data-small")).toBe("true");

  fireEvent.click(thinBtn);
  expect(onSelect).toHaveBeenCalledWith("K2");
});

test("StatsTrend keeps the answer's granularity until the selected bucket arrives and switches scope", () => {
  const onScopeChange = vi.fn();
  const props = {
    itemLabel: "見た目の崩れがない",
    onScopeChange,
    days: { from: "2026-12-10", to: "2026-12-15" },
    today: "2026-12-15",
    itemFirstDay: "2026-12-13",
    allFirstDay: "2026-12-10",
    hasItem: true,
  };
  const { rerender } = render(
    <StatsTrend {...props} scope="item" allTrend={null}
      itemTrend={{ bucket: "day", points: [
        { from: "2026-12-14", to: "2026-12-14", complete: true, ok: 4, ng: 2, ngShare: 2 / 6 },
      ] }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "週ごと" }));
  expect(useChoices.getState().bucket).toBe("week");
  expect(screen.getByText(/日ごとの OK/)).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "全体" }));
  expect(onScopeChange).toHaveBeenCalledWith("all");
  rerender(
    <StatsTrend {...props} scope="all" itemTrend={null}
      allTrend={{ bucket: "week", points: [
        { from: "2026-12-10", to: "2026-12-13", complete: false, ok: 5, ng: 1, ngShare: 1 / 6 },
        { from: "2026-12-14", to: "2026-12-15", complete: false, ok: 10, ng: 2, ngShare: 2 / 12 },
      ] }}
    />,
  );
  expect(screen.getByText(/週ごとの OK/)).toBeTruthy();
  expect(screen.getByText("18回")).toBeTruthy();
});

test("StatsModels labels known totals with missing counts and displays first-OK duration and tokens", () => {
  const model: StatsModel = {
    agent: "claude",
    model: "claude-opus-4-6",
    effort: "medium",
    count: 5,
    runMs: 125_000,
    tokens: 11_100,
    missingRunMs: 1,
    missingTokens: 1,
    firstOk: {
      eligible: 5,
      reached: 5,
      switched: 0,
      attempts: 1.5,
      retries: 0.5,
      runMs: 42_000,
      tokens: 2_800,
      missingRunMs: 0,
      missingTokens: 0,
    },
  };

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <StatsModels
        by="check"
        models={[model]}
        deliverableId={null}
        versionRecords={[]}
        onOpenDeliverable={() => {}}
      />
    </QueryClientProvider>,
  );

  expect(screen.getByText("合計")).toBeTruthy();
  expect(screen.getByText("2分5秒")).toBeTruthy();
  expect(screen.getByText("11k")).toBeTruthy();
  expect(screen.getByText("＋ 未記録 1件")).toBeTruthy();
  expect(screen.getByText("最初の OK まで")).toBeTruthy();
  expect(screen.getByText("到達 5件")).toBeTruthy();
  expect(screen.getByText("平均 1.5回")).toBeTruthy();
  expect(screen.getByText("42秒")).toBeTruthy();
  expect(screen.getByText("3k")).toBeTruthy();
});
