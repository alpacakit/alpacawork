import { resolveStoppedForm, STOPPED_FORMS, type StoppedForm } from "@/domain/limits";
import {
  PROJECT_LABEL_TRUNCATE_MIN,
  resolveProjectHeaderDisplay,
  type ProjectHeaderKind,
  type ProjectHeaderStage,
} from "./project-header-display";

/**
 * Single authoritative Owner for responsive single-row header layout across desktop and phone.
 *
 * Every width decision — progressive folding into the desktop overflow menu (`⋯`), inline vs. menu
 * history navigation (`< >`), stopped-limit wording vs. ring-only, and 3-stage project heading
 * shortening — is computed here from the header's own content width and measured intrinsic text
 * widths, with zero CSS wrapping and zero feedback loops between sibling components.
 *
 * Control dimensions mirror `left.css` and `system.css` (fixed comfortable sizes, never cramped):
 * - Desktop (44px bar, 32px controls): gap 6px, cluster gap 4px, icon 32px, history 58px (28+2+28),
 *   offline 28px, limits 32px (1 ring) / 60px (2 rings), project overhead 46px.
 * - Phone (48px bar, 40px touch controls): gap 6px, cluster gap 4px, inbox 40px, history 68px (34+34),
 *   offline 36px, limits 36px (1 ring) / 60px (2 rings), project overhead 54px (mark) / 56px (single) / 30px (all).
 */
export type HeaderSurface = "desktop" | "phone";

/**
 * Progressive desktop layout modes from widest to narrowest:
 * - `full`: all actions inline (no `⋯` button)
 * - `fold-views`: Analysis, Automations, and Change history fold into `⋯`; Search, Inbox, and `< >` stay inline
 * - `fold-tools`: Search also folds into `⋯`; Inbox and `< >` stay inline
 * - `fold-all`: `< >` also folds into `⋯`; only primary status (`Offline`, `Limits`), `Inbox`, and `⋯` stay inline
 */
export type HeaderMode = "full" | "fold-views" | "fold-tools" | "fold-all";

export type HeaderLimitsMetric =
  | { kind: "none" }
  | { kind: "rings"; count: number }
  | { kind: "stopped"; widths: Readonly<Record<StoppedForm, number>> };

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

export interface HeaderLayout {
  mode: HeaderMode;
  showHistoryInline: boolean;
  showSearchInline: boolean;
  showSecondaryViewsInline: boolean;
  showOverflowMenu: boolean;
  projectStage: ProjectHeaderStage;
  projectLabel: string | null;
  stoppedForm: StoppedForm | null;
}

interface SurfaceMetrics {
  sectionGap: number;
  clusterGap: number;
  historyWidth: number;
  offlineWidth: number;
  limitsOneRing: number;
  limitsTwoRings: number;
  /** Extra horizontal chrome (gap + trailing pad) added when stopped text appears beside the single ring. */
  stoppedTextChrome: number;
  searchWidth: number;
  inboxWidth: number;
  secondaryViewsWidth: number;
  moreWidth: number;
  projectMarkOnly: number;
  projectLabelOverhead: (kind: ProjectHeaderKind) => number;
  /** Minimum heading room required to keep `full` (all 7 buttons inline) looking balanced. */
  fullModeHeadingFloor: number;
  /** Minimum heading room required to keep `fold-views` (Search inline) looking balanced. */
  foldViewsHeadingFloor: number;
  /** Minimum gap cushion beyond the project mark to keep `< >` inline in `fold-tools`. */
  inlineHistoryCushion: number;
  /** Preferred text room protected before spending surplus space on stopped reset text. */
  stoppedProtectText: number;
}

