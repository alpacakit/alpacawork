import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { MENU_GROUP, menuRow } from "@/components/ui/menu-rows";
import { Popup } from "@/components/ui/popup";
import { useChangeGroups } from "@/features/change-history/data";
import { cn } from "@/lib/utils";
import { useDeskTabs } from "./desk-tabs";
import { useOpenTaskCore } from "./side-shared";
import { ADDED_TABS, addInboxTab, openInboxGroup, type AddedTab } from "./state";
import type { Slot, TabRef } from "./tab-kinds";
import { useTabPresentation } from "./TaskTabs";
import { inboxTip } from "./ui/tooltip";

type AddedRow = { kind: AddedTab } | { kind: "app-group"; group: number };
/** Whether a row stands for a tab. */
export const sameRow = (row: AddedRow, tab: TabRef) => row.kind === "app-group" ? tab.kind === "app-group" && tab.group === row.group : tab.kind === row.kind && !("owner" in tab && tab.owner);

/** Whether the rows below offer a tab, open or not. */
export const isAddedTab = (tab: TabRef) => tab.kind === "app-group" || Object.values(ADDED_TABS).flat().some(kind => sameRow({ kind }, tab));

/** The + at the end of a desk strip (`at`): it adds what every task has to that strip. */
export function AddTab({ task, at }: { task: string; at: Slot }) {
  const { t } = useTranslation("ui");
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const opened = useDeskTabs(state => state.tasks[task]?.open);
  const { detail } = useOpenTaskCore();
  const label = t("inbox.tabs.add");
  const note = (row: AddedRow) => opened?.some(({ ref }) => sameRow(row, ref)) ? t("inbox.tabs.shown")
    : row.kind === "files" && detail ? t("inbox.tabs.count", { count: detail.deliverableCount }) : undefined;
  return <>
    <Button ref={button} type="button" variant="quiet" size="icon" data-desk-add={at} aria-label={label}
      aria-haspopup="dialog" aria-expanded={open} className="flex-none" onClick={() => setOpen(true)} {...inboxTip(label)}>
      <Icon name="plus" className="size-4" />
    </Button>
    {open && <Popup open onOpenChange={setOpen} label={label} anchorRef={button} pad="menu" className="w-72">
      <AddTabRows task={task} at={at} note={note} onDone={() => setOpen(false)} />
    </Popup>}
  </>;
}

export function AddTabRows({ task, at, without, shown, onShown, note, end, onDone }: {
  task: string; at?: Slot;
  /** The tabs that stand beside the button already. */
  without?: (tab: TabRef) => boolean;
  /** The tab on screen, where the menu says where you are. */
  shown?: TabRef;
  /** Presses that tab again. */
  onShown?: () => void;
  /** What a row says after its name. */
  note?: (row: AddedRow) => string | undefined;
  /** What stands at a row's end, outside its press. */
  end?: (row: AddedRow, name: string) => React.ReactNode;
  onDone: () => void;
}) {
  const { t } = useTranslation("ui");
  const changeGroups = useChangeGroups() ?? [];
  const describe = useTabPresentation(task, undefined, [], []);
  const sections: [name: string, rows: AddedRow[]][] = [
    [t("inbox.tabs.scope.task"), ADDED_TABS.task.map(kind => ({ kind })).filter(row => !without?.(row))],
    [t("inbox.tabs.wholeApp"), [...ADDED_TABS.app.map(kind => ({ kind })), ...changeGroups.map(({ id }) => ({ kind: "app-group" as const, group: id }))]],
  ];
  return <div data-add-tab-menu>
    {sections.map(([heading, rows]) =>
      <div key={heading} role="group" aria-label={heading}>
        <div aria-hidden="true" className={MENU_GROUP}>{heading}</div>
        {rows.map(tab => {
          const { name, icon } = describe(tab), current = !!shown && sameRow(tab, shown), said = note?.(tab);
          return <div key={tab.kind === "app-group" ? tab.group : tab.kind} className="menu-hang flex items-center">
            <button type="button" data-add-tab={tab.kind} aria-current={current ? "page" : undefined} className={cn(menuRow(current), "min-w-0 flex-1")}
              onClick={() => { onDone(); if (current && onShown) onShown(); else if (tab.kind === "app-group") openInboxGroup(task, tab.group, undefined, at); else addInboxTab(task, tab.kind, at); }}>
              <Icon name={icon} className="size-4 flex-none text-muted" />
              {/* The amount goes under a name it has no room beside. */}
              <span className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-3">
                <span>{name}</span>
                {said && <span className="text-sm tabular-nums text-muted">{said}</span>}
              </span>
            </button>
            {end?.(tab, name)}
          </div>;
        })}
      </div>)}
  </div>;
}
