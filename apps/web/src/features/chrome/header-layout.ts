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
  /** The primary pointer is a finger. */
  coarse?: boolean;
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
    sectionGap: 4,
    clusterGap: 4,
    actionsGap: 4,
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
    sectionGap: 8,
    clusterGap: 8,
    actionsGap: 8,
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

/** A wide touch screen keeps neighbouring marks 12 apart (HEAD_MARK_GAP), so each 32px face is pressed across 44. */
function headerSpec(surface: HeaderSurface, coarse: boolean): HeaderSpec {
  const spec = HEADER_SPECS[surface];
  return coarse && surface === "desktop" ? { ...spec, sectionGap: 12, clusterGap: 12, actionsGap: 12 } : spec;
}

/** Between the two rings inside the one limits button, whatever the room between buttons. */
const LIMITS_RING_GAP = 4;

const SECONDARY_VIEW_COUNT = 3;

/** Shared horizontal geometry for the search field's frame in the search header; layout math and CSS both read these constants. */
export const SEARCH_FIELD_SPEC = {
  /** Minimum search `<input>` width preserved before dropping right-side header accessories. */
  inputMinWidth: 120,
  paddingX: 12,
  gap: 8,
  iconSize: 16,
} as const;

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
  return Math.max(spec.limitsMinWidth, spec.usageRingSize * 2 + LIMITS_RING_GAP + spec.limitsPad * 2);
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
  return spec.projectMenuSize + spec.projectMenuSep + spec.projectGap + spec.projectTileMarkOnlySize + spec.projectPad * 2;
}

