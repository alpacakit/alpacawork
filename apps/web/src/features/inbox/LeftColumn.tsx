import { memo, useMemo, useRef, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import type { IconName } from "@/components/ui/icon";
import { Bar } from "@/components/ui/skeleton";
import { useAutomationsAttention } from "@/features/automations/home-data";
import { faceOf, useViewStore } from "@/state/view-store";
import { WorkspaceNotice } from "@/features/chrome/WorkspaceNotice";
import { COORDINATOR_COLUMN_SLOT, CoordinatorCard, type CoordinatorColumn } from "@/features/coordinator/CoordinatorCard";
import { COMPOSER_FRAME_CLASS, COMPOSER_TOOLS_ROW } from "@/features/coordinator/CoordinatorInput";
import { EDITOR_INPUT_CLASS } from "@/features/coordinator/editor/editor-surface";
import { cn } from "@/lib/utils";
import { ChatHeightEdge, useChatHeightStyle, useChatMaximize } from "./chat-height";
import { ColumnEdge, savedLeftWidth } from "./column-width";
import { DEFAULT_LIST_WIDTH, useListWidthTier } from "./HomeTaskList";
import { InboxViewButton, InboxWaitingButton } from "./InboxViewButton";
import { ListHeader, ListSearchButton } from "./ListHeader";
import { ListPane } from "./ListPane";
import type { InboxNavTarget } from "./state";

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

  return (
    <div
      ref={columnRef}
      data-inbox-left
      className="grid min-h-0 min-w-0"
      style={chatHeight}
    >
      <ColumnEdge column="left" />

      <div ref={stageRef} data-inbox-left-stage className="col-start-1 row-start-1 flex min-h-0 min-w-0 flex-col">
        <ListHeader ready={ready} trailing={ready ? DESKTOP_TRAILING_READY : DESKTOP_TRAILING_LOADING} />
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

const ListViewButtons = memo(function ListViewButtons() {
  const { t } = useTranslation("ui");
  const face = useViewStore(faceOf);
  const attention = useAutomationsAttention().length;
  const automationsName = t("inbox.view.automations");
  const items: {
    id: Exclude<InboxNavTarget, "inbox">;
    icon: IconName;
    label: string;
    pressed: boolean;
    badge?: number;
  }[] = [
    { id: "analysis", icon: "activity", label: t("inbox.view.analysis"), pressed: face === "analysis" },
    {
      id: "automations",
      icon: "play",
      label: attention ? `${automationsName} · ${t("face.automationsAttention", { ns: "chrome", count: attention })}` : automationsName,
      pressed: face === "automations",
      badge: attention,
    },
    { id: "changes", icon: "history", label: t("inbox.view.changes"), pressed: face === "changes" },
  ];

  return (
    <div data-inbox-views role="group" aria-label={t("face.label", { ns: "chrome" })} className="flex flex-none items-center">
      <InboxWaitingButton />
      {items.map((item) => (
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
    </div>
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
const LIST_VIEW_BUTTONS = <ListViewButtons />;
const LIST_VIEW_BUTTONS_SKELETON = (
  <div aria-hidden="true" data-inbox-views className="animate-placeholder flex flex-none items-center">
    {[0, 1, 2, 3].map((index) => (
      <span key={index} className="flex size-(--inbox-ctrl-h) flex-none items-center justify-center">
        <Bar className="size-(--inbox-sp-4) rounded-full" />
      </span>
    ))}
  </div>
);
// Keep the same fragment shape before and after `ready` so ListSearchButton stays mounted and keeps focus.
const DESKTOP_TRAILING_LOADING = <>{DESKTOP_SEARCH_BUTTON}{LIST_VIEW_BUTTONS_SKELETON}</>;
const DESKTOP_TRAILING_READY = <>{DESKTOP_SEARCH_BUTTON}{LIST_VIEW_BUTTONS}</>;