const DESKTOP_METRICS: SurfaceMetrics = {
  sectionGap: 6,
  clusterGap: 4,
  historyWidth: 58, // 28 + 2 + 28
  offlineWidth: 28,
  limitsOneRing: 32, // 4 + 24 + 4
  limitsTwoRings: 60, // 4 + 24 + 4 + 24 + 4
  stoppedTextChrome: 12, // 6px ring-to-text gap + 6px extra right pad
  searchWidth: 32,
  inboxWidth: 32,
  secondaryViewsWidth: 104, // 32 + 4 + 32 + 4 + 32
  moreWidth: 32,
  projectMarkOnly: 46, // 24 tile + 4 gap + 14 chevron + 4 right pad
  projectLabelOverhead: () => 46, // 20 tile + 4 gap + 4 gap + 14 chevron + 4 right pad
  fullModeHeadingFloor: 112,
  foldViewsHeadingFloor: 104,
  inlineHistoryCushion: 8,
  stoppedProtectText: PROJECT_LABEL_TRUNCATE_MIN,
};

const PHONE_METRICS: SurfaceMetrics = {
  sectionGap: 6,
  clusterGap: 4,
  historyWidth: 68, // 34 + 34
  offlineWidth: 36,
  limitsOneRing: 36,
  limitsTwoRings: 60, // 4 + 24 + 4 + 24 + 4
  stoppedTextChrome: 10, // 6px ring-to-text gap + 4px extra right pad
  searchWidth: 0,
  inboxWidth: 40,
  secondaryViewsWidth: 0,
  moreWidth: 0,
  projectMarkOnly: 58, // 18 menu + 6 sep + 4 gap + 24 tile + 6 right pad
  projectLabelOverhead: (kind) => (kind === "all" ? 34 : 60),
  fullModeHeadingFloor: 0,
  foldViewsHeadingFloor: 0,
  inlineHistoryCushion: 0,
  stoppedProtectText: PROJECT_LABEL_TRUNCATE_MIN,
};

const TIMED_STOPPED_FORMS: readonly StoppedForm[] = STOPPED_FORMS.filter((form) => form !== "word");

function baseLimitsWidth(limits: HeaderLimitsMetric, metrics: SurfaceMetrics): number {
  if (limits.kind === "none") return 0;
  if (limits.kind === "stopped") return metrics.limitsOneRing;
  return limits.count >= 2 ? metrics.limitsTwoRings : metrics.limitsOneRing;
}

function statusWidth(offline: boolean, limits: HeaderLimitsMetric, metrics: SurfaceMetrics): number {
  const lim = baseLimitsWidth(limits, metrics);
  const off = offline ? metrics.offlineWidth : 0;
  if (off > 0 && lim > 0) return off + metrics.clusterGap + lim;
  return off + lim;
}

function trailingWidth(mode: HeaderMode, surface: HeaderSurface, metrics: SurfaceMetrics): number {
  if (surface === "phone") return metrics.inboxWidth;
  if (mode === "full") {
    return metrics.searchWidth + metrics.clusterGap + metrics.inboxWidth + metrics.clusterGap + metrics.secondaryViewsWidth;
  }
  if (mode === "fold-views") {
    return metrics.searchWidth + metrics.clusterGap + metrics.inboxWidth + metrics.clusterGap + metrics.moreWidth;
  }
  return metrics.inboxWidth + metrics.clusterGap + metrics.moreWidth;
}

/** Total width consumed by right-side actions plus the gap separating them from the project heading. */
function actionsTotalWidth(
  mode: HeaderMode,
  surface: HeaderSurface,
  hasHistory: boolean,
  offline: boolean,
  limits: HeaderLimitsMetric,
  metrics: SurfaceMetrics,
): number {
  const parts: number[] = [];
  const showHistory = surface === "phone" ? hasHistory : hasHistory && mode !== "fold-all";
  if (showHistory) parts.push(metrics.historyWidth);
  const status = statusWidth(offline, limits, metrics);
  if (status > 0) parts.push(status);
  const trailing = trailingWidth(mode, surface, metrics);
  if (trailing > 0) parts.push(trailing);
  if (parts.length === 0) return 0;
  const internalGaps = (parts.length - 1) * (surface === "phone" ? metrics.clusterGap : metrics.sectionGap);
  return metrics.sectionGap + parts.reduce((sum, part) => sum + part, 0) + internalGaps;
}

