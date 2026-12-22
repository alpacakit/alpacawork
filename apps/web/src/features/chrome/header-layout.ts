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
 * Progressive desktop layout modes from widest to narrowest (search is low-priority and lives in the project menu / ⌘K):
 * - `full`: Analysis, Automations, Change history, and Inbox all inline (no `⋯` button); `< >` inline when history exists
 * - `fold-views`: Analysis, Automations, and Change history fold into `⋯`; `⋯`, Inbox, and `< >` stay inline
 * - `fold-all`: `< >` also folds into `⋯`; only primary status (`Offline`, `Limits`), `⋯`, and `Inbox` stay inline
 */
export type HeaderMode = "full" | "fold-views" | "fold-all";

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
  /** Whether the desktop `⌘ K` hint fits inside the expanded `<SearchField>` without cramping input or hiding actions. */
  showSearchShortcut: boolean;
  /** Tightens search field chrome when a very narrow list leaves little room beside inbox and primary ring. */
  compactSearch: boolean;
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
  projectMenuSize: number;
  projectMenuSep: number;
  projectTileSize: ProjectTileSize;
  projectTileMarkOnlySize: ProjectTileSize;
  /** Minimum heading room required to keep `full` (all primary views inline) looking balanced. */
  fullModeHeadingFloor: number;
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
    offlineWidth: 22,
    usageRingSize: 24,
    limitsPad: 4,
    limitsMinWidth: 32,
    stoppedTextGap: 6,
    stoppedTextEndPad: 10,
    projectPad: 4,
    projectGap: 4,
    projectMenuSize: 18,
    projectMenuSep: 6,
    projectTileSize: 20,
    projectTileMarkOnlySize: 24,
    fullModeHeadingFloor: 112,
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
    projectMenuSize: 18,
    projectMenuSep: 6,
    projectTileSize: 20,
    projectTileMarkOnlySize: 24,
    fullModeHeadingFloor: 0,
    stoppedProtectText: PROJECT_LABEL_TRUNCATE_MIN,
  },
};

const SECONDARY_VIEW_COUNT = 3;
/** How much of a long name without an alias must show before `< >` may stand beside it. */
const CUT_NAME_ROOM = 200;

