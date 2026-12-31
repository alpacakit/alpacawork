import type { MouseEvent, ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { DisclosureChevron, type useOpening } from '@/components/ui/disclosure';
import { cn } from '@/lib/utils';
import { SETTING_ROW_SIZE } from './SettingRow';

/** Where the chevron stands, at the row's right end; a row that cannot open keeps the place, so switches line up. */
const END = 'press-end flex-none [--edge-icon:--spacing(3)] [--edge-press:var(--control)]';

/**
 * A row that opens what it holds under it: its name, then at the right end what it holds in short (`summary`, which is
 * unseen while open and keeps its place, so opening moves nothing), its switch (`control`) and the chevron. The whole row is pressed to open; the chevron is the keyboard's way.
 * `note`: a line under the name, one block with it. `foot`: a line under the name and what stands beside it, so it has the
 * row's whole width. `drop`: in a narrow list the control stands under the words, full
 * width (as SettingRow's `drop`), and the chevron stays beside them. Without `toggle` it is a row that does not open.
 * `opening`: the wait of what it opens onto, where that reads for itself.
 */
export function SettingOpenRow({ children, summary, control, note, foot, drop = false, toggle }: {
  children: ReactNode; summary?: ReactNode; control?: ReactNode; note?: ReactNode; foot?: ReactNode; drop?: boolean;
  toggle?: { open: boolean; onToggle: () => void; controls: string; label: string; opening?: ReturnType<typeof useOpening> };
}) {
  // A press on the switch, the chevron or a link is its own.
  const press = (event: MouseEvent) => {
    if (!(event.target as Element).closest('button, a, input, label')) toggle?.onToggle();
  };
  return <div data-slot="setting-row" onClick={toggle && press}
    className={cn(SETTING_ROW_SIZE, 'grid grid-cols-[minmax(0,1fr)_auto] content-center items-center gap-x-4', toggle ? 'row-press' : 'row-inset')}>
    <div className="min-w-0">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">{children}</div>
      {note}
    </div>
    <div className={cn('flex items-center gap-2', drop && '@max-[32rem]/setting-list:contents')}>
      {summary ? <span className={cn('text-end text-sm text-muted', toggle?.open && 'invisible')}>{summary}</span> : null}
      {drop ? <div className="@max-[32rem]/setting-list:order-last @max-[32rem]/setting-list:col-span-full @max-[32rem]/setting-list:mt-2 @max-[32rem]/setting-list:grid">{control}</div> : control}
      {/* The row lights as a whole under the pointer, so the chevron lays no ground of its own over it. The press hangs
          past the row's end itself, so the chevron's own line-end margin is taken off. */}
      {toggle ? <Button type="button" variant="quiet" size="icon" className={cn(END, 'hover:bg-transparent *:m-0')} aria-expanded={toggle.open} aria-busy={toggle.opening?.busy || undefined}
        aria-controls={toggle.controls} aria-label={toggle.label} onClick={toggle.onToggle}><DisclosureChevron open={toggle.open} busy={toggle.opening?.waited} /></Button>
        : <span aria-hidden="true" className={cn(END, 'w-(--control)')} />}
    </div>
    {foot && <div className="order-last col-span-full empty:hidden">{foot}</div>}
  </div>;
}
