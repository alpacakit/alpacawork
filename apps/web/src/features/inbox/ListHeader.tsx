import { RegionSkeleton } from "@/components/ui/skeleton";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { useOfflineShown } from "@/data/reach";
import {
  HEADER_STOPPED_FORMS,
  headerLayoutEqual,
  headerLayoutVars,
  resolveHeaderLayout,
  type HeaderLayout,
  type HeaderLimitsMetric,
  type HeaderPopupHandle,
  type HeaderStoppedForm,
  type HeaderSurface,
} from "@/features/chrome/header-layout";
import { HistoryButtons } from "@/features/chrome/HistoryButtons";
import { LimitsMenu, useBarLimitsData } from "@/features/chrome/LimitsMenu";
import { OfflineMark } from "@/features/chrome/OfflineMark";
import {
  PROJECT_COMPACT_LABEL_CLASS,
  ProjectMenu,
  useProjectHeaderData,
} from "@/features/chrome/ProjectMenu";
import { SearchField, type SearchScope } from "@/features/chrome/SearchField";
import { dismissSearch, openSearchAndFocus } from "@/features/chrome/search-ref";
import { countUse } from "@/features/telemetry/count";
import { UpdateMark } from "@/features/update/UpdateView";
import { useWidthBucket } from "@/lib/element-width";
import { useHistoryReach } from "@/lib/history";
import { cn } from "@/lib/utils";
import { faceOf, isSearchShown, useViewStore } from "@/state/view-store";
import { inboxTip } from "./ui/tooltip";

const identityWidth = (width: number) => width;

export interface HeaderTrailingControls {
  registerPopup: (id: string, handle: HeaderPopupHandle | null) => void;
}

type FocusedHeaderAction = { action: string; popupId: string | null };

function findContainingPopup(
  popups: ReadonlyMap<string, HeaderPopupHandle>,
  node: Node | null,
): [string, HeaderPopupHandle] | null {
  if (!node) return null;
  for (const entry of popups) {
    if (entry[1].surfaceRef.current?.contains(node)) return entry;
  }
  return null;
}

/**
 * Keeps keyboard focus continuous across responsive header fold/unfold transitions: when a width change unmounts
 * a focused header control or any header-owned popup (`⋯`, limits, offline), focus moves to the same logical action
 * in its new place (or to a safe visible control in the header) instead of dropping to `document.body`.
 */
