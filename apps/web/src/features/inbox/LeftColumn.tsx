import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Icon, type IconName } from "@/components/ui/icon";
import { menuRow } from "@/components/ui/menu-rows";
import { Popup } from "@/components/ui/popup";
import { Bar } from "@/components/ui/skeleton";
import { analysisViewSurface } from "@/features/analysis/lazy";
import { useAutomationsAttention } from "@/features/automations/home-data";
import { automationsFaceSurface } from "@/features/automations/lazy";
import { changeHistoryFaceSurface } from "@/features/change-history/lazy";
import type { HeaderLayout, HeaderPopupHandle } from "@/features/chrome/header-layout";
import { moveMenuFocus } from "@/features/chrome/menu-move";
import { openSearchAndFocus } from "@/features/chrome/search-ref";
import { WorkspaceNotice } from "@/features/chrome/WorkspaceNotice";
import { COORDINATOR_COLUMN_SLOT, CoordinatorCard, type CoordinatorColumn } from "@/features/coordinator/CoordinatorCard";
import { COMPOSER_FRAME_CLASS, COMPOSER_TOOLS_ROW } from "@/features/coordinator/CoordinatorInput";
import { EDITOR_INPUT_CLASS } from "@/features/coordinator/editor/editor-surface";
import { useSettingsFaceKind } from "@/features/panels/settings-face";
import { countUse } from "@/features/telemetry/count";
import { useHistoryReach } from "@/lib/history";
import { preloadOnIntent, usePreloadWhenOpen } from "@/lib/lazy-surface";
import { cn } from "@/lib/utils";
import { stepBack, stepForward } from "@/state/reader-position";
import { faceOf, useViewStore } from "@/state/view-store";
import { ChatHeightEdge, useChatHeightStyle, useChatMaximize } from "./chat-height";
import { ColumnEdge, savedLeftWidth } from "./column-width";
import { DEFAULT_LIST_WIDTH, useListWidthTier } from "./HomeTaskList";
import { CountBadge, InboxViewButton, InboxWaitingButton } from "./InboxViewButton";
import { ListHeader, ListSearchButton, type HeaderTrailingControls } from "./ListHeader";
import { ListPane } from "./ListPane";
import { pickInboxTarget, type InboxNavTarget } from "./state";
import { inboxTip } from "./ui/tooltip";

/**
 * The inbox's left column: header (or search), persistent list pane, and the in-flow coordinator surfaces. The list is
 * laid out the same whether the conversation is open or not: that opens over it, and folds to give it back.
 */
export const LeftColumn = memo(function LeftColumn({ ready, coordinatorReady }: {
  ready: boolean;
  coordinatorReady: boolean;
}) {
  const columnRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const listTier = useListWidthTier(columnRef, { initialWidth: savedLeftWidth() ?? DEFAULT_LIST_WIDTH });
  const chatHeight = useChatHeightStyle();
  const renderTrailing = useCallback(
    (layout: HeaderLayout, controls: HeaderTrailingControls) => (
      <DesktopHeaderTrailing ready={ready} layout={layout} registerPopup={controls.registerPopup} />
    ),
    [ready],
  );

  return (
    <div
      ref={columnRef}
      data-inbox-left
      className="grid min-h-0 min-w-0"
      style={chatHeight}
    >
      <ColumnEdge column="left" />

      <div ref={stageRef} data-inbox-left-stage className="col-start-1 row-start-1 flex min-h-0 min-w-0 flex-col">
        <ListHeader ready={ready} trailing={renderTrailing} />
        {ready && <WorkspaceNotice />}
        <div className="flex min-h-0 flex-1 flex-col">
          <ListPane ready={ready} widthTier={listTier} />
          <div aria-hidden="true" className="h-(--inbox-fold-row-h) flex-none" />
        </div>
      </div>

      {coordinatorReady ? <LeftColumnCoordinator ready={ready} columnRef={columnRef} stageRef={stageRef} /> : <LeftColumnCoordinatorSkeleton />}
    </div>
  );
});

