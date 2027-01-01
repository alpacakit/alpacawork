import type { ReactNode } from 'react';
import { Label } from '@/components/ui/label';
import { FieldError, FieldHint } from '@/components/ui/field';
import { CapCentred } from '@/components/ui/text-mark';
import { cn } from '@/lib/utils';
import { SettingOriginRoom } from './SettingOrigin';

/** The height a row of a settings list keeps, whatever it holds. */
export const SETTING_ROW_SIZE = 'min-h-13 py-2 narrow:min-h-14';

/** Where the mark of a row that opens or goes on stands, at the row's right end, the same for both. */
export const SETTING_ROW_END = 'press-end flex-none [--edge-icon:--spacing(3)] [--edge-press:var(--control)]';

/**
 * Where a row's control stands, chosen by the row and never read off what the control turns out to be. The words (the
 * name and what stands under it) are one block at every width. `control`: at the right of the words at every width, for
 * what stays short (a switch, a number box, a version, a short button); where the words would be left less than six
 * full-width characters, the control wraps under them. `drop`: at the right as `control`, but under the words, full
 * width, in a narrow list, for what can run long (a select, a text box, a state with its button). `field`: a long `w-72`
 * box or a value that can run long, at the right end. `action`: a button whose words run long, at the right end at its
 * own width. `stack`: under the words, full width. `editor`: an editor of several parts in its own column beside the
 * name. Where the list is too narrow for two columns (a phone, a narrow column of the computer's screen), `drop`,
 * `field`, `action` and `editor` stand under the words, full width.
 */
const BESIDE = 'grid-cols-[minmax(0,1fr)_fit-content(min(18rem,50%))] items-center [&>button]:whitespace-normal [&>button]:text-balance [&>button]:[word-break:auto-phrase]';
const LAYOUT = {
  control: {
    row: `${BESIDE} @max-[32rem]/setting-list:flex @max-[32rem]/setting-list:flex-wrap @max-[32rem]/setting-list:gap-y-2 @max-[32rem]/setting-list:[&>:not(:first-child)]:ms-auto @max-[32rem]/setting-list:[&>:not(:first-child)]:max-w-full`,
    words: '@max-[32rem]/setting-list:flex-[1_1_6em]',
    body: '',
  },
  drop: { row: `${BESIDE} @max-[32rem]/setting-list:grid-cols-1 @max-[32rem]/setting-list:[&>:not(:first-child)]:mt-2`, words: '', body: '' },
  field: { row: 'grid-cols-1 items-center @min-[32rem]/setting-list:grid-cols-[minmax(0,1fr)_18rem]', words: '', body: 'min-w-0 @max-[32rem]/setting-list:mt-2' },
  action: { row: 'grid-cols-1 items-center @min-[32rem]/setting-list:grid-cols-[minmax(0,1fr)_fit-content(18rem)]', words: '', body: 'flex min-w-0 flex-col @max-[32rem]/setting-list:mt-2' },
  stack: { row: 'grid-cols-1', words: '', body: 'mt-2 min-w-0' },
  // An editor starts with its own words (what it is for, its columns' names), so under the name it stands as words do.
  editor: { row: 'grid-cols-1 items-start @min-[32rem]/setting-list:grid-cols-[10rem_minmax(0,1fr)]', words: '', body: 'min-w-0 @max-[32rem]/setting-list:mt-type-close' },
} as const;

/** How a row's layout is named, for a row whose control depends on what kind of value it holds. */
export type SettingRowLayout = keyof typeof LAYOUT;

/**
 * One setting: its name, an info mark right after it (`help`), an optional hint, whose value it holds (`origin`, a SettingOrigin; null keeps its line's room, so no row moves when it comes), a status (saving…), the control, and an error under them. The list the row stands in
 * draws the lines between rows and says how much room the row keeps at its sides (SettingList).
 */
export function SettingRow({ id, label, help, hint, origin, status, error, className, group, layout = 'control', children }: {
  id: string; label: ReactNode; help?: ReactNode; hint?: ReactNode; origin?: ReactNode; status?: string; error?: ReactNode; className?: string; group?: boolean;
  layout?: SettingRowLayout; children?: ReactNode;
}) {
  const { row, words, body } = LAYOUT[layout];
  const name = group ? <span id={`${id}-label`} className="block text-base font-normal [word-break:auto-phrase] narrow:min-w-0">{label}</span>
    : <Label id={`${id}-label`} htmlFor={id} className="block font-normal [word-break:auto-phrase] narrow:min-w-0">{label}</Label>;
  return <div data-slot="setting-row" className={cn(SETTING_ROW_SIZE, 'row-inset grid content-center gap-x-6 narrow:gap-x-4', row, className)}>
    <div className={cn('min-w-0', words)}>
      {origin === null && <SettingOriginRoom />}
      {help ? <div className="flex min-w-0 items-baseline gap-2">{name}<CapCentred>{help}</CapCentred></div> : name}
      {(hint || origin || status) && <div>
        {hint && <FieldHint id={`${id}-hint`} className="mt-type-close">{hint}</FieldHint>}
        {origin}
        {status && <FieldHint role="status" className="mt-type-close">{status}</FieldHint>}
      </div>}
      {origin === null && <SettingOriginRoom />}
    </div>
    {body ? <div className={body}>{children}</div> : children}
    {/* On a line of its own under both, so the control being typed in stays where it is when an error comes or goes. */}
    {error && <FieldError id={`${id}-error`} className="col-span-full mt-type-close basis-full">{error}</FieldError>}
  </div>;
}