/** Shared horizontal geometry for `<SearchField>` inside the search header; layout math and CSS both read these constants. */
export const SEARCH_FIELD_SPEC = {
  /** Minimum search `<input>` width preserved before dropping right-side header accessories. */
  inputMinWidth: 120,
  paddingX: 8,
  gap: 8,
  iconSize: 16,
  borderWidth: 1,
  /** Room for the desktop search shortcut, including the gap and the wider Ctrl+K label. */
  shortcutReserveWidth: 52,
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

function projectMarkOnlyWidth(spec: HeaderSpec): number {
  return spec.projectMenuSize + spec.projectMenuSep + spec.projectGap + spec.projectTileMarkOnlySize + spec.projectPad;
}

/** What stands before the name: the menu icon, then the project's tile (every project's name has none). */
function projectLabelOverhead(kind: ProjectHeaderKind, spec: HeaderSpec): number {
  const tile = kind === "all" ? 0 : spec.projectGap + spec.projectTileSize;
  return spec.projectMenuSize + spec.projectMenuSep + spec.projectGap + tile + spec.projectPad;
}

function trailingWidth(mode: HeaderMode, surface: HeaderSurface, spec: HeaderSpec): number {
  if (surface === "phone") return spec.controlSize;
  const secondary = spec.controlSize * SECONDARY_VIEW_COUNT + spec.clusterGap * (SECONDARY_VIEW_COUNT - 1);
  if (mode === "full") {
    return secondary + spec.clusterGap + spec.controlSize;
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
  const overhead = projectLabelOverhead(project.kind, spec);
  // Never keep secondary views inline at the cost of collapsing a readable project name down to mark-only:
  // require enough heading room for the configured short/full label, the single-project truncation floor, or the
  // whole of "All projects", which is never cut.
  const minTextRoom = project.shortWidth !== undefined
    ? Math.min(project.fullWidth, project.shortWidth)
    : project.kind === "all" ? project.fullWidth : Math.min(project.fullWidth, PROJECT_LABEL_TRUNCATE_MIN);
  const fullHeadingNeed = Math.max(spec.fullModeHeadingFloor, overhead + minTextRoom);

  const fullRemaining = width - actionsTotalWidth("full", "desktop", hasHistory, offline, limits, spec);
  if (fullRemaining >= fullHeadingNeed) {
    return "full";
  }

  if (!hasHistory) return "fold-views";

  // Once the views are folded, `< >` gives way only to a project's name. Beside a name it needs the alias, or the name
  // whole (a long one, `CUT_NAME_ROOM` of it). "All projects" is never cut and its mark says as much, so it yields to
  // `< >`; and where a project shows only its mark even without `< >`, no name is lost.
  const room = width - actionsTotalWidth("fold-views", "desktop", true, offline, limits, spec);
  const roomWithoutHistory = width - actionsTotalWidth("fold-all", "desktop", true, offline, limits, spec);
  const nameYields = project.kind === "all" || projectDisplayIn(roomWithoutHistory - overhead, project).stage === 3;
  const nameNeed = project.shortWidth !== undefined ? minTextRoom : Math.min(project.fullWidth, CUT_NAME_ROOM);
  const need = nameYields ? projectMarkOnlyWidth(spec) : overhead + nameNeed;
  return room >= need ? "fold-views" : "fold-all";
}

function projectDisplayIn(textRoom: number, project: HeaderProjectMetric) {
  return resolveProjectHeaderDisplay(
    textRoom,
    { label: project.fullLabel, width: project.fullWidth },
    project.shortLabel && project.shortWidth !== undefined ? { label: project.shortLabel, width: project.shortWidth } : undefined,
    project.kind,
  );
}

function chooseStoppedForm(
  headingRoom: number,
  input: HeaderLayoutInput,
  spec: HeaderSpec,
): { form: HeaderStoppedForm | null; width: number } {
  // Phone always collapses stopped limits to the ring-only indicator; full reset details live in the limits sheet.
  if (input.surface === "phone" || input.limits.kind !== "stopped") return { form: null, width: 0 };
  if (!Number.isFinite(headingRoom)) return { form: "full", width: 0 };
  const overhead = projectLabelOverhead(input.project.kind, spec);
  const fullNeed = overhead + input.project.fullWidth;
  const shortNeed = input.project.shortWidth !== undefined ? overhead + input.project.shortWidth : Infinity;
  const protectedHeading = Math.max(
    projectMarkOnlyWidth(spec),
    Math.min(fullNeed, shortNeed, overhead + spec.stoppedProtectText),
  );
  const stoppedTextChrome = spec.stoppedTextGap + (spec.stoppedTextEndPad - spec.limitsPad);
  const budget = headingRoom - protectedHeading - stoppedTextChrome;
  if (!(budget > 0)) return { form: null, width: 0 };
  const form = resolveStoppedForm(budget, input.limits.widths, HEADER_STOPPED_FORMS);
  if (!form) return { form: null, width: 0 };
  return { form, width: stoppedTextChrome + input.limits.widths[form] };
}

/**
 * Shared priority packer for status indicators when horizontal space is tight (`fold-all` and `searchOpen`):
 * primary limit ring (including stopped-limit popup entry) > offline mark > second limit ring.
 */
function fitStatusCluster(
  budget: number,
  offline: boolean,
  fullRings: 0 | 1 | 2,
  spec: HeaderSpec,
  requirePrimaryRing = false,
): { limitsRingCount: 0 | 1 | 2; showOfflineInline: boolean } {
  const cost = (showOffline: boolean, rings: 0 | 1 | 2) => {
    const status = statusClusterWidth(showOffline, rings, spec);
    return status > 0 ? status + spec.actionsGap : 0;
  };

  let limitsRingCount: 0 | 1 | 2 = 0;
  if (fullRings >= 1 && (requirePrimaryRing || cost(false, 1) <= budget)) {
    limitsRingCount = 1;
  }
  const showOfflineInline = offline && cost(true, limitsRingCount) <= budget;
  if (limitsRingCount === 1 && fullRings === 2 && cost(showOfflineInline, 2) <= budget) {
    limitsRingCount = 2;
  }
  return { limitsRingCount, showOfflineInline };
}

/**
 * Single-row layout while search is expanded: always preserve the right-anchored inbox tray and the primary limits
 * ring entry (including stopped-limit reset details), then add offline mark, second limits ring, history buttons,
 * and finally the desktop `⌘ K` hint from remaining surplus while keeping the search field comfortably wide.
 */
interface SearchHeaderMetrics {
  sectionGap: number;
  actionsGap: number;
  searchPad: number;
  searchGap: number;
  searchIconSize: number;
}

const COMPACT_SEARCH_METRICS: Readonly<SearchHeaderMetrics> = {
  sectionGap: 4,
  actionsGap: 4,
  searchPad: 6,
  searchGap: 0,
  searchIconSize: 0,
};

/** Single Owner for search-header spacing/padding used by both width math and inline CSS variables. */
function searchHeaderMetrics(surface: HeaderSurface, compactSearch: boolean): SearchHeaderMetrics {
  if (compactSearch && surface === "desktop") return COMPACT_SEARCH_METRICS;
  const spec = HEADER_SPECS[surface];
  return {
    sectionGap: spec.sectionGap,
    actionsGap: spec.actionsGap,
    searchPad: SEARCH_FIELD_SPEC.paddingX,
    searchGap: SEARCH_FIELD_SPEC.gap,
    searchIconSize: SEARCH_FIELD_SPEC.iconSize,
  };
}

/** Input width needed before restoring full (non-compact) search chrome on desktop without cramping text. */
const NORMAL_SEARCH_RESTORE_INPUT_WIDTH = 90;

function resolveSearchHeaderLayout(input: HeaderLayoutInput, spec: HeaderSpec): HeaderLayout {
  const normalMetrics = searchHeaderMetrics(input.surface, false);
  const searchFieldChromeFor = (m: SearchHeaderMetrics) =>
    SEARCH_FIELD_SPEC.borderWidth * 2 + m.searchPad * 2 + (m.searchIconSize > 0 ? m.searchGap + m.searchIconSize : 0);
  const rightWidthFor = (
    m: SearchHeaderMetrics,
    showHistory: boolean,
    showOffline: boolean,
    limitsRings: 0 | 1 | 2,
    showInbox: boolean,
  ) => {
    const parts: number[] = [];
    if (showHistory) parts.push(historyWidth(spec));
    const status = statusClusterWidth(showOffline, limitsRings, spec);
    if (status > 0) parts.push(status);
    if (showInbox) parts.push(spec.controlSize);
    if (parts.length === 0) return 0;
    return m.sectionGap + parts.reduce((sum, part) => sum + part, 0) + (parts.length - 1) * m.actionsGap;
  };
  const fixedChromeFor = (m: SearchHeaderMetrics) =>
    searchFieldChromeFor(m) + m.sectionGap + spec.controlSize;
  const baseSearchMin = SEARCH_FIELD_SPEC.inputMinWidth + fixedChromeFor(normalMetrics);

  const fullRings = fullLimitsRingCount(input.limits);
  const showInboxInline = true;
  const statusBudget = input.width - (baseSearchMin + normalMetrics.sectionGap + spec.controlSize);
  const { limitsRingCount: fittedRings, showOfflineInline } = fitStatusCluster(
    statusBudget,
    input.offline,
    fullRings,
    spec,
    true,
  );
  const limitsRingCount = fittedRings;

  const fits = (
    m: SearchHeaderMetrics,
    showHistory: boolean,
    showOffline: boolean,
    limitsRings: 0 | 1 | 2,
    showInbox: boolean,
    showShortcut: boolean,
    minInput: number = SEARCH_FIELD_SPEC.inputMinWidth,
  ) => {
    const right = rightWidthFor(m, showHistory, showOffline, limitsRings, showInbox);
    const shortcut = showShortcut ? SEARCH_FIELD_SPEC.shortcutReserveWidth : 0;
    return input.width - right >= minInput + fixedChromeFor(m) + shortcut;
  };

  const compactSearch =
    input.surface === "desktop"
    && !fits(normalMetrics, false, showOfflineInline, limitsRingCount, showInboxInline, false, NORMAL_SEARCH_RESTORE_INPUT_WIDTH);
  const metrics = searchHeaderMetrics(input.surface, compactSearch);
  const showHistoryInline =
    input.hasHistory && fits(metrics, true, showOfflineInline, limitsRingCount, showInboxInline, false);
  const showSearchShortcut =
    input.surface === "desktop" && fits(metrics, showHistoryInline, showOfflineInline, limitsRingCount, showInboxInline, true);

  return {
    mode: "full",
    showHistoryInline,
    showOfflineInline,
    limitsRingCount,
    showSearchShortcut,
    compactSearch,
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
  const isDesktop = input.surface === "desktop";
  const showHistoryInline = input.hasHistory && (!isDesktop || mode !== "fold-all");
  const fullRings = fullLimitsRingCount(input.limits);

  // In folded desktop modes (`fold-views` and `fold-all`), protect the right-anchored inbox tray and `⋯` menu by
  // shedding secondary status indicators in priority order so the header never clips past its right edge.
  let limitsRingCount: 0 | 1 | 2 = fullRings;
  let showOfflineInline = input.offline;
  if (isDesktop && mode !== "full") {
    const historyReserve = showHistoryInline ? historyWidth(spec) + spec.actionsGap : 0;
    const fixed = projectMarkOnlyWidth(spec) + spec.sectionGap + historyReserve + trailingWidth(mode, "desktop", spec);
    const fitted = fitStatusCluster(Math.max(0, input.width - fixed), input.offline, fullRings, spec);
    limitsRingCount = fitted.limitsRingCount;
    showOfflineInline = fitted.showOfflineInline;
  }

  const effectiveLimits: HeaderLimitsMetric =
    limitsRingCount === 0
      ? { kind: "none" }
      : input.limits.kind === "rings"
        ? { kind: "rings", count: limitsRingCount }
        : input.limits;
  const baseRight = actionsTotalWidth(mode, input.surface, input.hasHistory, showOfflineInline, effectiveLimits, spec);
  const headingRoomBeforeStopped = Math.max(0, input.width - baseRight);
  const stopped = chooseStoppedForm(headingRoomBeforeStopped, input, spec);
  const headingRoom = Math.max(0, headingRoomBeforeStopped - stopped.width);
  const textRoom = Math.max(0, headingRoom - projectLabelOverhead(input.project.kind, spec));

  const projectDisplay = projectDisplayIn(textRoom, input.project);

  return {
    mode,
    showHistoryInline,
    showOfflineInline,
    limitsRingCount,
    showSearchShortcut: false,
    compactSearch: false,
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
    && a.showSearchShortcut === b.showSearchShortcut
    && a.compactSearch === b.compactSearch
    && a.showSecondaryViewsInline === b.showSecondaryViewsInline
    && a.showInboxInline === b.showInboxInline
    && a.showOverflowMenu === b.showOverflowMenu
    && a.projectStage === b.projectStage
    && a.projectLabel === b.projectLabel
    && a.stoppedForm === b.stoppedForm
  );
}

const SURFACE_STYLE_CACHE: Readonly<Record<HeaderSurface, CSSProperties>> = {
  desktop: buildHeaderVars("desktop", false),
  phone: buildHeaderVars("phone", false),
};

const DESKTOP_COMPACT_SEARCH_STYLE: CSSProperties = buildHeaderVars("desktop", true);

function buildHeaderVars(surface: HeaderSurface, compactSearch: boolean): CSSProperties {
  const spec = HEADER_SPECS[surface];
  const metrics = searchHeaderMetrics(surface, compactSearch);
  return {
    "--inbox-bar-h": `${spec.barHeight}px`,
    "--inbox-ctrl-h": `${spec.controlSize}px`,
    "--inbox-header-gap": `${metrics.sectionGap}px`,
    "--inbox-header-cluster-gap": `${spec.clusterGap}px`,
    "--inbox-actions-gap": `${metrics.actionsGap}px`,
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
    "--project-menu-size": `${spec.projectMenuSize}px`,
    "--project-menu-sep": `${spec.projectMenuSep}px`,
    "--project-mark-only-min": `${projectMarkOnlyWidth(spec)}px`,
    "--inbox-search-border": `${SEARCH_FIELD_SPEC.borderWidth}px`,
    "--inbox-search-pad": `${metrics.searchPad}px`,
    "--inbox-search-gap": `${metrics.searchGap}px`,
    "--inbox-search-icon": `${SEARCH_FIELD_SPEC.iconSize}px`,
  } as CSSProperties;
}

/** Stable inline CSS custom properties tying rendered header geometry directly to `HEADER_SPECS`. */
export function headerLayoutVars(surface: HeaderSurface, compactSearch = false): CSSProperties {
  return compactSearch && surface === "desktop" ? DESKTOP_COMPACT_SEARCH_STYLE : SURFACE_STYLE_CACHE[surface];
}