/** Owns the in-flow coordinator's panel/maximize wiring so chat open/close never re-renders the list stage. */
const LeftColumnCoordinator = memo(function LeftColumnCoordinator({ ready, columnRef, stageRef }: {
  ready: boolean;
  columnRef: RefObject<HTMLDivElement | null>;
  stageRef: RefObject<HTMLDivElement | null>;
}) {
  const { maximized, toggle, panel, setPanel } = useChatMaximize(ready, columnRef, stageRef);
  const chatEdge = useMemo(
    () => <ChatHeightEdge columnRef={columnRef} stageRef={stageRef} panel={panel} />,
    [columnRef, stageRef, panel],
  );
  const coordinatorColumn = useMemo<CoordinatorColumn>(
    () => ({ panelRef: setPanel, chatEdge, maximize: { maximized, toggle } }),
    [setPanel, chatEdge, maximized, toggle],
  );
  return <CoordinatorCard column={coordinatorColumn} />;
});

interface SecondaryViewItem {
  id: Exclude<InboxNavTarget, "inbox">;
  icon: IconName;
  name: string;
  label: string;
  pressed: boolean;
  badge?: number;
  surface: typeof analysisViewSurface | typeof automationsFaceSurface | typeof changeHistoryFaceSurface;
}

function useSecondaryViewItems(): { items: SecondaryViewItem[]; attention: number; anyActive: boolean } {
  const { t } = useTranslation("ui");
  const face = useViewStore(faceOf);
  const settingsOpen = useSettingsFaceKind() !== null;
  const attention = useAutomationsAttention().length;
  const automationsName = t("inbox.view.automations");
  const items: SecondaryViewItem[] = [
    {
      id: "analysis",
      icon: "activity",
      name: t("inbox.view.analysis"),
      label: t("inbox.view.analysis"),
      pressed: face === "analysis" && !settingsOpen,
      surface: analysisViewSurface,
    },
    {
      id: "automations",
      icon: "play",
      name: automationsName,
      label: attention ? `${automationsName} · ${t("face.automationsAttention", { ns: "chrome", count: attention })}` : automationsName,
      pressed: face === "automations" && !settingsOpen,
      badge: attention,
      surface: automationsFaceSurface,
    },
    {
      id: "changes",
      icon: "history",
      name: t("inbox.view.changes"),
      label: t("inbox.view.changes"),
      pressed: face === "changes" && !settingsOpen,
      surface: changeHistoryFaceSurface,
    },
  ];
  return { items, attention, anyActive: items.some((item) => item.pressed) };
}

const ListViewButtons = memo(function ListViewButtons({ showSecondary, showInbox }: {
  showSecondary: boolean;
  showInbox: boolean;
}) {
  const { t } = useTranslation("ui");
  const { items } = useSecondaryViewItems();

  return (
    <div data-inbox-views role="group" aria-label={t("face.label", { ns: "chrome" })} className="flex flex-none items-center">
      {showSecondary && items.map((item) => (
        <InboxViewButton
          key={item.id}
          target={item.id}
          icon={item.icon}
          label={item.label}
          pressed={item.pressed}
          badge={item.badge}
          automationsAttention={item.id === "automations"}
        />
      ))}
      {showInbox && <InboxWaitingButton />}
    </div>
  );
});

const OVERFLOW_VIEW_SURFACES = [analysisViewSurface, automationsFaceSurface, changeHistoryFaceSurface] as const;

/**
 * Progressive desktop overflow menu (`⋯`): hosts only the actions folded off the single-row header by `resolveHeaderLayout`,
 * never duplicating controls that remain inline. Uses the shared `Popup`, `menuRow`, and `Icon` primitives.
 */
