import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { MENU_GROUP, menuRow } from "@/components/ui/menu-rows";
import { Popup } from "@/components/ui/popup";
import { useTaskAutomations } from "@/features/automations/data";
import { useChangeGroups, useTaskChangeSummary } from "@/features/change-history/data";
import { cn } from "@/lib/utils";
import { useNarrow } from "@/state/view-store";
import { useDeskTabs } from "./desk-tabs";
import { usePhoneTabs } from "./phone-tabs";
import { useOpenTaskCore } from "./side-shared";
import { ADDED_TABS, addInboxTab, openInboxGroup, type AddedTab } from "./state";
import type { Slot } from "./tab-kinds";
import { useTabPresentation } from "./TaskTabs";
import { inboxTip } from "./ui/tooltip";

type AddedRow = { kind: AddedTab } | { kind: "app-group"; group: number };

/** The + at the end of a strip of tabs (`at`: the desk's slot): it adds what every task has to that strip. */
export function AddTab({ task, at, className }: { task: string; at?: Slot; className?: string }) {
  const { t } = useTranslation("ui");
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const label = t("inbox.tabs.add");
  return <>
    <Button ref={button} type="button" variant="quiet" size="icon" data-desk-add={at ?? ""} aria-label={label}
      aria-haspopup="dialog" aria-expanded={open} className={cn("flex-none", className)} onClick={() => setOpen(true)} {...inboxTip(label)}>
      <Icon name="plus" className="size-4" />
    </Button>
    {open && <Popup open onOpenChange={setOpen} label={label} anchorRef={button} className="w-72">
      <AddTabRows task={task} at={at} onDone={() => setOpen(false)} />
    </Popup>}
  </>;
}

function AddTabRows({ task, at, onDone }: { task: string; at?: Slot; onDone: () => void }) {
  const { t } = useTranslation("ui");
  const narrow = useNarrow();
  const desk = useDeskTabs(state => state.tasks[task]?.open);
  const phone = usePhoneTabs(state => state.tasks[task]?.tabs);
  const open = narrow ? phone : desk?.map(({ ref, id }) => ({ ...ref, id })), shown = new Set(open?.map(tab => tab.id));
  const changeGroups = useChangeGroups() ?? [];
  const isOpen = (tab: AddedRow) => tab.kind === "app-group" ? open?.some(each => each.kind === "app-group" && each.group === tab.group) : shown.has(tab.kind);
  const describe = useTabPresentation(task, undefined, [], []);
  const { detail } = useOpenTaskCore();
  const changes = useTaskChangeSummary(task).data?.lines, automations = useTaskAutomations(task).rows?.length;
  const ofTask = (count: number | undefined) => count === undefined ? "" : t("inbox.tabs.taskCount", { count });
  const amounts: Partial<Record<string, string>> = {
    files: detail && t("inbox.tabs.count", { count: detail.deliverableCount }),
    "app-changes": ofTask(changes),
    "app-automations": ofTask(automations),
  };
  const sections: [name: string, rows: AddedRow[]][] = [
    [t("inbox.tabs.scope.task"), ADDED_TABS.task.map(kind => ({ kind }))],
    [t("inbox.tabs.wholeApp"), [...ADDED_TABS.app.map(kind => ({ kind })), ...changeGroups.map(({ id }) => ({ kind: "app-group" as const, group: id }))]],
  ];
  return <div data-add-tab-menu>
    {sections.map(([heading, rows]) =>
      <div key={heading} role="group" aria-label={heading}>
        <div aria-hidden="true" className={MENU_GROUP}>{heading}</div>
        {rows.map(tab => {
          const { name, icon } = describe(tab);
          return <button key={tab.kind === "app-group" ? tab.group : tab.kind} type="button" data-add-tab={tab.kind} className={menuRow(false)}
            onClick={() => { onDone(); if (tab.kind === "app-group") openInboxGroup(task, tab.group, undefined, at); else addInboxTab(task, tab.kind, at); }}>
            <Icon name={icon} className="size-4 flex-none text-muted" />
            {/* The amount goes under a name it has no room beside. */}
            <span className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-3">
              <span>{name}</span>
              <span className="text-sm tabular-nums text-muted">{isOpen(tab) ? t("inbox.tabs.shown") : amounts[tab.kind]}</span>
            </span>
          </button>;
        })}
      </div>)}
  </div>;
}
