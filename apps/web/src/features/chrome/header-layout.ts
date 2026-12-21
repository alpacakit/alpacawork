import type { CSSProperties, RefObject } from "react";
import type { ProjectTileSize } from "@/components/ui/project-tile";
import { resolveStoppedForm, type StoppedForm } from "@/domain/limits";
import {
  PROJECT_LABEL_TRUNCATE_MIN,
  resolveProjectHeaderDisplay,
  type ProjectHeaderKind,
  type ProjectHeaderStage,
} from "./project-header-display";

/**
 * Single authoritative Owner for responsive single-row header layout and geometry across desktop and phone.
 *
 * Every dimension (exposed to CSS via `headerLayoutVars`) and every width decision — progressive folding into the
 * desktop overflow menu (`⋯`), inline vs. menu history navigation (`< >`), desktop-only stopped-limit wording vs.
 * ring-only, single-row search-open preservation of the right-anchored inbox tray, and 3-stage project heading
 * shortening — is computed here from one shared geometry table and measured intrinsic text widths.
 */
export type HeaderSurface = "desktop" | "phone";

/** Stopped-limit forms the desktop header can display beside the ring (never the timeless `word` fallback). */
export const HEADER_STOPPED_FORMS = ["full", "compact", "short", "brief"] as const satisfies readonly StoppedForm[];
export type HeaderStoppedForm = typeof HEADER_STOPPED_FORMS[number];

/**
 * Progressive desktop layout modes from widest to narrowest:
 * - `full`: all actions inline (no `⋯` button); inbox anchored at the far right
 * - `fold-views`: Analysis, Automations, and Change history fold into `⋯`; Search, `⋯`, Inbox, and `< >` stay inline
 * - `fold-tools`: Search also folds into `⋯`; `⋯`, Inbox, and `< >` stay inline
 * - `fold-all`: `< >` also folds into `⋯`; only primary status (`Offline`, `Limits`), `⋯`, and `Inbox` stay inline
 */
export type HeaderMode = "full" | "fold-views" | "fold-tools" | "fold-all";

export type HeaderLimitsMetric =
  | { kind: "none" }
  | { kind: "rings"; count: number }
  | { kind: "stopped"; widths: Readonly<Record<HeaderStoppedForm, number>> };

export interface HeaderProjectMetric {
  kind: ProjectHeaderKind;
  fullLabel: string;
  fullWidth: number;
  shortLabel?: string;
  shortWidth?: number;
}

export interface HeaderLayoutInput {
  /** Content-box width of `<header>` (horizontal padding excluded). */
  width: number;
  surface: HeaderSurface;
  searchOpen: boolean;
  hasHistory: boolean;
  offline: boolean;
  limits: HeaderLimitsMetric;
  project: HeaderProjectMetric;
}

export interface HeaderPopupHandle {
  /** Ref to the open popup's rendered dialog surface (provided by `Popup`'s `surfaceRef`). */
  surfaceRef: RefObject<HTMLElement | null>;
  /** Logical header action name represented by a focused element inside this popup. */
  actionFor: (target: Element) => string;
  close: () => void;
  focusFirst?: () => boolean;
}

export interface HeaderLayout {
  mode: HeaderMode;
  showHistoryInline: boolean;
  showOfflineInline: boolean;
  /** Number of inline limit rings shown (`0` hides `LimitsMenu`; `1` shows the primary ring; `2` shows up to two). */
  limitsRingCount: 0 | 1 | 2;
  showSearchInline: boolean;
  /** Whether the desktop `⌘ K` hint fits inside the expanded `<SearchField>` without cramping input or hiding actions. */
  showSearchShortcut: boolean;
  showSecondaryViewsInline: boolean;
  showInboxInline: boolean;
  showOverflowMenu: boolean;
  projectStage: ProjectHeaderStage;
  projectLabel: string | null;
  stoppedForm: HeaderStoppedForm | null;
}

