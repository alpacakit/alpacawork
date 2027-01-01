import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { MENU_GROUP, menuRow } from "@/components/ui/menu-rows";
import { NewDot } from "@/components/ui/new-mark";
import { Popup } from "@/components/ui/popup";
import { ITEM_TAB_CLOSE, TAB, TabLabel, TabMarker } from "@/components/ui/tabs";
import { useChangeGroups } from "@/features/change-history/data";
import { cn } from "@/lib/utils";
import { AddTabRows, isAddedTab, sameRow } from "./AddTab";
import { formatBadgeCount } from "./badge-count";
import { activatePhoneTab, closePhoneTab, placedTab, pressPhoneTab, standsInRow, usePhoneTabs } from "./phone-tabs";
import { addInboxTab } from "./state";
import type { InboxTab } from "./tab-kinds";
import { usePresentedTab, type useTabPresentation } from "./TaskTabs";

/** The two views every task has beside its deliverables. */
export type PhoneView = "history" | "overview";
type Describe = ReturnType<typeof useTabPresentation>;
type TabProps = Pick<React.ComponentProps<"button">, "id" | "aria-controls">;
const noTabs: InboxTab[] = [];
/** The row's sunk track, and what is pressed in it. */
const TRACK = "relative flex rounded-control bg-well";
const ROW_TAB = cn(TAB, "focus-inset min-w-0 flex-initial justify-center px-(--row-tab-x) max-[375px]:gap-1 max-[375px]:[&:not(:lang(ja),:lang(zh))]:text-xs");

/**
 * What a phone shows of a task: History, the Overview and the deliverables, always there in this order, then one place
 * for everything else: the tab last shown of those, and the menu of the others. The task's head and the panel over it
 * carry the same row.
 */
export function PhoneTabRow({ task, shown, describe, deliverables, historyHasNew, onView, tabProps }: {
  task: string;
  shown: PhoneView | InboxTab;
  describe: Describe;
  deliverables: number;
  historyHasNew: boolean;
  onView: (view: PhoneView) => void;
  /** Ties the tab shown to the panel it names. */
  tabProps?: TabProps;
}) {
  const { t } = useTranslation(["ui", "reader"]);
  const kept = usePhoneTabs(state => { const open = state.tasks[task]; return open && placedTab(open); });
  const item = typeof shown === "object" ? shown : undefined;
  const filesShown = !!item && standsInRow(item);
  const placed = item && !filesShown ? item : kept;
  const amount = formatBadgeCount(deliverables);
  const files = t("reader:deliverable.list");
  const at = (current: boolean) => ({ "data-active": current || undefined, "aria-current": current ? "page" as const : undefined });
  return <div data-phone-nav>
    <div data-reader-entries data-phone-tabbar>
      <div data-phone-views className={cn(TRACK, "flex-none gap-0.5 [--touch-room-x:1px]", placed ? "max-w-[calc(100%-var(--placed-min)-var(--row-gap))]" : "max-w-[calc(100%-var(--control)-var(--row-gap))]")}>
        <TabMarker key={task} current='[data-phone-tab][aria-current="page"]' />
        <button type="button" data-reader-entry="task" data-phone-tab data-inbox-tab="history" className={ROW_TAB}
          {...at(shown === "history")} onClick={() => onView("history")}>
          <TabLabel cut>{t("inbox.history")}</TabLabel>
          {/* On the tab's corner, so that no tab moves as it comes and goes. */}
          {historyHasNew && <NewDot className="absolute end-1 top-1.5"><span className="sr-only">{t("inbox.tabs.historyUpdated")}</span></NewDot>}
        </button>
        <button type="button" data-phone-switch data-phone-tab data-inbox-tab="details" className={ROW_TAB}
          {...at(shown === "overview")} onClick={() => onView("overview")}>
          <TabLabel cut>{t("inbox.side")}</TabLabel>
        </button>
        <button type="button" data-phone-tab data-inbox-tab="files" className={ROW_TAB} {...at(filesShown)} {...(filesShown && tabProps)}
          onClick={() => { if (!filesShown) addInboxTab(task, "files"); }}>
          <TabLabel cut>{files}</TabLabel>
          {amount && <span className="flex-none text-xs font-normal text-muted tabular-nums">
            <span aria-hidden="true">{amount}</span><span className="sr-only">{t("inbox.tabs.count", { count: deliverables })}</span>
          </span>}
        </button>
      </div>
      <PhonePlace task={task} tab={placed} shown={item} describe={describe} tabProps={tabProps} />
    </div>
  </div>;
}