/** What stands before the name: the menu icon, then the project's tile (every project's name has none). */
function projectLabelOverhead(kind: ProjectHeaderKind, spec: HeaderSpec): number {
  const tile = kind === "all" ? 0 : spec.projectGap + spec.projectTileSize;
  return spec.projectMenuSize + spec.projectMenuSep + spec.projectGap + tile + spec.projectPad * 2;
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

/** The room a project's name takes to be read: its shortest label, the single-project truncation floor, or the whole of
 *  "All projects", which is never cut. */
function readableHeadingWidth({ project }: HeaderLayoutInput, spec: HeaderSpec): number {
  const text = project.shortWidth !== undefined
    ? Math.min(project.fullWidth, project.shortWidth)
    : project.kind === "all" ? project.fullWidth : Math.min(project.fullWidth, PROJECT_LABEL_TRUNCATE_MIN);
  return projectLabelOverhead(project.kind, spec) + text;
}

/** The desktop header's form, and the room its heading keeps from the status marks. */
function chooseDesktopMode(input: HeaderLayoutInput, spec: HeaderSpec): { mode: HeaderMode; heading: number } {
  const { width, hasHistory, offline, limits } = input;
  const named = readableHeadingWidth(input, spec);
  const besideActions = (mode: HeaderMode, shown: HeaderLimitsMetric) =>
    width - actionsTotalWidth(mode, "desktop", hasHistory, offline, shown, spec);

  // Never keep secondary views inline at the cost of the project's name.
  if (besideActions("full", limits) >= Math.max(spec.fullModeHeadingFloor, named)) return { mode: "full", heading: named };

  // The views folded, `< >` and then the second limits ring give way, only where that makes the name readable: it says
  // where the list is, `< >` is one press away in `⋯`, and the first ring opens both limits. In a column too narrow for
  // the name either way, they use the room.
  const beside = besideActions("fold-views", limits);
  if (beside >= named) return { mode: "fold-views", heading: named };
  const primary: HeaderLimitsMetric = limits.kind === "rings" && limits.count > 1 ? { kind: "rings", count: 1 } : limits;
  const folded: HeaderMode = hasHistory ? "fold-all" : "fold-views";
  if (besideActions(folded, primary) >= named) return { mode: folded, heading: named };
  const mark = projectMarkOnlyWidth(spec);
  return { mode: beside >= mark ? "fold-views" : folded, heading: mark };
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
 * ring entry (including stopped-limit reset details), then add offline mark, second limits ring and history buttons
 * from remaining surplus while keeping the search field comfortably wide.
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
function searchHeaderMetrics(surface: HeaderSurface, compactSearch: boolean, coarse: boolean): SearchHeaderMetrics {
  if (compactSearch && surface === "desktop") return COMPACT_SEARCH_METRICS;
  const spec = headerSpec(surface, coarse);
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
  const normalMetrics = searchHeaderMetrics(input.surface, false, input.coarse ?? false);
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
  // What of the field is not the input: its start padding and icon, and the close button at its end, which with the
  // frame's two borders is one control wide.
  const fixedChromeFor = (m: SearchHeaderMetrics) =>
    m.searchPad + (m.searchIconSize > 0 ? m.searchGap + m.searchIconSize : 0) + spec.controlSize;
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
    minInput: number = SEARCH_FIELD_SPEC.inputMinWidth,
  ) => {
    const right = rightWidthFor(m, showHistory, showOffline, limitsRings, showInbox);
    return input.width - right >= minInput + fixedChromeFor(m);
  };

  const compactSearch =
    input.surface === "desktop"
    && !fits(normalMetrics, false, showOfflineInline, limitsRingCount, showInboxInline, NORMAL_SEARCH_RESTORE_INPUT_WIDTH);
  const metrics = searchHeaderMetrics(input.surface, compactSearch, input.coarse ?? false);
  const showHistoryInline =
    input.hasHistory && fits(metrics, true, showOfflineInline, limitsRingCount, showInboxInline);

  return {
    mode: "full",
    showHistoryInline,
    showOfflineInline,
    limitsRingCount,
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
  const spec = headerSpec(input.surface, input.coarse ?? false);
  if (input.searchOpen) return resolveSearchHeaderLayout(input, spec);

  const { mode, heading } = input.surface === "phone" ? { mode: "full" as const, heading: 0 } : chooseDesktopMode(input, spec);
  const isDesktop = input.surface === "desktop";
  const showHistoryInline = input.hasHistory && (!isDesktop || mode !== "fold-all");
  const fullRings = fullLimitsRingCount(input.limits);

  // In folded desktop modes (`fold-views` and `fold-all`), protect the right-anchored inbox tray and `⋯` menu by
  // shedding secondary status indicators in priority order so the header never clips past its right edge.
  let limitsRingCount: 0 | 1 | 2 = fullRings;
  let showOfflineInline = input.offline;
  if (isDesktop && mode !== "full") {
    const historyReserve = showHistoryInline ? historyWidth(spec) + spec.actionsGap : 0;
    const fixed = heading + spec.sectionGap + historyReserve + trailingWidth(mode, "desktop", spec);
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

  const projectDisplay = resolveProjectHeaderDisplay(
    textRoom,
    { label: input.project.fullLabel, width: input.project.fullWidth },
    input.project.shortLabel && input.project.shortWidth !== undefined ? { label: input.project.shortLabel, width: input.project.shortWidth } : undefined,
    input.project.kind,
  );

  return {
    mode,
    showHistoryInline,
    showOfflineInline,
    limitsRingCount,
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
    && a.compactSearch === b.compactSearch
    && a.showSecondaryViewsInline === b.showSecondaryViewsInline
    && a.showInboxInline === b.showInboxInline
    && a.showOverflowMenu === b.showOverflowMenu
    && a.projectStage === b.projectStage
    && a.projectLabel === b.projectLabel
    && a.stoppedForm === b.stoppedForm
  );
}

const STYLE_CACHE = new Map<string, CSSProperties>();

function buildHeaderVars(surface: HeaderSurface, compactSearch: boolean, coarse: boolean): CSSProperties {
  const spec = headerSpec(surface, coarse);
  const metrics = searchHeaderMetrics(surface, compactSearch, coarse);
  return {
    "--header-h": `${spec.barHeight}px`,
    "--header-control": `${spec.controlSize}px`,
    "--header-gap": `${metrics.sectionGap}px`,
    "--header-cluster-gap": `${spec.clusterGap}px`,
    "--header-actions-gap": `${metrics.actionsGap}px`,
    "--header-history-target": `${spec.historyTarget}px`,
    "--header-history-gap": `${spec.historyGap}px`,
    "--header-offline-w": `${spec.offlineWidth}px`,
    "--usage-ring-size": `${spec.usageRingSize}px`,
    "--header-limits-pad": `${spec.limitsPad}px`,
    "--header-limits-min-w": `${spec.limitsMinWidth}px`,
    "--header-limits-stopped-gap": `${spec.stoppedTextGap}px`,
    "--header-limits-stopped-end-pad": `${spec.stoppedTextEndPad}px`,
    "--header-project-pad": `${spec.projectPad}px`,
    "--project-gap": `${spec.projectGap}px`,
    "--project-menu-size": `${spec.projectMenuSize}px`,
    "--project-menu-sep": `${spec.projectMenuSep}px`,
    "--project-mark-only-min": `${projectMarkOnlyWidth(spec)}px`,
    "--header-search-pad": `${metrics.searchPad}px`,
    "--header-search-gap": `${metrics.searchGap}px`,
    "--header-search-icon": `${SEARCH_FIELD_SPEC.iconSize}px`,
  } as CSSProperties;
}

/* The header's controls stand at its own size (--header-control, set by headerLayoutVars), and at the app's where they
   are drawn outside a header. */
export const HEADER_CONTROL_H = "h-(--header-control,var(--control))";
export const HEADER_CONTROL_SIZE = "size-(--header-control,var(--control))";

/** Stable inline CSS custom properties tying rendered header geometry directly to `HEADER_SPECS`. */
export function headerLayoutVars(surface: HeaderSurface, compactSearch = false, coarse = false): CSSProperties {
  const key = `${surface} ${compactSearch} ${coarse}`;
  let style = STYLE_CACHE.get(key);
  if (!style) STYLE_CACHE.set(key, style = buildHeaderVars(surface, compactSearch, coarse));
  return style;
}
