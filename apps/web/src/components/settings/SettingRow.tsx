import type { ReactNode } from 'react';
import { Label } from '@/components/ui/label';
import { FieldError, FieldHint } from '@/components/ui/field';
import { cn } from '@/lib/utils';

/** The height a row of a settings list keeps, whatever it holds. */
export const SETTING_ROW_SIZE = 'min-h-13 py-2 narrow:min-h-14';

/**
 * Where a row's control stands, chosen by the row and never read off what the control turns out to be. `control`: at the
 * right end of the name's line at every width, for what stays short (a switch, a number box, a version, a short button);
 * where the name would be left less than six full-width characters, the control wraps under it. `drop`: at the right end
 * as `control`, but under the words, full width, in a narrow list, for what can run long (a select, a text box, a state
 * with its button). `field`: a long `w-72` box or a value that can run long, at the right end. `action`: a button whose
 * words run long, at the right end at its own width. `stack`: under the words, full width. `editor`: an editor of
 * several parts in its own column beside the name. Where the list is too narrow for two columns (a phone, a narrow
 * column of the computer's screen), `drop`, `field`, `action` and `editor` stand under the words, full width.
 */
const BESIDE = 'grid-cols-[minmax(0,1fr)_fit-content(min(18rem,50%))] items-center [&>button]:whitespace-normal [&>button]:text-balance [&>button]:[word-break:auto-phrase]';
/** The words under the name, on a row of their own across every column the row has. */
const UNDER_NAME = '@max-[32rem]/setting-list:col-span-full @max-[32rem]/setting-list:row-start-2';
const LAYOUT = {
  control: {
    row: `${BESIDE} @max-[32rem]/setting-list:flex @max-[32rem]/setting-list:flex-wrap @max-[32rem]/setting-list:gap-y-2 @max-[32rem]/setting-list:[&>:not(:first-child)]:ms-auto @max-[32rem]/setting-list:[&>:not(:first-child)]:max-w-full`,
    name: 'min-w-0 flex-[1_1_6em]',
    // After the control on a phone, so the control stays on the name's line; the row's gap is taken back above it.
    notes: '@max-[32rem]/setting-list:order-1 @max-[32rem]/setting-list:-mt-2 @max-[32rem]/setting-list:basis-full',
    body: '',
  },
  drop: { row: `${BESIDE} @max-[32rem]/setting-list:grid-cols-1 @max-[32rem]/setting-list:[&>:not(:first-child)]:mt-2`, name: '', notes: UNDER_NAME, body: '' },
  field: { row: 'grid-cols-1 items-center @min-[32rem]/setting-list:grid-cols-[minmax(0,1fr)_18rem]', name: '', notes: UNDER_NAME, body: 'min-w-0 @max-[32rem]/setting-list:mt-2' },
  action: { row: 'grid-cols-1 items-center @min-[32rem]/setting-list:grid-cols-[minmax(0,1fr)_fit-content(18rem)]', name: '', notes: UNDER_NAME, body: 'flex min-w-0 flex-col @max-[32rem]/setting-list:mt-2' },
  stack: { row: 'grid-cols-1', name: '', notes: UNDER_NAME, body: 'mt-2 min-w-0' },
  editor: { row: 'grid-cols-1 items-start @min-[32rem]/setting-list:grid-cols-[10rem_minmax(0,1fr)]', name: '', notes: UNDER_NAME, body: 'min-w-0 @max-[32rem]/setting-list:mt-2' },
} as const;

/** How a row's layout is named, for a row whose control depends on what kind of value it holds. */
export type SettingRowLayout = keyof typeof LAYOUT;

/**
 * One setting: its name, an optional hint, a status (saving…) or an error, and the control. In a narrow list the words
 * under the name take the row's whole width, under the control too. The list the row stands in draws the lines between rows
 * and says how much room the row keeps at its sides (SettingList).
 */
export function SettingRow({ id, label, hint, status, error, className, group, layout = 'control', children }: {
  id: string; label: ReactNode; hint?: ReactNode; status?: string; error?: ReactNode; className?: string; group?: boolean;
  layout?: SettingRowLayout; children?: ReactNode;
}) {
  const { row, name, notes, body } = LAYOUT[layout];
  return <div data-slot="setting-row" className={cn(SETTING_ROW_SIZE, 'row-inset grid content-center gap-x-6 narrow:gap-x-4', row, className)}>
    <div className="min-w-0 @max-[32rem]/setting-list:contents">
      {group ? <span id={`${id}-label`} className={cn('block text-base font-normal [word-break:auto-phrase] narrow:min-w-0', name)}>{label}</span>
        : <Label id={`${id}-label`} htmlFor={id} className={cn('font-normal [word-break:auto-phrase] narrow:min-w-0', name)}>{label}</Label>}
      {(hint || status || error) && <div className={cn('min-w-0', notes)}>
        {hint && <FieldHint id={`${id}-hint`} className="mt-type-close">{hint}</FieldHint>}
        {status && <FieldHint role="status" className="mt-type-close">{status}</FieldHint>}
        {error && <FieldError className="mt-type-close">{error}</FieldError>}
      </div>}
    </div>
    {body ? <div className={body}>{children}</div> : children}
  </div>;
}
