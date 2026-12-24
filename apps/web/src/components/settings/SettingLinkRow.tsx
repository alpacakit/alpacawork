import type { ComponentProps, ReactNode } from 'react';
import { Icon } from '@/components/ui/icon';
import { cn } from '@/lib/utils';
import { SETTING_ROW_SIZE } from './SettingRow';

/**
 * A row pressed to go on to what it names (a project, a snippet): its parts, then at the right end `end` (a small mark)
 * and a chevron.
 */
export function SettingLinkRow({ end, className, children, ...props }: ComponentProps<'button'> & { end?: ReactNode }) {
  return <button type="button" className={cn(SETTING_ROW_SIZE,
    'row-press flex min-w-0 items-center gap-3 text-start text-base text-ink',
    className)} {...props}>
    {children}
    <span className="ms-auto flex flex-none items-center gap-2">{end}<Icon name="right" aria-hidden="true" className="size-4 flex-none text-soft" /></span>
  </button>;
}