function useHeaderFocusContinuity(
  headerRef: RefObject<HTMLElement | null>,
  layout: HeaderLayout,
  searchOpen: boolean,
  popupsRef: RefObject<Map<string, HeaderPopupHandle>>,
) {
  const lastActionRef = useRef<FocusedHeaderAction | null>(null);
  const prevLayoutRef = useRef(layout);
  const prevSearchOpenRef = useRef(searchOpen);

  useEffect(() => {
    const header = headerRef.current;
    if (!header) return;
    const doc = header.ownerDocument;
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      if (header.contains(target)) {
        const action = target.closest<HTMLElement>("[data-header-action]")?.dataset.headerAction;
        lastActionRef.current = action ? { action, popupId: null } : null;
        return;
      }
      const popupHit = findContainingPopup(popupsRef.current, target);
      if (popupHit) {
        lastActionRef.current = { action: popupHit[1].actionFor(target), popupId: popupHit[0] };
        return;
      }
      lastActionRef.current = null;
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (!target) return;
      if (header.contains(target) || findContainingPopup(popupsRef.current, target)) return;
      lastActionRef.current = null;
    };
    doc.addEventListener("focusin", onFocusIn, true);
    doc.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      doc.removeEventListener("focusin", onFocusIn, true);
      doc.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [headerRef, popupsRef]);

  useLayoutEffect(() => {
    const layoutChanged = !headerLayoutEqual(prevLayoutRef.current, layout);
    const searchToggled = prevSearchOpenRef.current !== searchOpen;
    prevLayoutRef.current = layout;
    prevSearchOpenRef.current = searchOpen;
    if (!layoutChanged || searchToggled) return;

    const header = headerRef.current;
    const focused = lastActionRef.current;
    if (!header || !focused) return;

    const doc = header.ownerDocument;
    const active = doc.activeElement;
    if (active && active !== doc.body && active.isConnected) return;

    const sourcePopup = focused.popupId ? popupsRef.current.get(focused.popupId) : undefined;

    const inlineSame = header.querySelector<HTMLElement>(`[data-header-action="${focused.action}"]:not(:disabled)`);
    if (inlineSame) {
      if (focused.popupId) sourcePopup?.close();
      inlineSame.focus({ preventScroll: true });
      lastActionRef.current = { action: focused.action, popupId: null };
      return;
    }

    if (!focused.popupId) {
      const overflowTrigger = header.querySelector<HTMLElement>('[data-header-action="overflow"]:not(:disabled)');
      if (overflowTrigger) {
        overflowTrigger.focus({ preventScroll: true });
        lastActionRef.current = { action: "overflow", popupId: null };
        return;
      }
    }

    if (sourcePopup?.focusFirst?.()) {
      return;
    }

    if (focused.popupId) sourcePopup?.close();
    const fallback =
      (searchOpen ? header.querySelector<HTMLElement>("[data-search-input]:not(:disabled)") : null)
      ?? (searchOpen ? header.querySelector<HTMLElement>('[data-header-action="search-close"]:not(:disabled)') : null)
      ?? (focused.action === "overflow" ? header.querySelector<HTMLElement>('[data-header-action="analysis"]:not(:disabled)') : null)
      ?? header.querySelector<HTMLElement>('[data-header-action="inbox"]:not(:disabled)')
      ?? header.querySelector<HTMLElement>("button:not(:disabled)");
    if (fallback) {
      fallback.focus({ preventScroll: true });
      const nextAction = fallback.dataset.headerAction;
      lastActionRef.current = nextAction ? { action: nextAction, popupId: null } : null;
    } else {
      lastActionRef.current = null;
    }
  }, [headerRef, layout, searchOpen, popupsRef]);
}

