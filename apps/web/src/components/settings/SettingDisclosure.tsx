import type { ComponentProps } from 'react';
import { Disclosure } from '@/components/ui/disclosure';
import { cn } from '@/lib/utils';
import { SETTING_ROW_SIZE } from './SettingRow';

/** A fold that is a row of a settings list, opened as an agent's row is. */
export function SettingDisclosure(props: Omit<ComponentProps<typeof Disclosure>, 'rowClassName'>) {
  return <Disclosure {...props} rowClassName={cn(SETTING_ROW_SIZE, 'row-press mx-0 w-full gap-4 text-base')} />;
}
