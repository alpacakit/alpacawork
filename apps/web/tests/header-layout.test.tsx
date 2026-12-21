import { expect, test } from "vitest";
import {
  HEADER_SPECS,
  SEARCH_FIELD_SPEC,
  headerLayoutVars,
  resolveHeaderLayout,
  type HeaderLayoutInput,
} from "../src/features/chrome/header-layout";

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

test("headerLayoutVars exports the exact dimensions owned by HEADER_SPECS", () => {
  const desktopVars = headerLayoutVars("desktop") as Record<string, string>;
  expect(desktopVars["--inbox-bar-h"]).toBe(`${HEADER_SPECS.desktop.barHeight}px`);
  expect(desktopVars["--inbox-ctrl-h"]).toBe(`${HEADER_SPECS.desktop.controlSize}px`);
  expect(desktopVars["--inbox-header-gap"]).toBe(`${HEADER_SPECS.desktop.sectionGap}px`);
  expect(desktopVars["--inbox-header-cluster-gap"]).toBe(`${HEADER_SPECS.desktop.clusterGap}px`);
  expect(desktopVars["--inbox-offline-w"]).toBe(`${HEADER_SPECS.desktop.offlineWidth}px`);
  expect(desktopVars["--inbox-search-border"]).toBe(`${SEARCH_FIELD_SPEC.borderWidth}px`);
  expect(desktopVars["--inbox-search-pad"]).toBe(`${SEARCH_FIELD_SPEC.paddingX}px`);
  expect(desktopVars["--inbox-search-gap"]).toBe(`${SEARCH_FIELD_SPEC.gap}px`);
  expect(desktopVars["--inbox-search-icon"]).toBe(`${SEARCH_FIELD_SPEC.iconSize}px`);

  const phoneVars = headerLayoutVars("phone") as Record<string, string>;
  expect(phoneVars["--inbox-bar-h"]).toBe(`${HEADER_SPECS.phone.barHeight}px`);
  expect(phoneVars["--inbox-ctrl-h"]).toBe(`${HEADER_SPECS.phone.controlSize}px`);
  expect(phoneVars["--inbox-history-target"]).toBe(`${HEADER_SPECS.phone.historyTarget}px`);
  expect(phoneVars["--inbox-offline-w"]).toBe(`${HEADER_SPECS.phone.offlineWidth}px`);
  expect(phoneVars["--inbox-search-border"]).toBe(`${SEARCH_FIELD_SPEC.borderWidth}px`);
  expect(phoneVars["--inbox-search-pad"]).toBe(`${SEARCH_FIELD_SPEC.paddingX}px`);
});

test("wide and medium desktop columns keep primary views inline without a search button or overflow trigger", () => {
  const wide = desktop(504); // 520px column minus 16px horizontal padding
  expect(wide.mode).toBe("full");
  expect(wide.showSecondaryViewsInline).toBe(true);
  expect(wide.showInboxInline).toBe(true);
  expect(wide.showOverflowMenu).toBe(false);
  expect(wide.projectStage).toBe(1);
  expect(wide.projectLabel).toBe("Accounting Operations");

  // 360px column (content 344px) with 2 rings and alias: without a low-priority search button taking 36px, all 3 primary views stay inline
  const col360 = desktop(344);
  expect(col360.mode).toBe("full");
  expect(col360.showSecondaryViewsInline).toBe(true);
  expect(col360.showInboxInline).toBe(true);
  expect(col360.showOverflowMenu).toBe(false);
  expect(col360.projectStage).toBe(2);
  expect(col360.projectLabel).toBe("AC");

  // Without an alias, never drop the project name to mark-only while secondary views remain inline: fold views first
  const col360NoAlias = desktop(344, { project: NO_ALIAS_PROJECT });
  expect(col360NoAlias.mode).toBe("fold-views");
  expect(col360NoAlias.projectStage).toBe(2);
  expect(col360NoAlias.projectLabel).toBe("Accounting Operations");
  // At 1280px default (380px column, content 364px) even a long unaliased project keeps views inline with readable text
  const col380NoAlias = desktop(364, { project: NO_ALIAS_PROJECT });
  expect(col380NoAlias.mode).toBe("full");
  expect(col380NoAlias.projectStage).toBe(2);
  expect(col380NoAlias.projectLabel).toBe("Accounting Operations");
});