/** The row's place for every other tab: a + until one is open, then the one last shown, whose menu holds the rest. */
function PhonePlace({ task, tab, shown, describe, tabProps }: {
  task: string; tab: InboxTab | undefined; shown: InboxTab | undefined; describe: Describe; tabProps?: TabProps;
}) {
  const { t } = useTranslation("ui");
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const tabs = usePhoneTabs(state => state.tasks[task]?.tabs ?? noTabs);
  const groups = useChangeGroups();
  // A deleted group's tab has no row among the shared ones, so it stands with the opened ones, to be closed there.
  const gone = (item: InboxTab) => item.kind === "app-group" && !!groups && !groups.some(({ id }) => id === item.group);
  const opened = tabs.filter(item => !standsInRow(item) && (!isAddedTab(item) || gone(item)));
  const label = t(tab ? "inbox.tabs.others" : "inbox.tabs.add"), close = () => setOpen(false);
  // The menu stays for the next × while it still holds one, then leaves what was behind it in view.
  const closeTab = (id: string) => {
    closePhoneTab(task, id);
    if (tabs.every(item => item.id === id || standsInRow(item))) close();
  };
  const menu = { "aria-haspopup": "dialog", "aria-expanded": open, onClick: () => setOpen(true) } as const;
  return <div ref={anchor} className={cn("flex", tab ? "min-w-(--placed-min)" : "flex-none")}>
    {tab
      ? <PlacedTab key={tab.id} task={task} tab={tab} active={tab.id === shown?.id} describe={describe} tabProps={tabProps} menu={menu} label={label} />
      : <Button type="button" variant="quiet" size="icon" data-phone-more aria-label={label} className="flex-none" {...menu}>
        <Icon name="plus" className="size-4" />
      </Button>}
    {open && <Popup open onOpenChange={setOpen} label={label} heading={label} anchorRef={anchor} pad="menu" className="w-72">
      {opened.length > 0 && <div role="group" aria-label={t("inbox.tabs.opened")}>
        <div aria-hidden="true" className={MENU_GROUP}>{t("inbox.tabs.opened")}</div>
        {opened.map(item => <OtherTab key={item.id} task={task} tab={item} current={item.id === shown?.id} describe={describe} onDone={close} onClose={closeTab} />)}
      </div>}
      <AddTabRows task={task} without={standsInRow} shown={shown} onShown={() => shown && pressPhoneTab(task, shown, true)} onDone={close} end={(row, name) => {
        const tab = tabs.find(item => sameRow(row, item));
        return tab && <CloseTab name={name} onClose={() => closeTab(tab.id)} />;
      }} />
    </Popup>}
  </div>;
}

/** Its name shows it, or opens the menu once it is shown, as the arrow beside it always does. */
function PlacedTab({ task, tab, active, describe, tabProps, menu, label }: {
  task: string; tab: InboxTab; active: boolean; describe: Describe; tabProps?: TabProps; label: string;
  menu: Pick<React.ComponentProps<"button">, "aria-haspopup" | "aria-expanded" | "onClick">;
}) {
  const { name, accessibleName } = usePresentedTab(tab, describe);
  return <div className={cn(TRACK, "min-w-0 flex-1")}>
    <div className={cn("flex min-w-0 flex-1 items-center rounded-control transition-colors duration-(--motion-base)", active && "bg-tint")}>
      <button type="button" data-phone-tab data-phone-placed data-inbox-tab={tab.kind} data-active={active || undefined} aria-current={active ? "page" : undefined}
        aria-label={accessibleName} title={accessibleName ?? name} className={cn(ROW_TAB, "flex-1 justify-start pe-1.5 [--touch-room-x:0px]")}
        {...(active ? { ...tabProps, ...menu } : { onClick: () => activatePhoneTab(task, tab.id) })}>
        <TabLabel cut>{name}</TabLabel>
      </button>
      <span aria-hidden="true" className="h-4 w-px flex-none bg-line" />
      <button type="button" data-phone-more aria-label={label} className={cn(ROW_TAB, "w-8 flex-none px-0")} {...menu}>
        <Icon name="down" className="size-3" />
      </button>
    </div>
  </div>;
}

function OtherTab({ task, tab, current, describe, onDone, onClose }: {
  task: string; tab: InboxTab; current: boolean; describe: Describe; onDone: () => void; onClose: (id: string) => void;
}) {
  const { name, accessibleName, icon } = usePresentedTab(tab, describe);
  return <div className="menu-hang flex items-center">
    <button type="button" data-phone-other-tab={tab.kind} aria-label={accessibleName} aria-current={current ? "page" : undefined} className={cn(menuRow(current), "min-w-0 flex-1")}
      onClick={() => { onDone(); pressPhoneTab(task, tab, current); }}>
      <Icon name={icon} className="size-4 flex-none text-muted" />
      <span className="min-w-0 truncate">{name}</span>
    </button>
    <CloseTab name={accessibleName ?? name} onClose={() => onClose(tab.id)} />
  </div>;
}

function CloseTab({ name, onClose }: { name: string; onClose: () => void }) {
  const { t } = useTranslation("ui");
  const label = t("inbox.tabs.close", { name });
  return <button type="button" data-phone-close-tab aria-label={label} title={label} className={cn(ITEM_TAB_CLOSE, "size-11 focus-inset")} onClick={onClose}>
    <Icon name="close" className="size-3" />
  </button>;
}
