import { RegionSkeleton } from "@/components/ui/skeleton";
import { memo, useEffect, useRef, type ReactNode, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { useOfflineShown } from "@/data/reach";
import { STOPPED_FORMS, type StoppedForm } from "@/domain/limits";
import {
  headerLayoutEqual,
  resolveHeaderLayout,
  type HeaderLayout,
  type HeaderLimitsMetric,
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

export const ListHeader = memo(function ListHeader({ ready, lead, trailing, onProjectOpen, menuOpen, menuTriggerRef, scope = "tasks" }: {
  ready: boolean;
  lead?: ReactNode;
  trailing?: ReactNode | ((layout: HeaderLayout) => ReactNode);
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

  const stoppedProbes = {
    full: useRef<HTMLSpanElement>(null),
    compact: useRef<HTMLSpanElement>(null),
    short: useRef<HTMLSpanElement>(null),
    brief: useRef<HTMLSpanElement>(null),
    word: useRef<HTMLSpanElement>(null),
  };
  const stoppedActive = ready && Boolean(limitsData.stoppedLabels);
  const stoppedWidths: Record<StoppedForm, number> = {
    full: useWidthBucket(stoppedProbes.full, identityWidth, { active: stoppedActive, initialWidth: Infinity, ignoreZero: true }),
    compact: useWidthBucket(stoppedProbes.compact, identityWidth, { active: stoppedActive, initialWidth: Infinity, ignoreZero: true }),
    short: useWidthBucket(stoppedProbes.short, identityWidth, { active: stoppedActive, initialWidth: Infinity, ignoreZero: true }),
    brief: useWidthBucket(stoppedProbes.brief, identityWidth, { active: stoppedActive, initialWidth: Infinity, ignoreZero: true }),
    word: useWidthBucket(stoppedProbes.word, identityWidth, { active: stoppedActive, initialWidth: Infinity, ignoreZero: true }),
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

  useEffect(() => {
    if (open) header.current?.querySelector<HTMLInputElement>("[data-search-input]")?.focus();
  }, [open]);

  const trailingContent = typeof trailing === "function" ? trailing(layout) : trailing;

  return (
    <header
      ref={header}
      role={open ? "search" : undefined}
      data-inbox-left-head={open ? undefined : ""}
      data-inbox-search={open ? "" : undefined}
      data-header-mode={open ? undefined : layout.mode}
      data-inbox-controls
      className="relative flex flex-none items-center"
      onBlur={open ? (event) => {
        const row = event.currentTarget;
        if (row.contains(event.relatedTarget as Node | null)) return;
        if (row.querySelector('[data-limits-trigger][aria-expanded="true"]')) return;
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
          {limitsData.stoppedLabels && STOPPED_FORMS.map((form) => (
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
          <SearchField scope={scope} className="min-w-0 flex-1" />
          <button
            type="button"
            data-inbox-icon-button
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
      <div data-inbox-header-actions>
        {layout.showHistoryInline && <HistoryButtons />}
        {(offline || ready) && (
          <div data-inbox-header-status className="flex items-center">
            {offline && <OfflineMark />}
            {ready && <LimitsMenu stoppedForm={layout.stoppedForm} />}
          </div>
        )}
        {!open && trailingContent && <div data-inbox-header-trailing>{trailingContent}</div>}
      </div>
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