test("narrower desktop columns fold primary views first, then history, to preserve comfortable spacing", () => {
  // 360px column with history + 2 rings: folds primary views so history and heading stay comfortably spaced
  const col360Hist = desktop(344, { hasHistory: true });
  expect(col360Hist.mode).toBe("fold-views");
  expect(col360Hist.showHistoryInline).toBe(true);
  expect(col360Hist.showSecondaryViewsInline).toBe(false);
  expect(col360Hist.showOverflowMenu).toBe(true);
  expect(col360Hist.projectStage).toBe(2);
  expect(col360Hist.projectLabel).toBe("AC");

  // 300px column (content 284px) without history + 2 rings: folds views, leaving generous room for the heading
  const col300 = desktop(284);
  expect(col300.mode).toBe("fold-views");
  expect(col300.showSecondaryViewsInline).toBe(false);
  expect(col300.showInboxInline).toBe(true);
  expect(col300.showOverflowMenu).toBe(true);

  // 300px column (content 284px) with history + 2 rings: keeps history & alias inline
  const col300Hist = desktop(284, { hasHistory: true });
  expect(col300Hist.mode).toBe("fold-views");
  expect(col300Hist.showHistoryInline).toBe(true);
  expect(col300Hist.projectStage).toBe(2);
  expect(col300Hist.projectLabel).toBe("AC");

  // 240px column (content 224px) with history + 2 rings: folds history into overflow menu
  const col240Hist = desktop(224, { hasHistory: true });
  expect(col240Hist.mode).toBe("fold-all");
  expect(col240Hist.showHistoryInline).toBe(false);
  expect(col240Hist.showSecondaryViewsInline).toBe(false);
  expect(col240Hist.showOverflowMenu).toBe(true);
  expect(col240Hist.projectStage).toBe(2);
  expect(col240Hist.projectLabel).toBe("AC");
});

test("narrow desktop columns drop to mark-only rather than truncating a project name into a cryptic stub", () => {
  const col240NoAlias = desktop(224, { project: NO_ALIAS_PROJECT });
  expect(col240NoAlias.projectStage).toBe(3);
  expect(col240NoAlias.projectLabel).toBeNull();

  // 240px with hover rail open (content 186px), no offline mark, and 2 rings fits mark-only + both rings exactly (120 + 66 = 186)
  const railOpen = desktop(186, { hasHistory: true, project: NO_ALIAS_PROJECT });
  expect(railOpen.mode).toBe("fold-all");
  expect(railOpen.showHistoryInline).toBe(false);
  expect(railOpen.projectStage).toBe(3);
  expect(railOpen.projectLabel).toBeNull();
  expect(railOpen.showInboxInline).toBe(true);
  expect(railOpen.limitsRingCount).toBe(2);

  // 240px with hover rail open (content 202px), history, offline, and 2 rings sheds the 2nd ring so the inbox tray never clips
  const railOpenOffline = desktop(202, { hasHistory: true, offline: true, project: NO_ALIAS_PROJECT });
  expect(railOpenOffline.mode).toBe("fold-all");
  expect(railOpenOffline.showHistoryInline).toBe(false);
  expect(railOpenOffline.showInboxInline).toBe(true);
  expect(railOpenOffline.showOfflineInline).toBe(true);
  expect(railOpenOffline.limitsRingCount).toBe(1);

  // Same real inner content width (186px = 202px header - 16px horizontal padding) WITHOUT history (mode: fold-views)
  // must preserve both the inbox tray and the offline indicator alongside the primary limit ring.
  const railOpenNoHistoryOffline = desktop(186, { hasHistory: false, offline: true, project: NO_ALIAS_PROJECT });
  expect(railOpenNoHistoryOffline.mode).toBe("fold-views");
  expect(railOpenNoHistoryOffline.showInboxInline).toBe(true);
  expect(railOpenNoHistoryOffline.showOfflineInline).toBe(true);
  expect(railOpenNoHistoryOffline.limitsRingCount).toBe(1);
});