/** Shared pixel geometry for one header surface; both layout math and CSS custom properties read from this table. */
export interface HeaderSpec {
  barHeight: number;
  controlSize: number;
  sectionGap: number;
  clusterGap: number;
  actionsGap: number;
  historyTarget: number;
  historyGap: number;
  offlineWidth: number;
  usageRingSize: number;
  limitsPad: number;
  limitsMinWidth: number;
  stoppedTextGap: number;
  stoppedTextEndPad: number;
  projectPad: number;
  projectGap: number;
  projectChevronSize: number;
  projectMenuSize: number;
  projectMenuSep: number;
  projectTileSize: ProjectTileSize;
  projectTileMarkOnlySize: ProjectTileSize;
  /** Minimum heading room required to keep `full` (all actions inline) looking balanced. */
  fullModeHeadingFloor: number;
  /** Minimum heading room required to keep `fold-views` (Search inline) looking balanced. */
  foldViewsHeadingFloor: number;
  /** Minimum gap cushion beyond the project mark to keep `< >` inline in `fold-tools`. */
  inlineHistoryCushion: number;
  /** Preferred text room protected before spending surplus space on stopped reset text. */
  stoppedProtectText: number;
}

export const HEADER_SPECS: Readonly<Record<HeaderSurface, HeaderSpec>> = {
  desktop: {
    barHeight: 44,
    controlSize: 32,
    sectionGap: 6,
    clusterGap: 4,
    actionsGap: 6,
    historyTarget: 28,
    historyGap: 2,
    offlineWidth: 28,
    usageRingSize: 24,
    limitsPad: 4,
    limitsMinWidth: 32,
    stoppedTextGap: 6,
    stoppedTextEndPad: 10,
    projectPad: 4,
    projectGap: 4,
    projectChevronSize: 14,
    projectMenuSize: 0,
    projectMenuSep: 0,
    projectTileSize: 20,
    projectTileMarkOnlySize: 24,
    fullModeHeadingFloor: 112,
    foldViewsHeadingFloor: 104,
    inlineHistoryCushion: 8,
    stoppedProtectText: PROJECT_LABEL_TRUNCATE_MIN,
  },
  phone: {
    barHeight: 48,
    controlSize: 40,
    sectionGap: 6,
    clusterGap: 4,
    actionsGap: 4,
    historyTarget: 34,
    historyGap: 0,
    offlineWidth: 36,
    usageRingSize: 24,
    limitsPad: 4,
    limitsMinWidth: 36,
    stoppedTextGap: 0,
    stoppedTextEndPad: 4,
    projectPad: 6,
    projectGap: 4,
    projectChevronSize: 0,
    projectMenuSize: 18,
    projectMenuSep: 6,
    projectTileSize: 20,
    projectTileMarkOnlySize: 24,
    fullModeHeadingFloor: 0,
    foldViewsHeadingFloor: 0,
    inlineHistoryCushion: 0,
    stoppedProtectText: PROJECT_LABEL_TRUNCATE_MIN,
  },
};

const SECONDARY_VIEW_COUNT = 3;

/** Shared horizontal geometry for `<SearchField>` inside the search header; layout math and CSS both read these constants. */
export const SEARCH_FIELD_SPEC = {
  /** Minimum search `<input>` width preserved before dropping right-side header accessories. */
  inputMinWidth: 120,
  paddingX: 8,
  gap: 8,
  iconSize: 16,
  borderWidth: 1,
  /** Reserved horizontal room inside `<SearchField>` for the desktop `⌘ K` hint (`gap + chip` with font slack). */
  shortcutReserveWidth: 40,
} as const;

const SEARCH_FIELD_CHROME =
  SEARCH_FIELD_SPEC.borderWidth * 2
  + SEARCH_FIELD_SPEC.paddingX * 2
  + SEARCH_FIELD_SPEC.iconSize
  + SEARCH_FIELD_SPEC.gap;

function historyWidth(spec: HeaderSpec): number {
  return spec.historyTarget * 2 + spec.historyGap;
}

function fullLimitsRingCount(limits: HeaderLimitsMetric): 0 | 1 | 2 {
  if (limits.kind === "none") return 0;
  if (limits.kind === "stopped") return 1;
  if (limits.count <= 0) return 0;
  return limits.count >= 2 ? 2 : 1;
}

function limitsWidthForCount(count: 0 | 1 | 2, spec: HeaderSpec): number {
  if (count === 0) return 0;
  const oneRing = Math.max(spec.limitsMinWidth, spec.usageRingSize + spec.limitsPad * 2);
  if (count === 1) return oneRing;
  return Math.max(spec.limitsMinWidth, spec.usageRingSize * 2 + spec.clusterGap + spec.limitsPad * 2);
}

function statusClusterWidth(showOffline: boolean, limitsRings: 0 | 1 | 2, spec: HeaderSpec): number {
  const lim = limitsWidthForCount(limitsRings, spec);
  const off = showOffline ? spec.offlineWidth : 0;
  if (off > 0 && lim > 0) return off + spec.clusterGap + lim;
  return off + lim;
}

