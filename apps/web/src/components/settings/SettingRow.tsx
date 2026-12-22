import type { ReactNode } from 'react';
import { Label } from '@/components/ui/label';
import { FieldError, FieldHint } from '@/components/ui/field';
import { cn } from '@/lib/utils';

/** The height a row of a settings list keeps, whatever it holds. */
export const SETTING_ROW_SIZE = 'min-h-13 py-2 narrow:min-h-14';

/**
 * Where a row's control stands. `control`: at the right end of the name's line (a switch, a button, a short `w-44`
 * box); it takes at most half the list (and 18rem) and wraps there. In a narrow list only a switch stays there; anything
 * else goes under the words, full width, so it neither squeezes the name nor cuts its own value. `field`: a long
 * `w-72` box or a value that can run long, at the right end. `action`: a button whose words run long, at the right end
 * at its own width. `stack`: under the words, full width. `editor`: an editor of several parts in its own column beside
 * the name. Where the list is too narrow for two columns (a phone, a narrow column of the computer's screen), `field`,
 * `action` and `editor` stand under the words, full width.
 */
const LAYOUT = {
  control: { row: 'grid-cols-[minmax(0,1fr)_fit-content(min(18rem,50%))] items-center [&>button]:whitespace-normal [&>button]:text-balance [&>button]:[word-break:auto-phrase] @max-[32rem]/setting-list:not-has-[[role=switch]]:grid-cols-1 @max-[32rem]/setting-list:not-has-[[role=switch]]:[&>:not(:first-child)]:mt-2', body: '' },
  field: { row: 'grid-cols-1 items-center @min-[32rem]/setting-list:grid-cols-[minmax(0,1fr)_18rem]', body: 'min-w-0 @max-[32rem]/setting-list:mt-2' },
  action: { row: 'grid-cols-1 items-center @min-[32rem]/setting-list:grid-cols-[minmax(0,1fr)_fit-content(18rem)]', body: 'flex min-w-0 flex-col @max-[32rem]/setting-list:mt-2' },
  stack: { row: 'grid-cols-1', body: 'mt-2 min-w-0' },
  editor: { row: 'grid-cols-1 items-start @min-[32rem]/setting-list:grid-cols-[10rem_minmax(0,1fr)]', body: 'min-w-0 @max-[32rem]/setting-list:mt-2' },
} as const;

/**
 * One setting: its name, an optional hint, a status (saving…) or an error, and the control. In a narrow list the words
 * under the name take the row's whole width, under the control too. The list the row stands in draws the lines between rows
 * and says how much room the row keeps at its sides (SettingList).
 */
export function SettingRow({ id, label, hint, status, error, className, group, layout = 'control', children }: {
  id: string; label: ReactNode; hint?: ReactNode; status?: string; error?: ReactNode; className?: string; group?: boolean;
  layout?: keyof typeof LAYOUT; children?: ReactNode;
}) {
  const { row, body } = LAYOUT[layout];
  return <div data-slot="setting-row" className={cn(SETTING_ROW_SIZE, 'row-inset grid content-center gap-x-6 narrow:gap-x-4', row, className)}>
    <div className="min-w-0 @max-[32rem]/setting-list:contents">
      {group ? <span id={`${id}-label`} className="block text-base font-normal [word-break:auto-phrase] narrow:min-w-0">{label}</span>
        : <Label id={`${id}-label`} htmlFor={id} className="font-normal [word-break:auto-phrase] narrow:min-w-0">{label}</Label>}
      {/* Across every column the row has: it may hold one column. */}
      {(hint || status || error) && <div className="min-w-0 @max-[32rem]/setting-list:col-span-full @max-[32rem]/setting-list:row-start-2">
        {hint && <FieldHint id={`${id}-hint`} className="mt-type-close">{hint}</FieldHint>}
        {status && <FieldHint role="status" className="mt-type-close">{status}</FieldHint>}
        {error && <FieldError className="mt-type-close">{error}</FieldError>}
      </div>}
    </div>
    {body ? <div className={body}>{children}</div> : children}
  </div>;
}