function chooseDesktopMode(input: HeaderLayoutInput, metrics: SurfaceMetrics): HeaderMode {
  const { width, hasHistory, offline, limits, project } = input;
  const overhead = metrics.projectLabelOverhead(project.kind);
  const readableTarget = overhead + PROJECT_LABEL_TRUNCATE_MIN;
  const fullNeed = overhead + project.fullWidth;
  const shortNeed = project.shortWidth !== undefined ? overhead + project.shortWidth : Infinity;

  const fullRemaining = width - actionsTotalWidth("full", "desktop", hasHistory, offline, limits, metrics);
  if (fullRemaining >= Math.max(metrics.fullModeHeadingFloor, Math.min(fullNeed, readableTarget))) {
    return "full";
  }

  const foldViewsRemaining = width - actionsTotalWidth("fold-views", "desktop", hasHistory, offline, limits, metrics);
  if (foldViewsRemaining >= Math.max(metrics.foldViewsHeadingFloor, Math.min(fullNeed, shortNeed, readableTarget))) {
    return "fold-views";
  }

  if (!hasHistory) return "fold-tools";

  const foldToolsRemaining = width - actionsTotalWidth("fold-tools", "desktop", true, offline, limits, metrics);
  if (foldToolsRemaining >= metrics.projectMarkOnly + metrics.inlineHistoryCushion) {
    return "fold-tools";
  }

  return "fold-all";
}

function chooseStoppedForm(
  headingRoom: number,
  input: HeaderLayoutInput,
  metrics: SurfaceMetrics,
): { form: StoppedForm | null; width: number } {
  if (input.limits.kind !== "stopped") return { form: null, width: 0 };
  if (!Number.isFinite(headingRoom)) return { form: "full", width: 0 };
  const overhead = metrics.projectLabelOverhead(input.project.kind);
  const fullNeed = overhead + input.project.fullWidth;
  const shortNeed = input.project.shortWidth !== undefined ? overhead + input.project.shortWidth : Infinity;
  const protectedHeading = Math.max(
    metrics.projectMarkOnly,
    Math.min(fullNeed, shortNeed, overhead + metrics.stoppedProtectText),
  );
  const budget = headingRoom - protectedHeading - metrics.stoppedTextChrome;
  if (!(budget > 0)) return { form: null, width: 0 };
  const form = resolveStoppedForm(budget, input.limits.widths, TIMED_STOPPED_FORMS);
  if (!form) return { form: null, width: 0 };
  return { form, width: metrics.stoppedTextChrome + input.limits.widths[form] };
}

export function resolveHeaderLayout(input: HeaderLayoutInput): HeaderLayout {
  if (input.searchOpen) {
    return {
      mode: "full",
      showHistoryInline: input.hasHistory,
      showSearchInline: false,
      showSecondaryViewsInline: false,
      showOverflowMenu: false,
      projectStage: 1,
      projectLabel: input.project.fullLabel,
      stoppedForm: null,
    };
  }

  const metrics = input.surface === "phone" ? PHONE_METRICS : DESKTOP_METRICS;
  const mode: HeaderMode = input.surface === "phone" ? "full" : chooseDesktopMode(input, metrics);
  const baseRight = actionsTotalWidth(mode, input.surface, input.hasHistory, input.offline, input.limits, metrics);
  const headingRoomBeforeStopped = Math.max(0, input.width - baseRight);
  const stopped = chooseStoppedForm(headingRoomBeforeStopped, input, metrics);
  const headingRoom = Math.max(0, headingRoomBeforeStopped - stopped.width);
  const textRoom = Math.max(0, headingRoom - metrics.projectLabelOverhead(input.project.kind));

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
    showSearchInline: isDesktop && (mode === "full" || mode === "fold-views"),
    showSecondaryViewsInline: isDesktop && mode === "full",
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
    && a.showSearchInline === b.showSearchInline
    && a.showSecondaryViewsInline === b.showSecondaryViewsInline
    && a.showOverflowMenu === b.showOverflowMenu
    && a.projectStage === b.projectStage
    && a.projectLabel === b.projectLabel
    && a.stoppedForm === b.stoppedForm
  );
}