function statusWidth(offline: boolean, limits: HeaderLimitsMetric, spec: HeaderSpec): number {
  return statusClusterWidth(offline, fullLimitsRingCount(limits), spec);
}

function projectMarkOnlyWidth(surface: HeaderSurface): number {
  const spec = HEADER_SPECS[surface];
  if (surface === "phone") {
    return spec.projectMenuSize + spec.projectMenuSep + spec.projectGap + spec.projectTileMarkOnlySize + spec.projectPad;
  }
  return spec.projectTileMarkOnlySize + spec.projectGap + spec.projectChevronSize + spec.projectPad;
}

function projectLabelOverhead(surface: HeaderSurface, kind: ProjectHeaderKind): number {
  const spec = HEADER_SPECS[surface];
  if (surface === "phone") {
    if (kind === "all") return spec.projectMenuSize + spec.projectMenuSep + spec.projectGap + spec.projectPad;
    return spec.projectMenuSize + spec.projectMenuSep + spec.projectGap * 2 + spec.projectTileSize + spec.projectPad;
  }
  return spec.projectTileSize + spec.projectGap * 2 + spec.projectChevronSize + spec.projectPad;
}

function trailingWidth(mode: HeaderMode, surface: HeaderSurface, spec: HeaderSpec): number {
  if (surface === "phone") return spec.controlSize;
  const secondary = spec.controlSize * SECONDARY_VIEW_COUNT + spec.clusterGap * (SECONDARY_VIEW_COUNT - 1);
  if (mode === "full") {
    return spec.controlSize + spec.clusterGap + secondary + spec.clusterGap + spec.controlSize;
  }
  if (mode === "fold-views") {
    return spec.controlSize + spec.clusterGap + spec.controlSize + spec.clusterGap + spec.controlSize;
  }
  return spec.controlSize + spec.clusterGap + spec.controlSize;
}

/** Total width consumed by right-side actions plus the gap separating them from the project heading. */
function actionsTotalWidth(
  mode: HeaderMode,
  surface: HeaderSurface,
  hasHistory: boolean,
  offline: boolean,
  limits: HeaderLimitsMetric,
  spec: HeaderSpec,
): number {
  const parts: number[] = [];
  const showHistory = surface === "phone" ? hasHistory : hasHistory && mode !== "fold-all";
  if (showHistory) parts.push(historyWidth(spec));
  const status = statusWidth(offline, limits, spec);
  if (status > 0) parts.push(status);
  const trailing = trailingWidth(mode, surface, spec);
  if (trailing > 0) parts.push(trailing);
  if (parts.length === 0) return 0;
  const internalGaps = (parts.length - 1) * spec.actionsGap;
  return spec.sectionGap + parts.reduce((sum, part) => sum + part, 0) + internalGaps;
}

function chooseDesktopMode(input: HeaderLayoutInput, spec: HeaderSpec): HeaderMode {
  const { width, hasHistory, offline, limits, project } = input;
  const overhead = projectLabelOverhead("desktop", project.kind);
  const readableTarget = overhead + PROJECT_LABEL_TRUNCATE_MIN;
  const fullNeed = overhead + project.fullWidth;
  const shortNeed = project.shortWidth !== undefined ? overhead + project.shortWidth : Infinity;

  const fullRemaining = width - actionsTotalWidth("full", "desktop", hasHistory, offline, limits, spec);
  if (fullRemaining >= Math.max(spec.fullModeHeadingFloor, Math.min(fullNeed, readableTarget))) {
    return "full";
  }

  const foldViewsRemaining = width - actionsTotalWidth("fold-views", "desktop", hasHistory, offline, limits, spec);
  if (foldViewsRemaining >= Math.max(spec.foldViewsHeadingFloor, Math.min(fullNeed, shortNeed, readableTarget))) {
    return "fold-views";
  }

  if (!hasHistory) return "fold-tools";

  const foldToolsRemaining = width - actionsTotalWidth("fold-tools", "desktop", true, offline, limits, spec);
  if (foldToolsRemaining >= projectMarkOnlyWidth("desktop") + spec.inlineHistoryCushion) {
    return "fold-tools";
  }

  return "fold-all";
}

