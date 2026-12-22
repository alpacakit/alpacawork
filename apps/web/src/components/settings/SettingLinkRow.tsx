import type { ComponentProps, ReactNode } from 'react';
import { Icon } from '@/components/ui/icon';
import { cn } from '@/lib/utils';
import { SETTING_ROW_SIZE } from './SettingRow';

/**
 * A row pressed to go on to what it names (a project, a snippet): its parts, then at the right end `end` (a small mark)
 * and a chevron. The press covers the row and reaches a little past its words, so they keep the list's one left edge.
 */
export function SettingLinkRow({ end, className, children, ...props }: ComponentProps<'button'> & { end?: ReactNode }) {
  return <button type="button" className={cn(SETTING_ROW_SIZE,
    '-mx-2 flex w-[calc(100%+1rem)] min-w-0 cursor-pointer items-center gap-3 rounded-sm px-2 text-start text-base text-ink hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink',
    className)} {...props}>
    {children}
    <span className="ms-auto flex flex-none items-center gap-2">{end}<Icon name="right" aria-hidden="true" className="size-4 flex-none text-soft" /></span>
  </button>;
}
