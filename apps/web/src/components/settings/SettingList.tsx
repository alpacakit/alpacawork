import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

/**
 * Rows held together as one thing, with a line only between them. How the holder looks is decided here alone, so every
 * settings list reads the same. A list inside another (an opened row's own rows) draws no holder of its own. As a menu
 * does, the holder keeps 4px at its sides and each row 8px more (`row-inset`, or `row-press` for a row pressed as a
 * whole), so the words stand 12px in and a pressed row's ground stays clear of the frame.
 */
export function SettingList({ as: Element = 'div', className, ...props }: ComponentProps<'div'> & { as?: 'div' | 'ul' | 'ol' }) {
  const Tag = Element as 'div';
  return <Tag data-slot="setting-list" className={cn(
    '@container/setting-list row-lines m-0 flex min-w-0 list-none flex-col rounded-box border border-line px-1 py-0 [--row-inset:--spacing(2)] empty:hidden',
    '[[data-slot=setting-list]_&]:rounded-none [[data-slot=setting-list]_&]:border-0 [[data-slot=setting-list]_&]:px-0',
    className)} {...props} />;
}
