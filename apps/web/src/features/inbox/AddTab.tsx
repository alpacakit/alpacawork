import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { MENU_GROUP, menuRow } from "@/components/ui/menu-rows";
import { Popup } from "@/components/ui/popup";
import { useTaskAutomations } from "@/features/automations/data";
import { useTaskChangeSummary } from "@/features/change-history/data";
import { cn } from "@/lib/utils";
import { useNarrow } from "@/state/view-store";
import { useDeskTabs } from "./desk-tabs";
import { usePhoneTabs } from "./phone-tabs";
import { useOpenTaskCore } from "./side-shared";
import { ADDED_TABS, addInboxTab } from "./state";
import type { Slot } from "./tab-kinds";
import { useTabPresentation } from "./TaskTabs";
import { inboxTip } from "./ui/tooltip";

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
  const shown = new Set((narrow ? phone : desk)?.map(tab => tab.id));
  const describe = useTabPresentation(task, undefined, [], []);
  const { detail } = useOpenTaskCore();
  const changes = useTaskChangeSummary(task).data?.lines, automations = useTaskAutomations(task).rows?.length;
  const ofTask = (count: number | undefined) => count === undefined ? "" : t("inbox.tabs.taskCount", { count });
  const amounts: Partial<Record<string, string>> = {
    files: detail && t("inbox.tabs.count", { count: detail.deliverableCount }),
    "app-changes": ofTask(changes),
    "app-automations": ofTask(automations),
  };
  const groups = [["task", t("inbox.tabs.scope.task")], ["app", t("inbox.tabs.wholeApp")]] as const;
  return <div data-add-tab-menu>
    {groups.map(([group, groupName]) =>
      <div key={group} role="group" aria-label={groupName}>
        <div aria-hidden="true" className={MENU_GROUP}>{groupName}</div>
        {ADDED_TABS[group].map(kind => {
          const { name, icon } = describe({ kind });
          return <button key={kind} type="button" data-add-tab={kind} className={menuRow(false)}
            onClick={() => { onDone(); addInboxTab(task, kind, at); }}>
            <Icon name={icon} className="size-4 flex-none text-muted" />
            {/* The amount goes under a name it has no room beside. */}
            <span className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-3">
              <span>{name}</span>
              <span className="text-sm tabular-nums text-muted">{shown.has(kind) ? t("inbox.tabs.shown") : amounts[kind]}</span>
            </span>
          </button>;
        })}
      </div>)}
  </div>;
}
