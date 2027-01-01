import type { ComponentProps, ReactNode } from 'react';
import { Icon } from '@/components/ui/icon';
import { cn } from '@/lib/utils';
import { SETTING_ROW_END, SETTING_ROW_SIZE } from './SettingRow';

/**
 * The right end of a row pressed to go on: `children` (a small mark, numbers), then the chevron, whose drawing ends on
 * the row's line. `besideOpening`: a list whose other rows open gives the chevron the box theirs has, so what stands
 * before either lines up. `unseen`: a row that is not pressed keeps the chevron's room for the same reason.
 */
export function SettingLinkEnd({ children, besideOpening = false, unseen = false }: {
  children?: ReactNode; besideOpening?: boolean; unseen?: boolean;
}) {
  const chevron = <Icon name="right" aria-hidden="true" className={cn('size-4 flex-none text-soft',
    !besideOpening && 'press-end [--edge-press:--spacing(4)]', unseen && 'invisible')} />;
  return <span className="ms-auto flex flex-none items-center gap-2">{children}
    {besideOpening ? <span className={cn(SETTING_ROW_END, 'flex w-(--control) justify-center')}>{chevron}</span> : chevron}
  </span>;
}

/**
 * A row pressed to go on to what it names (a project, a snippet): its parts, then at the right end `end` (a small mark)
 * and a chevron.
 */
export function SettingLinkRow({ end, besideOpening, className, children, ...props }: ComponentProps<'button'> & {
  end?: ReactNode; besideOpening?: boolean;
}) {
  return <button type="button" className={cn(SETTING_ROW_SIZE,
    'row-press flex min-w-0 items-center gap-3 text-start text-base text-ink',
    className)} {...props}>
    {children}
    <SettingLinkEnd besideOpening={besideOpening}>{end}</SettingLinkEnd>
  </button>;
}
