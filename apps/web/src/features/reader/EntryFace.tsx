import { memo } from "react";
import { Icon, type IconName } from "@/components/ui/icon";
import { TAB_COUNT, TabLabel } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

export const ENTRY_ROW = "-mx-1 py-1.5 narrow:py-2";

/** A count is a number on a chip; the tab's name read out says it in words (its aria-label). */
export const EntryFace = memo(function EntryFace({ icon, iconClassName, label, count }: { icon: IconName; iconClassName?: string; label: string; count?: string }) {
  return <>
    <Icon name={icon} className={cn("size-3.5 flex-none", iconClassName)} />
    <TabLabel>{label}</TabLabel>
    {count && <span className={TAB_COUNT}>{count}</span>}
  </>;
});
