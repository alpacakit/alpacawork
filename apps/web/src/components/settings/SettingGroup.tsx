import { useId, type ReactNode } from 'react';
import { SettingList } from './SettingList';

/**
 * Some of a section's settings under a name of their own. The name stands over the frame, as a section's does over its
 * rows: inside it, between two lines, a name reads as one more setting. For a section drawn `spaced`.
 */
export function SettingGroup({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return <div role="group" aria-labelledby={id} className="min-w-0">
    <h3 id={id} className="m-0 pt-1 pb-1.5 text-sm font-semibold text-muted wrap-anywhere">{title}</h3>
    <SettingList>{children}</SettingList>
  </div>;
}
