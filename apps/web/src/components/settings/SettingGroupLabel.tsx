import type { ReactNode } from 'react';

/** A name over the rows that follow it inside one list (the registered devices). */
export function SettingGroupLabel({ children }: { children: ReactNode }) {
  return <div className="row-inset flex min-h-9 items-end pt-2 pb-1">
    <h3 className="m-0 min-w-0 text-sm font-semibold text-muted [overflow-wrap:anywhere]">{children}</h3>
  </div>;
}
