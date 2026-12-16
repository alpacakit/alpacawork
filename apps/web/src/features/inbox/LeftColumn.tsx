import { memo, useMemo, useRef, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import type { IconName } from "@/components/ui/icon";
import { useAutomationsAttention } from "@/features/automations/home-data";
import { faceOf, useViewStore } from "@/state/view-store";
import { WorkspaceNotice } from "@/features/chrome/WorkspaceNotice";
import { CoordinatorCard, type CoordinatorColumn } from "@/features/coordinator/CoordinatorCard";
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
          <div aria-hidden="true" className="h-[calc(var(--inbox-ctrl-h)+var(--inbox-sp-2)*2)] flex-none" />
        </div>
      </div>

      {coordinatorReady && <LeftColumnCoordinator ready={ready} columnRef={columnRef} stageRef={stageRef} />}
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

const DESKTOP_SEARCH_BUTTON = <ListSearchButton />;
const LIST_VIEW_BUTTONS = <ListViewButtons />;
// Keep the same fragment shape before and after `ready` so ListSearchButton stays mounted and keeps focus.
const DESKTOP_TRAILING_LOADING = <>{DESKTOP_SEARCH_BUTTON}{null}</>;
const DESKTOP_TRAILING_READY = <>{DESKTOP_SEARCH_BUTTON}{LIST_VIEW_BUTTONS}</>;
