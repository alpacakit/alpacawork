import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

/**
 * Rows held together as one thing, with a line only between them. How the holder looks is decided here alone, so every
 * settings list reads the same. A list inside another (an opened row's own rows) draws no holder of its own.
 * `<html data-setting-list="lines">` drops the frame and keeps the lines (a switch for comparing the two looks).
 */
export function SettingList({ as: Element = 'div', className, ...props }: ComponentProps<'div'> & { as?: 'div' | 'ul' }) {
  const Tag = Element as 'div';
  return <Tag data-slot="setting-list" className={cn(
    '@container/setting-list m-0 flex min-w-0 list-none flex-col rounded-lg border border-line px-3 py-0 empty:hidden [&>*+*]:border-t [&>*+*]:border-line',
    '[[data-slot=setting-list]_&]:rounded-none [[data-slot=setting-list]_&]:border-0 [[data-slot=setting-list]_&]:px-0',
    '[html[data-setting-list=lines]_&]:rounded-none [html[data-setting-list=lines]_&]:border-0 [html[data-setting-list=lines]_&]:px-0',
    className)} {...props} />;
}
