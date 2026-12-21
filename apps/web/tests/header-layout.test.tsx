import { expect, test } from "vitest";
import { resolveHeaderLayout, type HeaderLayoutInput } from "../src/features/chrome/header-layout";

const ACCOUNT_PROJECT = {
  kind: "single" as const,
  fullLabel: "Accounting Operations",
  fullWidth: 168,
  shortLabel: "AC",
  shortWidth: 24,
};

const NO_ALIAS_PROJECT = {
  kind: "single" as const,
  fullLabel: "Accounting Operations",
  fullWidth: 168,
};

const ALL_PROJECTS_JA = {
  kind: "all" as const,
  fullLabel: "すべてのプロジェクト",
  fullWidth: 160,
  shortLabel: "全プロジェクト",
  shortWidth: 98,
};

const STOPPED_WIDTHS = {
  full: 196,
  compact: 132,
  short: 92,
  brief: 38,
  word: 54,
};

function desktop(width: number, overrides: Partial<HeaderLayoutInput> = {}) {
  return resolveHeaderLayout({
    width,
    surface: "desktop",
    searchOpen: false,
    hasHistory: false,
    offline: false,
    limits: { kind: "rings", count: 2 },
    project: ACCOUNT_PROJECT,
    ...overrides,
  });
}

test("wide desktop columns keep every control inline without an overflow trigger", () => {
  const wide = desktop(504); // 520px column minus 16px horizontal padding
  expect(wide.mode).toBe("full");
  expect(wide.showSearchInline).toBe(true);
  expect(wide.showSecondaryViewsInline).toBe(true);
  expect(wide.showOverflowMenu).toBe(false);
  expect(wide.projectStage).toBe(1);
  expect(wide.projectLabel).toBe("Accounting Operations");
});

test("medium desktop columns fold secondary views first, then search, then history to preserve comfortable spacing", () => {
  // 360px column (content 344px) with 2 rings: folds views, keeps search & alias
  const col360 = desktop(344);
  expect(col360.mode).toBe("fold-views");
  expect(col360.showSearchInline).toBe(true);
  expect(col360.showSecondaryViewsInline).toBe(false);
  expect(col360.showOverflowMenu).toBe(true);
  expect(col360.projectStage).toBe(2);
  expect(col360.projectLabel).toBe("AC");

  // 360px column with history + 2 rings: keeps search when short alias fits comfortably, folds search when long name needs room
  const col360HistAlias = desktop(344, { hasHistory: true });
  expect(col360HistAlias.mode).toBe("fold-views");
  expect(col360HistAlias.showHistoryInline).toBe(true);
  expect(col360HistAlias.showSearchInline).toBe(true);
  expect(col360HistAlias.projectStage).toBe(2);
  expect(col360HistAlias.projectLabel).toBe("AC");

  const col360HistNoAlias = desktop(344, { hasHistory: true, project: NO_ALIAS_PROJECT });
  expect(col360HistNoAlias.mode).toBe("fold-tools");
  expect(col360HistNoAlias.showHistoryInline).toBe(true);
  expect(col360HistNoAlias.showSearchInline).toBe(false);
  expect(col360HistNoAlias.showOverflowMenu).toBe(true);

  // 300px column (content 284px) with history + 2 rings: keeps history & alias inline
  const col300Hist = desktop(284, { hasHistory: true });
  expect(col300Hist.mode).toBe("fold-tools");
  expect(col300Hist.showHistoryInline).toBe(true);
  expect(col300Hist.projectStage).toBe(2);
  expect(col300Hist.projectLabel).toBe("AC");

  // 240px column (content 224px) with history + 2 rings: folds history into overflow menu
  const col240Hist = desktop(224, { hasHistory: true });
  expect(col240Hist.mode).toBe("fold-all");
  expect(col240Hist.showHistoryInline).toBe(false);
  expect(col240Hist.showSearchInline).toBe(false);
  expect(col240Hist.showOverflowMenu).toBe(true);
  expect(col240Hist.projectStage).toBe(2);
  expect(col240Hist.projectLabel).toBe("AC");
});

