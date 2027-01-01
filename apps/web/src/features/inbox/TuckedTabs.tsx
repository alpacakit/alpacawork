import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Words } from "@/components/ui/words";
import { Icon } from "@/components/ui/icon";
import { menuRow } from "@/components/ui/menu-rows";
import { Popup } from "@/components/ui/popup";
import type { Entry } from "./desk-layout";
import { usePresentedTab, type useTabPresentation } from "./TaskTabs";
import { inboxTip } from "./ui/tooltip";

type Describe = ReturnType<typeof useTabPresentation>;

/** The tabs a crowded row has no room for, behind `+N`. It is always in the row, so its width can be read. */
export function TuckedTabs({ entries, describe, activate }: {
  entries: Entry[]; describe: Describe; activate: (entry: Entry) => void;
}) {
  const { t, i18n } = useTranslation("ui");
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const none = entries.length === 0;
  useEffect(() => { if (none) setOpen(false); }, [none]);
  const label = t("inbox.tabs.tucked", { count: entries.length });
  return <>
    <Button ref={button} type="button" variant="quiet" size="icon" data-desk-more aria-label={label} aria-haspopup="dialog" aria-expanded={open}
      className="hidden flex-none text-xs in-data-desk-crowded:inline-flex tabular-nums" onClick={() => setOpen(true)} {...inboxTip(label)}>
      <Words aria-hidden="true">{`+${new Intl.NumberFormat(i18n.language).format(entries.length)}`}</Words>
    </Button>
    {open && !none && <Popup open onOpenChange={setOpen} label={label} anchorRef={button} pad="menu" className="w-64">
      {entries.map(entry => <TuckedTab key={entry.id} entry={entry} describe={describe}
        onPick={() => { setOpen(false); activate(entry); }} />)}
    </Popup>}
  </>;
}

function TuckedTab({ entry, describe, onPick }: { entry: Entry; describe: Describe; onPick: () => void }) {
  const { name, subject, accessibleName, icon, tone, mark } = usePresentedTab(entry.ref, describe);
  return <button type="button" data-tucked-tab={entry.id} aria-label={accessibleName} title={subject} className={menuRow(false)} onClick={onPick}>
    <span className="flex size-4 flex-none items-center justify-center">{mark ?? <Icon name={icon} className={tone} />}</span>
    <span className="min-w-0 flex-1 truncate">{name}</span>
  </button>;
}