test("stopped limits spend only surplus width on desktop reset text and collapse to ring-only on phone", () => {
  // 520px desktop (content 504px) without history: has surplus room for timed stopped wording
  const wideStopped = desktop(504, { limits: { kind: "stopped", widths: STOPPED_WIDTHS } });
  expect(wideStopped.mode).toBe("full");
  expect(wideStopped.stoppedForm).not.toBeNull();

  // 360px desktop (content 344px) with history + stopped: keeps single row as ring-only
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

test("phone keeps a single-row layout without an overflow menu and always shows stopped limits as ring-only", () => {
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

  // 390px phone (content 366px) with stopped limits: ring-only preserves full name room instead of squeezing with "Until ..."
  const phone390Stopped = resolveHeaderLayout({
    width: 366,
    surface: "phone",
    searchOpen: false,
    hasHistory: false,
    offline: false,
    limits: { kind: "stopped", widths: { full: 196, compact: 118, short: 72, brief: 38 } },
    project: { kind: "single", fullLabel: "Synthetic development", fullWidth: 210 },
  });
  expect(phone390Stopped.stoppedForm).toBeNull();
  expect(phone390Stopped.projectStage).toBe(1);
  expect(phone390Stopped.projectLabel).toBe("Synthetic development");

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

test("search open stays single-row, keeps inbox and primary limits entry visible whenever typing room allows, and drops lower-priority items first", () => {
  // Desktop 520px (content 504px): keeps inbox, both rings, offline, history, and ⌘K hint inline
  const wideSearch = desktop(504, {
    searchOpen: true,
    hasHistory: true,
    offline: true,
    limits: { kind: "rings", count: 2 },
  });
  expect(wideSearch.showInboxInline).toBe(true);
  expect(wideSearch.limitsRingCount).toBe(2);
  expect(wideSearch.showOfflineInline).toBe(true);
  expect(wideSearch.showHistoryInline).toBe(true);
  expect(wideSearch.showSearchShortcut).toBe(true);
  expect(wideSearch.showOverflowMenu).toBe(false);
  expect(wideSearch.stoppedForm).toBeNull();

  // Desktop 300px (content 284px): keeps inbox and 1 primary limit ring (dropping ⌘K, 2nd ring, offline, and history)
  const midSearch = desktop(284, {
    searchOpen: true,
    hasHistory: true,
    offline: true,
    limits: { kind: "rings", count: 2 },
  });
  expect(midSearch.showInboxInline).toBe(true);
  expect(midSearch.limitsRingCount).toBe(1);
  expect(midSearch.showOfflineInline).toBe(false);
  expect(midSearch.showHistoryInline).toBe(false);
  expect(midSearch.showSearchShortcut).toBe(false);

  // Desktop 260px (content 244px): keeps inbox and the primary limit ring entry visible while dropping history and ⌘K
  const col260Search = desktop(244, {
    searchOpen: true,
    hasHistory: true,
    limits: { kind: "rings", count: 2 },
  });
  expect(col260Search.showInboxInline).toBe(true);
  expect(col260Search.limitsRingCount).toBe(1);
  expect(col260Search.showHistoryInline).toBe(false);
  expect(col260Search.showSearchShortcut).toBe(false);

  // Desktop 240px (content 224px): still keeps inbox and the primary stopped-limit entry visible on one row
  const narrowSearch = desktop(224, {
    searchOpen: true,
    hasHistory: true,
    limits: { kind: "stopped", widths: STOPPED_WIDTHS },
  });
  expect(narrowSearch.showInboxInline).toBe(true);
  expect(narrowSearch.limitsRingCount).toBe(1);
  expect(narrowSearch.showOfflineInline).toBe(false);
  expect(narrowSearch.showHistoryInline).toBe(false);
  expect(narrowSearch.showSearchShortcut).toBe(false);
  expect(narrowSearch.showOverflowMenu).toBe(false);
  expect(narrowSearch.stoppedForm).toBeNull();
  expect(narrowSearch.compactSearch).toBe(true);

  // Desktop 273px→274px with hover rail open (inner 219px→220px): stays compact so input never jumps narrower
  const railOpen219 = desktop(219, { searchOpen: true, limits: { kind: "stopped", widths: STOPPED_WIDTHS } });
  const railOpen220 = desktop(220, { searchOpen: true, limits: { kind: "stopped", widths: STOPPED_WIDTHS } });
  expect(railOpen219.compactSearch).toBe(true);
  expect(railOpen220.compactSearch).toBe(true);

  // Desktop 240px with hover rail open during search (content 186px): switches to compactSearch so input stays readable beside inbox and primary ring
  const railOpenSearch = desktop(186, {
    searchOpen: true,
    limits: { kind: "stopped", widths: STOPPED_WIDTHS },
  });
  expect(railOpenSearch.showInboxInline).toBe(true);
  expect(railOpenSearch.limitsRingCount).toBe(1);
  expect(railOpenSearch.compactSearch).toBe(true);

  // Phone 390px (content 366px): keeps inbox and both limit rings inline during search
  const phone390Search = resolveHeaderLayout({
    width: 366,
    surface: "phone",
    searchOpen: true,
    hasHistory: true,
    offline: false,
    limits: { kind: "rings", count: 2 },
    project: ACCOUNT_PROJECT,
  });
  expect(phone390Search.showInboxInline).toBe(true);
  expect(phone390Search.limitsRingCount).toBe(2);
  expect(phone390Search.showHistoryInline).toBe(false);
  expect(phone390Search.showSearchShortcut).toBe(false);

  // Phone 320px (content 296px): keeps inbox and 1 primary limit ring (both normal 2-ring and stopped) while protecting >= 120px input
  const phone320Search = resolveHeaderLayout({
    width: 296,
    surface: "phone",
    searchOpen: true,
    hasHistory: true,
    offline: false,
    limits: { kind: "rings", count: 2 },
    project: ACCOUNT_PROJECT,
  });
  expect(phone320Search.showInboxInline).toBe(true);
  expect(phone320Search.limitsRingCount).toBe(1);
  expect(phone320Search.showHistoryInline).toBe(false);
  expect(phone320Search.showSearchShortcut).toBe(false);

  const phone320StoppedSearch = resolveHeaderLayout({
    width: 296,
    surface: "phone",
    searchOpen: true,
    hasHistory: true,
    offline: false,
    limits: { kind: "stopped", widths: STOPPED_WIDTHS },
    project: ACCOUNT_PROJECT,
  });
  expect(phone320StoppedSearch.showInboxInline).toBe(true);
  expect(phone320StoppedSearch.limitsRingCount).toBe(1);
  expect(phone320StoppedSearch.stoppedForm).toBeNull();
});