test("narrow desktop columns drop to mark-only rather than truncating a project name into a cryptic stub", () => {
  const col240NoAlias = desktop(224, { project: NO_ALIAS_PROJECT });
  expect(col240NoAlias.projectStage).toBe(3);
  expect(col240NoAlias.projectLabel).toBeNull();

  // 240px with hover rail open (content 186px) and 2 rings fits mark-only cleanly
  const railOpen = desktop(186, { hasHistory: true, project: NO_ALIAS_PROJECT });
  expect(railOpen.mode).toBe("fold-all");
  expect(railOpen.showHistoryInline).toBe(false);
  expect(railOpen.projectStage).toBe(3);
  expect(railOpen.projectLabel).toBeNull();
});

test("stopped limits spend only surplus width on reset text and otherwise collapse to ring-only", () => {
  // 520px desktop (content 504px) without history: has surplus room for compact/short stopped wording
  const wideStopped = desktop(504, { limits: { kind: "stopped", widths: STOPPED_WIDTHS } });
  expect(wideStopped.mode).toBe("full");
  expect(wideStopped.stoppedForm).not.toBeNull();
  expect(wideStopped.stoppedForm).not.toBe("word");

  // 360px desktop (content 344px) with history + stopped: folds search, keeps single row with short/brief or ring-only
  const midStopped = desktop(344, {
    hasHistory: true,
    limits: { kind: "stopped", widths: STOPPED_WIDTHS },
    project: NO_ALIAS_PROJECT,
  });
  expect(midStopped.stoppedForm).toBeNull();

  // 240px desktop (content 224px) with history + stopped: folds history into overflow, ring-only when no alias
  const narrowStopped = desktop(224, {
    hasHistory: true,
    limits: { kind: "stopped", widths: STOPPED_WIDTHS },
    project: NO_ALIAS_PROJECT,
  });
  expect(narrowStopped.mode).toBe("fold-all");
  expect(narrowStopped.showHistoryInline).toBe(false);
  expect(narrowStopped.stoppedForm).toBeNull();
});

test("phone keeps a single-row layout without an overflow menu and shortens project + stopped text cleanly", () => {
  // 390px phone (content 366px) normal: shows formal name
  const phone390 = resolveHeaderLayout({
    width: 366,
    surface: "phone",
    searchOpen: false,
    hasHistory: false,
    offline: false,
    limits: { kind: "rings", count: 2 },
    project: ACCOUNT_PROJECT,
  });
  expect(phone390.showOverflowMenu).toBe(false);
  expect(phone390.projectStage).toBe(1);

  // 390px phone (content 366px) with stopped limits and a long unaliased name: stopped wording never drops the name to mark-only
  const phone390Stopped = resolveHeaderLayout({
    width: 366,
    surface: "phone",
    searchOpen: false,
    hasHistory: false,
    offline: false,
    limits: { kind: "stopped", widths: { full: 196, compact: 118, short: 72, brief: 38, word: 54 } },
    project: { kind: "single", fullLabel: "Synthetic development project", fullWidth: 224 },
  });
  expect(phone390Stopped.projectStage).toBe(2);
  expect(phone390Stopped.projectLabel).toBe("Synthetic development project");
  expect(phone390Stopped.stoppedForm).toBe("short");

  // 320px phone (content 296px) with history + offline + 2 rings: drops to mark-only with room to spare
  const phone320Worst = resolveHeaderLayout({
    width: 296,
    surface: "phone",
    searchOpen: false,
    hasHistory: true,
    offline: true,
    limits: { kind: "rings", count: 2 },
    project: NO_ALIAS_PROJECT,
  });
  expect(phone320Worst.showHistoryInline).toBe(true);
  expect(phone320Worst.showOverflowMenu).toBe(false);
  expect(phone320Worst.projectStage).toBe(3);

  // 320px phone with history + stopped + Japanese "All projects": stays ring-only, never wraps
  const phone320Stopped = resolveHeaderLayout({
    width: 296,
    surface: "phone",
    searchOpen: false,
    hasHistory: true,
    offline: false,
    limits: { kind: "stopped", widths: STOPPED_WIDTHS },
    project: ALL_PROJECTS_JA,
  });
  expect(phone320Stopped.showHistoryInline).toBe(true);
  expect(phone320Stopped.stoppedForm).toBeNull();
  expect(phone320Stopped.projectStage).toBe(2);
});

test("search open suppresses overflow and stopped wording while preserving inline history", () => {
  const layout = desktop(224, {
    searchOpen: true,
    hasHistory: true,
    limits: { kind: "stopped", widths: STOPPED_WIDTHS },
  });
  expect(layout.showHistoryInline).toBe(true);
  expect(layout.showOverflowMenu).toBe(false);
  expect(layout.stoppedForm).toBeNull();
});
