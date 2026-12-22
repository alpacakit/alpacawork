import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

/**
 * Rows held together as one thing, with a line only between them. How the holder looks is decided here alone, so every
 * settings list reads the same. A list inside another (an opened row's own rows) draws no holder of its own. The room
 * at the sides is each row's (`row-inset`, or `row-press` for a row pressed as a whole).
 */
export function SettingList({ as: Element = 'div', className, ...props }: ComponentProps<'div'> & { as?: 'div' | 'ul' }) {
  const Tag = Element as 'div';
  return <Tag data-slot="setting-list" className={cn(
    '@container/setting-list row-lines m-0 flex min-w-0 list-none flex-col rounded-lg border border-line p-0 [--row-inset:--spacing(3)] empty:hidden',
    '[[data-slot=setting-list]_&]:rounded-none [[data-slot=setting-list]_&]:border-0',
    className)} {...props} />;
}