const HeaderOverflowMenu = memo(function HeaderOverflowMenu({ layout, registerPopup }: {
  layout: HeaderLayout;
  registerPopup: (id: string, handle: HeaderPopupHandle | null) => void;
}) {
  const { t } = useTranslation(["ui", "chrome", "reader"]);
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const { back, forward } = useHistoryReach();
  const { items, attention, anyActive } = useSecondaryViewItems();

  const showHistory = !layout.showHistoryInline && (back || forward);
  const showSearch = !layout.showSearchInline;
  const showViews = !layout.showSecondaryViewsInline;
  const canShow = layout.showOverflowMenu && (showHistory || showSearch || showViews);
  const isOpen = open && canShow;
  usePreloadWhenOpen(isOpen, OVERFLOW_VIEW_SURFACES);

  useEffect(() => {
    if (open && !canShow) setOpen(false);
  }, [open, canShow]);

  useLayoutEffect(() => {
    registerPopup("overflow", {
      close: () => setOpen(false),
      contains: (node) => {
        if (!node) return false;
        const dialog = menuRef.current?.closest('[role="dialog"]');
        return Boolean(dialog?.contains(node) || menuRef.current?.contains(node));
      },
      actionFor: (target) =>
        target.closest<HTMLElement>("[data-header-overflow-action]")?.dataset.headerOverflowAction ?? "overflow",
      focusFirst: () => {
        const first = menuRef.current?.querySelector<HTMLElement>("[data-header-overflow-action]:not(:disabled)");
        if (!first) return false;
        first.focus({ preventScroll: true });
        return true;
      },
    });
    return () => registerPopup("overflow", null);
  }, [registerPopup]);

  if (!canShow) return null;

  const close = () => setOpen(false);
  const moreLabel = t("ui:inbox.moreActions");
  const triggerLabel = showViews && attention > 0
    ? `${moreLabel} · ${t("chrome:face.automationsAttention", { count: attention })}`
    : moreLabel;
  const triggerActive = showViews && anyActive;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        data-inbox-icon-button
        data-header-overflow-trigger=""
        data-header-action="overflow"
        data-active={triggerActive || undefined}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-label={triggerLabel}
        onClick={() => setOpen((was) => !was)}
        className="relative flex flex-none cursor-pointer items-center justify-center"
        {...inboxTip(triggerLabel)}
      >
        <Icon name="more" className="size-(--inbox-sp-4)" />
        {showViews && <CountBadge count={attention} automationsAttention />}
      </button>
      {isOpen && (
        <Popup
          open
          onOpenChange={setOpen}
          anchorRef={triggerRef}
          label={moreLabel}
          align="end"
          className="w-56 p-1"
        >
          <div ref={menuRef} role="menu" aria-label={moreLabel} data-header-overflow-menu="" onKeyDown={moveMenuFocus}>
            {showHistory && (
              <div role="group" aria-label={t("reader:readerHeader.navigation")}>
                <button
                  type="button"
                  role="menuitem"
                  data-header-overflow-back=""
                  data-header-overflow-action="back"
                  disabled={!back}
                  onClick={() => {
                    close();
                    countUse("history.back");
                    stepBack();
                  }}
                  className={cn(menuRow(false), "gap-2.5 px-2.5")}
                >
                  <Icon name="left" className="size-4 text-muted" />
                  <span className="min-w-0 flex-1 truncate">{t("reader:readerHeader.back")}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  data-header-overflow-forward=""
                  data-header-overflow-action="forward"
                  disabled={!forward}
                  onClick={() => {
                    close();
                    countUse("history.forward");
                    stepForward();
                  }}
                  className={cn(menuRow(false), "gap-2.5 px-2.5")}
                >
                  <Icon name="right" className="size-4 text-muted" />
                  <span className="min-w-0 flex-1 truncate">{t("reader:readerHeader.forward")}</span>
                </button>
              </div>
            )}
            {showSearch && (
              <div role="group" className={cn(showHistory && "mt-1 border-t border-line pt-1")}>
                <button
                  type="button"
                  role="menuitem"
                  data-header-overflow-search=""
                  data-header-overflow-action="search"
                  onClick={() => {
                    countUse("search");
                    openSearchAndFocus(close);
                  }}
                  className={cn(menuRow(false), "gap-2.5 px-2.5")}
                >
                  <Icon name="search" className="size-4 text-muted" />
                  <span className="min-w-0 flex-1 truncate">{t("ui:inbox.searchOpen")}</span>
                </button>
              </div>
            )}
            {showViews && (
              <div
                role="group"
                aria-label={t("chrome:face.label")}
                className={cn((showHistory || showSearch) && "mt-1 border-t border-line pt-1")}
              >
                {items.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={item.pressed}
                    aria-label={item.label}
                    data-header-overflow-face={item.id}
                    data-header-overflow-action={item.id}
                    {...preloadOnIntent(item.surface)}
                    onClick={() => {
                      close();
                      pickInboxTarget(item.id);
                    }}
                    className={cn(menuRow(item.pressed), "gap-2.5 px-2.5")}
                  >
                    <Icon name={item.icon} className={cn("size-4", item.pressed ? "text-ink" : "text-muted")} />
                    <span className="min-w-0 flex-1 truncate">{item.name}</span>
                    {item.badge !== undefined && item.badge > 0 && (
                      <span
                        data-automations-attention
                        aria-hidden="true"
                        className="flex h-4 min-w-4 flex-none items-center justify-center rounded-full bg-turn px-1 text-micro font-semibold text-white tabular-nums"
                      >
                        {item.badge}
                      </span>
                    )}
                    {item.pressed && <Icon name="check" className="size-3.5 text-ink" />}
                  </button>
                ))}
              </div>
            )}
          </div>
        </Popup>
      )}
    </>
  );
});