export const ListHeader = memo(function ListHeader({ ready, lead, trailing, onProjectOpen, menuOpen, menuTriggerRef, scope = "tasks" }: {
  ready: boolean;
  lead?: ReactNode;
  trailing?: ReactNode | ((layout: HeaderLayout, controls: HeaderTrailingControls) => ReactNode);
  onProjectOpen?: () => void;
  menuOpen?: boolean;
  menuTriggerRef?: RefObject<HTMLButtonElement | null>;
  scope?: SearchScope;
}) {
  const { t } = useTranslation(["chrome", "ui"]);
  const face = useViewStore(faceOf);
  const searchOpen = useViewStore((state) => state.searchOpen);
  const searchShown = useViewStore(isSearchShown);
  const open = scope === "tasks" && face === "automations" ? searchOpen : searchShown;
  const offline = useOfflineShown();
  const { back, forward } = useHistoryReach();
  const hasHistory = back || forward;
  const surface: HeaderSurface = onProjectOpen ? "phone" : "desktop";
  const projectData = useProjectHeaderData();
  const limitsData = useBarLimitsData();
  const header = useRef<HTMLElement>(null);
  const popupsRef = useRef<Map<string, HeaderPopupHandle>>(new Map());
  const registerPopup = useCallback((id: string, handle: HeaderPopupHandle | null) => {
    if (handle) popupsRef.current.set(id, handle);
    else popupsRef.current.delete(id);
  }, []);
  const registerLimitsPopup = useCallback(
    (handle: HeaderPopupHandle | null) => registerPopup("limits", handle),
    [registerPopup],
  );
  const registerOfflinePopup = useCallback(
    (handle: HeaderPopupHandle | null) => registerPopup("offline", handle),
    [registerPopup],
  );
  const trailingControls = useMemo<HeaderTrailingControls>(() => ({ registerPopup }), [registerPopup]);

  const fullLabelRef = useRef<HTMLSpanElement>(null);
  const shortLabelRef = useRef<HTMLSpanElement>(null);
  const fullWidth = useWidthBucket(fullLabelRef, identityWidth, {
    active: ready && Boolean(projectData.name),
    initialWidth: Infinity,
    ignoreZero: true,
  });
  const shortWidth = useWidthBucket(shortLabelRef, identityWidth, {
    active: ready && Boolean(projectData.shortLabel),
    initialWidth: Infinity,
    ignoreZero: true,
  });

  const stoppedProbes: Record<HeaderStoppedForm, RefObject<HTMLSpanElement | null>> = {
    full: useRef<HTMLSpanElement>(null),
    compact: useRef<HTMLSpanElement>(null),
    short: useRef<HTMLSpanElement>(null),
    brief: useRef<HTMLSpanElement>(null),
  };
  const stoppedActive = ready && surface === "desktop" && Boolean(limitsData.stoppedLabels);
  const stoppedWidths: Record<HeaderStoppedForm, number> = {
    full: useWidthBucket(stoppedProbes.full, identityWidth, { active: stoppedActive, initialWidth: Infinity, ignoreZero: true }),
    compact: useWidthBucket(stoppedProbes.compact, identityWidth, { active: stoppedActive, initialWidth: Infinity, ignoreZero: true }),
    short: useWidthBucket(stoppedProbes.short, identityWidth, { active: stoppedActive, initialWidth: Infinity, ignoreZero: true }),
    brief: useWidthBucket(stoppedProbes.brief, identityWidth, { active: stoppedActive, initialWidth: Infinity, ignoreZero: true }),
  };

  const limitsMetric: HeaderLimitsMetric = !ready || !limitsData.shown || !limitsData.data
    ? { kind: "none" }
    : limitsData.stoppedLabels
      ? { kind: "stopped", widths: stoppedWidths }
      : { kind: "rings", count: limitsData.bar.length };

  const layout = useWidthBucket(
    header,
    (width) => resolveHeaderLayout({
      width,
      surface,
      searchOpen: open,
      hasHistory,
      offline,
      limits: limitsMetric,
      project: {
        kind: projectData.kind,
        fullLabel: projectData.name,
        fullWidth: ready ? fullWidth : 0,
        shortLabel: projectData.shortLabel,
        shortWidth: projectData.shortLabel ? shortWidth : undefined,
      },
    }),
    {
      ignoreZero: true,
      initialWidth: surface === "phone" ? 390 : Infinity,
      equal: headerLayoutEqual,
    },
  );

  useHeaderFocusContinuity(header, layout, open, popupsRef);

  useEffect(() => {
    if (open) header.current?.querySelector<HTMLInputElement>("[data-search-input]")?.focus();
  }, [open]);

  const showTrailing = layout.showInboxInline || layout.showSearchInline || layout.showSecondaryViewsInline || layout.showOverflowMenu;
  const trailingContent = showTrailing
    ? (typeof trailing === "function" ? trailing(layout, trailingControls) : trailing)
    : null;
  const showLimits = ready && layout.limitsRingCount > 0;
  const showStatus = layout.showOfflineInline || showLimits;
  const showActions = layout.showHistoryInline || showStatus || Boolean(trailingContent);

  return (
    <header
      ref={header}
      style={headerLayoutVars(surface)}
      role={open ? "search" : undefined}
      data-inbox-left-head={open ? undefined : ""}
      data-inbox-search={open ? "" : undefined}
      data-header-mode={open ? undefined : layout.mode}
      data-inbox-controls
      className="relative flex flex-none items-center"
      onBlur={open ? (event) => {
        const row = event.currentTarget;
        const next = event.relatedTarget as Node | null;
        if (row.contains(next)) return;
        if (findContainingPopup(popupsRef.current, next)) return;
        if (row.querySelector('[data-header-action][aria-expanded="true"]')) return;
        if (!row.querySelector<HTMLInputElement>("[data-search-input]")?.value) dismissSearch(scope);
      } : undefined}
    >
      {/* Hidden zero-footprint intrinsic text probes (independent of sibling flex sizing). */}
      {ready && !open && (
        <span
          aria-hidden="true"
          data-header-probes
          className="pointer-events-none invisible absolute top-0 start-0 h-0 w-0 overflow-clip whitespace-nowrap"
        >
          <span ref={fullLabelRef} data-header-probe="project-full" className="inline-block whitespace-nowrap">
            {projectData.name}
          </span>
          {projectData.shortLabel && (
            <span
              ref={shortLabelRef}
              data-header-probe="project-short"
              className={cn("inline-block whitespace-nowrap", PROJECT_COMPACT_LABEL_CLASS)}
            >
              {projectData.shortLabel}
            </span>
          )}
          {surface === "desktop" && limitsData.stoppedLabels && HEADER_STOPPED_FORMS.map((form) => (
            <span
              key={form}
              ref={stoppedProbes[form]}
              data-header-probe={`stopped-${form}`}
              className="inline-block whitespace-nowrap text-sm"
            >
              {limitsData.stoppedLabels![form]}
            </span>
          ))}
        </span>
      )}
      {open ? (
        <div data-inbox-search-field className="flex items-center">
          <SearchField scope={scope} showShortcut={layout.showSearchShortcut} className="min-w-0 flex-1" />
          <button
            type="button"
            data-inbox-icon-button
            data-header-action="search-close"
            onClick={() => dismissSearch(scope, { restoreFocus: true })}
            aria-label={t("ui:inbox.searchClose")}
            className="flex flex-none cursor-pointer items-center justify-center"
            {...inboxTip(t("ui:inbox.searchClose"))}
          >
            <Icon name="close" className="size-(--inbox-sp-4)" />
          </button>
        </div>
      ) : ready ? (
        <ProjectMenu
          onOpen={onProjectOpen}
          menuOpen={menuOpen}
          triggerRef={menuTriggerRef}
          display={{ stage: layout.projectStage, label: layout.projectLabel }}
          className="min-w-0 flex-1 text-left"
        />
      ) : (
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {onProjectOpen && (
            <button
              ref={menuTriggerRef}
              type="button"
              data-bar-menu-trigger=""
              data-guide-part="settings"
              aria-haspopup="dialog"
              aria-expanded={menuOpen ?? false}
              aria-label={t("appBar.menu")}
              onClick={onProjectOpen}
              className="-ms-1.5 flex size-10 flex-none items-center justify-center rounded-md text-muted hover:bg-hover"
            >
              <span className="relative inline-flex"><Icon name="menu" className="size-4.5" /><UpdateMark /></span>
            </button>
          )}
          <RegionSkeleton shape="title" className="min-w-0 flex-1 px-(--inbox-project-pad)" />
        </div>
      )}
      {showActions && (
        <div data-inbox-header-actions>
          {layout.showHistoryInline && <HistoryButtons />}
          {showStatus && (
            <div data-inbox-header-status className="flex items-center">
              {layout.showOfflineInline && <OfflineMark onPopupHandle={registerOfflinePopup} />}
              {showLimits && (
                <LimitsMenu
                  stoppedForm={layout.stoppedForm}
                  maxRings={layout.limitsRingCount as 1 | 2}
                  onPopupHandle={registerLimitsPopup}
                />
              )}
            </div>
          )}
          {trailingContent && <div data-inbox-header-trailing>{trailingContent}</div>}
        </div>
      )}
      {!open && lead}
    </header>
  );
});

export function ListSearchButton() {
  const { t } = useTranslation("ui");
  return (
    <button
      type="button"
      data-inbox-icon-button
      data-search-toggle
      data-header-action="search"
      onClick={() => {
        countUse("search");
        openSearchAndFocus();
      }}
      aria-label={t("inbox.searchOpen")}
      className="flex flex-none cursor-pointer items-center justify-center"
      {...inboxTip(t("inbox.searchOpen"))}
    >
      <Icon name="search" className="size-(--inbox-sp-4)" />
    </button>
  );
}
