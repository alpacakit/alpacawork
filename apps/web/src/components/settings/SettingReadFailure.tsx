import type { ComponentProps } from 'react';
import { ReadFailure } from '@/components/ui/loadable';
import { cn } from '@/lib/utils';
import { SETTING_ROW_SIZE } from './SettingRow';

/** A setting that could not be read, said in its own row of the list: what, why, and the retry at the right end. */
export function SettingReadFailure(props: Omit<ComponentProps<typeof ReadFailure>, 'size' | 'className'>) {
  return <div data-setting-read-failure className={cn(SETTING_ROW_SIZE, 'row-inset flex flex-col justify-center')}>
    <ReadFailure {...props} className="[&>[data-message-actions]]:ms-auto" />
  </div>;
}