function chooseStoppedForm(
  headingRoom: number,
  input: HeaderLayoutInput,
  spec: HeaderSpec,
): { form: HeaderStoppedForm | null; width: number } {
  // Phone always collapses stopped limits to the ring-only indicator; full reset details live in the limits sheet.
  if (input.surface === "phone" || input.limits.kind !== "stopped") return { form: null, width: 0 };
  if (!Number.isFinite(headingRoom)) return { form: "full", width: 0 };
  const overhead = projectLabelOverhead(input.surface, input.project.kind);
  const fullNeed = overhead + input.project.fullWidth;
  const shortNeed = input.project.shortWidth !== undefined ? overhead + input.project.shortWidth : Infinity;
  const protectedHeading = Math.max(
    projectMarkOnlyWidth(input.surface),
    Math.min(fullNeed, shortNeed, overhead + spec.stoppedProtectText),
  );
  const stoppedTextChrome = spec.stoppedTextGap + (spec.stoppedTextEndPad - spec.limitsPad);
  const budget = headingRoom - protectedHeading - stoppedTextChrome;
  if (!(budget > 0)) return { form: null, width: 0 };
  const form = resolveStoppedForm(budget, input.limits.widths, HEADER_STOPPED_FORMS);
  if (!form) return { form: null, width: 0 };
  return { form, width: stoppedTextChrome + input.limits.widths[form] };
}

function searchActionsTotalWidth(
  showHistory: boolean,
  showOffline: boolean,
  limitsRings: 0 | 1 | 2,
  showInbox: boolean,
  spec: HeaderSpec,
): number {
  const parts: number[] = [];
  if (showHistory) parts.push(historyWidth(spec));
  const status = statusClusterWidth(showOffline, limitsRings, spec);
  if (status > 0) parts.push(status);
  if (showInbox) parts.push(spec.controlSize);
  if (parts.length === 0) return 0;
  return spec.sectionGap + parts.reduce((sum, part) => sum + part, 0) + (parts.length - 1) * spec.actionsGap;
}

/**
 * Single-row layout while search is expanded: keep the search input comfortably editable (`>= inputMinWidth`) while
 * retaining the right-anchored inbox tray first, then the primary limits ring entry (including stopped limits), then
 * offline mark, second limits ring, history buttons, and finally the desktop `⌘ K` hint only from remaining surplus.
 */
function resolveSearchHeaderLayout(input: HeaderLayoutInput, spec: HeaderSpec): HeaderLayout {
  const baseSearchMin =
    SEARCH_FIELD_SPEC.inputMinWidth + SEARCH_FIELD_CHROME + spec.sectionGap + spec.controlSize;
  const fits = (
    showHistory: boolean,
    showOffline: boolean,
    limitsRings: 0 | 1 | 2,
    showInbox: boolean,
    showShortcut: boolean,
  ) => {
    const right = searchActionsTotalWidth(showHistory, showOffline, limitsRings, showInbox, spec);
    const shortcut = showShortcut ? SEARCH_FIELD_SPEC.shortcutReserveWidth : 0;
    return input.width - right >= baseSearchMin + shortcut;
  };

  const fullRings = fullLimitsRingCount(input.limits);
  const showInboxInline = fits(false, false, 0, true, false);
  let limitsRingCount: 0 | 1 | 2 = 0;
  if (showInboxInline && fullRings >= 1 && fits(false, false, 1, true, false)) {
    limitsRingCount = 1;
  }
  const showOfflineInline =
    showInboxInline && input.offline && fits(false, true, limitsRingCount, true, false);
  if (limitsRingCount === 1 && fullRings === 2 && fits(false, showOfflineInline, 2, true, false)) {
    limitsRingCount = 2;
  }
  const showHistoryInline =
    showInboxInline && input.hasHistory && fits(true, showOfflineInline, limitsRingCount, true, false);
  const showSearchShortcut =
    input.surface === "desktop" && fits(showHistoryInline, showOfflineInline, limitsRingCount, showInboxInline, true);

  return {
    mode: "full",
    showHistoryInline,
    showOfflineInline,
    limitsRingCount,
    showSearchInline: false,
    showSearchShortcut,
    showSecondaryViewsInline: false,
    showInboxInline,
    showOverflowMenu: false,
    projectStage: 1,
    projectLabel: input.project.fullLabel,
    stoppedForm: null,
  };
}

