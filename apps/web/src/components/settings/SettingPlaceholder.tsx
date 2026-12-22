import type { ReactNode } from 'react';
import { SettingList } from './SettingList';

/** A settings list still being read: its frame and its rows' room as the read ones stand, so nothing moves sideways.
 * Its bars have fixed widths, so a narrow list cuts them off. */
export function SettingPlaceholder({ className, children }: { className?: string; children: ReactNode }) {
  return <SettingList className={`overflow-hidden *:row-inset ${className ?? ''}`}>{children}</SettingList>;
}
