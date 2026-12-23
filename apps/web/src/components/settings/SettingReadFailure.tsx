import type { ComponentProps } from 'react';
import { ReadFailure } from '@/components/ui/loadable';
import { cn } from '@/lib/utils';
import { SETTING_ROW_SIZE } from './SettingRow';

type FailureProps = Omit<ComponentProps<typeof ReadFailure>, 'size' | 'className'>;

/** A failed read on a settings screen: what, why, and the retry at the right end. */
export function SettingFailure(props: FailureProps) {
  return <ReadFailure {...props} className="[&>[data-message-actions]]:ms-auto" />;
}

/** A setting that could not be read, said in its own row of the list. */
export function SettingReadFailure(props: FailureProps) {
  return <div data-setting-read-failure className={cn(SETTING_ROW_SIZE, 'row-inset flex flex-col justify-center')}>
    <SettingFailure {...props} />
  </div>;
}
