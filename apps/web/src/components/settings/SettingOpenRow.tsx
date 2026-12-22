import type { MouseEvent, ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { DisclosureChevron } from '@/components/ui/disclosure';
import { cn } from '@/lib/utils';
import { SETTING_ROW_SIZE } from './SettingRow';

/** Where the chevron stands, at the row's right end; a row that cannot open keeps the place, so switches line up. */
const END = 'press-end flex-none [--edge-icon:--spacing(3)] [--edge-press:var(--control)]';

/**
 * A row that opens what it holds under it: its name, then at the right end what it holds in short (`summary`, while
 * closed), its switch (`control`) and the chevron. The whole row is pressed to open; the chevron is the keyboard's way.
 * `note`: a line under the name, one block with it. Without `toggle` it is a row that does not open.
 */
export function SettingOpenRow({ children, summary, control, note, toggle }: {
  children: ReactNode; summary?: ReactNode; control?: ReactNode; note?: ReactNode;
  toggle?: { open: boolean; onToggle: () => void; controls: string; label: string };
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
    <div className="flex items-center gap-2">
      {!toggle?.open && summary ? <span className="text-end text-sm text-muted">{summary}</span> : null}
      {control}
      {/* The row lights as a whole under the pointer, so the chevron lays no ground of its own over it. The press hangs
          past the row's end itself, so the chevron's own line-end margin is taken off. */}
      {toggle ? <Button type="button" variant="quiet" size="icon" className={cn(END, 'hover:bg-transparent *:m-0')} aria-expanded={toggle.open}
        aria-controls={toggle.controls} aria-label={toggle.label} onClick={toggle.onToggle}><DisclosureChevron open={toggle.open} /></Button>
        : <span aria-hidden="true" className={cn(END, 'w-(--control)')} />}
    </div>
  </div>;
}
