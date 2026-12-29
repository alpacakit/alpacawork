import { useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { MENU_GROUP, menuRow } from "@/components/ui/menu-rows";
import { NewDot } from "@/components/ui/new-mark";
import { Popup } from "@/components/ui/popup";
import { ITEM_TAB_CLOSE, TAB, TabMarker } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { AddTab, AddTabRows } from "./AddTab";
import { formatBadgeCount } from "./badge-count";
import { activatePhoneTab, closePhoneTab, pressPhoneTab, usePhoneTabs } from "./phone-tabs";
import type { InboxTab } from "./tab-kinds";
import { EntryFace } from "../reader/EntryFace";
import { PresentedItemTab, usePresentedTab, type useTabPresentation } from "./TaskTabs";

/** The two views every task has, always in the row and never closed. */
export type PhoneView = "history" | "overview";
type Describe = ReturnType<typeof useTabPresentation>;
const noTabs: InboxTab[] = [];
const PAIR_TAB = cn(TAB, "relative max-[375px]:px-1.5");

/**
 * What a phone shows of a task: History and Overview as one switch, then what was opened: the item last shown as a tab
 * to go back to or close, and the others behind +N. The task's head and the panel over it carry the same row.
 */
export function PhoneTabRow({ task, shown, describe, fresh, historyHasNew, onView, tabProps, figures }: {
  task: string;
  shown: PhoneView | InboxTab;
  describe: Describe;
  /** How many of the Overview's records arrived since it was last in sight. */
  fresh: number;
  historyHasNew: boolean;
  onView: (view: PhoneView) => void;
  /** Ties the tab shown to the panel it names. */
  tabProps?: Pick<React.ComponentProps<"button">, "id" | "aria-controls">;
  /** The task's figures, in the room left while nothing is open. */
  figures?: ReactNode;
}) {
  const { t } = useTranslation("ui");
  const tabs = usePhoneTabs(state => state.tasks[task]?.tabs ?? noTabs);
  const last = usePhoneTabs(state => state.tasks[task]?.active);
  const item = typeof shown === "object" ? shown : last;
  const others = tabs.filter(tab => tab.id !== item?.id);
  const arrived = formatBadgeCount(fresh);
  return <div data-phone-nav>
    <div data-reader-entries data-phone-tabbar>
      <div data-phone-views>
        <TabMarker place key={task} current='[data-phone-tab][aria-current="page"]' />
        <button type="button" data-reader-entry="task" data-phone-tab data-inbox-tab="history" data-active={shown === "history" || undefined}
          className={PAIR_TAB} aria-current={shown === "history" ? "page" : undefined} onClick={() => onView("history")}>
          <EntryFace icon="history" label={t("inbox.history")} />
          {historyHasNew && <NewDot><span className="sr-only">{t("inbox.tabs.historyUpdated")}</span></NewDot>}
        </button>
        <button type="button" data-phone-switch data-phone-tab data-inbox-tab="details" data-active={shown === "overview" || undefined}
          className={PAIR_TAB} aria-current={shown === "overview" ? "page" : undefined} onClick={() => onView("overview")}>
          <EntryFace icon="sidebar" label={t("inbox.side")} />
          {arrived && <span data-phone-fresh className="flex h-4 min-w-4 items-center justify-center rounded-full bg-new px-1 text-micro font-medium text-on-status tabular-nums">
            <span aria-hidden="true">{arrived}</span><span className="sr-only">{t("inbox.strip.fresh", { n: arrived })}</span>
          </span>}
        </button>
      </div>
      {item && <div role="tablist" aria-label={t("inbox.tabs.opened")} data-phone-opened className="flex min-w-0">
        <PresentedItemTab inStrip key={item.id} refOfTab={item} describe={describe} active={item === shown} tabProps={tabProps}
          onPick={() => pressPhoneTab(task, item, item === shown)} onClose={() => closePhoneTab(task, item.id)} />
      </div>}
      {others.length > 0 ? <OtherTabs task={task} tabs={others} describe={describe} /> : <AddTab task={task} />}
      {!item && figures}
    </div>
  </div>;
}

/** The opened items with no room of their own in the row, and what can be added to them. */
function OtherTabs({ task, tabs, describe }: { task: string; tabs: InboxTab[]; describe: Describe }) {
  const { t, i18n } = useTranslation("ui");
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const label = t("inbox.tabs.tucked", { count: tabs.length }), close = () => setOpen(false);
  return <>
    <Button ref={button} type="button" variant="quiet" data-phone-more className="flex-none gap-0.5 px-2 touch-target tabular-nums" aria-label={label}
      aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
      +{new Intl.NumberFormat(i18n.language).format(tabs.length)}<Icon name="down" className="size-3" />
    </Button>
    {open && <Popup open onOpenChange={setOpen} label={label} anchorRef={button} className="w-72">
      <div role="group" aria-label={t("inbox.tabs.opened")}>
        <div aria-hidden="true" className={MENU_GROUP}>{t("inbox.tabs.opened")}</div>
        {tabs.map(tab => <OtherTab key={tab.id} task={task} tab={tab} describe={describe} onDone={close} />)}
      </div>
      <AddTabRows task={task} onDone={close} />
    </Popup>}
  </>;
}

function OtherTab({ task, tab, describe, onDone }: { task: string; tab: InboxTab; describe: Describe; onDone: () => void }) {
  const { t } = useTranslation("ui");
  const { name, icon } = usePresentedTab(tab, describe);
  const close = t("inbox.tabs.close", { name });
  return <div className="flex items-center">
    <button type="button" data-phone-other-tab={tab.kind} className={cn(menuRow(false), "min-w-0 flex-1")}
      onClick={() => { onDone(); activatePhoneTab(task, tab.id); }}>
      <Icon name={icon} className="size-4 flex-none text-muted" />
      <span className="min-w-0 truncate">{name}</span>
    </button>
    <button type="button" aria-label={close} title={close} className={cn(ITEM_TAB_CLOSE, "size-11 focus-inset")} onClick={() => closePhoneTab(task, tab.id)}>
      <Icon name="close" className="size-3" />
    </button>
  </div>;
}
