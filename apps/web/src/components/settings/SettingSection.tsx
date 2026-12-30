import type { ReactNode } from 'react';
import { FieldHint } from '@/components/ui/field';
import { CapCentred } from '@/components/ui/text-mark';
import { cn } from '@/lib/utils';
import { SettingList } from './SettingList';

export const SETTING_HEADING = 'text-base font-semibold';

/**
 * A group of settings: its heading line (title, note, and at its right end the one press that works on the group, such
 * as adding), then its rows in one list. The heading leads the rows by weight, not size (the home list's rule: a
 * group's 600 heading over 400 rows); `sub` is a group inside a folded part, a step smaller. A group of other parts
 * (`spaced`: a field, its count, a list of its own) keeps the room fields keep instead of a list. The title stands
 * as if beside a press, so a group with one and a group without stand the same way from the group above and from their rows;
 * only a title with no press closes up to the note under it. `help` is an info mark that stands right after the title.
 */
export function SettingSection({ id, title, help, note, action, sub = false, spaced = false, children }: {
  id: string; title: string; help?: ReactNode; note?: ReactNode; action?: ReactNode; sub?: boolean; spaced?: boolean; children: ReactNode;
}) {
  const heading = <h2 id={id} tabIndex={-1} className={cn(!help && "flex-1", "m-0 min-w-0 outline-none wrap-anywhere [word-break:auto-phrase]",
    note && !action ? "pt-[calc((var(--control)-1lh)/2)] [[data-slot=setting-list]_&]:pt-0" : "min-h-(--control) content-center [[data-slot=setting-list]_&]:min-h-0", sub ? "text-sm font-semibold [[data-slot=setting-list]_&]:text-base [[data-slot=setting-list]_&]:font-normal" : SETTING_HEADING)}>{title}</h2>;
  // A group inside a list (a folded part's) stands as rows of that list: its heading line keeps their room.
  return <section aria-labelledby={id} className="mb-6 last:mb-0 [[data-slot=setting-list]_&]:mb-0">
    {/* The press stands at the end of the title's own line, the title wrapping beside it; the note runs under both. */}
    <div className="flex flex-wrap items-center gap-x-4 gap-y-type-close [[data-slot=setting-list]_&]:row-inset [[data-slot=setting-list]_&]:pt-3">
      {help ? <div className="flex min-w-0 flex-1 items-baseline gap-2">{heading}<CapCentred>{help}</CapCentred></div> : heading}
      {action && <div className="flex-none">{action}</div>}
      {note && <FieldHint className="min-w-0 basis-full">{note}</FieldHint>}
    </div>
    {spaced ? <div className={cn(note ? "mt-2" : "mt-1", "flex flex-col gap-4")}>{children}</div> : <SettingList className={note ? "mt-2" : "mt-1"}>{children}</SettingList>}
  </section>;
}
