import type { ReactNode } from 'react';

/** A name over the rows that follow it inside one list (the registered devices, a snippet category). */
export function SettingGroupLabel({ as: Element = 'div', className, children }: { as?: 'div' | 'li'; className?: string; children: ReactNode }) {
  return <Element className={`row-inset flex min-h-9 items-end pt-2 pb-1 ${className ?? ''}`}>
    <h3 className="m-0 min-w-0 text-sm font-semibold text-muted [overflow-wrap:anywhere]">{children}</h3>
  </Element>;
}