export function resolveHeaderLayout(input: HeaderLayoutInput): HeaderLayout {
  const spec = HEADER_SPECS[input.surface];
  if (input.searchOpen) return resolveSearchHeaderLayout(input, spec);

  const mode: HeaderMode = input.surface === "phone" ? "full" : chooseDesktopMode(input, spec);
  const baseRight = actionsTotalWidth(mode, input.surface, input.hasHistory, input.offline, input.limits, spec);
  const headingRoomBeforeStopped = Math.max(0, input.width - baseRight);
  const stopped = chooseStoppedForm(headingRoomBeforeStopped, input, spec);
  const headingRoom = Math.max(0, headingRoomBeforeStopped - stopped.width);
  const textRoom = Math.max(0, headingRoom - projectLabelOverhead(input.surface, input.project.kind));

  const projectDisplay = resolveProjectHeaderDisplay(
    textRoom,
    { label: input.project.fullLabel, width: input.project.fullWidth },
    input.project.shortLabel && input.project.shortWidth !== undefined
      ? { label: input.project.shortLabel, width: input.project.shortWidth }
      : undefined,
    input.project.kind,
  );

  const isDesktop = input.surface === "desktop";
  return {
    mode,
    showHistoryInline: input.hasHistory && (!isDesktop || mode !== "fold-all"),
    showOfflineInline: input.offline,
    limitsRingCount: fullLimitsRingCount(input.limits),
    showSearchInline: isDesktop && (mode === "full" || mode === "fold-views"),
    showSearchShortcut: false,
    showSecondaryViewsInline: isDesktop && mode === "full",
    showInboxInline: true,
    showOverflowMenu: isDesktop && mode !== "full",
    projectStage: projectDisplay.stage,
    projectLabel: projectDisplay.label,
    stoppedForm: stopped.form,
  };
}

export function headerLayoutEqual(a: HeaderLayout, b: HeaderLayout): boolean {
  return (
    a.mode === b.mode
    && a.showHistoryInline === b.showHistoryInline
    && a.showOfflineInline === b.showOfflineInline
    && a.limitsRingCount === b.limitsRingCount
    && a.showSearchInline === b.showSearchInline
    && a.showSearchShortcut === b.showSearchShortcut
    && a.showSecondaryViewsInline === b.showSecondaryViewsInline
    && a.showInboxInline === b.showInboxInline
    && a.showOverflowMenu === b.showOverflowMenu
    && a.projectStage === b.projectStage
    && a.projectLabel === b.projectLabel
    && a.stoppedForm === b.stoppedForm
  );
}

const SURFACE_STYLE_CACHE: Readonly<Record<HeaderSurface, CSSProperties>> = {
  desktop: buildHeaderVars("desktop"),
  phone: buildHeaderVars("phone"),
};

function buildHeaderVars(surface: HeaderSurface): CSSProperties {
  const spec = HEADER_SPECS[surface];
  return {
    "--inbox-bar-h": `${spec.barHeight}px`,
    "--inbox-ctrl-h": `${spec.controlSize}px`,
    "--inbox-header-gap": `${spec.sectionGap}px`,
    "--inbox-header-cluster-gap": `${spec.clusterGap}px`,
    "--inbox-actions-gap": `${spec.actionsGap}px`,
    "--inbox-history-target": `${spec.historyTarget}px`,
    "--inbox-history-gap": `${spec.historyGap}px`,
    "--inbox-offline-w": `${spec.offlineWidth}px`,
    "--usage-ring-size": `${spec.usageRingSize}px`,
    "--inbox-limits-pad": `${spec.limitsPad}px`,
    "--inbox-limits-min-w": `${spec.limitsMinWidth}px`,
    "--inbox-limits-stopped-gap": `${spec.stoppedTextGap}px`,
    "--inbox-limits-stopped-end-pad": `${spec.stoppedTextEndPad}px`,
    "--inbox-project-pad": `${spec.projectPad}px`,
    "--project-gap": `${spec.projectGap}px`,
    "--project-chevron-size": `${spec.projectChevronSize}px`,
    "--project-menu-size": `${spec.projectMenuSize}px`,
    "--project-menu-sep": `${spec.projectMenuSep}px`,
    "--project-mark-only-min": `${projectMarkOnlyWidth(surface)}px`,
    "--inbox-search-border": `${SEARCH_FIELD_SPEC.borderWidth}px`,
    "--inbox-search-pad": `${SEARCH_FIELD_SPEC.paddingX}px`,
    "--inbox-search-gap": `${SEARCH_FIELD_SPEC.gap}px`,
    "--inbox-search-icon": `${SEARCH_FIELD_SPEC.iconSize}px`,
  } as CSSProperties;
}

/** Stable inline CSS custom properties tying rendered header geometry directly to `HEADER_SPECS`. */
export function headerLayoutVars(surface: HeaderSurface): CSSProperties {
  return SURFACE_STYLE_CACHE[surface];
}