const DesktopHeaderTrailing = memo(function DesktopHeaderTrailing({ ready, layout, registerPopup }: {
  ready: boolean;
  layout: HeaderLayout;
  registerPopup: (id: string, handle: HeaderPopupHandle | null) => void;
}) {
  const showViewsGroup = layout.showSecondaryViewsInline || layout.showInboxInline;
  const skeletonCount = (layout.showSecondaryViewsInline ? 3 : 0) + (layout.showInboxInline ? 1 : 0);
  return (
    <>
      {layout.showSearchInline && DESKTOP_SEARCH_BUTTON}
      {ready ? (
        <HeaderOverflowMenu layout={layout} registerPopup={registerPopup} />
      ) : (
        layout.showOverflowMenu && (
          <span aria-hidden="true" className="animate-placeholder flex size-(--inbox-ctrl-h) flex-none items-center justify-center">
            <Bar className="size-(--inbox-sp-4) rounded-full" />
          </span>
        )
      )}
      {showViewsGroup && (
        ready ? (
          <ListViewButtons
            showSecondary={layout.showSecondaryViewsInline}
            showInbox={layout.showInboxInline}
          />
        ) : (
          <div aria-hidden="true" data-inbox-views className="animate-placeholder flex flex-none items-center">
            {Array.from({ length: skeletonCount }, (_, index) => (
              <span key={index} className="flex size-(--inbox-ctrl-h) flex-none items-center justify-center">
                <Bar className="size-(--inbox-sp-4) rounded-full" />
              </span>
            ))}
          </div>
        )
      )}
    </>
  );
});

/** Placeholder fold row and composer frame occupying LeftColumn's bottom slots before the workspace is ready. */
const LeftColumnCoordinatorSkeleton = memo(function LeftColumnCoordinatorSkeleton() {
  return (
    <>
      <div
        aria-hidden="true"
        data-inbox-coordinator-skeleton="fold"
        className="animate-placeholder pointer-events-none relative col-start-1 row-start-1 min-h-0 min-w-0"
      >
        <div data-coordinator-fold-row className="absolute inset-x-0 bottom-0 flex items-center gap-2">
          <div className="flex h-(--inbox-ctrl-h) items-center gap-(--inbox-sp-2) pl-list-lead">
            <Bar className="size-(--inbox-sp-4) rounded-xs" />
            <Bar className="h-3.5 w-16" />
          </div>
        </div>
      </div>
      <div
        aria-hidden="true"
        data-inbox-coordinator-skeleton="composer"
        className={cn("animate-placeholder pointer-events-none", COORDINATOR_COLUMN_SLOT)}
      >
        <div data-inbox-composer-skeleton className={COMPOSER_FRAME_CLASS}>
          <div className={EDITOR_INPUT_CLASS}>
            <div className="flex h-(--inbox-lh-body) items-center">
              <Bar className="h-3.5 w-44 max-w-full" />
            </div>
          </div>
          <div className={COMPOSER_TOOLS_ROW}>
            {[0, 1, 2, 3].map((tool) => (
              <span key={tool} className="flex size-8 flex-none items-center justify-center">
                <Bar className="size-4 rounded-xs" />
              </span>
            ))}
            <span className="ml-auto flex items-center gap-1">
              <Bar className="h-3 w-16" />
              <span className="flex size-8 flex-none items-center justify-center">
                <Bar className="size-4 rounded-sm" />
              </span>
            </span>
          </div>
        </div>
      </div>
    </>
  );
});

const DESKTOP_SEARCH_BUTTON = <ListSearchButton />;
