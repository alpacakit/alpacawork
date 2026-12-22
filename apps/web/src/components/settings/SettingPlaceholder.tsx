import type { ReactNode } from 'react';
import { SettingList } from './SettingList';

/** A settings list still being read: its frame and its rows' room as the read ones stand, so nothing moves sideways.
 * Its bars have fixed widths, so in a narrow list they give way and none reaches past its row's end. */
export function SettingPlaceholder({ className, children }: { className?: string; children: ReactNode }) {
  return <SettingList className={`*:mx-(--row-inset) **:min-w-0 **:max-w-full ${className ?? ''}`}>{children}</SettingList>;
}
